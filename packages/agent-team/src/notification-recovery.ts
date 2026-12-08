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
import { noticeSourceOf, renderedBodyIdentitiesOf, type NoticeSourceBinding, type RenderedBodyIdentity, type TeamMessageSurface } from './surface-visibility.ts'

/** One persisted Team notice with its immutable delivery contract, read from the durable log. */
export interface PersistedNotice {
  readonly messageId: string
  readonly binding: NoticeSourceBinding
  /** The pairs this notice rendered. */
  readonly bodies: readonly RenderedBodyIdentity[]
}

/** One lane's rederived delivery bookkeeping for a fresh process. */
export interface LaneRecovery {
  /**
   * The batch digest of the newest notice the prefix shows queued or admitted
   * on this lane — the fact set its delivery attempt answered. `undefined`
   * when the lane holds no such notice: nothing attests presentation, and the
   * fresh process must not stand its rederivation down. Also `undefined` when
   * the queue was poisoned by a record the real projection would reject: the
   * batch is withheld with `settled`, so no coverage may be seeded from it.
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
  /** Bodies an admitted notice on this lane presented; queue evidence never qualifies. */
  readonly presentedBodies: readonly RenderedBodyIdentity[]
  /** The newest admitted notice's `user/message` time: the wake anchor the dead process would have kept. */
  readonly lastWakeMs: number | undefined
  /**
   * The immutable delivery contract of the notice whose batch this lane
   * stands on: the exact rendered refs, the hint cutoff and the omission
   * debt, so a successor constrains the answered range instead of covering
   * a whole plan. Undefined when no notice attests the lane.
   */
  readonly source: NoticeSourceBinding | undefined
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
  // The full durable queue, position-faithful: every slot the projection
  // holds, whether or not it carries a Team notice. Splices apply to these
  // lists exactly as the durable projection applies them — filtering to
  // notices first would shift every position a non-notice entry occupies.
  const lists: Record<'next-step' | 'next-turn', QueueSlot[]> = { 'next-step': [], 'next-turn': [] }
  // Every identity the durable queues hold, for the projection's duplicate gate.
  const queuedIds = new Set<string>()
  // A claim removes the notice from the durable queue before the request
  // assembly appends its `user/message`, so admission rescues from here: the
  // claim stage is only final when no admission ever follows.
  const claimedQueue = new Map<string, PersistedNotice>()
  const claimed: { timely: string[]; ordinary: string[] } = { timely: [], ordinary: [] }
  /** Admission position per notice, for request-evidence settlement. */
  const admissionSeq = new Map<string, number>()
  /** The trusted wake anchor per lane: the time of the newest admitted notice by log position, never a wall-clock maximum. */
  const wakeAnchor = new Map<NotificationLane, { readonly seq: number; readonly time: number }>()
  /** Positions of events the loop appends only when a request was built and streamed. */
  const requestEvidenceSeq: number[] = []
  // Which turn each admission belongs to: the turn open at the admission's
  // position. Only that turn's own completed end settles the notice — a later
  // unrelated turn says nothing about it.
  const admittedTurn = new Map<string, number>()
  const openTurns: number[] = []
  const completedTurnEnds: Array<{ startSeq: number; endSeq: number }> = []
  let turnStartSeq = -1
  const lastWake = new Map<NotificationLane, number>()
  // One untrustworthy record poisons the queue reconstruction: the fold
  // cannot know where the real positions are, so no coverage may be seeded
  // from it.
  let untrustedQueue = false
  for (const event of events) {
    if (event.type === 'turn/start') {
      turnStartSeq = event.seq
      openTurns.push(event.seq)
      continue
    }
    if (event.type === 'turn/end') {
      const reason = (event.data as { reason?: { kind?: unknown } } | undefined)?.reason?.kind
      const startSeq = openTurns.pop() ?? turnStartSeq
      if (reason === 'completed') {
        completedTurnEnds.push({ startSeq, endSeq: event.seq })
      }
      continue
    }
    if (event.type === 'agent/inbox/spliced') {
      // Same-source validation as the durable inbox projection: safe
      // integers, in-range positions, and no duplicate identity across the
      // two queues. A record the real projection would reject cannot be
      // trusted by the fold either — it marks the queue untrusted, and an
      // untrusted lane withholds the two projections that could stand
      // coverage down (`batch` and `settled`), so no coverage may stand on
      // it. The fold itself keeps folding later records: they feed only the
      // claimed/admitted diagnostics and the cooldown anchor.
      const splice = spliceShape(event.data, lists['next-step'].length, lists['next-turn'].length, queuedIds)
      if (splice === undefined) {
        untrustedQueue = true
        continue
      }
      // Removals come from the position the splice names, exactly as the
      // durable inbox projection applies them; the event itself never lists
      // what it removed.
      const removed = lists[splice.target].slice(splice.start, splice.start + splice.removedCount)
      lists[splice.target] = lists[splice.target].toSpliced(splice.start, splice.removedCount, ...splice.inserted)
      for (const slot of removed) queuedIds.delete(slot.id)
      for (const slot of splice.inserted) queuedIds.add(slot.id)
      for (const slot of removed) {
        if (slot.notice === undefined) continue
        const notice = slot.notice
        const list = pending.get(notice.binding.lane)
        const index = list?.findIndex(entry => entry.messageId === notice.messageId) ?? -1
        if (list !== undefined && index >= 0) list.splice(index, 1)
        // A splice that both removes and inserts is an in-place replacement:
        // the successor notice carries the facts, so the removed one is queue
        // history, not a claim awaiting admission.
        if (splice.canceled || splice.inserted.length > 0) continue
        claimedQueue.set(notice.messageId, notice)
        claimed[notice.binding.lane].push(notice.messageId)
      }
      for (const slot of splice.inserted) {
        const notice = slot.notice
        if (notice !== undefined) {
          const list = pending.get(notice.binding.lane) ?? []
          list.push(notice)
          pending.set(notice.binding.lane, list)
          const claimList = claimed[notice.binding.lane]
          const claimIndex = claimList.indexOf(notice.messageId)
          if (claimIndex >= 0) claimList.splice(claimIndex, 1)
          claimedQueue.delete(notice.messageId)
        }
      }
      continue
    }
    if (event.type === 'assistant/message' || event.type === 'assistant/attempt'
      || event.type === 'tool/call' || event.type === 'tool/result') {
      requestEvidenceSeq.push(event.seq)
      continue
    }
    if (event.type === 'user/message') {
      const data = event.data as { id?: unknown }
      if (typeof data.id !== 'string') continue
      const claimedNotice = claimedQueue.get(data.id)
      const located = (['next-step', 'next-turn'] as const).map(target => {
        const index = lists[target].findIndex(slot => slot.id === data.id)
        return { target, index, slot: index >= 0 ? lists[target][index] : undefined }
      }).find(entry => entry.index >= 0)
      const notice = located?.slot?.notice ?? claimedNotice
      if (notice === undefined) continue
      // The notice admitted at this position; the request-input evidence the
      // loop appends when it assembles the request settles the question of
      // real presentation, checked after the whole prefix is folded.
      admissionSeq.set(data.id, event.seq)
      if (located !== undefined && located.index >= 0) {
        lists[located.target] = lists[located.target].toSpliced(located.index, 1)
        queuedIds.delete(located.slot!.id)
      }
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
      // The admission belongs to the turn open at this position; that turn's
      // own completed end is the only one that can settle it.
      admittedTurn.set(data.id, turnStartSeq)
      // The anchor is the newest admitted notice by log position: a later
      // event with a smaller wall-clock stamp is still the later wake, and
      // wall-clock order never decides fact order.
      const laneWake = wakeAnchor.get(notice.binding.lane)
      if (laneWake === undefined || event.seq > laneWake.seq) wakeAnchor.set(notice.binding.lane, { seq: event.seq, time: event.time })
      continue
    }
  }
  const hasRequestEvidenceAfter = (noticeId: string): boolean => {
    const at = admissionSeq.get(noticeId)
    if (at === undefined) return false
    return requestEvidenceSeq.some(seq => seq > at)
  }
  const lane = (name: NotificationLane): LaneRecovery => {
    const pendingNotices = pending.get(name) ?? []
    // Only a notice with real request input after its admission counts as
    // admitted: a user append alone does not prove the request was ever
    // assembled, so such a notice stays in the unknown window.
    const admittedNotices = (admitted.get(name) ?? []).filter(notice => hasRequestEvidenceAfter(notice.messageId))
    const newestPending = pendingNotices.at(-1)
    const newestAdmitted = admittedNotices.at(-1)
    // A queued notice still rides toward presentation, so it outranks an
    // admitted one when both name the lane: its batch is the fact set the
    // next request answers, and its outcome is settled by that queue
    // position. An admitted notice settles only when its OWN turn ended
    // completed — a turn that failed, was blocked, or never ended leaves the
    // unknown window open no matter what later turns did.
    const newest = newestPending ?? newestAdmitted
    const newestTurn = newest === undefined ? undefined : admittedTurn.get(newest.messageId)
    const ownTurnSettled = newestTurn !== undefined
      && completedTurnEnds.some(end => end.startSeq === newestTurn && end.endSeq > newestTurn)
    return {
      batch: untrustedQueue ? undefined : newest?.binding.batch,
      presented: newest !== undefined && newestPending === undefined,
      settled: !untrustedQueue && (newestPending !== undefined || (newestAdmitted !== undefined && ownTurnSettled)),
      admitted: admittedNotices,
      presentedBodies: admittedNotices.flatMap(notice => notice.bodies),
      pending: pendingNotices,
      claimed: claimed[name],
      lastWakeMs: wakeAnchor.get(name)?.time,
      source: newest?.binding,
    }
  }
  return { timely: lane('timely'), ordinary: lane('ordinary') }
}

interface QueueSlot {
  readonly id: string
  readonly notice?: PersistedNotice
}
interface SpliceShape {
  readonly target: 'next-step' | 'next-turn'
  readonly start: number
  readonly removedCount: number
  readonly inserted: readonly QueueSlot[]
  readonly canceled: boolean
}

/** Reads one splice event's shape without trusting its contents: a record the fold cannot position is reported malformed, never folded. */
function spliceShape(data: unknown, nextStepLength: number, nextTurnLength: number, queuedIds: ReadonlySet<string>): SpliceShape | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const { target, start, removedCount, inserted, outcome } = data as {
    readonly target?: unknown
    readonly start?: unknown
    readonly removedCount?: unknown
    readonly inserted?: unknown
    readonly outcome?: unknown
  }
  if (target !== 'next-step' && target !== 'next-turn') return undefined
  // The durable projection's own gate: every count a safe integer, the
  // positions inside the target queue, and no identity that a queue already
  // holds.
  if (typeof start !== 'number') return undefined
  const removals = typeof removedCount === 'number' ? removedCount : 0
  if (!Number.isSafeInteger(start) || start < 0 || start > (target === 'next-step' ? nextStepLength : nextTurnLength)) return undefined
  if (!Number.isSafeInteger(removals) || removals < 0 || start + removals > (target === 'next-step' ? nextStepLength : nextTurnLength)) return undefined
  if (!Array.isArray(inserted)) return undefined
  const slots: QueueSlot[] = []
  for (const item of inserted) {
    // An entry without identity breaks every later position in this list, so
    // the record is malformed as a whole rather than folded with a gap.
    if (typeof item !== 'object' || item === null) return undefined
    const { id, source } = item as { readonly id?: unknown; readonly source?: unknown }
    if (typeof id !== 'string') return undefined
    if (queuedIds.has(id)) return undefined // an identity the durable queue already holds
    const binding = noticeBindingOf({ source } as Pick<UserMessage, 'source'>)
    const teamFacts = (source as { teamFacts?: TeamMessageSurface } | undefined)?.teamFacts
    const bodies = teamFacts === undefined ? [] : renderedBodyIdentitiesOf(teamFacts) ?? []
    slots.push({ id, ...(binding === undefined ? {} : { notice: { messageId: id, binding, bodies } }) })
  }
  return { target, start, removedCount: removals, inserted: slots, canceled: outcome === 'canceled' }
}
