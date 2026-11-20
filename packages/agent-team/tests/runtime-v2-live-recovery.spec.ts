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
  const agent = (): Agent => team['handles'].get(memberId)!.agent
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

/** The durable unread facts the Member still owes, as a comparable snapshot. */
const owedFacts = (s: Scene): readonly unknown[] => s.ledger.notificationSnapshot(s.memberId).threads
  .flatMap(group => group.facts.map(entry => ({ threadRef: group.item.thread.threadRef, sequence: entry.fact.sequence,
    ref: entry.fact.kind === 'message' ? entry.fact.message.messageRef : entry.fact.activity.activityRef })))

interface Before {
  readonly delivery: unknown
  readonly pending: Map<string, unknown>
  readonly instructions: readonly string[]
  readonly owed: readonly unknown[]
}

const captureBefore = (s: Scene): Before => Object.freeze({
  delivery: structuredClone(s.team['inboxNoticeDeliveries'].get(s.memberId)),
  pending: new Map(s.team['pendingTeamWakes']),
  instructions: recoveryInstructionIds(s.agent()),
  owed: owedFacts(s),
})

/** Every side effect a superseded recovery must not produce. */
const expectNoRecoveryEffects = (s: Scene, before: Before, spies: Seams): void => {
  expect(spies.apply.mock.calls).toHaveLength(0)
  expect(spies.track.mock.calls).toHaveLength(0)
  expect(spies.consume.mock.calls).toHaveLength(0)
  const recoverySteers = spies.steer.mock.calls.filter(call => {
    const message = call[0] as { source: { form?: string; summary?: string } }
    return message.source.form === 'notice' && message.source.summary === TEAM_RECOVERY_NOTICE_SUMMARY
  })
  expect(recoverySteers).toHaveLength(0)
  expect(structuredClone(s.team['inboxNoticeDeliveries'].get(s.memberId))).toEqual(before.delivery)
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
  const spies = [
    vi.spyOn(s.team as unknown as { applyRecoveredCoverage: (...args: never[]) => unknown }, 'applyRecoveredCoverage'),
    vi.spyOn(s.team as unknown as { trackTeamWake: (...args: never[]) => unknown }, 'trackTeamWake'),
    vi.spyOn(s.team['ordinaryScheduler'], 'consume'),
    vi.spyOn(s.agent(), 'steer'),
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
      expect(hasUserMessage(cold.events, before.instructions[0] ?? 'absent')).toBe(false)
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
    s.team['handles'].set(s.memberId, { agent: replacement, dispose: async () => {} })
    // The Binding still names the old Session, so the new handle runs no current
    // origin execution at all: the wake has no owner and must fail as one.
    expect(bindingOf(s).currentSessionId).toBe(held.currentSessionId)
    expect(s.team['liveRecoveryOwner'](s.memberId) === undefined).toBe(true)
    expect(() => s.team['injectRecovery'](s.memberId)).toThrow()
    expectNoRecoveryEffects(s, before, spies)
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
})
