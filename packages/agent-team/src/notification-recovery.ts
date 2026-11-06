/**
 * Cross-process trusted recovery: rederive the two notification lanes' delivery
 * bookkeeping from the durable Session prefix before the first wake of a fresh
 * process. The Team ledger stays the only authority for what is unread — this
 * fold reads the Session's persisted evidence of what a previous process
 * *presented*, so a restart neither re-sends an admitted notice whose facts sit
 * inside a trusted cutoff nor invents coverage for a batch that never reached
 * request input.
 *
 * Three stages, mutually exclusive per notice, in evidence order:
 *   - **pending** — the notice sits in the durable inbox projection (spliced
 *     in, never claimed): queue evidence only.
 *   - **claimed** — a non-cancel splice removed it and no `user/message`
 *     followed: taken for a step that may never have run. Rejected pre-steps,
 *     cancels and hard kills land here; no admission evidence exists.
 *   - **admitted** — a `user/message` carrying the same message id reached the
 *     log: request-input evidence, still not proof of remote processing or a
 *     read.
 *
 * The batch digest a notice binds (`NoticeSourceBinding.batch`) identifies the
 * fact set its delivery attempt answered, so a queued or admitted notice
 * attests that fact set either way; only the stage tells whether it was
 * presented or merely will be. Every fact here comes from the Session log
 * alone. Nothing writes the ledger, changes an operation delta, or needs a
 * rules version: recovery is a runtime rederivation.
 * @module @contexera/dsh-agent-team/notification-recovery
 */

import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { NotificationLane } from './notification-lanes.ts'
import { isAgentTeamSource } from './context-source.ts'
import { TEAM_INBOX_NOTICE_SUMMARY } from './context-projection.ts'
import { noticeSourceOf, type NoticeSourceBinding, type TeamMessageSurface } from './surface-visibility.ts'

/** One persisted Team notice with its immutable delivery contract, read from the durable log. */
export interface PersistedNotice {
  readonly messageId: string
  readonly binding: NoticeSourceBinding
}

/** One lane's rederived delivery bookkeeping for a fresh process. */
export interface LaneRecovery {
  /**
   * The batch digest of the newest notice the prefix shows queued or admitted
   * on this lane — the fact set its delivery attempt answered. `undefined`
   * when the lane holds no such notice: nothing attests presentation, and the
   * fresh process must not stand its rederivation down.
   */
  readonly batch: string | undefined
  /** Whether that newest notice was admitted (presented) rather than still queued. */
  readonly presented: boolean
  /**
   * Whether the newest notice's outcome is settled: a queued notice always is
   * (it still rides toward presentation), an admitted one only when a
   * completed turn consumed it afterwards. An admitted notice whose turn
   * ended in error, was blocked, aborted, or never ended is the unknown
   * window — request input happened, but nothing proves what it produced, so
   * the caller may spend the activation's one bounded hint instead of
   * standing down.
   */
  readonly settled: boolean
  /** Every admitted notice on this lane, oldest first. */
  readonly admitted: readonly PersistedNotice[]
  /** Every still-queued notice on this lane, oldest first. */
  readonly pending: readonly PersistedNotice[]
  /** Message ids claimed from the queue and never admitted — the lost-claim window. */
  readonly claimed: readonly string[]
  /** The newest admitted notice's `user/message` time: the wake anchor the dead process would have kept. */
  readonly lastWakeMs: number | undefined
}

/** Both lanes' rederived bookkeeping. */
export interface RecoveryFold {
  readonly timely: LaneRecovery
  readonly ordinary: LaneRecovery
}

/** Whether one user message is a Team Inbox notice: the only surface a delivery contract binds onto. */
export function isInboxNoticeMessage(message: Pick<UserMessage, 'source'>): boolean {
  const source = message.source
  return isAgentTeamSource(source) && source.form === 'notice' && source.summary === TEAM_INBOX_NOTICE_SUMMARY
}

/** The all-or-nothing delivery contract a queued or admitted notice carries, or `undefined` when it binds none. */
export function noticeBindingOf(message: Pick<UserMessage, 'source'>): NoticeSourceBinding | undefined {
  if (!isInboxNoticeMessage(message)) return undefined
  const facts = (message.source as { teamFacts?: TeamMessageSurface }).teamFacts
  if (facts === undefined) return undefined
  return noticeSourceOf(facts)
}

/** The durable log shapes the fold consumes: one event's type, position, writer timestamp and data. */
export interface RecoveryLogEvent {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly data: unknown
}

/**
 * Fold one Session's whole event log into both lanes' recovery bookkeeping.
 * The log must be the Session's complete slice from `seq 0` — a truncated or
 * partial prefix is caller-visible, not silently folded: pass what the stored
 * reader returned and let the caller decide what an unreadable tail means.
 *
 * Claims are told from cancels by the splice's outcome field: a claim writes
 * `removedCount` with no `outcome`, a cancel writes `outcome: 'canceled'`, so
 * a removal without that outcome is the claim stage.
 */
export function foldNotificationRecovery(events: readonly RecoveryLogEvent[]): RecoveryFold {
  const admitted = new Map<NotificationLane, PersistedNotice[]>()
  const pending = new Map<NotificationLane, PersistedNotice[]>()
  const lists: Record<'next-step' | 'next-turn', PersistedNotice[]> = { 'next-step': [], 'next-turn': [] }
  // A claim removes the notice from the durable queue before the request
  // assembly appends its `user/message`, so admission rescues from here: the
  // claim stage is only final when no admission ever follows.
  const claimedQueue = new Map<string, PersistedNotice>()
  const claimed: { timely: string[]; ordinary: string[] } = { timely: [], ordinary: [] }
  const admittedSeq = new Map<NotificationLane, number>()
  let lastCompletedTurnSeq = -1
  const lastWake = new Map<NotificationLane, number>()
  for (const event of events) {
    if (event.type === 'agent/inbox/spliced') {
      const splice = spliceShape(event.data)
      if (splice === undefined) continue
      // Removals come from the position the splice names, exactly as the
      // durable inbox projection applies them; the event itself never lists
      // what it removed.
      const removed = lists[splice.target].slice(splice.start, splice.start + splice.removedCount)
      lists[splice.target] = lists[splice.target].toSpliced(splice.start, splice.removedCount, ...splice.inserted)
      for (const notice of removed) {
        const list = pending.get(notice.binding.lane)
        const index = list?.findIndex(entry => entry.messageId === notice.messageId) ?? -1
        if (list !== undefined && index >= 0) list.splice(index, 1)
        if (splice.canceled) continue
        claimedQueue.set(notice.messageId, notice)
        claimed[notice.binding.lane].push(notice.messageId)
      }
      for (const notice of splice.inserted) {
        const list = pending.get(notice.binding.lane) ?? []
        list.push(notice)
        pending.set(notice.binding.lane, list)
        // A spliced-back notice (a rejected pre-step re-queued by a retry) is
        // pending again, not a lost claim.
        const claimList = claimed[notice.binding.lane]
        const claimIndex = claimList.indexOf(notice.messageId)
        if (claimIndex >= 0) claimList.splice(claimIndex, 1)
        claimedQueue.delete(notice.messageId)
      }
      continue
    }
    if (event.type === 'user/message') {
      const data = event.data as { id?: unknown }
      if (typeof data.id !== 'string') continue
      const located = (['next-step', 'next-turn'] as const).map(target => {
        const index = lists[target].findIndex(entry => entry.messageId === data.id)
        return { target, index, notice: index >= 0 ? lists[target][index] : undefined }
      }).find(entry => entry.index >= 0)
      const notice = located?.notice ?? claimedQueue.get(data.id)
      if (notice === undefined) continue
      if (located !== undefined && located.index >= 0) lists[located.target] = lists[located.target].toSpliced(located.index, 1)
      claimedQueue.delete(data.id)
      const claimList = claimed[notice.binding.lane]
      const claimIndex = claimList.indexOf(data.id)
      if (claimIndex >= 0) claimList.splice(claimIndex, 1)
      const pendingList = pending.get(notice.binding.lane)
      const pendingIndex = pendingList?.findIndex(entry => entry.messageId === data.id) ?? -1
      if (pendingList !== undefined && pendingIndex >= 0) pendingList.splice(pendingIndex, 1)
      const admittedList = admitted.get(notice.binding.lane) ?? []
      admittedList.push(notice)
      admitted.set(notice.binding.lane, admittedList)
      admittedSeq.set(notice.binding.lane, event.seq)
      const wake = lastWake.get(notice.binding.lane)
      if (wake === undefined || event.time > wake) lastWake.set(notice.binding.lane, event.time)
      continue
    }
    if (event.type === 'turn/end' && (event.data as { reason?: { kind?: unknown } } | undefined)?.reason?.kind === 'completed') {
      if (event.seq > lastCompletedTurnSeq) lastCompletedTurnSeq = event.seq
      continue
    }
  }
  const lane = (name: NotificationLane): LaneRecovery => {
    const pendingNotices = pending.get(name) ?? []
    const admittedNotices = admitted.get(name) ?? []
    const newestPending = pendingNotices.at(-1)
    const newestAdmitted = admittedNotices.at(-1)
    // A queued notice still rides toward presentation, so it outranks an older
    // admitted one when both name the lane: its batch is the fact set the next
    // request answers, and its outcome is settled by that queue position.
    const newest = newestPending ?? newestAdmitted
    const newestAdmittedSeq = admittedSeq.get(name)
    return {
      batch: newest?.binding.batch,
      presented: newest !== undefined && newestPending === undefined,
      settled: newestPending !== undefined || (newestAdmittedSeq !== undefined && lastCompletedTurnSeq > newestAdmittedSeq),
      admitted: admittedNotices,
      pending: pendingNotices,
      claimed: claimed[name],
      lastWakeMs: lastWake.get(name),
    }
  }
  return { timely: lane('timely'), ordinary: lane('ordinary') }
}

interface SpliceShape {
  readonly target: 'next-step' | 'next-turn'
  readonly start: number
  readonly removedCount: number
  readonly inserted: readonly PersistedNotice[]
  readonly canceled: boolean
}

/** Reads one splice event's shape without trusting its contents: malformed records are skipped, not folded. */
function spliceShape(data: unknown): SpliceShape | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const { target, start, removedCount, inserted, outcome } = data as {
    readonly target?: unknown
    readonly start?: unknown
    readonly removedCount?: unknown
    readonly inserted?: unknown
    readonly outcome?: unknown
  }
  if (target !== 'next-step' && target !== 'next-turn') return undefined
  if (typeof start !== 'number' || !Number.isInteger(start) || start < 0) return undefined
  if (!Array.isArray(inserted)) return undefined
  const notices: PersistedNotice[] = []
  for (const item of inserted) {
    if (typeof item !== 'object' || item === null) continue
    const { id, source } = item as { readonly id?: unknown; readonly source?: unknown }
    if (typeof id !== 'string') continue
    const binding = noticeBindingOf({ source } as Pick<UserMessage, 'source'>)
    if (binding !== undefined) notices.push({ messageId: id, binding })
  }
  return {
    target,
    start,
    removedCount: typeof removedCount === 'number' && Number.isInteger(removedCount) && removedCount > 0 ? removedCount : 0,
    inserted: notices,
    canceled: outcome === 'canceled',
  }
}
