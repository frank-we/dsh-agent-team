import { originSessionFor } from '../helpers/member-session.ts'
/**
 * Reusable N02 pending-save scenario: build a real Team project/member over the
 * runner-neutral boot, occupy the running Member, deliver a real Team Thread
 * mention as a queued next-step notice, verify it is still pending (not claimed,
 * not a user/message, no target Adapter request) and flush with a real writer.
 *
 * Split into two phases so different journeys can compose them:
 *   - `drivePendingBarrier` reaches the save barrier and stops (no cold read);
 *   - `coldObserve` reads the two original mediums via the public readers.
 * `drivePendingSave` = barrier + coldObserve in the current process (M01).
 *
 * Runner-neutral (no Vitest import).
 */

import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { requestId, type GatedAdapter, type MemberBootResult } from './member-boot.ts'
import {
  readLedger,
  readSession,
  readInboxProjection,
  noticeIdForRef,
  hasUserMessage,
  typesOf,
  threadAnchorRefs,
  pendingIds,
  type RecordedEvent,
  type InboxState,
} from './durable-reader.ts'
import type { AgentTeamOperation } from '../../src/types.ts'

const tick = (): Promise<void> => new Promise<void>(resolve => { setTimeout(resolve, 0) })

function userMessage(text: string): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

export interface PendingBarrier {
  readonly projectRef: string
  readonly memberId: string
  readonly sessionId: string
  readonly targetMessageRef: string
  readonly threadRef: string
  readonly noticeId: string | undefined
  readonly liveEventTypes: string[]
  readonly liveOperationCount: number
  readonly livePending: boolean
  readonly liveUserMessage: boolean
  readonly targetAdapterRequests: number
  readonly setupAdapterRequests: number
  readonly flushAllTrue: boolean
  readonly flushParticipants: number
  /** The real prepared row's attempt facts, read before the barrier — the parent's freeze source. */
  readonly preparedAttempt?: Record<string, unknown>
  /** The real prepared row's admission plan, read before the barrier. */
  readonly preparedPlan?: {
    readonly phase: string
    readonly turn: number
    readonly step: number
    readonly sessionCutoffSeq: number
    readonly pendingMessageIds: readonly string[]
  }
}

export interface ClaimedRejectBarrier {
  readonly projectRef: string
  readonly memberId: string
  readonly sessionId: string
  readonly targetMessageRef: string
  readonly threadRef: string
  readonly noticeId: string | undefined
  readonly liveEventTypes: string[]
  readonly liveOperationCount: number
  readonly claimedObserved: boolean
  readonly liveUserMessage: boolean
  readonly liveBlockedTurnEnd: boolean
  readonly flushAllTrue: boolean
  readonly flushParticipants: number
}

export interface ColdObservation {
  readonly ledgerOperations: AgentTeamOperation[]
  readonly ledgerAnchorRefs: string[]
  readonly ledgerValid: boolean
  readonly coldEventTypes: string[]
  readonly coldInboxPending: boolean
  readonly coldUserMessage: boolean
  readonly coldNoticeId: string | undefined
  readonly committedSplicePending: boolean
}

export type PendingObservation = PendingBarrier & ColdObservation

/** Drive the target to a real next-step pending in a RUNNING Member and flush — the phase barrier. Does NOT dispose. */
export async function drivePendingBarrier(boot: MemberBootResult, adapter: GatedAdapter, tag: string, targetBody = 'pending target body'): Promise<PendingBarrier> {
  const { ctx, workspaceId } = boot
  const project = await ctx.agentTeam.createProject({
    requestId: requestId(`${tag}-project`), workspaceId, name: `N02 ${tag}`, description: 'process-fault durable boundary',
  })
  const projectRef = project.project.projectRef
  const member = await ctx.agentTeam.addMember({
    requestId: requestId(`${tag}-member`), workspaceId, handle: 'pending-worker', description: `N02 ${tag} worker`,
    presetId: 'team-member', projectRefs: [projectRef],
  })
  const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, member.status.member))!
  const sessionId = String(agent.session.id)

  agent.followup(userMessage('occupancy seed for the pending Member'))
  await adapter.started.promise
  const setupAdapterRequests = adapter.requests.length

  const thread = await ctx.agentTeam.startThread({
    requestId: requestId(`${tag}-thread`), workspaceId, projectRef, kind: 'discussion', body: `@pending-worker ${targetBody}`,
  })
  const targetMessageRef = thread.message.messageRef
  await tick()

  const liveEvents = agent.session.ownEvents() as unknown as RecordedEvent[]
  const noticeId = noticeIdForRef(liveEvents, targetMessageRef)
  const livePending = agent.inbox.nextStep.some(message => message.id === noticeId)
  const liveUserMessage = noticeId !== undefined && hasUserMessage(liveEvents, noticeId)
  const targetAdapterRequests = adapter.requests.filter(request => JSON.stringify(request).includes(targetBody)).length
  const setupCount = adapter.requests.length - targetAdapterRequests
  const operations = [...boot.storageDomain.get('agent_team')!.table('operations').entries()]
    .map(([, value]) => value as unknown as { sequence: number; kind: string; data: Record<string, unknown> })
    .sort((left, right) => left.sequence - right.sequence)
  const liveOperationCount = operations.length
  // The real prepared row the occupancy request wrote before this barrier: the
  // parent freezes the attempt facts and the admission plan from THIS row, so
  // the recovery-side evidence can be judged against facts that predate it.
  const preparedOperation = [...operations].reverse()
    .find(operation => operation.kind === 'team/route-admission-prepared')
  const preparedAttempt = preparedOperation?.data.attempt as Record<string, unknown> | undefined
  const preparedPlan = preparedOperation === undefined ? undefined : {
    phase: String(preparedOperation.data.phase),
    turn: Number(preparedOperation.data.turn),
    step: Number(preparedOperation.data.step),
    sessionCutoffSeq: Number(preparedOperation.data.sessionCutoffSeq),
    pendingMessageIds: [...(preparedOperation.data.pendingMessageIds as readonly string[])],
  }

  let flushParticipants = 0
  const offFlush = ctx.on('session/flush', () => { flushParticipants += 1 })
  const flushAllTrue = await ctx.sessions.flush(agent.session)
  offFlush()

  return {
    projectRef, memberId: String(member.status.member.memberId), sessionId, targetMessageRef,
    threadRef: thread.thread.threadRef, noticeId,
    liveEventTypes: typesOf(liveEvents), liveOperationCount, livePending: livePending && !!noticeId, liveUserMessage,
    targetAdapterRequests, setupAdapterRequests: setupCount, flushAllTrue, flushParticipants,
    ...(preparedAttempt === undefined || preparedPlan === undefined ? {} : { preparedAttempt, preparedPlan }),
  }
}

/** Cold-read the two original mediums and the shipped `inbox` projection via public readers. */
export async function coldObserve(boot: MemberBootResult, sessionId: string, targetMessageRef: string, noticeId: string | undefined): Promise<ColdObservation> {
  const ledger = await readLedger(boot.ledgerSqlitePath!)
  let ledgerValid = false
  try { ledger.ledger.validate(); ledgerValid = true } catch { ledgerValid = false }
  const session = await readSession(join(boot.root, 'sessions'), sessionId as never)
  const projection = await readInboxProjection(session.events as never, session.header, session.inheritedEventCount)
  const inbox: InboxState | undefined = projection.inbox
  const coldPending = pendingIds(inbox).has(noticeId ?? '')
  const coldUserMessage = noticeId !== undefined && hasUserMessage(session.events, noticeId)
  const coldNotice = noticeIdForRef(session.events, targetMessageRef)
  const committedSplicePending = session.events.some(event => event.type === 'agent/inbox/spliced'
    && (event.data as unknown as { inserted?: ReadonlyArray<{ id?: string }> }).inserted?.some(message => message.id === noticeId))
  const observation: ColdObservation = {
    ledgerOperations: ledger.operations, ledgerAnchorRefs: threadAnchorRefs(ledger.operations), ledgerValid,
    coldEventTypes: typesOf(session.events), coldInboxPending: coldPending, coldUserMessage, coldNoticeId: coldNotice, committedSplicePending,
  }
  await ledger.dispose()
  await session.dispose()
  await projection.dispose()
  return observation
}

/** Full current-process journey (M01): barrier + cold read. */
export async function drivePendingSave(boot: MemberBootResult, adapter: GatedAdapter, tag: string, targetBody = 'pending target body'): Promise<PendingObservation> {
  const barrier = await drivePendingBarrier(boot, adapter, tag, targetBody)
  const cold = await coldObserve(boot, barrier.sessionId, barrier.targetMessageRef, barrier.noticeId)
  return { ...barrier, ...cold }
}

/**
 * Drive a real Team Thread mention into an IDLE Member whose next step is rejected
 * at `agent/pre-step`, so the claimed notice leaves the inbox without admission,
 * then flush with a real writer — the phase barrier for M03. Does NOT dispose.
 */
export async function driveClaimedRejectBarrier(boot: MemberBootResult, tag: string, targetBody = 'rejected target body'): Promise<ClaimedRejectBarrier> {
  const { ctx, workspaceId } = boot
  const project = await ctx.agentTeam.createProject({
    requestId: requestId(`${tag}-project`), workspaceId, name: `N02 ${tag}`, description: 'process-fault claimed rejection',
  })
  const projectRef = project.project.projectRef
  const member = await ctx.agentTeam.addMember({
    requestId: requestId(`${tag}-member`), workspaceId, handle: 'reject-worker', description: `N02 ${tag} rejecter`,
    presetId: 'team-member', projectRefs: [projectRef],
  })
  const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, member.status.member))!
  const sessionId = String(agent.session.id)

  const claimedIds: string[] = []
  const offClaim = ctx.on('agent/inbox/claimed', ({ agent: subject, message }) => { if (subject === agent) claimedIds.push(message.id) })
  let rejected = false
  const offReject = ctx.on('agent/pre-step', async ({ agent: subject }, next) => {
    if (subject !== agent || rejected) return next()
    rejected = true
    return { kind: 'reject' as const }
  })
  const thread = await ctx.agentTeam.startThread({
    requestId: requestId(`${tag}-thread`), workspaceId, projectRef, kind: 'discussion', body: `@reject-worker ${targetBody}`,
  })
  const targetMessageRef = thread.message.messageRef
  await agent.whenIdle()
  offReject()

  const liveEvents = agent.session.ownEvents() as unknown as RecordedEvent[]
  const noticeId = noticeIdForRef(liveEvents, targetMessageRef)
  const claimedObserved = noticeId !== undefined && claimedIds.includes(noticeId)
  const liveUserMessage = noticeId !== undefined && hasUserMessage(liveEvents, noticeId)
  const turnEnd = liveEvents.find(event => event.type === 'turn/end')
  const liveBlockedTurnEnd = (turnEnd?.data as { reason?: { kind?: string } } | undefined)?.reason?.kind === 'blocked'
  const liveOperationCount = [...boot.storageDomain.get('agent_team')!.table('operations').entries()].length

  let flushParticipants = 0
  const offFlush = ctx.on('session/flush', () => { flushParticipants += 1 })
  const flushAllTrue = await ctx.sessions.flush(agent.session)
  offFlush()
  offClaim()

  return {
    projectRef, memberId: String(member.status.member.memberId), sessionId, targetMessageRef, threadRef: thread.thread.threadRef, noticeId,
    liveEventTypes: typesOf(liveEvents), liveOperationCount, claimedObserved, liveUserMessage, liveBlockedTurnEnd, flushAllTrue, flushParticipants,
  }
}
