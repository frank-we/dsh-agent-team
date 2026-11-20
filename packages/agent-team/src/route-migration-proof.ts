import { toolPairingBalancedAfter, toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction'
import { Session } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader, SessionId, SessionLogOffset, SessionMessageProjection, SessionSeq } from '@deepseek-ai/dsh-session'
import type { StoredSessionReadResult } from './stored-session-reader.ts'
import type { AgentTeamModelSelection } from './types.ts'
import type { MemberRouteAttemptView } from './member-route-admission.ts'

/**
 * One complete read of a Member Session's original durable medium, as the
 * transaction proof consumes it (§18.9). The proof never folds a live Session's
 * append buffer: the medium owns the transaction facts, and a read the seam
 * refuses leaves nothing provable.
 */
export interface RouteTransactionSource {
  readonly sessionId: SessionId
  readonly header: SessionHeader
  readonly inheritedEventCount: SessionLogOffset
  /** The complete stored log, dense from seq 0 — the inherited prefix included. */
  readonly events: readonly SessionEvent[]
  /** The message interpreters the reading context installs; missing ones refuse the rebuild. */
  readonly projections: readonly SessionMessageProjection[]
}


/**
 * One stored read as the proof's source, told apart from a read that failed: a
 * read the seam refused carries the reader's own failure kind and detail, and a
 * read an owner withdrew carries no reason at all (§18.11).
 */
export type RouteTransactionSourceResult =
  | { readonly ok: true; readonly source: RouteTransactionSource }
  | { readonly ok: false; readonly reason?: string }


/** One stored read as the proof's source; a read that failed proves nothing. */
export function transactionSourceOf(
  sessionId: SessionId,
  read: StoredSessionReadResult,
  projections: readonly SessionMessageProjection[],
): RouteTransactionSource | undefined {
  if (!read.ok) return undefined
  const { header, inheritedEventCount, events } = read.inspection
  return { sessionId, header, inheritedEventCount, events, projections }
}

/**
 * The complete Session as it stood at the attempt's cut, rebuilt from the
 * original medium through the public constructor (§18.9): every event before
 * the cut — the fork-inherited prefix included — replayed by the canonical
 * surface fold the Session package itself owns. There is no second surface
 * authority here, so an inherited node is a node exactly as the official
 * constructor sees it, and a missing message interpreter, a non-dense log, or
 * an inherited prefix that overruns the cut rebuilds nothing at all.
 */
function cutoffSessionOf(source: RouteTransactionSource, cutoffSeq: number): Session | undefined {
  if (!Number.isSafeInteger(cutoffSeq) || cutoffSeq < 0) return undefined
  if (source.inheritedEventCount < 0 || source.inheritedEventCount > cutoffSeq) return undefined
  const prefix = source.events.filter(event => event.seq < cutoffSeq)
  // The prefix is the log from seq 0: a short or non-dense read is not the
  // history this attempt cut into.
  if (prefix.length !== cutoffSeq) return undefined
  if (prefix.some((event, index) => event.seq !== index)) return undefined
  try {
    return Session.create(source.sessionId, prefix, source.header, source.inheritedEventCount, source.projections)
  } catch {
    // A missing projection or an event the constructor refuses: unknown, never a guess.
    return undefined
  }
}

/**
 * The one complete successful compaction transaction one migration attempt
 * really committed (§18.2-3/§18.9): a numbered owner turn opening after the cut,
 * the one summary it produced, the checkpoint replacement immediately following
 * it, and a clean close. The history the transaction compacted is proved
 * against the Session as the original medium held it before the cut — the span,
 * the summary's own list, and both tool-pairing cuts on that complete surface —
 * so a span the log never placed there proves nothing. A failed or partial
 * transaction, a second candidate, a refused read, or a label the medium does
 * not hold is unknown, and unknown never re-sends anything.
 */
export function migrationTransactionOf(
  source: RouteTransactionSource,
  view: MemberRouteAttemptView,
): { readonly compactionId: string; readonly startSeq: number; readonly endSeq: number } | undefined {
  if (view.phase !== 'migration') return undefined
  // The range the attempt claimed before its effect ran is part of the proof: a
  // migration whose prepared record does not name the history it compacted has no
  // transaction to identify, whatever the medium holds.
  if (view.range === undefined) return undefined
  if (view.attempt.sessionId !== source.sessionId) return undefined
  const events = source.events
  const cutoffSeq = view.sessionCutoffSeq
  const approved = [view.attempt.route, view.attempt.fromRoute].filter((route): route is AgentTeamModelSelection => route !== undefined)
  // The complete Session at the cut, and the span this attempt's range names
  // inside it: both endpoints must be positions of that surface, in the order
  // the surface placed them.
  const cutoffSession = cutoffSessionOf(source, cutoffSeq)
  if (cutoffSession === undefined) return undefined
  const from = cutoffSession.surface.nodes.indexOf(view.range.startSeq as SessionSeq)
  const to = cutoffSession.surface.nodes.indexOf(view.range.endSeq as SessionSeq)
  if (from === -1 || to === -1 || from > to) return undefined
  const span = cutoffSession.surface.nodes.slice(from, to + 1)
  // The protected head the engine never compacts: a `system/message` holding
  // surface node 0 stays outside the span (region.ts's own rule, over the same
  // rebuilt surface).
  const head = events.find(event => event.seq === cutoffSession.surface.nodes[0])
  if (head?.type === 'system/message' && span.includes(cutoffSession.surface.nodes[0]!)) return undefined
  // Both cuts of that span on the complete cutoff surface. The official balance
  // carries unanswered tool calls forward from the surface's start, so a call
  // opened before the span and closed inside it — or one left open across
  // either edge — is exactly what these two checks refuse.
  try {
    if (!toolPairingBalancedBefore(cutoffSession, span[0]!)) return undefined
    if (!toolPairingBalancedAfter(cutoffSession, span[span.length - 1]!)) return undefined
  } catch {
    return undefined
  }
  let claimed: { readonly compactionId: string; readonly startSeq: number; readonly endSeq: number } | undefined
  for (const start of events) {
    if (start.type !== 'compaction/start' || start.seq < cutoffSeq) continue
    const startData = start.data as { readonly compactionId?: unknown; readonly turn?: unknown }
    // A numbered owner turn, not a standalone manual transaction between turns.
    if (typeof startData.compactionId !== 'string' || startData.compactionId === '') continue
    if (typeof startData.turn !== 'number' || startData.turn !== view.turn) continue
    const end = events.find(event => event.type === 'compaction/end' && event.seq > start.seq
      && (event.data as { readonly compactionId?: unknown }).compactionId === startData.compactionId)
    // A failed close is a failed transaction, written once per failed attempt.
    if (end === undefined || (end.data as { readonly error?: unknown }).error !== undefined) continue
    // Exactly one summary belongs to this transaction: a second one is a second
    // summarization nobody proved, not an extra copy of the same fact.
    const summaries = events.filter(event => event.type === 'compaction/summary' && event.seq > start.seq && event.seq < end.seq
      && (event.data as { readonly compactionId?: unknown }).compactionId === startData.compactionId)
    if (summaries.length !== 1) continue
    const summary = summaries[0]!
    const summaryData = summary.data as {
      readonly summary?: readonly unknown[]; readonly provider?: unknown; readonly model?: unknown
      readonly shadowedRange?: { readonly start?: unknown; readonly end?: unknown }
      readonly shadowedSeqs?: readonly unknown[]
    }
    if (!Array.isArray(summaryData.summary) || summaryData.summary.length === 0) continue
    const shadowed = summaryData.shadowedRange
    if (shadowed === undefined || typeof shadowed.start !== 'number' || typeof shadowed.end !== 'number') continue
    if (shadowed.start !== view.range.startSeq || shadowed.end !== view.range.endSeq) continue
    // The span it lists is the span the complete cutoff surface held: a log-only
    // event added to the list, a node created after the cut, or a dropped node
    // makes the two disagree.
    const shadowedSeqs = summaryData.shadowedSeqs
    if (!Array.isArray(shadowedSeqs) || shadowedSeqs.length !== span.length) continue
    if (shadowedSeqs.some((seq, index) => seq !== span[index])) continue
    // One of the approved candidate routes wrote it, never a third model.
    if (typeof summaryData.provider !== 'string' || typeof summaryData.model !== 'string') continue
    if (!approved.some(route => route.provider === summaryData.provider && route.model === summaryData.model)) continue
    // The replacement this summary drove is the event immediately after it: the
    // adjacency is contractual, so anything between them means the summary was
    // never committed as the engine commits one.
    const replacement = events[events.indexOf(summary) + 1]
    if (replacement === undefined || replacement.type !== 'user/message' || replacement.seq !== summary.seq + 1) continue
    // Its sources are the opening marker, the summary and exactly that span, in
    // that order — the surface facts ride on the event, not its message.
    const sourced = replacement.sourceEventSeqs ?? []
    if (sourced.length !== span.length + 2) continue
    if (sourced[0] !== start.seq || sourced[1] !== summary.seq) continue
    if (sourced.slice(2).some((seq, index) => seq !== span[index])) continue
    const surfaceOp = replacement.surfaceOp
    if (surfaceOp === undefined || typeof surfaceOp !== 'object' || surfaceOp.op !== 'replace') continue
    if (surfaceOp.startSeq !== view.range.startSeq || surfaceOp.endSeq !== view.range.endSeq) continue
    const candidate = { compactionId: startData.compactionId, startSeq: start.seq, endSeq: end.seq }
    if (claimed !== undefined) return undefined
    claimed = candidate
  }
  return claimed
}

/**
 * Whether the original medium really holds the transaction a committed label
 * names: the complete transaction, at the offsets and id the label records. A
 * label whose transaction the medium does not hold never stands in for the
 * migration it names.
 */
export function committedMigrationProven(
  source: RouteTransactionSource,
  view: MemberRouteAttemptView,
): boolean {
  if (view.phase !== 'migration' || view.status !== 'committed' || view.migration === undefined) return false
  const transaction = migrationTransactionOf(source, view)
  return transaction !== undefined
    && transaction.compactionId === view.migration.compactionId
    && transaction.startSeq === view.migration.startSeq
    && transaction.endSeq === view.migration.endSeq
}
