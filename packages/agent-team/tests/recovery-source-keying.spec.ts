/**
 * #63 target: the Host only lets a CURRENT legal execution's events reach the
 * recovery episode, and the episode remembers which address it belongs to.
 *
 * Red at the fixed base, green when the source is qualified before any Member
 * effect and carried as an explicit key. Two cells are marked GUARD: they
 * record behaviour this card must preserve (the legal origin journey, and the
 * accepted wake-time owner rule) and are expected to be green on both sides.
 *
 * The error event below is a SYNTHETIC input emitted through the Host's public
 * `ctx.emit`; the recovery instruction and the model request it causes are the
 * real implementation. Nothing here claims a natural model failure happened.
 */

import { afterEach, expect, it, vi } from 'vitest'

import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import type { WorkspaceExecutionKey, WorkspaceExecutionOwners } from '../src/workspace-execution-owners.ts'
import { RECOVERY_DELAY_MS } from '../src/recovery.ts'
import type { AgentTeamMemberId } from '../src/types.ts'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'

const boots: MemberBootResult[] = []
const HOST = { kind: 'host', handle: 'agent-team' } as const
const RESUME = 'temporary service error'

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
  vi.restoreAllMocks()
})

type LiveAgent = { session: { id: string; ownEvents: () => readonly { type: string; data: unknown }[] } }

/** The text of every `user/message` one exact Agent's own Session really holds. */
function userTexts(agent: LiveAgent): string[] {
  return agent.session.ownEvents().flatMap(event => event.type !== 'user/message'
    ? []
    : (event.data as { content: readonly { type: string; text?: string }[] }).content
      .flatMap(block => block.type === 'text' && typeof block.text === 'string' ? [block.text] : []))
}

/** The Host's own report lines for one Logger level, as flat strings. */
function logLines(spy: { mock: { calls: readonly unknown[][] } }): string[] {
  return spy.mock.calls.map(args => String(args[0]))
}

/** One real Member on its real origin, plus every read this card needs, flattened. */
async function sourceWorld(tag: string) {
  const adapter = new ScriptedAdapter()
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId,
    name: `source keying ${tag}`, description: 'source keying',
  })
  const added = await team.addMember({
    requestId: requestId(`${tag}-add`), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId: AgentTeamMemberId = added.status.member.memberId
  const fixture = originExecutionFixture(team, memberId)
  const origin = fixture.read()!
  await origin.agent.whenIdle()
  const owners: WorkspaceExecutionOwners = team['executionOwners']
  const ledger = team['ledger']!
  const originKey: WorkspaceExecutionKey = { memberId, workspaceId: fixture.key.workspaceId }

  /** The Human-facing diagnostic for this Member, as two printable strings. */
  const diagnostic = (): string => {
    const row = team.members().find(entry => entry.member.memberId === memberId)
    return `${String(row?.presence)}|${String(row?.diagnostic?.detail ?? '')}`
  }
  /**
   * The stored runtime failure value itself, which the rollover diagnostic can mask.
   * #68 moved this slot into the keyed Module; the pre-migration Member-level map
   * stays reachable only as this Adapter's fallback, so the read point is the new
   * address without rewriting what each cell asserts.
   */
  const storedRuntimeFailure = (): string => {
    const host = team as unknown as {
      diagnostics?: { read(key: WorkspaceExecutionKey): { runtime?: string } | undefined }
      memberFailures?: Map<AgentTeamMemberId, { runtime?: string }>
    }
    const slots = host.diagnostics?.read(originKey) ?? host.memberFailures?.get(memberId)
    return String(slots?.runtime ?? '')
  }
  /** Every real recovery instruction, by the Session that holds it. */
  const resumes = (): string[] => [origin.agent as LiveAgent]
    .flatMap(agent => userTexts(agent).filter(text => text.includes(RESUME)).map(() => String(agent.session.id)))
  return { adapter, harness, team, memberId, fixture, origin, owners, ledger, originKey, diagnostic, storedRuntimeFailure, resumes }
}

it('S1 GUARD: a legal origin error still recovers that Member in its own Session', async () => {
  vi.useFakeTimers()
  try {
    const s = await sourceWorld('s1-legal')
    const session = String(s.origin.agent.session.id)
    s.harness.ctx.emit('agent/error', { agent: s.origin.agent, turn: 1, step: 1, error: new Error('fetch failed') })
    expect(s.diagnostic(), 'the legal origin failure is reported against its own Member').toBe('error|fetch failed')

    const before = s.adapter.requestSessions.length
    s.adapter.enqueue(textResponse('I will continue the interrupted work.'))
    await vi.advanceTimersByTimeAsync(RECOVERY_DELAY_MS)
    await s.origin.agent.whenIdle()

    expect(s.resumes(), 'the origin Agent holds one continuation').toEqual([session])
    expect(s.adapter.requestSessions.slice(before).map(String), 'and runs one real request').toEqual([session])
  } finally {
    vi.useRealTimers()
  }
})

it('S2: a structural address with no participation or Binding cannot touch the legal origin', async () => {
  vi.useFakeTimers()
  try {
    const s = await sourceWorld('s2-structural')
    const betaKey: WorkspaceExecutionKey = { memberId: s.memberId, workspaceId: WorkspaceId('workspace:beta-structural') }
    const beta = await s.harness.ctx.agents.create({ sessionId: SessionId('session:beta-structural') })
    s.owners.install(betaKey, beta)
    try {
      expect(String(s.owners.forAgent(beta.agent)?.key.workspaceId), 'the B Agent really is filed under B').toBe(String(betaKey.workspaceId))
      const before = { diagnostic: s.diagnostic(), failure: s.storedRuntimeFailure(), requests: s.adapter.requestSessions.length, resumes: s.resumes() }
      expect(before.failure, 'the origin carries no runtime failure before the B error').toBe('')

      s.harness.ctx.emit('agent/error', { agent: beta.agent, turn: 1, step: 1, error: new Error('fetch failed') })
      expect(s.storedRuntimeFailure(), 'an unqualified source writes no runtime failure for this Member').toBe(before.failure)

      await vi.advanceTimersByTimeAsync(RECOVERY_DELAY_MS)
      expect(s.storedRuntimeFailure(), 'and still none after the delay').toBe(before.failure)
      expect(s.diagnostic(), 'the Human surface is unchanged too').toBe(before.diagnostic)
      expect(s.resumes(), 'no recovery instruction reaches the legal origin').toEqual(before.resumes)
      expect(userTexts(beta.agent as LiveAgent).filter(text => text.includes(RESUME)), 'nor the failing address').toEqual([])
      expect(s.adapter.requestSessions.length, 'and no model request is caused').toBe(before.requests)
    } finally {
      if (s.owners.lookup(betaKey) !== undefined) s.owners.removeExact(betaKey, beta)
      if (s.harness.ctx.agents.get(beta.agent.session.id) !== undefined) await beta.dispose()
    }
  } finally {
    vi.useRealTimers()
  }
})

it('S3: even an active Binding in another Workspace does not let that source reach the origin', async () => {
  vi.useFakeTimers()
  try {
    const s = await sourceWorld('s3-active-binding')
    const betaWorkspace = WorkspaceId('workspace:beta-binding')
    s.harness.workspaces.set(betaWorkspace, { id: betaWorkspace, path: s.harness.checkout, attachSession: async () => {} })
    await s.team.joinWorkspace({ requestId: requestId('s3-join'), workspaceId: betaWorkspace, memberId: s.memberId })
    // The participation grant reissues the origin Inbox: drain that turn and the
    // routes it arms, so the baseline below cannot absorb a `working` drift and
    // report it later as this cell's result.
    for (let index = 0; index < 4; index += 1) s.adapter.enqueue(textResponse('noted'))
    await s.origin.agent.whenIdle()
    expect(s.diagnostic().startsWith('available|'), 'the origin is settled before the B error').toBe(true)

    const beta = await s.harness.ctx.agents.create({ sessionId: SessionId('session:beta-binding') })
    const betaKey: WorkspaceExecutionKey = { memberId: s.memberId, workspaceId: betaWorkspace }
    const created = await s.ledger.createExecutionBinding({
      requestId: requestId('s3-binding'), actor: HOST, memberId: s.memberId,
      workspaceId: betaWorkspace, sessionId: beta.agent.session.id,
    })
    expect(created.committed, 'B really holds an active Binding').toBe(true)
    s.owners.install(betaKey, beta)
    try {
      expect(s.team['currentWorkspaceBindingFor'](s.memberId, betaWorkspace, beta.agent.session.id),
        'B qualifies in its own Workspace').toBeDefined()
      expect(s.team['executionHandleFor'](betaKey), 'yet the Host execution read still refuses B').toBeUndefined()

      const before = { diagnostic: s.diagnostic(), failure: s.storedRuntimeFailure(), requests: s.adapter.requestSessions.length }
      expect(before.failure, 'the origin carries no runtime failure before the B error').toBe('')
      s.harness.ctx.emit('agent/error', { agent: beta.agent, turn: 1, step: 1, error: new Error('fetch failed') })
      // Read before any wake runs: a later turn can clear the failure again, and
      // reading only afterwards would call a written-then-cleared value clean.
      expect(s.storedRuntimeFailure(), 'B failure is not stored for this Member at the error edge').toBe(before.failure)
      await vi.advanceTimersByTimeAsync(RECOVERY_DELAY_MS)

      // The stored failure is the claim; presence can flap through the ordinary
      // notification path, which this card does not own.
      expect(s.storedRuntimeFailure(), 'B failure does not become the origin runtime failure').toBe(before.failure)
      expect(s.diagnostic().split('|')[1], 'nor the detail the Human reads').toBe(before.diagnostic.split('|')[1])
      expect(s.resumes(), 'and does not wake the legal origin').toEqual([])
      expect(userTexts(beta.agent as LiveAgent).filter(text => text.includes(RESUME)), 'B is not recovered either').toEqual([])
      expect(s.adapter.requestSessions.length, 'no request runs').toBe(before.requests)
    } finally {
      if (s.owners.lookup(betaKey) !== undefined) s.owners.removeExact(betaKey, beta)
      if (s.harness.ctx.agents.get(beta.agent.session.id) !== undefined) await beta.dispose()
    }
  } finally {
    vi.useRealTimers()
  }
})

it('S4: another address\'s status cannot clear the legal origin failure or its armed wait', async () => {
  vi.useFakeTimers()
  try {
    const s = await sourceWorld('s4-status')
    const betaKey: WorkspaceExecutionKey = { memberId: s.memberId, workspaceId: WorkspaceId('workspace:beta-status') }
    const beta = await s.harness.ctx.agents.create({ sessionId: SessionId('session:beta-status') })
    s.owners.install(betaKey, beta)
    try {
      s.harness.ctx.emit('agent/error', { agent: s.origin.agent, turn: 1, step: 1, error: new Error('fetch failed') })
      expect(s.storedRuntimeFailure(), 'the legal origin failure is stored').toBe('fetch failed')
      expect(s.diagnostic(), 'and shown against its own Member').toBe('error|fetch failed')

      // The structural address reports life-cycle edges of its own.
      s.harness.ctx.emit('agent/status', { agent: beta.agent, status: 'running' })
      s.harness.ctx.emit('agent/status', { agent: beta.agent, status: 'idle' })
      expect(s.storedRuntimeFailure(), 'the origin failure survives another address\'s edges').toBe('fetch failed')
      expect(s.diagnostic(), 'and is still what the Human reads').toBe('error|fetch failed')

      s.adapter.enqueue(textResponse('I will continue the interrupted work.'))
      await vi.advanceTimersByTimeAsync(RECOVERY_DELAY_MS)
      await s.origin.agent.whenIdle()
      expect(s.resumes(), 'the origin still recovers exactly once').toEqual([String(s.origin.agent.session.id)])
    } finally {
      if (s.owners.lookup(betaKey) !== undefined) s.owners.removeExact(betaKey, beta)
      if (s.harness.ctx.agents.get(beta.agent.session.id) !== undefined) await beta.dispose()
    }
  } finally {
    vi.useRealTimers()
  }
})

it('S5 GUARD: an event from a superseded generation of the same address is not a source', async () => {
  vi.useFakeTimers()
  try {
    const s = await sourceWorld('s5-stale-generation')
    const binding = s.ledger.executionBindingOf(s.memberId, s.fixture.key.workspaceId)!
    const successor = SessionId('session:origin-successor')
    // The address moves on while the old Agent object is still alive and still
    // installed: only the Binding says which generation is current.
    const replaced = await s.ledger.replaceExecutionBinding({
      requestId: requestId('s5-replace'), actor: HOST, memberId: s.memberId, workspaceId: s.fixture.key.workspaceId,
      expectedSessionId: binding.currentSessionId, expectedGeneration: binding.generation, sessionId: successor,
    })
    expect(replaced.committed, 'the origin Binding really moved').toBe(true)

    // The rollover branch outranks the runtime failure in `memberStatus`, so the
    // Human surface cannot answer "was a failure written". Read the stored value
    // itself through a local readonly view, and keep the surface reading too.
    const before = { diagnostic: s.diagnostic(), failure: s.storedRuntimeFailure(), requests: s.adapter.requestSessions.length }
    expect(before.failure, 'the origin carries no runtime failure before the stale event').toBe('')
    s.harness.ctx.emit('agent/error', { agent: s.origin.agent, turn: 1, step: 1, error: new Error('fetch failed') })
    await vi.advanceTimersByTimeAsync(RECOVERY_DELAY_MS)

    expect(s.storedRuntimeFailure(), 'no runtime failure is written for a superseded generation').toBe(before.failure)
    expect(s.diagnostic(), 'and the Human surface is unchanged').toBe(before.diagnostic)
    expect(s.resumes(), 'and does not arm or steer a recovery').toEqual([])
    expect(s.adapter.requestSessions.length, 'no request is caused').toBe(before.requests)
  } finally {
    vi.useRealTimers()
  }
})

it('S6: the keyed wake does not fall back to another Workspace when its own address cannot run', async () => {
  vi.useFakeTimers()
  try {
    const s = await sourceWorld('s6-no-fallback')
    const betaKey: WorkspaceExecutionKey = { memberId: s.memberId, workspaceId: WorkspaceId('workspace:beta-nofallback') }
    const before = { requests: s.adapter.requestSessions.length }
    // The keyed seam is part of the Interface this card fixes: assert it exists
    // first, so a missing method is a named red rather than a crash.
    const host = s.team as unknown as { injectRecoveryForKey?: (key: WorkspaceExecutionKey) => void }
    expect(typeof host.injectRecoveryForKey, 'the Host exposes a keyed recovery wake').toBe('function')
    let thrown: unknown
    try {
      // Called on the Host itself: an extracted method would lose `this` and
      // throw for a reason that has nothing to do with the address it was given.
      host.injectRecoveryForKey!(betaKey)
    } catch (error) {
      thrown = error
    }
    expect(thrown instanceof Error, 'the wake fails instead of picking another address').toBe(true)
    expect(String((thrown as Error).message), 'and says the Member cannot be recovered').toContain('cannot be recovered')
    expect(s.resumes(), 'the legal origin receives nothing').toEqual([])
    expect(s.adapter.requestSessions.length, 'and no request is caused').toBe(before.requests)
  } finally {
    vi.useRealTimers()
  }
})

it('S7 GUARD: a legal wake still resolves the owner current at wake time', async () => {
  vi.useFakeTimers()
  let s: Awaited<ReturnType<typeof sourceWorld>> | undefined
  let successor: AgentHandle | undefined
  try {
    s = await sourceWorld('s7-wake-time')
    s.harness.ctx.emit('agent/error', { agent: s.origin.agent, turn: 1, step: 1, error: new Error('fetch failed') })
    const staleSession = String(s.origin.agent.session.id)

    // A successor generation takes the same address before the delay elapses.
    const binding = s.ledger.executionBindingOf(s.memberId, s.fixture.key.workspaceId)!
    const successorSession = SessionId('session:origin-wake-successor')
    await s.ledger.replaceExecutionBinding({
      requestId: requestId('s7-replace'), actor: HOST, memberId: s.memberId, workspaceId: s.fixture.key.workspaceId,
      expectedSessionId: binding.currentSessionId, expectedGeneration: binding.generation, sessionId: successorSession,
    })
    // The Host passes the Member's model selection when it creates a generation;
    // a bare create would run this Session on no model at all and no request
    // would ever reach the adapter this file observes.
    successor = await s.harness.ctx.agents.create({
      sessionId: successorSession, agentOptions: { provider: 'mock', model: 'mock' },
    })
    s.fixture.inject(successor)

    // The rule this card must not lose: the wake judges the owner it finds when
    // it runs, not the Agent that was live when the wait was armed.
    const owner = s.team['liveRecoveryOwner'](s.memberId)
    expect(owner === undefined ? 'none' : String(owner.agent.session.id), 'the wake resolves the successor')
      .toBe(String(successorSession))

    const before = s.adapter.requestSessions.length
    s.adapter.enqueue(textResponse('I will continue the interrupted work.'))
    await vi.advanceTimersByTimeAsync(RECOVERY_DELAY_MS)
    await successor.agent.whenIdle()

    // The actual result, not the reader: the successor really holds the
    // continuation and really runs the request, and the stale Session does not.
    expect(userTexts(successor.agent as LiveAgent).filter(text => text.includes(RESUME)).length,
      'the current owner holds the continuation').toBe(1)
    expect(s.adapter.requestSessions.slice(before).map(String), 'and only it runs the request')
      .toEqual([String(successorSession)])
    expect(userTexts(s.origin.agent as LiveAgent).filter(text => text.includes(RESUME)),
      'the superseded Session holds none').toEqual([])
    expect(String(s.origin.agent.session.id), 'the two generations really differ').toBe(staleSession)
  } finally {
    // Put the captured origin entry back and let this cell's own Agent go: the
    // harness disposes what it owns, not a handle this cell installed.
    if (s !== undefined && successor !== undefined) {
      s.fixture.inject(s.origin)
      if (s.harness.ctx.agents.get(successor.agent.session.id) !== undefined) await successor.dispose()
    }
    vi.useRealTimers()
  }
})

it('S8: the recovery report names the Workspace of the address, not a Member-derived guess', async () => {
  vi.useFakeTimers()
  try {
    const s = await sourceWorld('s8-report-scope')
    const originWorkspace = String(s.fixture.key.workspaceId)
    const info = vi.spyOn(s.harness.ctx.logger, 'info')
    s.harness.ctx.emit('agent/error', { agent: s.origin.agent, turn: 1, step: 1, error: new Error('fetch failed') })
    const scheduled = logLines(info).filter(line => line.includes('automatic recovery scheduled'))
    expect(scheduled.length, 'the legal origin failure opens one episode').toBe(1)
    // A report scoped by Member alone cannot name a Workspace: it has to take
    // the one its key carries, or say nothing.
    expect(scheduled[0], 'the report carries the address Workspace').toContain(`workspace '${originWorkspace}'`)
  } finally {
    vi.useRealTimers()
  }
})
