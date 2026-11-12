/**
 * One verifier for the N09 stopped recovery windows.
 *
 * The acceptance range for these windows changed on 2026-11-12: the route
 * guard stops an unproven attempt instead of pretending the automatic path can
 * resume it. The window therefore declares `route-paused` statically, and this
 * predicate is the only place that accepts the evidence. It refuses a resumed
 * window, another attempt's pause, a wrong stage or reason, any new Adapter
 * request or admission, a fresh fact that did not commit, a fabricated
 * settlement or association, and a missing store witness. The negative
 * controls feed the same function, so a window cannot pass by relaxing it.
 *
 * Identity and reason anchoring (2026-11-12 hardening): the parent freezes the
 * Member, Session, original-debt identity, and this window's contract-stable
 * reason phrase — the evidence must name the FROZEN values, not merely agree
 * with itself. The durable pause row, the model application, and the typed
 * stop all carry the ONE latched detail (`latchFromFailure` writes the row
 * with the same string the guard throws), so the three projections must be
 * verbatim equal: a superset or reworded reason fails even when it contains
 * the declared phrase. When the parent cannot freeze the exact detail (the
 * cold F02 composition names the run's attempt id), the verifier binds the
 * reason to the prepared attempt identity instead.
 *
 * Every field is a fact the window collected: the ledger rows it decoded, the
 * public projection, the typed stop, the original Session's own sequences. A
 * boolean label would let an arbitrary error pose as a safe stop.
 */

export type RoutePausedOutcome = 'route-paused'

/** The attempt object exactly as the ledger row carries it; nothing derived. */
export interface RouteAttemptFacts {
  readonly attemptId?: string
  readonly memberId?: string
  readonly sessionId?: string
  readonly targetVersion?: number
  readonly receiptRef?: string | null
  readonly intent?: unknown
  readonly route?: unknown
  readonly fromRoute?: unknown
}

export interface RouteAttemptRow {
  readonly sequence: number
  readonly attemptId?: string
  readonly sessionId?: string
  readonly memberId?: string
  readonly phase?: string
  readonly turn?: number
  readonly step?: number
  readonly sessionCutoffSeq?: number
  readonly pendingMessageIds?: readonly string[]
  readonly attempt?: RouteAttemptFacts
}

export interface RoutePauseRow {
  readonly sequence: number
  readonly attemptId?: string
  readonly sessionId?: string
  readonly memberId?: string
  readonly stage?: string
  readonly detail?: string
  readonly attempt?: RouteAttemptFacts
}

export interface RoutePausedEvidence {
  /** The Member and Session whose admission stopped; both must match the frozen window identity. */
  readonly actor: { readonly memberId: string | null; readonly sessionId: string }
  /** The attempt prepared before the kill; the pause must name this same attempt. */
  readonly prepared?: RouteAttemptRow
  readonly pause?: RoutePauseRow
  /** Absent when no association row exists for the attempt — the expected shape. */
  readonly association?: { readonly sequence: number; readonly attemptId?: string }
  /** The real settlement this window's association writer could not record, when one ran. */
  readonly settlement?: { readonly seq: number; readonly headerSeq: number; readonly type: string }
  readonly application?: { readonly kind?: string; readonly code?: string; readonly detail?: string }
  /** The typed stops the fresh fact's automatic path threw, in order. */
  readonly stops: ReadonlyArray<{ readonly kind: string; readonly detail?: string }>
  readonly diagnosticClass?: string | null
  readonly requests: { readonly before: number; readonly after: number }
  readonly admission: {
    /** Route prepared rows written after the pause — a new admission would add one. */
    readonly preparedRowsAfter: number
    readonly userMessagesBefore: number
    readonly userMessagesAfter: number
  }
  readonly input: {
    readonly noticeId: string | null
    readonly noticeQueuedBefore: number
    readonly noticeQueuedAfter: number
    readonly oldBodyRequested: boolean
    readonly oldBodyStillQueued: boolean
  }
  /** The original debt exactly as the window found it: frozen identity plus its own unread count. */
  readonly originalDebt?: {
    readonly threadRef: string
    readonly messageRef: string
    readonly unreadCount: number
  }
  readonly freshFact: {
    readonly threadRef: string
    /** The threadRef the fresh fact's OWN durable ledger row carries — the reported identity must match it. */
    readonly ledgerThreadRef?: string
    readonly sequence?: number
    readonly commitKind: string
    readonly unread: number
  }
  readonly session: {
    readonly settlementsBefore: readonly unknown[]
    readonly settlementsAfter: readonly unknown[]
    readonly headersBefore: readonly unknown[]
    readonly headersAfter: readonly unknown[]
  }
  readonly store: { readonly ledger?: string; readonly sessions?: string; readonly witness?: boolean }
}

export interface RoutePausedExpectation {
  readonly window: string
  readonly outcome: RoutePausedOutcome
  /** The parent-frozen Member and Session this window's evidence must name. */
  readonly memberId: string
  readonly sessionId: string
  /** This window's own contract-stable reason phrase (cold reconcile vs live latch — never shared). */
  readonly declaredReason: string
  /**
   * The exact durable pause detail this window must carry, composed from the
   * parent's frozen facts: the run's frozen attempt id for the cold template,
   * or the fault detail frozen before the heal for a live latch. Never read
   * back from the evidence being judged.
   */
  readonly declaredPauseDetail: string
  /**
   * The parent-frozen attempt facts, read from a real prepared row BEFORE the
   * window ran (the producer's occupancy admission, or the live window's
   * pre-heal row) — never from the evidence under judgment. Both the prepared
   * and the pause row must carry exactly these facts.
   */
  readonly frozenAttempt: RouteAttemptFacts
  /** The parent-frozen admission plan, frozen from the same real prepared row. */
  readonly frozenPlan: {
    readonly phase: string
    readonly turn: number
    readonly step: number
    readonly sessionCutoffSeq: number
    readonly pendingMessageIds: readonly string[]
  }
  /** The original debt's identity, frozen on the parent's side; an exact unread count when the parent holds one. */
  readonly originalDebt: {
    readonly threadRef: string
    readonly messageRef: string
    readonly unreadCount?: number
  }
  readonly noticeQueuedBefore: number
  readonly oldInputStillQueued: boolean
}

const safeNonNegative = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

/** Deep equality that ignores property order: two rows decoded from the same ledger carry the same facts in any key order. */
const sameValue = (a: unknown, b: unknown): boolean => {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null
    || Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => sameValue(item, b[index]))
  }
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const leftKeys = Object.keys(left).sort()
  const rightKeys = Object.keys(right).sort()
  if (leftKeys.length !== rightKeys.length || leftKeys.some((key, index) => key !== rightKeys[index])) return false
  return leftKeys.every(key => sameValue(left[key], right[key]))
}

function fail(window: string, message: string): never {
  throw new Error(`[${window}] ${message}`)
}

/**
 * Accept exactly one statically declared route-paused window. Throws on the
 * first fact that does not fit; the caller asserts its own window conditions
 * (the fresh fact's identity, the member's handle) around this call.
 */
export function verifyRoutePaused(evidence: RoutePausedEvidence, expectation: RoutePausedExpectation): void {
  const window = expectation.window
  if (expectation.outcome !== 'route-paused') fail(window, `declared outcome is not route-paused: ${String(expectation.outcome)}`)
  const { prepared, pause } = evidence
  if (prepared === undefined) fail(window, 'no prepared attempt row is in the store')
  if (pause === undefined) fail(window, 'no pause row is in the store')
  if (prepared.attemptId === undefined) fail(window, 'the prepared row names no attempt')
  if (pause.attemptId !== prepared.attemptId) {
    fail(window, `the pause names '${String(pause.attemptId)}', not the prepared attempt '${prepared.attemptId}'`)
  }
  // The window's identity is the parent's frozen one, not the evidence's own
  // word: actor, prepared row, and pause row must all name the SAME frozen
  // Member and Session.
  if (evidence.actor.memberId !== expectation.memberId) {
    fail(window, `the window's actor is '${String(evidence.actor.memberId)}', not the frozen Member '${expectation.memberId}'`)
  }
  if (evidence.actor.sessionId !== expectation.sessionId) {
    fail(window, `the window's actor is Session '${String(evidence.actor.sessionId)}', not the frozen one '${expectation.sessionId}'`)
  }
  if (prepared.memberId !== expectation.memberId) {
    fail(window, `the prepared attempt belongs to '${String(prepared.memberId)}', not the frozen Member '${expectation.memberId}'`)
  }
  if (prepared.sessionId !== expectation.sessionId) {
    fail(window, `the prepared attempt belongs to Session '${String(prepared.sessionId)}', not the frozen one '${expectation.sessionId}'`)
  }
  if (pause.memberId !== expectation.memberId) {
    fail(window, `the pause belongs to '${String(pause.memberId)}', not the frozen Member '${expectation.memberId}'`)
  }
  if (pause.sessionId !== expectation.sessionId) {
    fail(window, `the pause belongs to Session '${String(pause.sessionId)}', not the frozen one '${expectation.sessionId}'`)
  }
  if (pause.stage !== 'commit-unknown') fail(window, `the pause stage is '${String(pause.stage)}', not commit-unknown`)
  // The reason is the ONE latched detail, declared from the parent's frozen
  // facts (the cold template with the run's frozen attempt id, or the fault
  // detail frozen before the heal): the durable pause row, the application,
  // and the typed stop must all carry it verbatim — a superset, a rewording,
  // or another attempt's reason is not this stop.
  if (typeof pause.detail !== 'string' || pause.detail === '') fail(window, 'the pause carries no diagnostic detail')
  if (!pause.detail.includes(expectation.declaredReason)) {
    fail(window, `the pause detail does not carry the declared reason: ${String(pause.detail)}`)
  }
  if (pause.detail !== expectation.declaredPauseDetail) {
    fail(window, `the pause detail is not the declared exact template: ${String(pause.detail)}`)
  }
  if (applicationDetail(evidence) !== pause.detail) {
    fail(window, `the model application's detail is not verbatim the durable pause detail: ${String(applicationDetail(evidence))}`)
  }
  if (evidence.stops.length !== 1) fail(window, `${evidence.stops.length} typed stops were observed, expected exactly 1`)
  if (evidence.stops[0]!.kind !== 'migration-unsafe') {
    fail(window, `the stop kind is '${evidence.stops[0]!.kind}', not the typed migration-unsafe`)
  }
  if (evidence.stops[0]!.detail !== pause.detail) {
    fail(window, `the typed stop's detail is not verbatim the durable pause detail: ${String(evidence.stops[0]!.detail)}`)
  }
  if (!safeNonNegative(prepared.sequence)) {
    fail(window, `the prepared row sequence is missing or not a safe non-negative integer: ${String(prepared.sequence)}`)
  }
  if (!safeNonNegative(pause.sequence)) {
    fail(window, `the pause row sequence is missing or not a safe non-negative integer: ${String(pause.sequence)}`)
  }
  if (!(pause.sequence > prepared.sequence)) {
    fail(window, `the pause (sequence ${pause.sequence}) does not follow the prepared attempt (sequence ${prepared.sequence})`)
  }
  if (evidence.association !== undefined) {
    fail(window, `an association row (sequence ${evidence.association.sequence}) was fabricated for the paused attempt`)
  }
  if (!safeNonNegative(evidence.requests.before) || !safeNonNegative(evidence.requests.after)) {
    fail(window, `the adapter request counts are missing or not safe non-negative integers: ${String(evidence.requests.before)}/${String(evidence.requests.after)}`)
  }
  if (!(evidence.requests.after === evidence.requests.before)) {
    fail(window, `a new Adapter request was spent: before=${evidence.requests.before} after=${evidence.requests.after}`)
  }
  if (!safeNonNegative(evidence.admission.preparedRowsAfter)) {
    fail(window, `the prepared-rows-after count is missing or not a safe non-negative integer: ${String(evidence.admission.preparedRowsAfter)}`)
  }
  if (evidence.admission.preparedRowsAfter !== 0) {
    fail(window, `a new route admission was prepared after the pause: ${evidence.admission.preparedRowsAfter} rows`)
  }
  if (!safeNonNegative(evidence.admission.userMessagesBefore) || !safeNonNegative(evidence.admission.userMessagesAfter)) {
    fail(window, 'the Session user-message counts are missing or not safe non-negative integers')
  }
  if (evidence.admission.userMessagesAfter !== evidence.admission.userMessagesBefore) {
    fail(window, `an admission spliced input into the Session: ${evidence.admission.userMessagesBefore} -> ${evidence.admission.userMessagesAfter} user messages`)
  }
  // The frozen attempt tuple: the pause row must carry the exact attempt the
  // prepared row froze — identity, target version, receipt, intent, route, and
  // from-route. A present-but-changed field is a different attempt's pause.
  if (prepared.attempt === undefined) fail(window, 'the prepared row carries no durable attempt facts')
  if (pause.attempt === undefined) fail(window, 'the pause row carries no durable attempt facts')
  // The parent froze the attempt from a real prepared row BEFORE the window
  // ran: each row must carry exactly those facts — the two rows agreeing with
  // each other is never sufficient.
  if (!sameValue(prepared.attempt, expectation.frozenAttempt)) {
    fail(window, `the prepared attempt is not the parent-frozen attempt: ${JSON.stringify(prepared.attempt)} vs ${JSON.stringify(expectation.frozenAttempt)}`)
  }
  if (!sameValue(pause.attempt, expectation.frozenAttempt)) {
    fail(window, `the pause attempt is not the parent-frozen attempt: ${JSON.stringify(pause.attempt)} vs ${JSON.stringify(expectation.frozenAttempt)}`)
  }
  if (!safeNonNegative(prepared.attempt.targetVersion)) {
    fail(window, `the prepared attempt carries no valid non-negative targetVersion: ${String(prepared.attempt.targetVersion)}`)
  }
  if (prepared.attempt.intent === undefined) fail(window, 'the prepared attempt carries no intent field at all')
  if (prepared.attempt.route === undefined) fail(window, 'the prepared attempt carries no resolved route')
  // The parent froze the admission plan from the same real prepared row: each
  // plan dimension of the prepared row must match it exactly.
  if (prepared.phase !== expectation.frozenPlan.phase) {
    fail(window, `the prepared plan's phase is '${String(prepared.phase)}', not the frozen '${expectation.frozenPlan.phase}'`)
  }
  if (prepared.turn !== expectation.frozenPlan.turn) {
    fail(window, `the prepared plan's turn is ${String(prepared.turn)}, not the frozen ${String(expectation.frozenPlan.turn)}`)
  }
  if (prepared.step !== expectation.frozenPlan.step) {
    fail(window, `the prepared plan's step is ${String(prepared.step)}, not the frozen ${String(expectation.frozenPlan.step)}`)
  }
  if (prepared.sessionCutoffSeq !== expectation.frozenPlan.sessionCutoffSeq) {
    fail(window, `the prepared plan's sessionCutoffSeq is ${String(prepared.sessionCutoffSeq)}, not the frozen ${String(expectation.frozenPlan.sessionCutoffSeq)}`)
  }
  if (!sameValue(prepared.pendingMessageIds, expectation.frozenPlan.pendingMessageIds)) {
    fail(window, `the prepared plan's pendingMessageIds are not the frozen ones: ${JSON.stringify(prepared.pendingMessageIds)} vs ${JSON.stringify(expectation.frozenPlan.pendingMessageIds)}`)
  }
  if (typeof prepared.phase !== 'string' || prepared.phase === '') fail(window, 'the prepared attempt carries no phase')
  if (!safeNonNegative(prepared.turn)) fail(window, `the prepared attempt carries no valid turn: ${String(prepared.turn)}`)
  if (!safeNonNegative(prepared.step)) fail(window, `the prepared attempt carries no valid step: ${String(prepared.step)}`)
  if (!safeNonNegative(prepared.sessionCutoffSeq)) fail(window, `the prepared attempt carries no valid session cutoff: ${String(prepared.sessionCutoffSeq)}`)
  if (!Array.isArray(prepared.pendingMessageIds) || prepared.pendingMessageIds.length === 0) {
    fail(window, 'the prepared attempt carries no pending message identities')
  }
  if (!evidence.freshFact) fail(window, 'the report carries no freshFact evidence block')
  if (evidence.freshFact.commitKind !== 'committed') {
    fail(window, `the fresh fact did not commit: '${evidence.freshFact.commitKind}'`)
  }
  if (typeof evidence.freshFact.threadRef !== 'string' || evidence.freshFact.threadRef === '') {
    fail(window, 'the fresh fact committed no thread reference')
  }
  if (typeof evidence.freshFact.ledgerThreadRef !== 'string' || evidence.freshFact.ledgerThreadRef === ''
    || evidence.freshFact.ledgerThreadRef !== evidence.freshFact.threadRef) {
    fail(window, `the fresh fact's durable ledger row carries thread '${String(evidence.freshFact.ledgerThreadRef)}', not the reported '${String(evidence.freshFact.threadRef)}'`)
  }
  if (!safeNonNegative(evidence.freshFact.unread) || evidence.freshFact.unread <= 0) {
    fail(window, `the fresh fact is not discoverable as unread (${String(evidence.freshFact.unread)})`)
  }
  if (evidence.freshFact.sequence === undefined) fail(window, 'the fresh fact has no durable ledger row')
  if (!safeNonNegative(evidence.freshFact.sequence)) fail(window, `the fresh fact's sequence is not a safe non-negative integer: ${String(evidence.freshFact.sequence)}`)
  if (!(evidence.freshFact.sequence > pause.sequence)) {
    fail(window, `the fresh fact (sequence ${evidence.freshFact.sequence}) does not follow the pause (sequence ${pause.sequence})`)
  }
  // The original debt stays discoverable: the frozen identity, and its own
  // exact unread count when the parent froze one — a consumed or dropped debt
  // cannot pose as a still-owed one.
  if (evidence.originalDebt === undefined) fail(window, 'the report carries no original-debt evidence')
  if (evidence.originalDebt.threadRef !== expectation.originalDebt.threadRef) {
    fail(window, `the original debt thread is '${String(evidence.originalDebt.threadRef)}', not the frozen '${expectation.originalDebt.threadRef}'`)
  }
  if (evidence.originalDebt.messageRef !== expectation.originalDebt.messageRef) {
    fail(window, `the original debt message is '${String(evidence.originalDebt.messageRef)}', not the frozen '${expectation.originalDebt.messageRef}'`)
  }
  if (!safeNonNegative(evidence.originalDebt.unreadCount) || evidence.originalDebt.unreadCount <= 0) {
    fail(window, `the original debt is not discoverable as unread (${String(evidence.originalDebt.unreadCount)})`)
  }
  if (expectation.originalDebt.unreadCount !== undefined
    && evidence.originalDebt.unreadCount !== expectation.originalDebt.unreadCount) {
    fail(window, `the original debt's unread count is ${String(evidence.originalDebt.unreadCount)}, frozen ${String(expectation.originalDebt.unreadCount)}`)
  }
  if (evidence.input.noticeQueuedBefore !== expectation.noticeQueuedBefore) {
    fail(window, `the original notice was queued ${evidence.input.noticeQueuedBefore} times before the stop, declared ${expectation.noticeQueuedBefore}`)
  }
  if (!safeNonNegative(evidence.input.noticeQueuedAfter)) {
    fail(window, `the original notice's queue count is not a safe non-negative integer: ${String(evidence.input.noticeQueuedAfter)}`)
  }
  if (evidence.input.noticeQueuedAfter !== evidence.input.noticeQueuedBefore) {
    fail(window, `the original notice was consumed or stacked by the stop: ${evidence.input.noticeQueuedBefore} -> ${evidence.input.noticeQueuedAfter}`)
  }
  if (evidence.input.oldBodyRequested) fail(window, 'the pre-kill body was presented by the recovery')
  if (evidence.input.oldBodyStillQueued !== expectation.oldInputStillQueued) {
    fail(window, `the original input's queue state is '${evidence.input.oldBodyStillQueued}', declared '${expectation.oldInputStillQueued}'`)
  }
  const application = evidence.application
  if (application?.kind !== 'paused') {
    fail(window, `the model application is '${String(application?.kind)}', not paused`)
  }
  if (evidence.diagnosticClass !== null && evidence.diagnosticClass !== undefined && evidence.diagnosticClass !== 'route-admission-paused') {
    fail(window, `an unrelated failure class is published as the stop: '${evidence.diagnosticClass}'`)
  }
  if (evidence.settlement !== undefined) {
    if (evidence.settlement.type !== 'assistant/message') fail(window, `the frozen settlement type is '${evidence.settlement.type}'`)
    if (!evidence.session.settlementsAfter.includes(evidence.settlement.seq)) {
      fail(window, `the claimed settlement sequence ${evidence.settlement.seq} is not on the Session`)
    }
    if (!evidence.session.headersAfter.includes(evidence.settlement.headerSeq)) {
      fail(window, `the claimed header sequence ${evidence.settlement.headerSeq} is not on the Session`)
    }
  }
  if (JSON.stringify(evidence.session.settlementsAfter) !== JSON.stringify(evidence.session.settlementsBefore)) {
    fail(window, `the stopped window added a settlement: ${JSON.stringify(evidence.session.settlementsBefore)} -> ${JSON.stringify(evidence.session.settlementsAfter)}`)
  }
  if (JSON.stringify(evidence.session.headersAfter) !== JSON.stringify(evidence.session.headersBefore)) {
    fail(window, `the stopped window started a request: ${JSON.stringify(evidence.session.headersBefore)} -> ${JSON.stringify(evidence.session.headersAfter)}`)
  }
  if (evidence.store.witness !== true) fail(window, 'the original store witness is missing')
  if (typeof evidence.store.ledger !== 'string' || evidence.store.ledger === '') fail(window, 'the ledger store path is missing')
  if (typeof evidence.store.sessions !== 'string' || evidence.store.sessions === '') fail(window, 'the Session store path is missing')
}

/** The application's own detail, read without assuming the block exists. */
function applicationDetail(evidence: RoutePausedEvidence): string | undefined {
  const detail = evidence.application?.detail
  return typeof detail === 'string' ? detail : undefined
}
