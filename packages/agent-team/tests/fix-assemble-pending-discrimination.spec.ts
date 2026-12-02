import { originSessionFor } from './helpers/member-session.ts'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamMemberId, AgentTeamRequestId } from '../src/types.ts'
import { declarationDigestOf } from '../src/tool-adoption-resolver.ts'
import { mountTeamMemberHost, provideQuietTokenMeter } from './helpers/team-host-fixture.ts'
import { installOwnerToolGateway, selectable, type OwnerToolGateway } from './helpers/owner-tool-gateway.ts'
import { textResponse } from './helpers/member-boot.ts'

const sharedCleanups: Array<() => Promise<void>> = []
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

/** Answers plainly; a case that starts no turn never reaches the stream. */
class EmptyAdapter extends LlmAdapter {
  override resolveModel(provider: string, model: string) { return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 320_000 } }) }
  async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> { yield* [] }
}

/**
 * Holds the first turn open until the test releases it. Optional-tool
 * installation only lands at an idle boundary, so a running turn is what keeps
 * an accepted selection unlanded for the assertions that follow.
 */
class GatedAdapter extends EmptyAdapter {
  private readonly gate = Promise.withResolvers<void>()
  private first = true

  override async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (!this.first) {
      yield* textResponse('Fed answer for a turn this case did not script.')
      return
    }
    this.first = false
    await this.gate.promise
    yield* textResponse('Gated turn done.')
  }

  release(): void {
    this.gate.resolve()
  }
}

function buildSharedHarness() {
  return mountTeamMemberHost({
    cleanups: sharedCleanups,
    // The Team row injects `tokenMeter`; a quiet one keeps pressure out of these
    // cases without mounting the real pricing engine they never exercise.
    prepare: ctx => { provideQuietTokenMeter(ctx) },
    presetPlugins: [
      { id: 'member-context', name: '@contexera/dsh-agent-team/member-context' },
      { id: 'team-tools', name: pathToFileURL(join(import.meta.dirname, 'helpers', 'team-tools-fixture.mjs')).href },
    ],
  })
}

// One append-only ledger per file: every handle and requestId stays unique per
// case, since a reused `add-<handle>` would idempotently return another case's Member.
let shared: Awaited<ReturnType<typeof buildSharedHarness>>
let ownerTools: OwnerToolGateway

beforeAll(async () => {
  shared = await buildSharedHarness()
  ownerTools = await installOwnerToolGateway(shared.ctx)
})

function useAdapter(adapter: LlmAdapter): void {
  const dispose = shared.ctx.llm.registerAdapter(['mock'], adapter)
  testCleanups.push(() => { dispose() })
}

interface MemberFacts {
  readonly memberId: AgentTeamMemberId
  readonly sessionId: SessionId
}

async function addMember(ctx: Context, workspaceId: WorkspaceId, handle: string): Promise<MemberFacts> {
  const added = await ctx.agentTeam.addMember({
    requestId: requestId(`add-${handle}`), workspaceId, handle, description: 'Pending discrimination member',
    presetId: 'team-member', projectRefs: [],
  })
  expect(added.status.availability).toBe('active')
  return { memberId: added.status.member.memberId, sessionId: originSessionFor(ctx.agentTeam, added.status.member) }
}

async function loadOptionalRow(ctx: Context, id: string): Promise<void> {
  await ctx.loader.create({ id, name: pathToFileURL(join(import.meta.dirname, 'helpers', 'optional-row-fixture.mjs')).href } as never)
  await ctx.loader.await()
  testCleanups.push(() => { ctx.loader.remove(id) })
}

function liveAgent(ctx: Context, facts: MemberFacts): Agent {
  const agent = ctx.agents.get(facts.sessionId)
  expect(agent).toBeDefined()
  return agent!
}

function waitForStatus(ctx: Context, agent: Agent, status: 'idle' | 'running'): Promise<void> {
  return new Promise(resolve => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status: current }) => {
      if (subject !== agent || current !== status) return
      dispose()
      resolve()
    })
  })
}

/** Accept one replacement of the selection with the `optional_probe` row's token. */
async function grantProbe(memberId: AgentTeamMemberId, id: string): Promise<void> {
  const read = await ownerTools.read(memberId)
  const probe = selectable(read, 'optional_probe')
  const accepted = await ownerTools.submit({ requestId: requestId(id), memberId,
    expectedSelectionVersion: read.saved.version,
    intent: { kind: 'replace', selected: [{ kind: 'grant', token: probe.token }] } })
  expect(accepted.kind).toBe('accepted')
}

describe('assemble pending vs replacement discrimination', () => {
  it('case B: does not report replaced while the saved grant has not reached the mount', async () => {
    const adapter = new GatedAdapter()
    useAdapter(adapter)
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 'pending-b')
    const agent = liveAgent(ctx, member)
    await loadOptionalRow(ctx, 'pending-b-row')

    // Installation only lands at an idle boundary, so a running turn keeps the
    // accepted selection unlanded for the whole assertion below.
    const running = waitForStatus(ctx, agent, 'running')
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'run' }], source: { kind: 'user' } }))
    await running
    await grantProbe(member.memberId, 'pending-b-save')
    const pending = await ownerTools.read(member.memberId)
    expect(pending.application.kind).toBe('pending')

    // The scope still answers with the pre-update declaration: an object is
    // there, but it is not the declaration the accepted selection asked for.
    const grant = pending.saved.grants.find(candidate => candidate.name === 'optional_probe')
    expect(grant?.declarationDigest).toBeDefined()
    const stale = { name: 'optional_probe', description: 'pre-update declaration', parameters: {}, output: { schema: {} } } as never
    expect(declarationDigestOf(stale)).not.toBe(grant!.declarationDigest)

    const realGet = ctx.tools.get.bind(ctx.tools)
    const lookup = vi.spyOn(ctx.tools, 'get').mockImplementation(((name: string, scope?: never) =>
      name === 'optional_probe' && scope === agent ? stale : realGet(name, scope)) as typeof ctx.tools.get)
    try {
      // An unlanded intent is pending, not a replacement: the Member keeps its turn.
      await expect(ctx.systemPrompt.assemble({ scope: agent })).resolves.toBeDefined()
    } finally {
      lookup.mockRestore()
      adapter.release()
      await waitForStatus(ctx, agent, 'idle')
    }
  })

  it('case C: still reports replaced once the mount installed the saved grant', async () => {
    useAdapter(new EmptyAdapter())
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 'pending-c')
    const agent = liveAgent(ctx, member)
    await loadOptionalRow(ctx, 'pending-c-row')
    await grantProbe(member.memberId, 'pending-c-save')
    await vi.waitFor(async () => expect((await ownerTools.read(member.memberId)).application.kind).toBe('applied'))

    const original = ctx.tools.get('optional_probe', agent as never)!
    const replacement = { ...original, description: 'genuinely swapped' }
    const realGet = ctx.tools.get.bind(ctx.tools)
    const lookup = vi.spyOn(ctx.tools, 'get').mockImplementation(((name: string, scope?: never) =>
      name === 'optional_probe' && scope === agent ? replacement : realGet(name, scope)) as typeof ctx.tools.get)
    try {
      // The installed intent no longer matches the object behind the name: report it.
      await expect(ctx.systemPrompt.assemble({ scope: agent })).rejects.toThrow(/replaced.*optional_probe/i)
    } finally { lookup.mockRestore() }
  })

  it('regression: neither an unlanded intent nor a missing object is a replacement', async () => {
    const adapter = new GatedAdapter()
    useAdapter(adapter)
    const { ctx, workspaceId } = shared
    const member = await addMember(ctx, workspaceId, 'pending-clean')
    const agent = liveAgent(ctx, member)
    await loadOptionalRow(ctx, 'pending-clean-row')

    const running = waitForStatus(ctx, agent, 'running')
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'run' }], source: { kind: 'user' } }))
    await running
    await grantProbe(member.memberId, 'pending-clean-save')
    expect((await ownerTools.read(member.memberId)).application.kind).toBe('pending')

    // First stage: nothing is mounted yet, so this window pins the unlanded-intent
    // gate, not the `live === undefined` branch below — removing that branch leaves
    // this assertion green, which is exactly why the second stage exists.
    expect(ctx.tools.get('optional_probe', agent as never)).toBeUndefined()
    await expect(ctx.systemPrompt.assemble({ scope: agent })).resolves.toBeDefined()

    adapter.release()
    await waitForStatus(ctx, agent, 'idle')
    await vi.waitFor(async () => expect((await ownerTools.read(member.memberId)).application.kind).toBe('applied'))

    // Second stage pins the `live === undefined` branch: the intent HAS landed, and
    // the object disappears from the scope afterwards. That is a removal, not a
    // replacement — and it is NOT the "digest matches" branch: no object answers at
    // all. Deleting the `live === undefined` continuation turns this red.
    const realGet = ctx.tools.get.bind(ctx.tools)
    const lookup = vi.spyOn(ctx.tools, 'get').mockImplementation(((name: string, scope?: never) =>
      name === 'optional_probe' && scope === agent ? undefined : realGet(name, scope)) as typeof ctx.tools.get)
    try {
      await expect(ctx.systemPrompt.assemble({ scope: agent })).resolves.toBeDefined()
    } finally { lookup.mockRestore() }
  })
})
