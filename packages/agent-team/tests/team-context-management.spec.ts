/**
 * Team's own generation coordinator: the idle-boundary swap, the crash-resume
 * branches, and the quiet continuation this Host still owes after a restart.
 * The end-to-end swap itself belongs to the Member-lifecycle suite; what this
 * file pins is the process-lock half, which has no durable trace to inspect.
 *
 * Every lock, waiter and latch here is held for one execution address, so the
 * two-address cases below are the point of the file: the same Member standing
 * in two Workspaces must be able to swap at one address while the other keeps
 * working, waiting and continuing.
 */
import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { TeamContextManagement, teamRolloverIdentity, type TeamContextState, type TeamTransitionPlan } from '../src/team-context-management.ts'
import type { AgentTeamAgentMember, AgentTeamMemberId } from '../src/types.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'
import type { AgentTeamMemberExecutionView } from '../src/types/entities.ts'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'

const MEMBER_ID = 'member:one' as AgentTeamMemberId
const SESSION_ID = SessionId('session:one')
const member = { memberId: MEMBER_ID, sessionId: SESSION_ID } as unknown as AgentTeamMemberExecutionView

/** The address a swap runs for. Both halves are branded strings the Host derives from the Member row. */
const at = (workspaceId: string): WorkspaceExecutionKey => ({ memberId: MEMBER_ID, workspaceId: WorkspaceId(workspaceId) })
const KEY_A = at('workspace:a')
const KEY_B = at('workspace:b')

/** One message body, for asserting which envelope the coordinator built. */
const continuationFor = (checkpointRef: string): UserMessage => createUserMessage({
  content: [{ type: 'text', text: `continuation:${checkpointRef}` }],
  source: { kind: 'user' },
})

/** A live Agent exposing exactly what the coordinator touches. */
function fakeAgent(): { readonly agent: Agent; readonly followed: UserMessage[]; readonly idler: () => void } {
  const followed: UserMessage[] = []
  let releaseIdle: () => void = () => {}
  const idle = new Promise<void>(resolve => { releaseIdle = resolve })
  const agent = {
    id: 'agent:one',
    session: { id: SESSION_ID },
    whenIdle: () => idle,
    followup: (message: UserMessage) => { followed.push(message) },
  } as unknown as Agent
  return { agent, followed, idler: () => { releaseIdle() } }
}

/** A coordinator over one fake Member, with the state its fold would answer per address. */
function management(options: {
  readonly agent: Agent
  readonly states: readonly TeamContextState[]
  readonly statesByAddress?: ReadonlyMap<string, TeamContextState>
  readonly executeTransition?: (key: WorkspaceExecutionKey, plan: TeamTransitionPlan) => Promise<void>
  readonly logs?: string[]
}) {
  let reads = 0
  const seen: WorkspaceExecutionKey[] = []
  const coordinator = new TeamContextManagement({
    memberForAgent: candidate => (candidate === options.agent ? member : undefined),
    projectionForKey: (key, _sessionId) => {
      seen.push(key)
      return options.statesByAddress?.get(String(key.workspaceId))
        ?? options.states[Math.min(reads++, options.states.length - 1)]
    },
    executeTransition: options.executeTransition ?? (() => Promise.resolve()),
    messages: { continuation: continuationFor },
    log: message => { options.logs?.push(message) },
  })
  return Object.assign(coordinator, { askedFor: seen })
}

const idleState: TeamContextState = { pending: null, checkpoints: [], continuations: [] }

describe('the Team generation coordinator', () => {
  it('derives the same durable rollover identity the Host records', () => {
    const identity = teamRolloverIdentity(SessionId('session:one'), 'call-1')
    // The digest is durable: in-flight recovery converges on the Session id and
    // the ledger records the request id, so both must stay byte-identical.
    const digest = '57207ab4cee751e63f481d7e232f2ba9a73efdacd4a0021173b874998bd38dc4'
    expect(String(identity.newSessionId)).toBe(`agent-team-rollover-${digest}`)
    expect(identity.requestId).toBe(`agent-team:rollover:${digest}`)
  })

  it('discards a legacy intent whose turn never ended instead of blocking the generation forever', async () => {
    // A log written by an earlier build can still hold a parked intent whose
    // containing turn never ended. No live event can complete it, so honouring
    // it would leave this generation permanently un-swappable.
    const executeTransition = vi.fn((_key: WorkspaceExecutionKey, _plan: TeamTransitionPlan) => Promise.resolve())
    const { agent } = fakeAgent()
    const pending = { handoff: 'note', relatedFiles: [], toolCallId: 'call-spent', resultSeq: 4, turn: 2, turnEndSeq: -1 }
    const logs: string[] = []
    const coordinator = management({ agent, states: [{ ...idleState, pending }], executeTransition, logs })

    coordinator.recoverPendingTransition(KEY_A, agent, SESSION_ID)

    expect(coordinator.isTransitioning(KEY_A)).toBe(false)
    expect(executeTransition).not.toHaveBeenCalled()
    expect(logs.join('\n')).toContain('discarded a spent rollover intent call-spent')
    // A second activation of the same log reports nothing new: the line is
    // diagnostic, not a per-boot alarm.
    coordinator.recoverPendingTransition(KEY_A, agent, SESSION_ID)
    expect(logs).toHaveLength(1)
  })

  it('finishes a recovered legacy intent whose turn ended before the crash', async () => {
    const executeTransition = vi.fn((_key: WorkspaceExecutionKey, _plan: TeamTransitionPlan) => Promise.resolve())
    const { agent } = fakeAgent()
    const pending = { handoff: 'note', relatedFiles: [], toolCallId: 'call-done', resultSeq: 9, turn: 3, turnEndSeq: 12 }
    const coordinator = management({ agent, states: [{ ...idleState, pending }], executeTransition })

    coordinator.recoverPendingTransition(KEY_A, agent, SESSION_ID)
    await new Promise(resolve => setImmediate(resolve))

    expect(executeTransition).toHaveBeenCalledTimes(1)
    expect(executeTransition.mock.calls[0]![0]).toEqual(KEY_A)
    const plan = executeTransition.mock.calls[0]![1]
    expect(plan).toMatchObject({ previousSessionId: SESSION_ID, workspaceId: KEY_A.workspaceId })
    expect(String(plan.newSessionId)).toMatch(/^agent-team-rollover-[0-9a-f]{64}$/)
  })

  it('releases the lock when the swap rejects, without claiming the generation still runs', async () => {
    const logs: string[] = []
    const { agent } = fakeAgent()
    const pending = { handoff: 'note', relatedFiles: [], toolCallId: 'call-fail', resultSeq: 1, turn: 0, turnEndSeq: 3 }
    const coordinator = management({
      agent,
      states: [{ ...idleState, pending }],
      executeTransition: () => Promise.reject(new Error('still running')),
      logs,
    })

    coordinator.recoverPendingTransition(KEY_A, agent, SESSION_ID)
    await new Promise(resolve => setImmediate(resolve))

    // The lock is released so a later wake can try again, and the line states
    // the failure without promising which side of the commit it happened on.
    expect(coordinator.isTransitioning(KEY_A)).toBe(false)
    expect(logs.join('\n')).toContain('context swap did not complete: still running')
  })

  it('starts a Host-requested swap immediately, with a successor derived from the retired Session', async () => {
    const executeTransition = vi.fn((_key: WorkspaceExecutionKey, _plan: TeamTransitionPlan) => Promise.resolve())
    const { agent } = fakeAgent()
    const coordinator = management({ agent, states: [idleState], executeTransition })

    await coordinator.requestRecycle(KEY_A, member)

    expect(executeTransition).toHaveBeenCalledTimes(1)
    expect(executeTransition.mock.calls[0]![1]).toMatchObject({ previousSessionId: SESSION_ID })
    expect(String(executeTransition.mock.calls[0]![1].newSessionId)).toMatch(/^agent-team-recycle-[0-9a-f]{64}$/)
    expect(coordinator.isTransitioning(KEY_A)).toBe(false)
  })

  it('ignores a second Host request while one swap is in flight and settles its waiters', async () => {
    const gate = Promise.withResolvers<void>()
    const executeTransition = vi.fn((_key: WorkspaceExecutionKey, _plan: TeamTransitionPlan) => gate.promise)
    const { agent } = fakeAgent()
    const coordinator = management({ agent, states: [idleState], executeTransition })

    const first = coordinator.requestRecycle(KEY_A, member)
    expect(coordinator.isTransitioning(KEY_A)).toBe(true)
    // A second request at the same address (a message racing the swap) must not
    // start a third generation; it joins the one already running.
    await coordinator.requestRecycle(KEY_A, member)
    expect(executeTransition).toHaveBeenCalledTimes(1)

    const settled = coordinator.whenSettled(KEY_A)
    let settledYet = false
    void settled.then(() => { settledYet = true })
    await Promise.resolve()
    expect(settledYet).toBe(false)

    gate.resolve()
    await first
    await settled
    expect(coordinator.isTransitioning(KEY_A)).toBe(false)
  })

  it('lets the other address of the same Member swap while one address is held', async () => {
    // The lock is held for one address, so a second address of that Member is
    // not "already transitioning": it starts and finishes on its own.
    const held = Promise.withResolvers<void>()
    const started: WorkspaceExecutionKey[] = []
    const executeTransition = vi.fn(async (key: WorkspaceExecutionKey, _plan: TeamTransitionPlan) => {
      started.push(key)
      if (key.workspaceId === KEY_A.workspaceId) await held.promise
    })
    const { agent } = fakeAgent()
    const coordinator = management({ agent, states: [idleState], executeTransition })

    const first = coordinator.requestRecycle(KEY_A, member)
    try {
      await coordinator.requestRecycle(KEY_B, member)
      // The second address ran to completion while the first is still in flight.
      expect(started.map(key => String(key.workspaceId))).toEqual(['workspace:a', 'workspace:b'])
      expect(coordinator.isTransitioning(KEY_B)).toBe(false)
      expect(coordinator.isTransitioning(KEY_A)).toBe(true)
    } finally {
      // Released on both paths: a held gate that outlives the assertion turns a
      // red into a timeout, and a timeout says nothing about the lock.
      held.resolve()
    }
    await first
    expect(coordinator.isTransitioning(KEY_A)).toBe(false)
  })

  it('settles the waiting address it was asked for, never the other one', async () => {
    const held = Promise.withResolvers<void>()
    const executeTransition = vi.fn(async (key: WorkspaceExecutionKey, _plan: TeamTransitionPlan) => {
      if (key.workspaceId === KEY_A.workspaceId) await held.promise
    })
    const { agent } = fakeAgent()
    const coordinator = management({ agent, states: [idleState], executeTransition })

    const first = coordinator.requestRecycle(KEY_A, member)
    let aSettled = false
    void coordinator.whenSettled(KEY_A).then(() => { aSettled = true })
    try {
      // The other address holds no swap at all, so its waiter resolves at once
      // and must not be mistaken for the first address having finished. The
      // bound is what makes a shared waiter bucket fail as an assertion instead
      // of hanging: a timeout would say nothing about which address woke whom.
      const other = await Promise.race([
        coordinator.whenSettled(KEY_B).then(() => 'settled' as const),
        new Promise<'pending'>(resolve => setTimeout(() => resolve('pending'), 100)),
      ])
      expect(other).toBe('settled')
      await Promise.resolve()
      expect(aSettled).toBe(false)
    } finally {
      held.resolve()
    }
    await first
    expect(aSettled).toBe(true)
  })

  it('answers a recovered intent from the state of the address that asks, not from the origin one', async () => {
    // The Host now hands the coordinator the address the recovered Session
    // belongs to. If it answered from the origin handle alone, the second
    // address's own parked intent would silently never be finished while the
    // origin stayed perfectly normal.
    const executeTransition = vi.fn((_key: WorkspaceExecutionKey, _plan: TeamTransitionPlan) => Promise.resolve())
    const { agent } = fakeAgent()
    const pendingB = { handoff: 'note', relatedFiles: [], toolCallId: 'call-b', resultSeq: 5, turn: 1, turnEndSeq: 8 }
    const coordinator = management({
      agent,
      states: [idleState],
      statesByAddress: new Map([['workspace:b', { ...idleState, pending: pendingB }]]),
      executeTransition,
    })

    coordinator.recoverPendingTransition(KEY_B, agent, SESSION_ID)
    await new Promise(resolve => setImmediate(resolve))

    expect((coordinator as unknown as { askedFor: WorkspaceExecutionKey[] }).askedFor).toEqual([KEY_B])
    expect(executeTransition).toHaveBeenCalledTimes(1)
    expect(executeTransition.mock.calls[0]![0]).toEqual(KEY_B)
    // The origin control stays green: the address that holds no intent swaps nothing.
    expect(coordinator.isTransitioning(KEY_A)).toBe(false)
    expect(executeTransition).toHaveBeenCalledTimes(1)
  })

  it('settles every waiter when the Host disposes the coordinator mid-swap', async () => {
    const gate = Promise.withResolvers<void>()
    const { agent } = fakeAgent()
    const coordinator = management({ agent, states: [idleState], executeTransition: () => gate.promise })

    void coordinator.requestRecycle(KEY_A, member)
    const settled = coordinator.whenSettled(KEY_A)
    coordinator.dispose()
    await settled
  })

  it('repairs exactly one quiet continuation per resolved, undelivered checkpoint', () => {
    const { agent, followed } = fakeAgent()
    const state: TeamContextState = {
      pending: null,
      checkpoints: [
        { checkpointRef: 'context-checkpoint-a', name: 'a', resultSeq: 1, turn: 1, turnEndSeq: 4 },
        { checkpointRef: 'context-checkpoint-b', name: 'b', resultSeq: 2, turn: 2, turnEndSeq: 5 },
        { checkpointRef: 'context-checkpoint-c', name: 'c', resultSeq: 3, turn: 3, turnEndSeq: -1 },
      ],
      continuations: [{ checkpointRef: 'context-checkpoint-b', deliveredSeq: 6 }],
    }
    const coordinator = management({ agent, states: [state] })

    coordinator.repairContinuations(KEY_A, agent, state)
    // A second repair in the same process never re-sends: the latch covers the
    // window before the delivery event lands in the log.
    coordinator.repairContinuations(KEY_A, agent, state)

    expect(followed.map(message => (message.content[0] as { readonly text: string }).text))
      .toEqual(['continuation:context-checkpoint-a'])
  })

  it('keeps a continuation latch per address, so one address repair does not silence the other', () => {
    const { agent, followed } = fakeAgent()
    const state: TeamContextState = {
      pending: null,
      checkpoints: [{ checkpointRef: 'context-checkpoint-x', name: 'x', resultSeq: 1, turn: 1, turnEndSeq: 4 }],
      continuations: [],
    }
    const coordinator = management({ agent, states: [state] })

    coordinator.repairContinuations(KEY_A, agent, state)
    coordinator.repairContinuations(KEY_B, agent, state)

    // The same checkpoint ref reaching a second address is that address's own
    // pending continuation, not a replay of the first one.
    expect(followed).toHaveLength(2)
  })
})