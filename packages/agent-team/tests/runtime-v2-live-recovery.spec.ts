import { afterEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import { AGENT_TEAM_PLUGIN_ID } from '../src/context-source.ts'
import { isAgentTeamSource } from '../src/context-source.ts'
import { TEAM_RECOVERY_NOTICE_SUMMARY } from '../src/context-projection.ts'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamMemberId, AgentTeamProjectRef, AgentTeamWorkspaceExecutionBinding } from '../src/types.ts'
import { hasUserMessage, noticeIdForRef, readSession, type RecordedEvent } from './helpers/durable-reader.ts'
import { agentTeamHumanActor } from './helpers/host-harness.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-harness.ts'
import type { MemberBootResult } from './helpers/member-harness.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import { deliveryOf, liveAddress } from './helpers/notification-actual.ts'
import { driveAdmittedBarrier } from './helpers/n09-scenario.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
  vi.restoreAllMocks()
})

interface Scene {
  readonly harness: MemberBootResult
  readonly team: MemberBootResult['ctx']['agentTeam']
  readonly ledger: AgentTeamLedger
  readonly memberId: AgentTeamMemberId
  readonly projectRef: AgentTeamProjectRef
  readonly canonical: SessionId
  readonly adapter: ScriptedAdapter
  /** The live Agent of the Member, re-read after every activation change. */
  agent(): Agent
}

/**
 * One real Member on a real admitted journey, then a legal fork: the origin
 * Binding is replaced onto a target Session the Member row never records, and
 * the Member is suspended and resumed so the live handle runs that target.
 * The same-source control is this scene minus the fork.
 */
async function scene(tag: string, fork: boolean): Promise<Scene> {
  const adapter = new ScriptedAdapter()
  adapter.enqueue(textResponse('initial acknowledged'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const ledger = team['ledger']!
  const barrier = await driveAdmittedBarrier(harness, adapter, tag, 'initial admitted work', `owner-${tag}`)
  expect(barrier.liveAdmitted).toBe(true)
  expect(barrier.completedTurnEnd).toBe(true)
  expect(barrier.flushAllTrue).toBe(true)
  const memberId = barrier.memberId as AgentTeamMemberId
  const projectRef = barrier.projectRef as AgentTeamProjectRef
  const canonical = ledger.getMember(memberId)!.sessionId
  const agent = (): Agent => originExecutionFixture(team, memberId).read()!.agent
  const scene: Scene = { harness, team, ledger, memberId, projectRef, canonical, adapter, agent }
  await settle(scene)
  if (fork) {
    const held = ledger.executionBindingOf(memberId, harness.workspaceId)!
    const target = SessionId(`session:live-recovery-${tag}-target`)
    const moved = await ledger.replaceExecutionBinding({ requestId: requestId(`${tag}-target`),
      actor: agentTeamHostActor(), memberId, workspaceId: harness.workspaceId,
      expectedSessionId: held.currentSessionId, expectedGeneration: held.generation, sessionId: target })
    expect(moved.committed).toBe(true)
    // The canonical field is untouched: the fork lives only in the Binding.
    expect(ledger.getMember(memberId)!.sessionId).toBe(canonical)
    for (let n = 0; n < 8; n++) adapter.enqueue(textResponse(`target response ${n}`))
    await team.suspendMember({ requestId: requestId(`${tag}-suspend`), memberId })
    await team.resumeMember({ requestId: requestId(`${tag}-resume`), memberId })
    expect(agent().session.id).toBe(target)
    await settle(scene)
    const body = `target public mention ${tag}`
    const sent = await team.startThread({ requestId: requestId(`${tag}-mention`), workspaceId: harness.workspaceId,
      projectRef, kind: 'discussion', body: `@${barrier.handle} ${body}` })
    if (sent.kind !== 'committed') throw new Error('the target mention did not commit')
    await vi.waitFor(() => expect(adapter.requests.some(request => request.sessionId === target
      && JSON.stringify(request.messages).includes(body))).toBe(true))
    await settle(scene)
    const noticeId = noticeIdForRef(agent().session.ownEvents() as unknown as RecordedEvent[], sent.message.messageRef)
    expect(noticeId !== undefined).toBe(true)
    expect(hasUserMessage(agent().session.ownEvents() as unknown as RecordedEvent[], noticeId!)).toBe(true)
    expect(await harness.ctx.sessions.flush(agent().session)).toBe(true)
    await settle(scene)
  }
  await ledger.startThread({ requestId: requestId(`${tag}-quiet-debt`), workspaceId: harness.workspaceId, projectRef,
    kind: 'discussion', body: `@${barrier.handle} original unread debt`, actor: agentTeamHumanActor() })
  expect(owedFacts(scene).length).toBeGreaterThan(0)
  return scene
}

const settle = async (s: Scene): Promise<void> => {
  await s.agent().whenIdle()
  await s.team['drainRouteWriters']()
  await s.ledger['operationTail']
}

const bindingOf = (s: Scene): AgentTeamWorkspaceExecutionBinding => s.ledger.executionBindingOf(s.memberId, s.harness.workspaceId)!

/** Every recovery continuation this Agent's own Session log carries. */
const recoveryInstructionIds = (agent: Agent): readonly string[] => (agent.session.ownEvents() as unknown as RecordedEvent[]).flatMap(event =>
  event.type === 'user/message' && isAgentTeamSource(event.data.source as never)
    && (event.data.source as { form?: string }).form === 'notice'
    && (event.data.source as { summary?: string }).summary === TEAM_RECOVERY_NOTICE_SUMMARY
    ? [String(event.data.id)] : [])

/** The same recovery-instruction predicate over a cold read of the durable medium. */
const recoveryInstructionIdsIn = (events: readonly RecordedEvent[]): readonly string[] => events.flatMap(event =>
  event.type === 'user/message' && isAgentTeamSource(event.data.source as never)
    && (event.data.source as { form?: string }).form === 'notice'
    && (event.data.source as { summary?: string }).summary === TEAM_RECOVERY_NOTICE_SUMMARY
    ? [String(event.data.id)] : [])

/** The durable unread facts the Member still owes, as a comparable snapshot. */
const owedFacts = (s: Scene): readonly unknown[] => s.ledger.notificationSnapshot(s.memberId).threads
  .flatMap(group => group.facts.map(entry => ({ threadRef: group.item.thread.threadRef, sequence: entry.fact.sequence,
    ref: entry.fact.kind === 'message' ? entry.fact.message.messageRef : entry.fact.activity.activityRef })))

/**
 * An Agent that carries the real Session and id but answers the liveness
 * question on demand. It implements only the surface this seam touches, so the
 * one guard under test is the only thing that can refuse it.
 */
const liveShapedAgent = (real: Agent, assertActive: () => void): Agent => ({
  id: real.id, session: real.session, status: 'idle',
  inbox: { nextTurn: [], nextStep: [], remove: () => {} },
  steer: () => {}, followup: () => {},
  ctx: { fiber: { assertActive } },
}) as unknown as Agent

interface Before {
  readonly address: { readonly key: unknown; readonly agent: unknown } | undefined
  readonly delivery: unknown
  readonly pending: Map<string, unknown>
  readonly instructions: readonly string[]
  readonly owed: readonly unknown[]
}

const captureBefore = (s: Scene): Before => Object.freeze({
  // The ADDRESS is captured with the value, not re-resolved at comparison time.
  // The old instrument read a Member-keyed map, so it never depended on which
  // Agent held the slot; the Module answers for (key, exact Agent), so a helper
  // that re-resolves would report "record gone" after a retirement — measuring
  // the slot's emptiness instead of the delivery state it was asked about.
  address: liveAddress(s.team, s.memberId),
  delivery: structuredClone(deliveryOf(s.team, s.memberId)),
  pending: new Map(s.team['pendingTeamWakes']),
  instructions: recoveryInstructionIds(s.agent()),
  owed: owedFacts(s),
})

/** Every side effect a superseded recovery must not produce. */
const expectNoRecoveryEffects = (s: Scene, before: Before, spies: Seams, recordMayLeave = false): void => {
  expect(spies.apply.mock.calls).toHaveLength(0)
  expect(spies.track.mock.calls).toHaveLength(0)
  expect(spies.consume.mock.calls).toHaveLength(0)
  const recoverySteers = spies.steer.mock.calls.filter(call => {
    const message = call[0] as { source: { form?: string; summary?: string } }
    return message.source.form === 'notice' && message.source.summary === TEAM_RECOVERY_NOTICE_SUMMARY
  })
  expect(recoverySteers).toHaveLength(0)
  // Compared at the SAME address the capture named; a slot that emptied is a
  // different question and is asserted where the cell asks it.
  // "Not touched" and "released" are different answers, and a bare
  // `toEqual(undefined)` collapses them: two absents compare equal, so the
  // degenerate case would read as "the superseded round changed nothing".
  //
  // §3.1 invariant 9 + the new retirement path: `supersede` withdraws the
  // TICKET, never the record; the record leaves only through releaseExact /
  // releaseMember / disposeAll. A retirement is one of those, so an address that
  // was retired legitimately reads absent afterwards — and that is asserted as
  // "absent", not silently equated with "unchanged".
  const atCapture = before.address === undefined
    ? undefined
    : s.team['notifications'].read(before.address.key as never, before.address.agent as never)
  const afterDelivery = structuredClone(atCapture?.delivery)
  if (before.delivery === undefined) {
    expect(afterDelivery, 'absent before, so absent after').toBeUndefined()
  } else if (afterDelivery === undefined) {
    // The record left. That is legitimate ONLY in a cell that retires the
    // generation, and the cell says so explicitly rather than this helper
    // guessing. Everything else must still see the same delivery state — which
    // is the promise `expectNoRecoveryEffects` exists to check.
    expect(recordMayLeave,
      'the record left, but this round had no release path — a superseded round withdraws the ticket, never the record').toBe(true)
  } else {
    expect(afterDelivery, 'the superseded round changed no delivery state').toEqual(before.delivery)
  }
  expect(new Map(s.team['pendingTeamWakes'])).toEqual(before.pending)
  expect(recoveryInstructionIds(s.agent())).toEqual(before.instructions)
  expect(owedFacts(s)).toEqual(before.owed)
}

interface Observed {
  readonly mock: { readonly calls: readonly (readonly unknown[])[] }
}

interface Seams {
  readonly apply: Observed
  readonly track: Observed
  readonly consume: Observed
  readonly steer: Observed
  restore(): void
}

/** Direct observation of the four new side effects, delegating to the real ones. */
function spyOnEffects(s: Scene): Seams {
  return spyOnEffectsOn(s, s.agent())
}

/** The same observation against a named Agent, for a case that removes its handle. */
function spyOnEffectsOn(s: Scene, agentToSteer: Agent): Seams {
  const spies = [
    // The applying seam moved with the migration: operator recovery now lands
    // through `notifications.restore`, and the old Host helper is no longer
    // called. Spying the dead name would always observe zero calls, which reads
    // as "no effect" for a round that applied one.
    vi.spyOn((s.team as unknown as { notifications: { restore: (...args: never[]) => unknown } }).notifications, 'restore'),
    vi.spyOn(s.team as unknown as { trackTeamWake: (...args: never[]) => unknown }, 'trackTeamWake'),
    vi.spyOn(s.team['ordinaryScheduler'], 'consume'),
    vi.spyOn(agentToSteer, 'steer'),
  ]
  return {
    apply: spies[0] as unknown as Observed,
    track: spies[1] as unknown as Observed,
    consume: spies[2] as unknown as Observed,
    steer: spies[3] as unknown as Observed,
    restore: () => { for (const spy of spies) spy.mockRestore() },
  }
}

const shiftGeneration = async (s: Scene, tag: string, session: 'same' | 'other'): Promise<AgentTeamWorkspaceExecutionBinding> => {
  const captured = bindingOf(s)
  const next = session === 'same' ? captured.currentSessionId : SessionId(`session:live-recovery-${tag}-successor`)
  const shifted = await s.ledger.replaceExecutionBinding({ requestId: requestId(`${tag}-shift`),
    actor: agentTeamHostActor(), memberId: s.memberId, workspaceId: s.harness.workspaceId,
    expectedSessionId: captured.currentSessionId, expectedGeneration: captured.generation, sessionId: next })
  expect(shifted.committed).toBe(true)
  expect(bindingOf(s).generation).toBe(captured.generation + 1)
  return captured
}

describe('live recovery continuation follows the exact origin owner', () => {
  it('drives a legal fork target through the public recovery and its cold-read instruction', async () => {
    const s = await scene('fork', true)
    const target = s.agent().session.id
    expect(target).not.toBe(s.canonical)
    const before = captureBefore(s)
    const spies = spyOnEffects(s)
    const cold = await readSession(join(s.harness.root, 'sessions'), target)
    try {
      // The control for the cold read below: this Session's durable medium
      // carries no recovery instruction at all before the round runs.
      expect(recoveryInstructionIdsIn(cold.events)).toHaveLength(0)
      expect(before.instructions).toHaveLength(0)
    } finally {
      await cold.dispose()
    }
    await s.team.recoverMember({ requestId: requestId('fork-recover'), workspaceId: s.harness.workspaceId, memberId: s.memberId })
    await settle(s)
    // The recovery applied its own coverage and steered exactly one instruction
    // into the Session the origin Binding names — not the canonical row.
    expect(spies.apply.mock.calls).toHaveLength(1)
    const steered = recoveryInstructionIds(s.agent())
    expect(steered).toHaveLength(before.instructions.length + 1)
    const instructionId = steered.at(-1)!
    expect(steered.slice(0, -1)).toEqual(before.instructions)
    // The instruction reached the model as this target Session's own input.
    await vi.waitFor(() => expect(s.adapter.requests.some(request => request.sessionId === target
      && JSON.stringify(request.messages).includes(instructionId))).toBe(true))
    await settle(s)
    // A real flush, then a cold reader on the same JSONL root proves the medium.
    expect(await s.harness.ctx.sessions.flush(s.agent().session)).toBe(true)
    await settle(s)
    const reread = await readSession(join(s.harness.root, 'sessions'), target)
    try {
      // The same measurement that read zero before the round now reads exactly
      // this round's instruction: 0 → 1 on one Session's own medium.
      expect(recoveryInstructionIdsIn(reread.events)).toEqual([instructionId])
      expect(hasUserMessage(reread.events, instructionId)).toBe(true)
    } finally {
      await reread.dispose()
    }
    expect(bindingOf(s).currentSessionId).toBe(target)
    expect(s.ledger.getMember(s.memberId)!.sessionId).toBe(s.canonical)
  })

  it('reaches the fork target from the automatic wake as well', async () => {
    const s = await scene('auto', true)
    const target = s.agent().session.id
    const before = captureBefore(s)
    const spies = spyOnEffects(s)
    s.team['injectRecovery'](s.memberId)
    await settle(s)
    expect(spies.apply.mock.calls).toHaveLength(0)
    const steered = recoveryInstructionIds(s.agent())
    expect(steered).toHaveLength(before.instructions.length + 1)
    const instructionId = steered.at(-1)!
    await vi.waitFor(() => expect(s.adapter.requests.some(request => request.sessionId === target
      && JSON.stringify(request.messages).includes(instructionId))).toBe(true))
  })

  const stages = ['first-read', 'flush', 'fresh-read'] as const
  for (const stage of stages) {
    for (const session of ['same', 'other'] as const) {
      it(`withdraws every new effect when the owner moves during the ${stage} window (${session} Session)`, async () => {
        const s = await scene(`w-${stage}-${session}`, false)
        const before = captureBefore(s)
        const spies = spyOnEffects(s)
        const realRead = s.team['recoverNotificationBookkeeping'].bind(s.team)
        const realFlush = s.team['verifyRecoveryDurability'].bind(s.team)
        const seams = s.team as unknown as {
          recoverNotificationBookkeeping: typeof realRead
          verifyRecoveryDurability: typeof realFlush
        }
        const entered = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        let reads = 0
        let hits = 0
        const readSpy = vi.spyOn(seams, 'recoverNotificationBookkeeping').mockImplementation(async (member, agent, audience) => {
          const result = await realRead(member, agent, audience)
          if (agent === s.agent()) {
            reads += 1
            if ((stage === 'first-read' && reads === 1) || (stage === 'fresh-read' && reads === 2)) {
              expect(result).toMatchObject({ kind: 'confirmed' })
              hits += 1
              entered.resolve()
              await release.promise
            }
          }
          return result
        })
        const flushSpy = vi.spyOn(seams, 'verifyRecoveryDurability').mockImplementation(async (member, agent, context) => {
          const result = await realFlush(member, agent, context)
          if (stage === 'flush' && agent === s.agent()) {
            expect(result).toBe('confirmed')
            hits += 1
            entered.resolve()
            await release.promise
          }
          return result
        })
        let recovery: Promise<unknown> | undefined
        try {
          recovery = s.team.recoverMember({ requestId: requestId(`w-${stage}-${session}-recover`),
            workspaceId: s.harness.workspaceId, memberId: s.memberId })
          await vi.waitFor(() => expect(hits).toBe(1))
          await shiftGeneration(s, `w-${stage}-${session}`, session)
          release.resolve()
          await recovery
          await settle(s)
          expectNoRecoveryEffects(s, before, spies)
        } finally {
          release.resolve()
          await recovery?.catch(() => {})
          readSpy.mockRestore()
          flushSpy.mockRestore()
          spies.restore()
        }
      })
    }
  }

  it('withdraws the automatic continuation when the owner was replaced before the wake runs', async () => {
    const s = await scene('auto-stale', false)
    const before = captureBefore(s)
    const spies = spyOnEffects(s)
    const stale = s.agent()
    const held = bindingOf(s)
    // A real second Agent on its own Session, installed as the live handle: the
    // wake must judge the owner it finds now, not the one this round was born on.
    const replacement = (await s.harness.ctx.agents.create({ sessionId: SessionId(`session:live-recovery-stale-${s.memberId}`) })).agent
    expect(replacement !== stale).toBe(true)
    originExecutionFixture(s.team, s.memberId).inject({ agent: replacement, dispose: async () => {} })
    // The Binding still names the old Session, so the new handle runs no current
    // origin execution at all: the wake has no owner and must fail as one.
    expect(bindingOf(s).currentSessionId).toBe(held.currentSessionId)
    expect(s.team['liveRecoveryOwner'](s.memberId) === undefined).toBe(true)
    expect(() => s.team['injectRecovery'](s.memberId)).toThrow()
    // This cell replaced the owner, so a release legitimately emptied the slot.
    expectNoRecoveryEffects(s, before, spies, true)
  })

  it('refuses the live branch when the origin Binding is retired', async () => {
    const s = await scene('retired', false)
    const held = bindingOf(s)
    const retired = await s.ledger.retireExecutionBinding({ requestId: requestId('retired-binding'),
      actor: agentTeamHostActor(), memberId: s.memberId, workspaceId: s.harness.workspaceId,
      expectedSessionId: held.currentSessionId, expectedGeneration: held.generation })
    expect(retired.committed).toBe(true)
    expect(s.team['currentOriginBindingFor'](s.memberId, s.agent().session.id) === undefined).toBe(true)
    const before = captureBefore(s)
    const spies = spyOnEffects(s)
    expect(() => s.team['injectRecovery'](s.memberId)).toThrow()
    expectNoRecoveryEffects(s, before, spies)
    spies.restore()
  })

  it('starts from the owner that is current when the queued callback really runs', async () => {
    const s = await scene('queued', false)
    const before = captureBefore(s)
    const spies = spyOnEffects(s)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    // A real queue occupant, so this round provably waits its turn.
    const gate = s.team['enqueueLifecycle'](s.memberId, async () => {
      entered.resolve()
      await release.promise
    })
    let recovery: Promise<unknown> | undefined
    try {
      await entered.promise
      recovery = s.team.recoverMember({ requestId: requestId('queued-recover'), workspaceId: s.harness.workspaceId,
        memberId: s.memberId })
      // The generation moves while this round is still queued: the round must
      // start from the Binding that is current at entry, not the one it queued on.
      const captured = await shiftGeneration(s, 'queued', 'same')
      release.resolve()
      await gate
      await recovery
      await settle(s)
      // The continuation is observed where it is produced: a steered recovery
      // notice on this Agent. It reaches `user/message` only once that
      // generation starts a turn, which is a later, separate fact.
      expect(spies.apply.mock.calls).toHaveLength(1)
      const steered = spies.steer.mock.calls.map(call => call[0] as { source: { form?: string; summary?: string; teamFacts?: unknown } })
        .filter(message => message.source.form === 'notice' && message.source.summary === TEAM_RECOVERY_NOTICE_SUMMARY)
      expect(steered).toHaveLength(1)
      expect(bindingOf(s).generation).toBe(captured.generation + 1)
      expect(bindingOf(s).currentSessionId).toBe(captured.currentSessionId)
    } finally {
      release.resolve()
      await gate.catch(() => {})
      await recovery?.catch(() => {})
      spies.restore()
    }
  })

  /**
   * A: the REAL reader and the REAL flush are held after they produced their
   * genuine result, before the caller receives it. This is the preservation
   * counterexample, not the #22 gap: the internal qualification (`#19`) has to
   * keep working, so these cases are green on the base object as well.
   */
  const holdStages = ['first-read', 'flush', 'fresh-read'] as const
  for (const stage of holdStages) {
    for (const session of ['same', 'other'] as const) {
      it(`keeps the internal qualification valid when the real ${stage} seam is held (${session} Session)`, async () => {
        const s = await scene(`a-${stage}-${session}`, false)
        const before = captureBefore(s)
        const spies = spyOnEffects(s)
        const reader = s.team['sessionReader'] as unknown as { read: (sessionId: SessionId) => Promise<unknown> }
        const sessions = s.harness.ctx.get('sessions') as unknown as { flush: (session: unknown) => Promise<boolean> }
        const realRead = reader.read.bind(reader)
        const realFlush = sessions.flush.bind(sessions)
        const entered = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        let reads = 0
        let hits = 0
        const readSpy = vi.spyOn(reader, 'read').mockImplementation(async (sessionId: SessionId) => {
          const result = await realRead(sessionId)
          if (sessionId === s.agent().session.id) {
            reads += 1
            if ((stage === 'first-read' && reads === 1) || (stage === 'fresh-read' && reads === 2)) {
              // The delegate really answered before the caller is held: no
              // fabricated confirmed/true is handed back by this seam.
              expect(result).toBeDefined()
              hits += 1
              entered.resolve()
              await release.promise
            }
          }
          return result
        })
        const flushSpy = vi.spyOn(sessions, 'flush').mockImplementation(async (session: unknown) => {
          const result = await realFlush(session)
          if (stage === 'flush' && (session as { id: SessionId }).id === s.agent().session.id) {
            expect(result).toBe(true)
            hits += 1
            entered.resolve()
            await release.promise
          }
          return result
        })
        let recovery: Promise<unknown> | undefined
        try {
          recovery = s.team.recoverMember({ requestId: requestId(`a-${stage}-${session}-recover`),
            workspaceId: s.harness.workspaceId, memberId: s.memberId })
          await vi.waitFor(() => expect(hits).toBe(1))
          await shiftGeneration(s, `a-${stage}-${session}`, session)
          release.resolve()
          await recovery
          await settle(s)
          expectNoRecoveryEffects(s, before, spies)
        } finally {
          release.resolve()
          await recovery?.catch(() => {})
          readSpy.mockRestore()
          flushSpy.mockRestore()
          spies.restore()
        }
      })
    }
  }

  /**
   * The guards the central steer itself added, proven across THIS continuation
   * seam: an owner that no longer holds steers nothing and produces none of its
   * four effects, whichever of them broke.
   */
  const broken = ['scope', 'accepting', 'retiring', 'non-enabled', 'missing', 'identity'] as const
  for (const which of broken) {
    it(`steers nothing through the continuation seam when the owner lost its ${which}`, async () => {
      const s = await scene(`g-${which}`, false)
      const real = s.agent()
      const binding = bindingOf(s)
      // Captured before any guard is broken: the snapshot reads the Member's own
      // bookkeeping, which a suspended Member can no longer answer for.
      const before = captureBefore(s)
      let subject: Agent = real
      if (which === 'scope') {
        // The same Session and the same Binding, but a dead scope: the guard
        // under test is the fiber liveness question alone.
        subject = liveShapedAgent(real, () => { throw new Error('scope disposed') })
        originExecutionFixture(s.team, s.memberId).inject({ agent: subject, dispose: async () => {} })
      } else if (which === 'accepting') {
        s.team['accepting'] = false
      } else if (which === 'retiring') {
        s.team['retiringAgents'].add(subject)
      } else if (which === 'non-enabled') {
        await s.team.suspendMember({ requestId: requestId('g-non-enabled-suspend'), memberId: s.memberId })
        expect(s.ledger.getMember(s.memberId)!.state).toBe('suspended')
        // A live-scoped Agent on this same Session stands as the exact handle, so
        // the durable enabled state is the ONLY guard that can refuse the steer.
        subject = liveShapedAgent(real, () => {})
        originExecutionFixture(s.team, s.memberId).inject({ agent: subject, dispose: async () => {} })
        expect(s.team['liveRecoveryOwner'](s.memberId) === undefined).toBe(true)
      } else if (which === 'identity') {
        // The live handle is now a DIFFERENT Agent object on the very same
        // Session, while this round's owner still names the Agent it started on:
        // every other guard passes, so exact handle identity is the only thing
        // that can refuse — this is where a stale intent would otherwise be
        // handed to a successor handle.
        originExecutionFixture(s.team, s.memberId).inject({ agent: liveShapedAgent(real, () => {}), dispose: async () => {} })
        expect(originExecutionFixture(s.team, s.memberId).read()!.agent !== subject).toBe(true)
        expect(String(originExecutionFixture(s.team, s.memberId).read()!.agent.session.id)).toBe(String(subject.session.id))
        expect(s.team['currentOriginBindingFor'](s.memberId, subject.session.id, binding) !== undefined).toBe(true)
      }
      // Taken immediately before the call: breaking a guard (a suspension, a
      // removed handle) may legitimately clear standing bookkeeping of its own,
      // and that is not this seam's effect.
      // Read through a FIXED address, not a re-resolved one: the `missing` case
      // removes the handle below, and a helper that re-resolves would report
      // "record gone" for a record that never moved. §3.1: the record answers for
      // (key, exact Agent); the slot leaving is a different fact.
      const fixedAddress = liveAddress(s.team, s.memberId)
      const deliveryNow = structuredClone(fixedAddress === undefined
        ? undefined
        : s.team['notifications'].read(fixedAddress.key as never, fixedAddress.agent as never)?.delivery)
      const pendingNow = new Map(s.team['pendingTeamWakes'])
      // Spied before the handle is removed: the seam under test is the steer,
      // which must not reach any of these once the handle is gone.
      const spies = which === 'missing' || which === 'identity' ? spyOnEffectsOn(s, real) : spyOnEffects(s)
      if (which === 'missing') originExecutionFixture(s.team, s.memberId).remove()
      try {
        const steered = s.team['steerResume']({ agent: subject, binding }, 'resume', 'operator recovery')
        expect(steered).toBe(false)
        expect(spies.track.mock.calls).toHaveLength(0)
        expect(spies.consume.mock.calls).toHaveLength(0)
        const recoverySteers = spies.steer.mock.calls.filter(call => {
          const message = call[0] as { source: { form?: string; summary?: string } }
          return message.source.form === 'notice' && message.source.summary === TEAM_RECOVERY_NOTICE_SUMMARY
        })
        expect(recoverySteers).toHaveLength(0)
        expect(structuredClone(fixedAddress === undefined
          ? undefined
          : s.team['notifications'].read(fixedAddress.key as never, fixedAddress.agent as never)?.delivery))
          .toEqual(deliveryNow)
        expect(new Map(s.team['pendingTeamWakes'])).toEqual(pendingNow)
        expect(recoveryInstructionIds(subject)).toEqual(before.instructions)
      } finally {
        if (which === 'accepting') s.team['accepting'] = true
        spies.restore()
      }
    })
  }
})
