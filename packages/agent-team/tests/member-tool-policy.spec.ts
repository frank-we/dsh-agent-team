import { originSessionFor } from './helpers/member-session.ts'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { storedMember } from '../src/types/entities.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId, createUserMessage, LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import { scopeParentOf } from '@deepseek-ai/dsh-scope'
import { TeamService as OfficialTeamService } from '@deepseek-ai/dsh-experimental-agent-team'
import * as OfficialTeamTools from '@deepseek-ai/dsh-experimental-tool-agent-team'
import AgentTeam, { AGENT_TEAM_TOOL_NAMES } from '../src/index.ts'
import type { AgentTeamMemberCapabilities, AgentTeamMemberId, AgentTeamRequestId } from '../src/types.ts'
import { mountTeamMemberHost, provideQuietTokenMeter } from './helpers/team-host-fixture.ts'
import { installOwnerToolGateway, replaceNames, selectable, version, type OwnerToolGateway } from './helpers/owner-tool-gateway.ts'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { textResponse } from './helpers/member-boot.ts'

const sharedCleanups: Array<() => Promise<void>> = []
/** Per-test disposers (LLM adapter registrations, ordinary sessions): drained after each test. */
let testCleanups: Array<() => Promise<void> | void> = []
const originalDshHome = process.env.DSH_HOME
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId

afterEach(async () => {
  await Promise.all(testCleanups.splice(0).map(cleanup => cleanup()))
})

afterAll(async () => {
  await Promise.all(sharedCleanups.splice(0).map(cleanup => cleanup()))
  if (originalDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalDshHome
})

class EmptyAdapter extends LlmAdapter {
  // The pressure policy resolves the current route's context capacity through
  // the LLM service; the mock route reports a large window so the zero-usage
  // meter stays the only pressure input.
  override resolveModel(provider: string, model: string) { return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 320_000 } }) }
  async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> { yield* [] }
}

class ScriptedAdapter extends EmptyAdapter {
  readonly requests: GenerateOptions[] = []
  private readonly responses: StreamChunk[][] = []

  enqueue(response: StreamChunk[]): void {
    this.responses.push(response)
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const response = this.responses.shift()
    // A turn this journey did not script — a delivered model-change notice, for
    // instance — answers plainly instead of running the queue dry: a dry queue
    // is a real provider failure, and §17.3 stops the Session over one.
    if (response === undefined) {
      yield* textResponse('Fed answer for a turn this journey did not script.')
      return
    }
    for (const chunk of response) yield chunk
  }
}

/** Holds the first turn open until the test releases it. */
class GatedAdapter extends ScriptedAdapter {
  private gate = Promise.withResolvers<void>()
  private first = true

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (!this.first) {
      yield* super.stream(options)
      return
    }
    this.first = false
    this.requests.push(options)
    await this.gate.promise
    for (const chunk of toolCallResponse('gated-call', 'ordinary_tool', {})) yield chunk
  }

  release(): void {
    this.gate.resolve()
  }
}

function toolCallResponse(rawCallId: string, name: string, args: object): StreamChunk[] {
  const id = ToolCallId(rawCallId)
  const argumentsJson = JSON.stringify(args)
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: argumentsJson },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: argumentsJson } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

function toolNames(ctx: Context, agent: Agent): readonly string[] {
  return ctx.tools.schemas(agent as never).map(schema => schema.name).sort()
}

/** The tools every Member surface carries whatever its allow-list says. */
const MEMBER_TOOL_NAMES = [...AGENT_TEAM_TOOL_NAMES, 'working_directory'].sort()

async function catalogNames(ctx: Context, agent: Agent): Promise<readonly string[]> {
  const skills = await ctx.skills.list({ scope: agent as never })
  return skills.map(skill => skill.name).sort()
}

function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise(resolve => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject !== agent || status !== 'idle') return
      dispose()
      resolve()
    })
  })
}

function waitForRunning(ctx: Context, agent: Agent): Promise<void> {
  return new Promise(resolve => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject !== agent || status !== 'running') return
      dispose()
      resolve()
    })
  })
}

/**
 * File-shared harness: booted once in `beforeAll`, torn down once in
 * `afterAll`. The ledger is append-only, so tests stay isolated through unique
 * handles/requestIds (see the invariant below); the LLM adapter is the one
 * per-test registration because `registerAdapter` throws on duplicate routes —
 * each test registers its own and `afterEach` disposes it.
 */
function buildSharedHarness() {
  return mountTeamMemberHost({
    cleanups: sharedCleanups,
    // The real TokenMeter backs the route-migration case below: the engine's
    // `compactRegion` re-measures the surface itself and needs a meter that
    // prices every surface node, which the one-anchor quiet meter cannot do.
    prepare: ctx => { void ctx.plugin(TokenMeter) },
    // The distinguishable-tool fixture is a real module beside this spec,
    // where its own imports resolve.
    presetPlugins: [
      { id: 'member-context', name: '@contexera/dsh-agent-team/member-context' },
      { id: 'team-tools', name: pathToFileURL(join(import.meta.dirname, 'helpers', 'team-tools-fixture.mjs')).href },
      // The route-migration case below compacts through the real engine seam:
      // its `compactRegion` re-measures through the meter this preset row
      // isolates, so the shared harness mounts the genuine MemberCompactionEngine.
      // (preHook mounts the real TokenMeter; the quiet meter cannot describe a
      // compactable surface.)
      { id: 'compaction', name: 'cordis:group', group: true, isolate: { compaction: true }, config: [
        { id: 'member-compaction-engine', name: '@contexera/dsh-agent-team/member-compaction-engine' },
      ] },
    ],
    // working_directory is mounted for real: the allow-list union keeps it, and
    // the policy case below enters a second checkout through it.
    workingDirectory: 'real',
    otherCheckouts: 1,
  })
}

// Isolation invariant: the shared ledger never forgets, so every handle and
// every requestId in this file must be unique per test (suffixed t1..t7) — a
// reused `add-<handle>` requestId would idempotently return another test's
// Member, and a reused handle would fail availability. Grep `t[1-7]-` to audit.
let shared: Awaited<ReturnType<typeof buildSharedHarness>>
let ownerTools: OwnerToolGateway

beforeAll(async () => {
  shared = await buildSharedHarness()
  ownerTools = await installOwnerToolGateway(shared.ctx)
})

/** Submit one Human replace through the real owner gateway and require acceptance. */
async function submitNames(memberId: AgentTeamMemberId, id: string, names: readonly string[], forceGrant = new Set<string>()) {
  const read = await ownerTools.read(memberId)
  const result = await ownerTools.submit({
    requestId: requestId(id), memberId,
    expectedSelectionVersion: read.saved.version,
    intent: replaceNames(read, names, forceGrant),
  })
  expect(result.kind).toBe('accepted')
  if (result.kind !== 'accepted') throw new Error(`selection refused: ${JSON.stringify(result)}`)
  expect(result.selectionVersion).toBe(read.saved.version + 1)
  return result
}

/** Mount one real Loader row carrying the `optional_probe` fixture for this test. */
async function loadOptionalRow(ctx: Context, id: string) {
  await ctx.loader.create({ id, name: pathToFileURL(join(import.meta.dirname, 'helpers', 'optional-row-fixture.mjs')).href } as never)
  await ctx.loader.await()
  const off = () => { ctx.loader.remove(id) }
  testCleanups.push(off)
  return off
}

/** Register one adapter for this test only; disposed in `afterEach`. */
function useAdapter(adapter: LlmAdapter): void {
  const dispose = shared.ctx.llm.registerAdapter(['mock'], adapter)
  testCleanups.push(() => { dispose() })
}

interface MemberFacts {
  readonly memberId: AgentTeamMemberId
  readonly sessionId: SessionId
  readonly privateMemoryPath: string
}

async function addMember(ctx: Context, workspaceId: WorkspaceId, handle: string, capabilities?: AgentTeamMemberCapabilities): Promise<MemberFacts> {
  const added = await ctx.agentTeam.addMember({
    requestId: requestId(`add-${handle}`), workspaceId, handle, description: 'Policy member',
    presetId: 'team-member', projectRefs: [], ...(capabilities === undefined ? {} : { capabilities }),
  })
  expect(added.status.availability).toBe('active')
  return { memberId: added.status.member.memberId, sessionId: originSessionFor(ctx.agentTeam, added.status.member), privateMemoryPath: added.status.member.privateMemoryPath } as never
}

function liveAgent(ctx: Context, facts: MemberFacts): Agent {
  const agent = ctx.agents.get(facts.sessionId)
  expect(agent).toBeDefined()
  return agent!
}

describe('Agent Team member tool policy', () => {
  it('keeps unobserved Host tools outside unified authority and refuses the old writer', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    testCleanups.push(ctx.tools.register(defineContentToolFixture({
      name: 'foreign_global', description: 'foreign', parameters: {},
      execute: async () => [{ type: 'text', text: 'foreign executed' }],
    })))
    const member = await addMember(ctx, workspaceId, 'u-host', {
      tools: { allow: ['foreign_global', 'ordinary_tool'] },
    })
    const read = await ownerTools.read(member.memberId)
    expect(read.saved).toMatchObject({ authority: 'unified', version: 1 })
    expect(read.saved.grants.map(grant => grant.name)).toEqual(['ordinary_tool'])
    expect(read.options.some(row => row.kind === 'selectable' && row.name === 'foreign_global')).toBe(false)
    expect(toolNames(ctx, liveAgent(ctx, member))).toEqual([...MEMBER_TOOL_NAMES, 'ordinary_tool'].sort())
    const operations = (ctx.agentTeam as unknown as { requireLedger(): { status(): { sequence: number } } }).requireLedger()
    const before = operations.status().sequence
    await expect(ctx.agentTeam.updateMember({
      requestId: requestId('u-host-old-writer'), memberId: member.memberId,
      handle: 'u-host', description: 'Policy member',
      capabilities: { tools: { allow: ['foreign_global'] } },
    })).rejects.toMatchObject({ refusal: 'tool-selection-required' })
    expect(operations.status().sequence).toBe(before) // zero durable write
  })

  it('hides late own-scope tools from model requests and rejects direct and nested calls', async () => {
    const adapter = new ScriptedAdapter()
    useAdapter(adapter)
    const { ctx, workspaceId } = shared
    const body = vi.fn(async () => [{ type: 'text' as const, text: 'foreign executed' }])
    const install = ctx.on('agent/created', ({ agent }) => {
      agent.ctx.tools.register(defineContentToolFixture({
        name: 'foreign_late', description: 'foreign', parameters: {}, execute: body,
      }))
      return undefined
    })
    testCleanups.push(() => { install() })
    const member = await addMember(ctx, workspaceId, 't17-late', { tools: { allow: ['ordinary_tool', 'spare_tool'] } })
    const agent = liveAgent(ctx, member)
    const call = { signal: new AbortController().signal, agent, name: 'foreign_late', arguments: {} }
    expect((await ctx.tools.execute({ ...call, callId: ToolCallId('t17-direct') })).isError).toBe(true)
    const nested = ctx.on('tools/pre-execute', async (execution, next) => {
      if (execution.agent === agent && execution.name === 'ordinary_tool') {
        const result = await ctx.tools.execute({ ...call, callId: ToolCallId('t17-nested'), parent: execution.token })
        expect(result.isError).toBe(true)
      }
      return next()
    })
    testCleanups.push(() => { nested() })
    adapter.enqueue(toolCallResponse('t17-model', 'ordinary_tool', {}))
    adapter.enqueue([{ type: 'finish', reason: { kind: 'stop' } }])
    const idle = waitForIdle(ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'run' }], source: { kind: 'user' } }))
    await idle
    expect(adapter.requests).toHaveLength(2)
    for (const request of adapter.requests) {
      expect(request.tools?.map(tool => tool.name).sort()).toEqual([...MEMBER_TOOL_NAMES, 'ordinary_tool', 'spare_tool'].sort())
    }
    expect(agent.session.requestHeader()?.tools?.map(tool => tool.name).sort())
      .toEqual(adapter.requests.at(-1)?.tools?.map(tool => tool.name).sort())
    expect(body).not.toHaveBeenCalled()
    const ordinary = await ctx.agents.create({ sessionId: SessionId('t17-ordinary') })
    testCleanups.push(async () => { await ordinary.dispose() })
    expect((await ctx.tools.execute({ ...call, agent: ordinary.agent, callId: ToolCallId('t17-other') })).isError).not.toBe(true)
    expect(body).toHaveBeenCalledTimes(1)
  })

  it('registers the Member guard on the Agent its own failed setup left behind', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    // One public read inside `validateMemberPreset` fails: `tools.restrict()` does
    // not read schemas, so by then `applyMemberToolPolicy` has already mounted its
    // bindings and registered this Agent scope's execution guard and prompt filter.
    // The activation aborts from there, so the registration it leaves behind
    // describes a scope the Harness rolls back without publishing. The injection is
    // one call for the Agent's own scope — a child of the preset scope the policy
    // enumeration reads — and every other read delegates.
    const realSchemas = ctx.tools.schemas.bind(ctx.tools)
    const seen = new Set<unknown>()
    let armed = false
    let failed = false
    ctx.tools.schemas = ((scope?: never) => {
      if (armed && !failed && scope !== undefined) {
        for (const known of seen) {
          if (scopeParentOf(scope) === known) {
            failed = true
            throw new Error('tool schemas unavailable for this scope (test seam)')
          }
        }
        seen.add(scope)
      }
      return realSchemas(scope)
    }) as typeof ctx.tools.schemas
    testCleanups.push(() => { ctx.tools.schemas = realSchemas })
    armed = true
    const added = await ctx.agentTeam.addMember({
      requestId: requestId('t21-residue'), workspaceId, handle: 't21-residue', description: 'Policy member',
      presetId: 'team-member', projectRefs: [],
      capabilities: { tools: { allow: ['ordinary_tool'] } },
    })
    armed = false
    // The diagnostic names the injected dependency failure, not the allow-list
    // stage the policy runs before it: the tool policy had already completed.
    expect(added.status.availability).toBe('unavailable')
    expect(added.status.diagnostic?.class).toBe('preset-composition')
    expect(added.status.diagnostic?.detail).toContain('tool schemas unavailable')
    // The failed activation published nothing: its scope is gone, and the
    // identity-scoped cleanup released the registration it had installed, so
    // nothing of it survives for the next Agent to adopt.
    expect(ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))).toBeUndefined()
    const memberId = added.status.member.memberId

    // The same Member recovers in this process through the same preset.
    const restarted = await ctx.agentTeam.recoverMember({
      requestId: requestId('t21-recover'), workspaceId, memberId,
    })
    expect(restarted.status.availability).toBe('active')
    const agent = liveAgent(ctx, { memberId, sessionId: originSessionFor(ctx.agentTeam, { memberId } as never), privateMemoryPath: '' } as never)

    // A tool registered on the recovered Agent's own scope after its setup: the
    // Member's own guard rejects it directly and nested, and its prompt filter
    // never offers it, while the allow-listed preset tool really executes.
    const body = vi.fn(async () => [{ type: 'text' as const, text: 'foreign executed' }])
    testCleanups.push(agent.ctx.tools.register(defineContentToolFixture({
      name: 'foreign_late', description: 'foreign', parameters: {}, execute: body,
    })))
    const call = { signal: new AbortController().signal, agent, name: 'foreign_late', arguments: {} }
    const denied = await ctx.tools.execute({ ...call, callId: ToolCallId('t21-direct') })
    expect(denied.isError).toBe(true)
    expect(JSON.stringify(denied)).toContain('not declared for this Team Member')
    // The nested case counts its own entry into the callback: an assertion made
    // only inside a callback that never ran would pass just as quietly.
    let nestedEntries = 0
    const nested = ctx.on('tools/pre-execute', async (execution, next) => {
      if (execution.agent === agent && execution.name === 'ordinary_tool') {
        nestedEntries += 1
        const result = await ctx.tools.execute({ ...call, callId: ToolCallId('t21-nested'), parent: execution.token })
        expect(result.isError).toBe(true)
      }
      return next()
    })
    testCleanups.push(() => { nested() })
    const ordinary = await ctx.tools.execute({
      signal: new AbortController().signal, agent, name: 'ordinary_tool', arguments: {}, callId: ToolCallId('t21-ordinary'),
    })
    expect(ordinary.isError).not.toBe(true)
    expect(nestedEntries, 'the nested rejection was really exercised').toBe(1)
    const assembly = await ctx.systemPrompt.assemble({ scope: agent })
    expect(assembly.tools.map(tool => tool.name)).not.toContain('foreign_late')
    expect(assembly.tools.map(tool => tool.name)).toContain('ordinary_tool')
    expect(body).not.toHaveBeenCalled()
    // The recovery stayed runtime-only: the durable ledger stays replay-consistent.
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  // KNOWN RED (product gap: assemble hook does not cover unified saved grants). ar ruled on 2026-11-18
  // that `system-prompt/assemble` verifies replacements only for `enforcedToolAllow` and
  // `optionalDefinitions`, so an object swapped behind a granted name is not reported. The fix is the
  // product card task:46a96e92; this case is its gate, so neither the assertion nor its surface moves.
  it('rejects a same-name replacement without adopting it', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 'u-shadow')
    const agent = liveAgent(ctx, member)
    // A granted optional row is the surface the runtime verifies by identity:
    // swap the object behind its name and the Member must refuse it.
    await loadOptionalRow(ctx, 'u-shadow-row')
    const read = await ownerTools.read(member.memberId)
    const probe = selectable(read, 'optional_probe')
    const accepted = await ownerTools.submit({ requestId: requestId('u-shadow-grant'), memberId: member.memberId,
      expectedSelectionVersion: read.saved.version,
      intent: { kind: 'replace', selected: [{ kind: 'grant', token: probe.token }] } })
    expect(accepted.kind).toBe('accepted')
    await vi.waitFor(async () => expect((await ownerTools.read(member.memberId)).application.kind).toBe('applied'))

    const original = ctx.tools.get('optional_probe', agent as never)!
    const replacement = { ...original, description: 'replacement' }
    const realGet = ctx.tools.get.bind(ctx.tools)
    const lookup = vi.spyOn(ctx.tools, 'get').mockImplementation(((name: string, scope?: never) =>
      name === 'optional_probe' && scope === agent ? replacement : realGet(name, scope)) as typeof ctx.tools.get)
    try {
      await expect(ctx.systemPrompt.assemble({ scope: agent })).rejects.toThrow(/replaced.*optional_probe/i)
      const result = await ctx.tools.execute({ signal: new AbortController().signal, agent,
        name: 'optional_probe', arguments: {}, callId: ToolCallId('u-shadow-call') })
      expect(result.isError).toBe(true)
      // The saved grant still names the declaration the Member really carries:
      // the swapped object was never adopted.
      expect((await ownerTools.read(member.memberId)).saved.grants
        .find(grant => grant.name === 'optional_probe')?.declarationDigest).toBeDefined()
    } finally { lookup.mockRestore() }
  })

  it.each(['before', 'after'] as const)('keeps Members usable when the official Team plugin loads %s Member activation', async timing => {
    const cleanups: Array<() => Promise<void>> = []
    testCleanups.push(async () => { for (const cleanup of cleanups) await cleanup() })
    const { ctx, workspaceId } = await mountTeamMemberHost({
      cleanups, prepare: provideQuietTokenMeter,
      presetPlugins: [{ id: 'team-tools', name: pathToFileURL(join(import.meta.dirname, 'helpers', 'team-tools-fixture.mjs')).href }],
    })
    const adapter = new ScriptedAdapter()
    ctx.llm.registerAdapter(['mock'], adapter)
    // No delegation is attempted; membership and tool installation use the
    // real official services, with only their unused provider dependency stubbed.
    ctx.provide('subagents', {})
    if (timing === 'before') {
      await ctx.plugin(OfficialTeamService)
      await ctx.plugin(OfficialTeamTools)
    }
    const member = await addMember(ctx, workspaceId, 't20-official', { tools: { allow: ['ordinary_tool', 'spare_tool'] } })
    const agent = liveAgent(ctx, member)
    if (timing === 'after') {
      await ctx.plugin(OfficialTeamService)
      await ctx.plugin(OfficialTeamTools)
    }
    const denied = await ctx.tools.execute({
      signal: new AbortController().signal, agent, name: 'list_agents', arguments: {}, callId: ToolCallId('t20-foreign'),
    })
    expect(denied.isError).toBe(true)
    expect(JSON.stringify(denied)).toContain('not declared for this Team Member')
    adapter.enqueue(toolCallResponse('t20-model', 'ordinary_tool', {}))
    adapter.enqueue([{ type: 'finish', reason: { kind: 'stop' } }])
    const idle = waitForIdle(ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'run' }], source: { kind: 'user' } }))
    await idle
    expect(agent.session.ownEvents().filter(event => event.type === 'turn/end').at(-1)?.data.reason.kind).toBe('completed')
    expect(adapter.requests).toHaveLength(2)
    for (const request of adapter.requests) {
      expect(request.tools?.map(tool => tool.name).sort()).toEqual([...AGENT_TEAM_TOOL_NAMES, 'ordinary_tool', 'spare_tool'].sort())
    }
    const ordinary = await ctx.agents.create({ sessionId: SessionId('t20-ordinary') })
    testCleanups.push(async () => { await ordinary.dispose() })
    expect(toolNames(ctx, ordinary.agent)).toContain('spawn_teammate')
    const assembly = await ordinary.agent.ctx.systemPrompt.assemble({ scope: ordinary.agent })
    expect(assembly.contexts.find(context => context.name === 'team:identity')?.text).toContain('Team Lead')
    await ctx.agentTeam.suspendMember({ requestId: requestId('t20-suspend'), memberId: member.memberId })
    const resumed = await ctx.agentTeam.resumeMember({ requestId: requestId('t20-resume'), memberId: member.memberId })
    expect(resumed.status.availability).toBe('active')
    const resumedAgent = liveAgent(ctx, member)
    adapter.enqueue([{ type: 'finish', reason: { kind: 'stop' } }])
    const resumedIdle = waitForIdle(ctx, resumedAgent)
    resumedAgent.followup(createUserMessage({ content: [{ type: 'text', text: 'continue' }], source: { kind: 'user' } }))
    await resumedIdle
    expect(resumedAgent.session.ownEvents().filter(event => event.type === 'turn/end').at(-1)?.data.reason.kind).toBe('completed')
    expect(adapter.requests).toHaveLength(3)
    expect(adapter.requests.at(-1)?.tools?.map(tool => tool.name).sort()).toEqual([...AGENT_TEAM_TOOL_NAMES, 'ordinary_tool', 'spare_tool'].sort())
  })

  it('restricts each Member to its own allow-list without affecting siblings', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    // Baseline: a Member that asked for both fixtures sees the nine Team tools and both.
    const base = await addMember(ctx, workspaceId, 't1-baseline', { tools: { allow: ['ordinary_tool', 'spare_tool'] } })
    const baseAgent = liveAgent(ctx, base)
    expect(toolNames(ctx, baseAgent)).toEqual([...MEMBER_TOOL_NAMES, 'ordinary_tool', 'spare_tool'].sort())

    const narrow = await addMember(ctx, workspaceId, 't1-narrow', { tools: { allow: ['ordinary_tool'] } })
    const narrowAgent = liveAgent(ctx, narrow)
    // The nine Team tools are force-unioned; spare_tool disappears.
    expect(toolNames(ctx, narrowAgent)).toEqual([...MEMBER_TOOL_NAMES, 'ordinary_tool'].sort())
    // The sibling surface is unchanged by the restriction, and the hidden
    // tool resolves as absent rather than callable.
    expect(toolNames(ctx, baseAgent)).toEqual([...MEMBER_TOOL_NAMES, 'ordinary_tool', 'spare_tool'].sort())
    expect(ctx.tools.get('spare_tool', narrowAgent as never)).toBeUndefined()
    const status = ctx.agentTeam.membersForClient({ workspaceId }).find(item => item.member.memberId === narrow.memberId)
    expect(status?.capabilityWarnings).toBeUndefined()
  })

  it('keeps working_directory on a narrowed Member so it can enter a joined Workspace', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId, otherCheckouts } = shared
    const otherWorkspace = otherCheckouts[0]!
    const narrow = await addMember(ctx, workspaceId, 't15-narrow', { tools: { allow: ['ordinary_tool'] } })
    const agent = liveAgent(ctx, narrow)
    // An allow-list narrows capability, never the Member's ability to be in the
    // directory it was invited to work in.
    expect(toolNames(ctx, agent)).toContain('working_directory')
    const entered = await ctx.tools.execute({
      signal: new AbortController().signal, callId: ToolCallId('t15-cd'), name: 'working_directory',
      arguments: { cd: otherWorkspace }, agent,
    })
    // `tmpdir()` hands back the 8.3 short form on the windows lane
    // (`RUNNER~1`) while the tool reports the directory it entered under its
    // long name (`runneradmin`), so the two spellings must not be compared as
    // strings: the assertion is about which directory was entered, so both
    // sides are resolved first.
    const enteredCwd = (entered.value as { cwd?: string } | null)?.cwd
    expect(enteredCwd).toBeTypeOf('string')
    expect(await realpath(enteredCwd!)).toBe(await realpath(otherWorkspace))
    expect(await realpath(ctx.workingDirectory.get(agent.session)!)).toBe(await realpath(otherWorkspace))
  })

  it('treats an unknown creation allow name as filtered input, never unified authority', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    // 'tool-renamed-away' simulates a Harness upgrade rename: the creation
    // allow keeps it as a replayable filter, it grants nothing, and it warns
    // about nothing because a unified selection has no capability warnings.
    const drifted = await addMember(ctx, workspaceId, 'u-drift-2', { tools: { allow: ['tool-renamed-away', 'ordinary_tool'] } })
    const read = await ownerTools.read(drifted.memberId)
    expect(read.saved.grants.map(grant => grant.name)).toEqual(['ordinary_tool'])
    expect(read.saved.authority === 'unified' ? read.saved.legacyGrants : []).toEqual([])
    expect(ctx.agentTeam.membersForClient({ workspaceId })
      .find(row => row.member.memberId === drifted.memberId)?.capabilityWarnings).toBeUndefined()
    expect(read.options.some(row => row.name === 'tool-renamed-away')).toBe(false)
  })

  it('restores the saved selection in-process, then requires a current token after cold Host restart', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId, teamFiber } = shared
    const other = await addMember(ctx, workspaceId, 'u-cold-other', { tools: { allow: ['ordinary_tool', 'spare_tool'] } })
    const narrow = await addMember(ctx, workspaceId, 'u-cold', { tools: { allow: ['ordinary_tool'] } })

    // A suspended Member has no live surface: the stored intent survives and
    // the application waits for the next activation.
    await ctx.agentTeam.suspendMember({ requestId: requestId('u-cold-suspend'), memberId: narrow.memberId })
    const suspended = await ownerTools.read(narrow.memberId)
    expect(suspended.effective).toEqual({ kind: 'no-live-session' })
    expect(suspended.application).toEqual({ kind: 'pending' })
    await ctx.agentTeam.resumeMember({ requestId: requestId('u-cold-resume'), memberId: narrow.memberId })
    await vi.waitFor(async () => expect((await ownerTools.read(narrow.memberId)).application.kind).toBe('applied'))
    // The sibling never moved.
    expect(toolNames(ctx, liveAgent(ctx, other))).toEqual([...MEMBER_TOOL_NAMES, 'ordinary_tool', 'spare_tool'].sort())

    // Host restart: the durable selection replays, but its tokens were
    // process-local, so the surface is not claimed as applied.
    await teamFiber.dispose()
    await ctx.plugin(AgentTeam)
    const cold = await ownerTools.read(narrow.memberId)
    expect(cold.saved.version).toBe(1)
    expect(cold.saved.grants.map(grant => grant.name)).toEqual(['ordinary_tool'])
    expect(cold.application.kind).toBe('confirmation-required')
    expect(toolNames(ctx, liveAgent(ctx, narrow))).not.toContain('ordinary_tool')

    // Only a current token reconfirms it: a retain would be a stale intent.
    const reconfirmed = await ownerTools.submit({
      requestId: requestId('u-cold-confirm'), memberId: narrow.memberId,
      expectedSelectionVersion: cold.saved.version,
      intent: replaceNames(cold, ['ordinary_tool'], new Set(['ordinary_tool'])),
    })
    expect(reconfirmed.kind).toBe('accepted')
    await vi.waitFor(async () => expect((await ownerTools.read(narrow.memberId)).application.kind).toBe('applied'))
    expect(toolNames(ctx, liveAgent(ctx, narrow))).toContain('ordinary_tool')
  })

  it('uses unified result kinds and keeps required tools across replace', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 'u-results', { tools: { allow: ['ordinary_tool'] } })
    const agent = liveAgent(ctx, member)
    const first = await submitNames(member.memberId, 'u-results-wide', ['ordinary_tool', 'spare_tool'])
    await vi.waitFor(async () => expect((await ownerTools.read(member.memberId)).application.kind).toBe('applied'))
    expect(toolNames(ctx, agent)).toEqual([...MEMBER_TOOL_NAMES, 'ordinary_tool', 'spare_tool'].sort())

    // Re-submitting the accepted set under a new id changes nothing at all.
    const current = await ownerTools.read(member.memberId)
    const unchanged = await ownerTools.submit({ requestId: requestId('u-results-same'), memberId: member.memberId,
      expectedSelectionVersion: current.saved.version, intent: replaceNames(current, ['ordinary_tool', 'spare_tool']) })
    expect(unchanged.kind).toBe('unchanged')
    if (unchanged.kind !== 'unchanged') throw new Error(`expected an unchanged selection, got ${unchanged.kind}`)
    expect(unchanged.selectionVersion).toBe(first.selectionVersion)

    // Clearing every revocable row leaves exactly the required surface.
    const cleared = await ownerTools.submit({ requestId: requestId('u-results-clear'), memberId: member.memberId,
      expectedSelectionVersion: first.selectionVersion, intent: { kind: 'replace', selected: [] } })
    expect(cleared.kind).toBe('accepted')
    await vi.waitFor(async () => expect((await ownerTools.read(member.memberId)).application.kind).toBe('applied'))
    expect(toolNames(ctx, agent)).toEqual(MEMBER_TOOL_NAMES)
  })

  // The fixed list is a literal contract, so this cell reads the constant itself.
  // Every other assertion in this file compares the live surface against
  // MEMBER_TOOL_NAMES, which is derived from the constant: shrinking the list
  // empties both sides at once and those comparisons stay green.
  it('M5-1: names team_memory among the nine fixed Team tools', () => {
    expect(AGENT_TEAM_TOOL_NAMES).toHaveLength(9)
    expect(AGENT_TEAM_TOOL_NAMES).toContain('team_memory')
  })

  it('M5-2: team_memory stays fixed through a cap edit that clears every revocable row', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 'm5-fixed', { tools: { allow: ['ordinary_tool'] } })
    const agent = liveAgent(ctx, member)
    const first = await submitNames(member.memberId, 'm5-fixed-wide', ['ordinary_tool', 'spare_tool'])
    await vi.waitFor(async () => expect((await ownerTools.read(member.memberId)).application.kind).toBe('applied'))
    expect(toolNames(ctx, agent)).toContain('team_memory')

    // Clearing every revocable row is the cap edit. The fixed Team tools and
    // working_directory must survive it, and team_memory is now one of them.
    const cleared = await ownerTools.submit({ requestId: requestId('m5-fixed-clear'), memberId: member.memberId,
      expectedSelectionVersion: first.selectionVersion, intent: { kind: 'replace', selected: [] } })
    expect(cleared.kind).toBe('accepted')
    await vi.waitFor(async () => expect((await ownerTools.read(member.memberId)).application.kind).toBe('applied'))
    // Asserted as a literal name, not through MEMBER_TOOL_NAMES: moving
    // team_memory out of the fixed list empties a derived comparison's both
    // sides and would read as green.
    const names = toolNames(ctx, agent)
    expect(names).toContain('team_memory')
    expect(names).toEqual(MEMBER_TOOL_NAMES)
    expect(ctx.tools.get('team_memory', agent as never)).toBeDefined()
  })

  it('commits during a running turn but applies only at its idle boundary', async () => {
    const adapter = new GatedAdapter()
    useAdapter(adapter)
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 'u-running', { tools: { allow: ['ordinary_tool'] } })
    const agent = liveAgent(ctx, member)

    const turnDone = waitForIdle(ctx, agent)
    const running = waitForRunning(ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'run' }], source: { kind: 'user' } }))
    await running

    // The submission is durable while the turn runs, applies nothing yet, and
    // opens no model request of its own.
    const requestsBefore = adapter.requests.length
    await submitNames(member.memberId, 'u-running-wide', ['ordinary_tool', 'spare_tool'])
    expect((await ownerTools.read(member.memberId)).application.kind).toBe('pending')
    expect(toolNames(ctx, agent)).not.toContain('spare_tool')
    expect(adapter.requests.length).toBe(requestsBefore)

    adapter.release()
    await turnDone
    await vi.waitFor(async () => expect((await ownerTools.read(member.memberId)).application.kind).toBe('applied'))
    expect(toolNames(ctx, agent)).toContain('spare_tool')

    // A suspended Member keeps the durable intent, loses the effect, and —
    // like any teardown — outlives the proofs that attested the surface.
    await ctx.agentTeam.suspendMember({ requestId: requestId('u-running-suspend'), memberId: member.memberId })
    const stopped = await ownerTools.read(member.memberId)
    expect(stopped.saved.version).toBe(2)
    // Execution-order coupling: this assertion assumes §1C's cold restart has
    // run (it invalidates uuid-minted proofs). Standalone, the proofs survive
    // and the same read is 'pending'; isolating the fixture is a separate card.
    expect(stopped.effective).toEqual({ kind: 'no-live-session' })
    expect(stopped.application).toEqual({ kind: 'confirmation-required' })
  })

  it('keeps Team tools hidden from ordinary sessions outside the preset', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx } = shared
    const ordinary = await ctx.agents.create({ sessionId: SessionId('t6-ordinary') })
    testCleanups.push(async () => { await ordinary.dispose() })
    const names = toolNames(ctx, ordinary.agent)
    for (const teamTool of AGENT_TEAM_TOOL_NAMES) expect(names).not.toContain(teamTool)
    expect(names).not.toContain('ordinary_tool')
  })

  /** Accept an edit whose runtime apply really fails: a shadow definition inside the Agent scope blocks the optional row. */
  async function acceptBlockedOptional(member: MemberFacts, id: string) {
    const { ctx } = shared
    await loadOptionalRow(ctx, `optional-${id}`)
    const agent = liveAgent(ctx, member)
    const read = await ownerTools.read(member.memberId)
    const row = selectable(read, 'optional_probe')
    const beforeEffective = read.effective
    const beforeSurface = toolNames(ctx, agent)
    const shadow = agent.ctx.tools.register(defineContentToolFixture({
      name: 'optional_probe', description: 'agent shadow', parameters: {},
      execute: async () => [{ type: 'text', text: 'shadow' }],
    }))
    testCleanups.push(shadow)
    const accepted = await ownerTools.submit({
      requestId: requestId(id), memberId: member.memberId,
      expectedSelectionVersion: read.saved.version,
      intent: { kind: 'replace', selected: [{ kind: 'grant', token: row.token }] },
    })
    expect(accepted.kind).toBe('accepted')
    await vi.waitFor(async () => expect((await ownerTools.read(member.memberId)).application.kind).toBe('failed'))
    return { accepted, failed: await ownerTools.read(member.memberId), shadow, beforeEffective, beforeSurface, agent, read }
  }

  it('keeps the stored unified intent and the pre-edit surface after a failed apply', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 't9-warn')
    const { failed, beforeEffective, beforeSurface, agent } = await acceptBlockedOptional(member, 't9-failed')

    // The accepted intent is durable even though its effect never landed, and
    // the surface the Member keeps is the pre-edit one — never the leftover.
    expect(failed.saved.grants.map(grant => grant.name)).toEqual(['optional_probe'])
    expect(failed.application).toMatchObject({ kind: 'failed', detail: expect.any(String) })
    expect(failed.effective).toEqual(beforeEffective)
    // The one extra name is this test's own shadow definition: nothing the
    // accepted selection granted reached the surface.
    expect(toolNames(ctx, agent).filter(name => name !== 'optional_probe')).toEqual(beforeSurface)
    // Warnings describe a stored allow-list diverging from the catalog; a
    // unified Member has no such projection, so absence is the whole answer.
    expect(ctx.agentTeam.membersForClient({ workspaceId })
      .find(row => row.member.memberId === member.memberId)?.capabilityWarnings).toBeUndefined()
  })

  it('replaying an older accepted request converges only the latest version', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 't10-race')
    const { failed, shadow } = await acceptBlockedOptional(member, 't10-stale-a')
    shadow()

    // A newer accepted version clears the grant while the failed one is replayed.
    const newer = await ownerTools.submit({
      requestId: requestId('t10-stale-b'), memberId: member.memberId,
      expectedSelectionVersion: failed.saved.version, intent: { kind: 'replace', selected: [] },
    })
    expect(newer.kind).toBe('accepted')
    if (newer.kind !== 'accepted') throw new Error(`newer selection refused: ${JSON.stringify(newer)}`)
    await vi.waitFor(async () => expect((await ownerTools.read(member.memberId)).application.kind).toBe('applied'))

    // The stale retry replays its own receipt: it must not write back its
    // historical configuration over the newer accepted one.
    const replay = await ownerTools.submit({
      requestId: requestId('t10-stale-a'), memberId: member.memberId,
      expectedSelectionVersion: version(failed.saved.version - 1),
      intent: { kind: 'replace', selected: [{ kind: 'grant', token: selectable(failed, 'optional_probe').token }] },
    })
    expect(replay.kind).toBe('accepted')
    const latest = await ownerTools.read(member.memberId)
    expect(latest.saved.version).toBe(newer.selectionVersion)
    expect(latest.saved.grants).toEqual([])
    expect(latest.application.kind).toBe('applied')
    expect(ctx.agentTeam.membersForClient({ workspaceId })
      .find(row => row.member.memberId === member.memberId)?.diagnostic?.class).not.toBe('capability-apply')
  })

  it('keeps the pre-edit tool surface when an apply fails, then lets a retry finish the pending effect', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 't8-tighten')
    const { failed, shadow, beforeSurface, beforeEffective, agent } = await acceptBlockedOptional(member, 't8-tighten')

    // A failed apply never widens the surface: the pre-edit one stays in force
    // (the shadow definition is the test's own, not a granted row).
    expect(failed.effective).toEqual(beforeEffective)
    expect(toolNames(ctx, agent).filter(name => name !== 'optional_probe')).toEqual(beforeSurface)

    // An unchanged retry of the accepted intent finishes the pending effect.
    shadow()
    const retried = await ownerTools.submit({
      requestId: requestId('t8-finish'), memberId: member.memberId,
      expectedSelectionVersion: failed.saved.version,
      intent: { kind: 'replace', selected: failed.saved.grants.map(grant => ({ kind: 'retain' as const, grantRef: grant.grantRef })) },
    })
    expect(retried.kind).toBe('unchanged')
    await vi.waitFor(async () => expect((await ownerTools.read(member.memberId)).application.kind).toBe('applied'))
    expect((await ownerTools.read(member.memberId)).effective)
      .toMatchObject({ kind: 'known', grants: [{ name: 'optional_probe' }] })
    expect(toolNames(ctx, agent)).toContain('optional_probe')
  })

  it('distinguishes applied, already-applied, and deferred edits on the response and the roster', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 't11-effect')
    expect((await ownerTools.read(member.memberId)).application.kind).toBe('applied')

    await loadOptionalRow(ctx, 't11-row')
    const first = await submitNames(member.memberId, 't11-widen', ['optional_probe'])
    await vi.waitFor(async () => expect((await ownerTools.read(member.memberId)).application.kind).toBe('applied'))

    // Re-submitting the accepted intent changes nothing and moves no version.
    const current = await ownerTools.read(member.memberId)
    const same = await ownerTools.submit({
      requestId: requestId('t11-same'), memberId: member.memberId,
      expectedSelectionVersion: current.saved.version, intent: replaceNames(current, ['optional_probe']),
    })
    expect(same.kind).toBe('unchanged')
    if (same.kind !== 'unchanged') throw new Error(`repeated selection refused: ${JSON.stringify(same)}`)
    expect(same.selectionVersion).toBe(first.selectionVersion)

    // A suspended Member keeps the durable intent and defers the effect. The
    // proofs survive in this process, so the deferred read is `pending`; only a
    // restart that mints a new proof table turns it into `confirmation-required`.
    await ctx.agentTeam.suspendMember({ requestId: requestId('t11-suspend'), memberId: member.memberId })
    const stopped = await ownerTools.read(member.memberId)
    expect(stopped.effective).toEqual({ kind: 'no-live-session' })
    expect(stopped.application).toEqual({ kind: 'pending' })
    expect(stopped.saved.version).toBe(first.selectionVersion)
  })

  it('surfaces a failed apply as a failed application, never the retired capability-apply diagnostic', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 't12-diag')
    const { failed, shadow } = await acceptBlockedOptional(member, 't12-fail')

    // The failure is carried by the contract's `application`, and the retired
    // capability-apply diagnostic must not be resurrected to describe it.
    expect(failed.application).toMatchObject({ kind: 'failed', detail: expect.any(String) })
    const failedRow = ctx.agentTeam.membersForClient({ workspaceId })
      .find(row => row.member.memberId === member.memberId)
    // KNOWN VACUOUS (product gap: the unified face projects no roster diagnostic).
    // This line only proves the retired capability-apply class is not resurrected;
    // it does NOT prove a routable diagnostic exists. Gap under ar ruling.
    expect(failedRow?.diagnostic?.class).not.toBe('capability-apply')

    shadow()
    const retried = await ownerTools.submit({
      requestId: requestId('t12-finish'), memberId: member.memberId,
      expectedSelectionVersion: failed.saved.version,
      intent: { kind: 'replace', selected: failed.saved.grants.map(grant => ({ kind: 'retain' as const, grantRef: grant.grantRef })) },
    })
    expect(retried.kind).toBe('unchanged')
    await vi.waitFor(async () => expect((await ownerTools.read(member.memberId)).application.kind).toBe('applied'))
    const cleared = ctx.agentTeam.membersForClient({ workspaceId })
      .find(row => row.member.memberId === member.memberId)
    expect(cleared?.diagnostic).toBeUndefined()
    expect(ctx.agentTeam.members().find(item => item.member.memberId === member.memberId)?.capabilityState).toBe('applied')
  })

  it('pins a model edit onto the live turn route through safe migration and clears it back to the Host default', async () => {
    const adapter = new ScriptedAdapter()
    useAdapter(adapter)
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 't13-model')
    const agent = liveAgent(ctx, member)

    // Seed turns on the Host default route (mock/mock in this fixture) give
    // the migration a real durable actual route and a compactable surface:
    // several moderate inputs build history past the retained tail while
    // leaving a tool-paired range the migration can summarize, which one
    // giant message cannot (its single node consumes the whole tail).
    for (const turn of ['seed one', 'seed two', 'seed three', 'seed four']) {
      adapter.enqueue(textResponse(`acknowledged ${turn}`))
      const idle = waitForIdle(ctx, agent)
      agent.followup(createUserMessage({ content: [{ type: 'text', text: `${turn} ${'e'.repeat(24_000)}` }], source: { kind: 'user' } }))
      await idle
    }

    // Pinning a model is a live effect: the stored override is accepted, the
    // response says the effect landed, and the same Session's next turn runs
    // the pinned route — through the gate's forced safe migration, whose
    // summary rides the old route itself.
    const pinned = await ctx.agentTeam.updateMember({
      requestId: requestId('t13-pin'), memberId: member.memberId, handle: 't13-model',
      description: 'Policy member', model: { provider: 'mock', model: 'pinned' },
    })
    expect(pinned.effect).toBe('applied')
    expect(pinned.status.member.model).toEqual({ provider: 'mock', model: 'pinned' })
    expect(originSessionFor(ctx.agentTeam, pinned.status.member)).toBe(originSessionFor(ctx.agentTeam, member))
    expect(pinned.status.capabilityState).toBe('applied')

    // The migration runs inside the first post-pin turn: the summary carries
    // the approved new route (S09 获准新优先), then the admission stops because
    // the step's assembly captured the pre-migration route. The claimed input
    // returns to the pending Inbox, and the next turn — whose assembly runs on
    // the migrated surface — sends the pinned normal.
    adapter.enqueue(textResponse('Durable checkpoint: continue the requested work.'))
    const postPinIdle = waitForIdle(ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'run' }], source: { kind: 'user' } }))
    await postPinIdle
    // The next turn re-assembles on the migrated surface: the durable
    // compaction is recognized (S15/18-C3), no re-compaction, and the pinned
    // route's normal goes out.
    adapter.enqueue(textResponse('done'))
    const reAdmitIdle = waitForIdle(ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'run again' }], source: { kind: 'user' } }))
    await reAdmitIdle
    const purposes = adapter.requests.map(request => `${request.purpose ?? 'normal'}:${request.model}`)
    // The pin delivers its own model-change notice, which drives one more turn
    // on the pinned route before the two scripted ones: three pinned normals in
    // total, all on the route the migration committed.
    expect(purposes, purposes.join('|')).toEqual([
      'normal:mock', 'normal:mock', 'normal:mock', 'normal:mock',
      'compaction:pinned', 'normal:pinned', 'normal:pinned', 'normal:pinned',
    ])
    const firstRequest = adapter.requests.filter(request => request.purpose !== 'compaction').at(-1)
    expect(firstRequest?.provider).toBe('mock')
    expect(firstRequest?.model).toBe('pinned')
    expect(firstRequest?.sessionId).toBe(member.sessionId)

    // Dropping the pin clears the stored override and returns the next turn
    // to the Host default, still in the same Session.
    const cleared = await ctx.agentTeam.updateMember({
      requestId: requestId('t13-unpin'), memberId: member.memberId, handle: 't13-model',
      description: 'Policy member', model: null,
    })
    expect(cleared.effect).toBe('applied')
    expect(cleared.status.member.model).toBeUndefined()

    // Dropping the pin is a route change away from the pinned actual: the
    // migration summarizes on the Host default route. The pin-turn migration
    // already consumed the compactable history, so the only span left in
    // front of the retained tail is the pin's own checkpoint — a summary of
    // it cannot shrink that span, and the route change safely stops the
    // Session instead of switching models on a non-shrinking summary.
    adapter.enqueue(textResponse('Durable checkpoint: continue the requested work.'))
    const unpinIdle = waitForIdle(ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: `e${'e'.repeat(240_000)}` }], source: { kind: 'user' } }))
    await unpinIdle
    const allPurposes = adapter.requests.map(request => `${request.purpose ?? 'normal'}:${request.model}`)
    // The unpin's migration summary ran on the Host default (the approved new
    // route after the pin is cleared) and no normal followed it: the last real
    // request is still the pinned route's, and the durable header proves it.
    const lastCompaction = allPurposes.filter(entry => entry.startsWith('compaction:')).at(-1)
    expect(lastCompaction).toBe('compaction:mock')
    expect(adapter.requests.filter(request => request.purpose !== 'compaction').at(-1)?.model).toBe('pinned')
    expect(adapter.requests.filter(request => request.purpose !== 'compaction').at(-1)?.sessionId).toBe(member.sessionId)
    // The projection states the pause instead of masking it as an idle unpin:
    // a null target hides neither a preparing migration nor a failed one.
    const projection = ctx.agentTeam.memberModelTarget({ memberId: member.memberId, workspaceId })
    expect(projection.application.kind).toBe('paused')
    expect(projection.application).toMatchObject({ detail: expect.stringContaining('not smaller than the shadowed content') })
    // The durable header of the last real ordinary request is the pinned
    // route — nothing went out after the unpin, and the projection reads the
    // header rather than the assembled snapshot.
    expect(projection.lastActual).toEqual({ provider: 'mock', model: 'pinned' })
  })

  it('defers a skills edit to the turn boundary without interrupting the running turn', async () => {
    const adapter = new GatedAdapter()
    useAdapter(adapter)
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 't14-skills')
    const agent = liveAgent(ctx, member)
    const skillsDir = join(member.privateMemoryPath, 'skills')
    await mkdir(skillsDir, { recursive: true })
    await writeFile(join(skillsDir, 'alpha.md'), '---\nname: alpha\ndescription: Alpha skill\n---\n\nAlpha body.\n')
    await writeFile(join(skillsDir, 'beta.md'), '---\nname: beta\ndescription: Beta skill\n---\n\nBeta body.\n')
    await vi.waitFor(async () => {
      const names = await catalogNames(ctx, agent)
      expect(names).toContain('alpha')
      expect(names).toContain('beta')
    })

    // Selecting while idle applies immediately: the live catalog narrows.
    const selected = await ctx.agentTeam.updateMember({
      requestId: requestId('t14-select'), memberId: member.memberId, handle: 't14-skills',
      description: 'Policy member', capabilities: { skills: { allow: ['alpha'] } },
    })
    expect(selected.effect).toBe('applied')
    expect(await catalogNames(ctx, agent)).toEqual(['alpha'])

    // Widen while a turn is running: the edit parks at the boundary, the
    // running turn keeps its pre-edit catalog, and nothing interrupts it.
    const turnDone = waitForIdle(ctx, agent)
    const running = waitForRunning(ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'run' }], source: { kind: 'user' } }))
    await running
    const edit = ctx.agentTeam.updateMember({
      requestId: requestId('t14-widen'), memberId: member.memberId, handle: 't14-skills',
      description: 'Policy member', capabilities: { skills: { allow: ['alpha', 'beta'] } },
    })
    const raced = await Promise.race([edit.then(() => 'settled'), new Promise<string>(resolve => { setTimeout(() => resolve('pending'), 50) })])
    expect(raced).toBe('pending')
    expect(await catalogNames(ctx, agent)).toEqual(['alpha'])

    adapter.release()
    const settled = await edit
    expect(settled.effect).toBe('applied')
    expect(settled.status.capabilityState).toBe('applied')
    expect(originSessionFor(ctx.agentTeam, settled.status.member)).toBe(originSessionFor(ctx.agentTeam, member))
    await turnDone
    expect(await catalogNames(ctx, agent)).toEqual(['alpha', 'beta'])
    ctx.agentTeam.validateLedger()
  })
})
