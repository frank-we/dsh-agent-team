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
 * Every field is a fact the window collected: the ledger rows it decoded, the
 * public projection, the typed stop, the original Session's own sequences. A
 * boolean label would let an arbitrary error pose as a safe stop.
 */

export type RoutePausedOutcome = 'route-paused'

export interface RouteAttemptRow {
  readonly sequence: number
  readonly attemptId?: string
  readonly sessionId?: string
  readonly memberId?: string
  readonly phase?: string
  readonly turn?: number
  readonly step?: number
}

export interface RoutePauseRow {
  readonly sequence: number
  readonly attemptId?: string
  readonly stage?: string
  readonly detail?: string
}

export interface RoutePausedEvidence {
  readonly window: string
  /** The Member and Session whose admission stopped; both must match the attempt. */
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
  readonly freshFact: {
    readonly threadRef: string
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
  /** The accurate reason the window declares; another window's reason must fail. */
  readonly reasonIncludes: string
  readonly noticeQueuedBefore: number
  readonly oldInputStillQueued: boolean
}

function fail(window: string, message: string): never {
  throw new Error(`[${window}] ${message}`)
}

const includesReason = (detail: string | undefined, reason: string): boolean =>
  typeof detail === 'string' && detail.includes(reason)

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
  if (prepared.sessionId !== evidence.actor.sessionId) {
    fail(window, `the prepared attempt belongs to Session '${String(prepared.sessionId)}', not the window's '${evidence.actor.sessionId}'`)
  }
  if (evidence.actor.memberId === null || prepared.memberId !== evidence.actor.memberId) {
    fail(window, `the prepared attempt belongs to '${String(prepared.memberId)}', not the window's Member`)
  }
  if (pause.stage !== 'commit-unknown') fail(window, `the pause stage is '${String(pause.stage)}', not commit-unknown`)
  if (!includesReason(pause.detail, expectation.reasonIncludes)) {
    fail(window, `the pause detail does not name the declared reason: ${String(pause.detail)}`)
  }
  if (!(pause.sequence > prepared.sequence)) {
    fail(window, `the pause (sequence ${pause.sequence}) does not follow the prepared attempt (sequence ${prepared.sequence})`)
  }
  if (evidence.association !== undefined) {
    fail(window, `an association row (sequence ${evidence.association.sequence}) was fabricated for the paused attempt`)
  }
  if (!(evidence.requests.after === evidence.requests.before)) {
    fail(window, `a new Adapter request was spent: before=${evidence.requests.before} after=${evidence.requests.after}`)
  }
  if (evidence.admission.preparedRowsAfter !== 0) {
    fail(window, `a new route admission was prepared after the pause: ${evidence.admission.preparedRowsAfter} rows`)
  }
  if (evidence.admission.userMessagesAfter !== evidence.admission.userMessagesBefore) {
    fail(window, `an admission spliced input into the Session: ${evidence.admission.userMessagesBefore} -> ${evidence.admission.userMessagesAfter} user messages`)
  }
  if (evidence.freshFact.commitKind !== 'committed') {
    fail(window, `the fresh fact did not commit: '${evidence.freshFact.commitKind}'`)
  }
  if (!(evidence.freshFact.unread > 0)) fail(window, `the fresh fact is not discoverable as unread (${evidence.freshFact.unread})`)
  if (evidence.freshFact.sequence === undefined) fail(window, 'the fresh fact has no durable ledger row')
  if (!(evidence.freshFact.sequence > pause.sequence)) {
    fail(window, `the fresh fact (sequence ${evidence.freshFact.sequence}) does not follow the pause (sequence ${pause.sequence})`)
  }
  if (evidence.input.noticeQueuedBefore !== expectation.noticeQueuedBefore) {
    fail(window, `the original notice was queued ${evidence.input.noticeQueuedBefore} times before the stop, declared ${expectation.noticeQueuedBefore}`)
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
  if (!includesReason(application.detail, expectation.reasonIncludes)) {
    fail(window, `the model application does not name the declared reason: ${String(application.detail)}`)
  }
  if (evidence.stops.length !== 1) fail(window, `${evidence.stops.length} typed stops were observed, expected exactly 1`)
  if (evidence.stops[0]!.kind !== 'migration-unsafe') {
    fail(window, `the stop kind is '${evidence.stops[0]!.kind}', not the typed migration-unsafe`)
  }
  if (!includesReason(evidence.stops[0]!.detail, expectation.reasonIncludes)) {
    fail(window, `the stop reason does not name the declared reason: ${String(evidence.stops[0]!.detail)}`)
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
