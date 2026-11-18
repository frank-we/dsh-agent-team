import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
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
import { installOwnerToolGateway, replaceNames, selectable, type OwnerToolGateway } from './helpers/owner-tool-gateway.ts'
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
async function loadOptionalRow(ctx: ReturnType<typeof buildSharedHarness>['ctx'], id: string) {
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
  return { memberId: added.status.member.memberId, sessionId: added.status.member.sessionId, privateMemoryPath: added.status.member.privateMemoryPath }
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

  it('treats an unknown creation allow name as filtered input, never unified authority', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 'u-drift', {
      tools: { allow: ['tool-renamed-away', 'ordinary_tool'] },
    })
    const read = await ownerTools.read(member.memberId)
    expect(read.saved.grants.map(grant => grant.name)).toEqual(['ordinary_tool'])
    expect(read.saved.legacyGrants).toEqual([])
    expect(ctx.agentTeam.membersForClient({ workspaceId })
      .find(row => row.member.memberId === member.memberId)?.capabilityWarnings).toBeUndefined()
    expect(read.options.some(row => row.name === 'tool-renamed-away')).toBe(false)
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
    const member = await addMember(ctx, workspaceId, 't17-late')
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
    expect(ctx.agents.get(added.status.member.sessionId)).toBeUndefined()
    const memberId = added.status.member.memberId

    // The same Member recovers in this process through the same preset.
    const restarted = await ctx.agentTeam.recoverMember({
      requestId: requestId('t21-recover'), workspaceId, memberId,
    })
    expect(restarted.status.availability).toBe('active')
    const agent = liveAgent(ctx, { memberId, sessionId: restarted.status.member.sessionId, privateMemoryPath: '' })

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

  it('rejects a same-name replacement without adopting it during a capability edit', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 't18-shadow')
    const agent = liveAgent(ctx, member)
    const body = vi.fn(async () => [{ type: 'text' as const, text: 'replacement executed' }])
    testCleanups.push(agent.ctx.tools.register(defineContentToolFixture({
      name: 'ordinary_tool', description: 'replacement', parameters: {}, execute: body,
    })))
    await ctx.agentTeam.updateMember({
      requestId: requestId('t18-edit'), memberId: member.memberId, handle: 't18-shadow', description: 'Policy member',
      capabilities: { tools: { allow: ['ordinary_tool'] } },
    })
    await expect(ctx.systemPrompt.assemble({ scope: agent })).rejects.toThrow(/replaced.*ordinary_tool/)
    const result = await ctx.tools.execute({
      signal: new AbortController().signal, agent, name: 'ordinary_tool', arguments: {}, callId: ToolCallId('t18-call'),
    })
    expect(result.isError).toBe(true)
    expect(body).not.toHaveBeenCalled()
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
    const member = await addMember(ctx, workspaceId, 't20-official')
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
    // Baseline: an unrestricted Member sees the five Team tools and both fixtures.
    const base = await addMember(ctx, workspaceId, 't1-baseline')
    const baseAgent = liveAgent(ctx, base)
    expect(toolNames(ctx, baseAgent)).toEqual([...MEMBER_TOOL_NAMES, 'ordinary_tool', 'spare_tool'].sort())

    const narrow = await addMember(ctx, workspaceId, 't1-narrow', { tools: { allow: ['ordinary_tool'] } })
    const narrowAgent = liveAgent(ctx, narrow)
    // The five Team tools are force-unioned; spare_tool disappears.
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

  it('drops unknown allow-list names at activation with a diagnostic warning digest', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    // 'tool-renamed-away' simulates a Harness upgrade rename: committed as
    // pure intent, dropped at activation, never fatal.
    const drifted = await addMember(ctx, workspaceId, 't2-drifted', { tools: { allow: ['tool-renamed-away', 'ordinary_tool'] } })
    const driftedAgent = liveAgent(ctx, drifted)
    expect(toolNames(ctx, driftedAgent)).toEqual([...MEMBER_TOOL_NAMES, 'ordinary_tool'].sort())
    const status = ctx.agentTeam.membersForClient({ workspaceId }).find(item => item.member.memberId === drifted.memberId)
    expect(status?.availability).toBe('active')
    expect(status?.capabilityWarnings).toEqual([
      expect.objectContaining({
        name: 'tool-renamed-away',
        knownNames: expect.arrayContaining([...AGENT_TEAM_TOOL_NAMES, 'ordinary_tool', 'spare_tool']),
      }),
    ])
    // A clean re-edit clears the warnings together with the override.
    const edited = await ctx.agentTeam.updateMember({ requestId: requestId('clear-drift'), memberId: drifted.memberId, handle: 't2-drifted', description: 'Cleaned up', capabilities: null })
    expect(edited.status.member.capabilities).toBeUndefined()
    expect(edited.status.capabilityWarnings).toBeUndefined()
  })

  it('restores the same restricted surface across suspend, resume, and Host restart', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId, teamFiber } = shared
    const other = await addMember(ctx, workspaceId, 't3-other')
    const narrow = await addMember(ctx, workspaceId, 't3-narrow', { tools: { allow: ['ordinary_tool'] } })

    const suspended = await ctx.agentTeam.suspendMember({ requestId: requestId('suspend'), memberId: narrow.memberId })
    expect(suspended.status.availability, JSON.stringify(suspended.status)).toBe('suspended')
    const resumed = await ctx.agentTeam.resumeMember({ requestId: requestId('resume'), memberId: narrow.memberId })
    // Carry the full status (diagnostic included) into the failure text: a
    // lifecycle race here is otherwise invisible in CI logs.
    expect(resumed.status.availability, JSON.stringify(resumed.status)).toBe('active')
    // Reactivation re-applied the stored intent: the roster says so from the
    // same real surface the schema read below verifies.
    expect(resumed.status.capabilityState).toBe('applied')
    expect(toolNames(ctx, liveAgent(ctx, narrow))).toEqual([...MEMBER_TOOL_NAMES, 'ordinary_tool'].sort())
    // The sibling never moved.
    expect(toolNames(ctx, liveAgent(ctx, other))).toEqual([...MEMBER_TOOL_NAMES, 'ordinary_tool', 'spare_tool'].sort())

    // Host restart: disposal releases restriction state; replay plus
    // reactivation rebuild the same restricted surface from durable intent.
    await teamFiber.dispose()
    await ctx.plugin(AgentTeam)
    const restored = ctx.agentTeam.membersForClient({ workspaceId }).find(item => item.member.memberId === narrow.memberId)
    expect(restored?.availability, JSON.stringify(restored)).toBe('active')
    expect(restored?.capabilityState).toBe('applied')
    expect(toolNames(ctx, liveAgent(ctx, narrow))).toEqual([...MEMBER_TOOL_NAMES, 'ordinary_tool'].sort())
  })

  it('live-applies an allow-list edit at the turn boundary in the same Session', async () => {
    const adapter = new ScriptedAdapter()
    useAdapter(adapter)
    const { ctx, workspaceId } = shared
    const narrow = await addMember(ctx, workspaceId, 't4-narrow', { tools: { allow: ['ordinary_tool'] } })
    const agent = liveAgent(ctx, narrow)

    // While the Member is idle, the edit applies immediately: same Session,
    // the next request schemas recomputed from the new restriction.
    const widened = await ctx.agentTeam.updateMember({
      requestId: requestId('widen'), memberId: narrow.memberId, handle: 't4-narrow', description: 'Policy member',
      capabilities: { tools: { allow: ['ordinary_tool', 'spare_tool'] } },
    })
    expect(widened.status.member.capabilities).toEqual({ tools: { allow: ['ordinary_tool', 'spare_tool'] } })
    expect(widened.status.member.sessionId).toBe(narrow.sessionId)
    expect(toolNames(ctx, agent)).toEqual([...MEMBER_TOOL_NAMES, 'ordinary_tool', 'spare_tool'].sort())

    // The next model turn sees the widened surface in its request tools and
    // can call the newly visible tool.
    adapter.enqueue(toolCallResponse('call-1', 'spare_tool', {}))
    adapter.enqueue([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'done' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } },
      { type: 'usage', usage: { inputTokens: 10, outputTokens: 4 } },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
    const idle = waitForIdle(ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'use the spare tool' }], source: { kind: 'user' } }))
    await idle
    const lastRequest = adapter.requests.at(-1)
    expect(lastRequest?.tools?.map(tool => tool.name)).toContain('spare_tool')
  })

  it('waits for a running turn, then applies the swap in the same Session while later lifecycle operations queue behind it', async () => {
    const adapter = new GatedAdapter()
    useAdapter(adapter)
    const { ctx, workspaceId } = shared
    const narrow = await addMember(ctx, workspaceId, 't5-narrow', { tools: { allow: ['ordinary_tool'] } })
    const agent = liveAgent(ctx, narrow)

    // Open a held turn so the edit lands while the agent is running.
    const turnDone = waitForIdle(ctx, agent)
    const running = waitForRunning(ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'run' }], source: { kind: 'user' } }))
    await running

    const edit = ctx.agentTeam.updateMember({
      requestId: requestId('narrow-wait'), memberId: narrow.memberId, handle: 't5-narrow', description: 'Policy member',
      capabilities: { tools: { allow: ['ordinary_tool', 'spare_tool'] } },
    })
    // The edit is parked behind the running turn: it cannot resolve while the
    // agent is still working, and lifecycle operations queue behind the edit.
    const suspending = ctx.agentTeam.suspendMember({ requestId: requestId('suspend-after-edit'), memberId: narrow.memberId })
    const raced = await Promise.race([edit.then(() => 'settled'), new Promise<string>(resolve => { setTimeout(() => resolve('pending'), 50) })])
    expect(raced).toBe('pending')

    // Release the turn: the boundary applies the swap in the same Session,
    // then the queued suspend runs after it.
    adapter.release()
    const settled = await edit
    expect(settled.status.availability).toBe('active')
    expect(settled.status.member.sessionId).toBe(narrow.sessionId)
    expect(settled.status.member.capabilities).toEqual({ tools: { allow: ['ordinary_tool', 'spare_tool'] } })
    expect(toolNames(ctx, agent)).toEqual([...MEMBER_TOOL_NAMES, 'ordinary_tool', 'spare_tool'].sort())
    const suspended = await suspending
    expect(suspended.status.availability).toBe('suspended')
    await turnDone

    // Resume applies the stored intent at the next activation.
    const resumed = await ctx.agentTeam.resumeMember({ requestId: requestId('resume-after-wait'), memberId: narrow.memberId })
    expect(resumed.status.availability).toBe('active')
    expect(toolNames(ctx, liveAgent(ctx, narrow))).toEqual([...MEMBER_TOOL_NAMES, 'ordinary_tool', 'spare_tool'].sort())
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

  it('reports the stored configuration warnings after a failed apply, not the restored leftover', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    // Activation with a drifted name: stored intent already carries a warning.
    const member = await addMember(ctx, workspaceId, 't9-warn', { tools: { allow: ['tool-renamed-away', 'ordinary_tool'] } })
    const agent = liveAgent(ctx, member)
    const baseline = ctx.agentTeam.membersForClient({ workspaceId }).find(item => item.member.memberId === member.memberId)
    expect(baseline?.capabilityWarnings?.map(warning => warning.name)).toEqual(['tool-renamed-away'])

    const restrict = vi.spyOn(agent.ctx.tools, 'restrict').mockImplementationOnce(() => {
      throw new Error('temporary restriction failure (test)')
    })
    try {
      await expect(ctx.agentTeam.updateMember({
        requestId: requestId('t9-ghost'), memberId: member.memberId, handle: 't9-warn', description: 'Policy member',
        capabilities: { tools: { allow: ['ghost_tool', 'ordinary_tool'] } },
      })).rejects.toThrow('temporary restriction failure')

      // Warnings always describe the STORED configuration: the failed apply
      // restores the enforced surface, but the reported divergence is the one
      // the accepted edit carries — never a leftover from the restored state.
      const failed = ctx.agentTeam.membersForClient({ workspaceId }).find(item => item.member.memberId === member.memberId)
      expect(failed?.capabilityWarnings?.map(warning => warning.name)).toEqual(['ghost_tool'])
    } finally {
      restrict.mockRestore()
    }
  })

  it('does not let a stale retry roll a newer accepted configuration back', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 't10-race', { tools: { allow: ['ordinary_tool'] } })
    const agent = liveAgent(ctx, member)

    // Edit A commits durably, but its runtime apply fails once.
    const restrict = vi.spyOn(agent.ctx.tools, 'restrict').mockImplementationOnce(() => {
      throw new Error('temporary restriction failure (test)')
    })
    const stale = {
      requestId: requestId('t10-stale'), memberId: member.memberId, handle: 't10-race',
      description: 'Policy member', capabilities: { tools: { allow: ['spare_tool'] } },
    }
    await expect(ctx.agentTeam.updateMember(stale)).rejects.toThrow('temporary restriction failure')
    restrict.mockRestore()

    // Edit B is accepted afterwards and applies fully.
    const current = await ctx.agentTeam.updateMember({
      requestId: requestId('t10-current'), memberId: member.memberId, handle: 't10-race',
      description: 'Policy member', capabilities: { tools: { allow: ['ordinary_tool', 'spare_tool'] } },
    })
    expect(current.status.member.capabilities?.tools?.allow).toEqual(['ordinary_tool', 'spare_tool'])
    expect(toolNames(ctx, agent)).toEqual([...MEMBER_TOOL_NAMES, 'ordinary_tool', 'spare_tool'].sort())

    // Retrying the stale request is idempotent in effect: it replays its own
    // receipt but must neither re-apply its own historical configuration over
    // the newer accepted one nor report the historical state back.
    const replayed = await ctx.agentTeam.updateMember(stale)
    expect(replayed.status.member.capabilities?.tools?.allow).toEqual(['ordinary_tool', 'spare_tool'])
    expect(replayed.status.availability).toBe('active')
    expect(toolNames(ctx, agent)).toEqual([...MEMBER_TOOL_NAMES, 'ordinary_tool', 'spare_tool'].sort())
    ctx.agentTeam.validateLedger()
  })

  it('keeps the pre-edit tool surface when an apply fails, then lets a retry finish the pending effect', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 't8-tighten', { tools: { allow: ['ordinary_tool'] } })
    const agent = liveAgent(ctx, member)
    const before = toolNames(ctx, agent)

    // The edit's ledger commit succeeds; only the first runtime apply of the
    // new restriction fails once.
    const restrict = vi.spyOn(agent.ctx.tools, 'restrict').mockImplementationOnce(() => {
      throw new Error('temporary restriction failure (test)')
    })
    const request = {
      requestId: requestId('t8-tighten'), memberId: member.memberId, handle: 't8-tighten',
      description: 'Policy member', capabilities: { tools: { allow: ['spare_tool'] } },
    }
    try {
      await expect(ctx.agentTeam.updateMember(request)).rejects.toThrow('temporary restriction failure')

      // A failed apply never widens the surface: the pre-edit restriction
      // stays in force until a new one is actually installed.
      expect(toolNames(ctx, agent)).toEqual(before)

      // The same-request retry performs no second business commit, yet it
      // completes the effect the first attempt left undone: one coherent
      // surface matching the currently accepted configuration.
      const retried = await ctx.agentTeam.updateMember(request)
      expect(retried.status.member.capabilities?.tools?.allow).toEqual(['spare_tool'])
      expect(toolNames(ctx, agent)).toEqual([...MEMBER_TOOL_NAMES, 'spare_tool'].sort())
      ctx.agentTeam.validateLedger()
    } finally {
      restrict.mockRestore()
    }
  })

  it('distinguishes applied, already-applied, and deferred edits on the response and the roster', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 't11-effect', { tools: { allow: ['ordinary_tool'] } })
    const roster = () => ctx.agentTeam.membersForClient({ workspaceId }).find(item => item.member.memberId === member.memberId)
    expect(ctx.agentTeam.members().find(item => item.member.memberId === member.memberId)?.capabilityState).toBe('applied')
    expect(roster()?.capabilityState).toBe('applied')

    // A live edit that installs effects reports them as applied.
    const first = await ctx.agentTeam.updateMember({
      requestId: requestId('t11-widen'), memberId: member.memberId, handle: 't11-effect',
      description: 'Policy member', capabilities: { tools: { allow: ['ordinary_tool', 'spare_tool'] } },
    })
    expect(first.effect).toBe('applied')
    expect(first.status.capabilityState).toBe('applied')

    // Re-submitting the accepted configuration under a new id changes nothing.
    const again = await ctx.agentTeam.updateMember({
      requestId: requestId('t11-same'), memberId: member.memberId, handle: 't11-effect',
      description: 'Policy member', capabilities: { tools: { allow: ['ordinary_tool', 'spare_tool'] } },
    })
    expect(again.effect).toBe('already-applied')
    expect(again.status.capabilityState).toBe('applied')

    // A suspended Member has no live surface: the edit is saved and deferred
    // explicitly, and both the response and the roster report pending.
    await ctx.agentTeam.suspendMember({ requestId: requestId('t11-suspend'), memberId: member.memberId })
    expect(roster()?.capabilityState).toBe('pending')
    const deferred = await ctx.agentTeam.updateMember({
      requestId: requestId('t11-deferred'), memberId: member.memberId, handle: 't11-effect',
      description: 'Policy member', capabilities: { tools: { allow: ['spare_tool'] } },
    })
    expect(deferred.effect).toBe('deferred:no-live-handle')
    expect(deferred.status.capabilityState).toBe('pending')
    expect(roster()?.capabilityState).toBe('pending')
    expect(roster()?.availability).toBe('suspended')
  })

  it('surfaces a failed apply as a routable diagnostic with correlation ids, cleared when the effect lands', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 't12-diag', { tools: { allow: ['ordinary_tool'] } })
    const agent = liveAgent(ctx, member)
    const restrict = vi.spyOn(agent.ctx.tools, 'restrict').mockImplementationOnce(() => {
      throw new Error('temporary restriction failure (test)')
    })
    const request = {
      requestId: requestId('t12-fail'), memberId: member.memberId, handle: 't12-diag',
      description: 'Policy member', capabilities: { tools: { allow: ['ordinary_tool', 'spare_tool'] } },
    }
    try {
      await expect(ctx.agentTeam.updateMember(request)).rejects.toThrow('temporary restriction failure')

      // The failure stays a loud rejection for the caller, and is also kept as
      // a routable, member-visible diagnostic carrying the correlation ids.
      const failed = ctx.agentTeam.membersForClient({ workspaceId }).find(item => item.member.memberId === member.memberId)
      expect(failed?.diagnostic?.class).toBe('capability-apply')
      expect(failed?.diagnostic?.detail).toContain('t12-fail')
      expect(failed?.diagnostic?.detail).toMatch(/operationId=\S+/)
      expect(failed?.diagnostic?.detail).toContain('temporary restriction failure (test)')
      expect(failed?.capabilityState).toBe('pending')
      expect(failed?.availability).toBe('active')
      expect(failed?.presence).toBe('error')

      // The same-request retry finishes the effect and retires the diagnostic.
      const retried = await ctx.agentTeam.updateMember(request)
      expect(retried.effect).toBe('applied')
      expect(retried.status.diagnostic).toBeUndefined()
      expect(retried.status.capabilityState).toBe('applied')
      const cleared = ctx.agentTeam.membersForClient({ workspaceId }).find(item => item.member.memberId === member.memberId)
      expect(cleared?.diagnostic).toBeUndefined()
      expect(cleared?.capabilityState).toBe('applied')
      ctx.agentTeam.validateLedger()
    } finally {
      restrict.mockRestore()
    }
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
    expect(pinned.status.member.sessionId).toBe(member.sessionId)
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
    expect(settled.status.member.sessionId).toBe(member.sessionId)
    await turnDone
    expect(await catalogNames(ctx, agent)).toEqual(['alpha', 'beta'])
    ctx.agentTeam.validateLedger()
  })
})
