/**
 * The B3.5 safe-stop oracle's ONE judge (dated 2026-11-12 replacement card):
 * the three stopped windows (append / append-cold / append-unflushed) declare
 * `route-paused` statically, and this module is the only place that decides
 * whether a recovery report satisfies that declared outcome. The parent adds
 * no second criterion; the child only collects. The ledger decode is raw —
 * it reads operation fields, it never computes a second admission or
 * recovery truth. Explicit route clearing (M06) is NOT delivered and is not
 * part of this oracle.
 */
/** The requestId the recovery child posts its new external fact under. */
export const ROUTE_PAUSED_FRESH_FACT_REQUEST_ID = 'b35-recovery-fact'

/** One ledger operation row, decoded raw. Absent fields stay null, never guessed. */
export interface RoutePausedLedgerRow {
  readonly sequence: number | null
  readonly kind: string
  readonly requestId: string | null
  readonly attemptId: string | null
  readonly sessionId: string | null
  readonly memberId: string | null
  readonly stage: string | null
  readonly detail: string | null
  readonly threadRef: string | null
  readonly targetVersion: number | null
}

/** Decode one operation record into the raw row view. Pure; computes nothing. */
export function decodeLedgerOperationRow(operation: unknown): RoutePausedLedgerRow {
  const source = (operation ?? {}) as {
    sequence?: unknown
    kind?: unknown
    requestId?: unknown
    attemptId?: unknown
    sessionId?: unknown
    memberId?: unknown
    stage?: unknown
    detail?: unknown
    threadRef?: unknown
    targetVersion?: unknown
    data?: {
      attempt?: { attemptId?: unknown; sessionId?: unknown; memberId?: unknown; targetVersion?: unknown }
      stage?: unknown
      detail?: unknown
      thread?: { threadRef?: unknown }
    }
  }
  // The field carries EITHER a raw ledger operation (`data.attempt…`) OR a
  // flat row the child already decoded once. A second decode of an already
  // flat row must not lose the identity (ar 9217 ②), so both shapes resolve
  // through the same view.
  const attempt = source.data?.attempt
    ?? (source.attemptId === undefined ? undefined : {
      attemptId: source.attemptId, sessionId: source.sessionId,
      memberId: source.memberId, targetVersion: source.targetVersion,
    })
  return {
    sequence: typeof source.sequence === 'number' ? source.sequence : null,
    kind: typeof source.kind === 'string' ? source.kind : '',
    requestId: typeof source.requestId === 'string' ? source.requestId : null,
    attemptId: typeof attempt?.attemptId === 'string' ? attempt.attemptId : null,
    sessionId: typeof attempt?.sessionId === 'string' ? attempt.sessionId : null,
    memberId: typeof attempt?.memberId === 'string' ? attempt.memberId : null,
    stage: typeof source.data?.stage === 'string' ? source.data.stage
      : typeof source.stage === 'string' ? source.stage : null,
    detail: typeof source.data?.detail === 'string' ? source.data.detail
      : typeof source.detail === 'string' ? source.detail : null,
    threadRef: typeof source.data?.thread?.threadRef === 'string' ? source.data.thread.threadRef
      : typeof source.threadRef === 'string' ? source.threadRef : null,
    targetVersion: typeof attempt?.targetVersion === 'number' ? attempt.targetVersion : null,
  }
}

/** The recovery report's `routePaused` evidence block (facts, not booleans). */
export interface RoutePausedEvidence {
  readonly memberSession?: unknown
  readonly memberId?: unknown
  readonly freshFactRef?: unknown
  readonly freshFactMessageRef?: unknown
  readonly newFactUnread?: unknown
  readonly routeApplication?: unknown
  readonly memberDiagnostics?: unknown
  readonly adapterRequestsBefore?: unknown
  readonly adapterRequestsAfter?: unknown
  readonly admissionsBefore?: unknown
  readonly admissionsAfter?: unknown
  readonly ledgerPath?: unknown
  readonly sessionsPath?: unknown
}

/** What the parent fixes before reading the report: the pre-declared identity and counts. */
export interface RoutePausedExpectation {
  readonly memberSession: string
  readonly expectRecoveryBefore: number
  /** The observer's decoded original-ledger rows, read before the recovery booted. */
  readonly observerRows: readonly RoutePausedLedgerRow[]
  readonly observerReadOk: boolean
}

const PREPARED = 'team/route-admission-prepared'
const PAUSED = 'team/route-admission-paused'
const ASSOCIATED = 'team/route-request-associated'
const THREAD_STARTED = 'team/thread-started'
/** The cold reconcile's stage for a prepared attempt whose outcome cannot be proven. */
const COMMIT_UNKNOWN = 'commit-unknown'

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value)
const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0

/** Judge one recovery report against the statically declared safe-stop outcome. */
export function verifyRoutePausedOutcome(input: {
  readonly report: unknown
  readonly expectation: RoutePausedExpectation
}): { ok: boolean; reasons: string[] } {
  const reasons: string[] = []
  const refuse = (reason: string): void => { reasons.push(reason) }
  const report = (input.report ?? {}) as {
    ok?: unknown
    outcome?: unknown
    ledgerOperations?: { ok?: unknown; reason?: unknown; rows?: unknown }
    routePaused?: RoutePausedEvidence
  }
  if (report.ok !== true) refuse('the recovery device did not complete its report')
  if (report.outcome !== 'route-paused') refuse(`the report outcome is not the declared 'route-paused': ${String(report.outcome)}`)
  const paused = report.routePaused
  if (paused === undefined) {
    refuse('the report carries no routePaused evidence block')
    return { ok: false, reasons }
  }
  const { expectation } = input
  if (paused.memberSession !== expectation.memberSession) {
    refuse(`the paused report names a different Member Session: ${String(paused.memberSession)}`)
  }
  if (!isText(paused.memberId)) refuse('the paused report names no Member')
  if (!isText(paused.ledgerPath) || !isText(paused.sessionsPath)) {
    refuse('the paused report is missing its original store witness paths')
  }
  if (!isText(paused.freshFactRef)) refuse('the fresh fact committed no thread reference')
  if (!isNumber(paused.newFactUnread) || paused.newFactUnread <= 0) {
    refuse('the fresh fact is not discoverable as unread')
  }
  for (const [label, before, after] of [
    ['admissions', paused.admissionsBefore, paused.admissionsAfter],
    ['adapter requests', paused.adapterRequestsBefore, paused.adapterRequestsAfter],
  ] as const) {
    if (!isNumber(before) || !isNumber(after)) refuse(`the ${label} counts are not numbers`)
    else if (after !== before) refuse(`the stopped window ran new ${label}: ${before} → ${after}`)
  }
  if (paused.admissionsBefore !== expectation.expectRecoveryBefore) {
    refuse(`the original durable admissions are ${String(paused.admissionsBefore)}, expected ${expectation.expectRecoveryBefore}`)
  }
  const application = (paused.routeApplication ?? {}) as { kind?: unknown }
  if (application.kind !== 'paused') refuse(`the member model target application is not paused: ${String(application.kind)}`)
  const ledger = report.ledgerOperations
  if (ledger?.ok !== true || !Array.isArray(ledger.rows)) {
    refuse(`the recovery's own ledger read failed: ${String(ledger?.reason ?? 'no rows')}`)
    return { ok: false, reasons }
  }
  const rows = ledger.rows.map(row => decodeLedgerOperationRow(row))
  const preparedRows = rows.filter(row => row.kind === PREPARED)
  const pausedRows = rows.filter(row => row.kind === PAUSED)
  if (preparedRows.length === 0) refuse('the ledger carries no prepared route attempt')
  if (pausedRows.length !== 1) refuse(`the ledger carries ${pausedRows.length} paused attempts, expected exactly one`)
  const pause = pausedRows[0]
  const bound = pause === undefined ? undefined : preparedRows.find(row => row.attemptId !== null && row.attemptId === pause.attemptId)
  if (pause === undefined || bound === undefined) {
    refuse('the paused attempt does not bind to a prepared attempt identity')
  } else {
    if (pause.stage !== COMMIT_UNKNOWN) refuse(`the pause stage is not ${COMMIT_UNKNOWN}: ${String(pause.stage)}`)
    if (!isText(pause.detail)) refuse('the pause carries no diagnostic detail')
    if (pause.sessionId !== null && pause.sessionId !== expectation.memberSession) {
      refuse(`the paused attempt belongs to another Session: ${pause.sessionId}`)
    }
    if (bound.sequence === null || pause.sequence === null || pause.sequence <= bound.sequence) {
      refuse(`the pause did not land after its prepared attempt (${String(bound.sequence)} → ${String(pause.sequence)})`)
    }
    if (!isNumber(bound.targetVersion)) refuse('the prepared attempt froze no target version')
    if (rows.some(row => row.kind === ASSOCIATED && row.attemptId === pause.attemptId)) {
      refuse(`the stopped attempt carries a fabricated ${ASSOCIATED} record`)
    }
    const freshStart = rows.find(row => row.kind === THREAD_STARTED && row.requestId === ROUTE_PAUSED_FRESH_FACT_REQUEST_ID)
    if (freshStart === undefined) {
      refuse(`the ledger carries no ${THREAD_STARTED} row for the new fact's request`)
    } else if (freshStart.threadRef !== null && freshStart.threadRef !== paused.freshFactRef) {
      refuse(`the new fact's ledger thread is ${freshStart.threadRef}, not the reported ${String(paused.freshFactRef)}`)
    } else if (pause.sequence !== null && freshStart.sequence !== null && freshStart.sequence <= pause.sequence) {
      refuse(`the fresh fact committed before the pause (${String(freshStart.sequence)} ≤ ${String(pause.sequence)})`)
    }
  }
  if (expectation.observerReadOk !== true) {
    refuse('the observer could not read the original ledger operations')
  } else if (expectation.observerRows.some(row => row.kind === PAUSED)) {
    refuse('the observer already saw a pause before the recovery ran: the pause is not this run’s cold reconcile')
  } else if (pause?.attemptId !== undefined && pause?.attemptId !== null
    && !expectation.observerRows.some(row => row.kind === PREPARED && row.attemptId === pause.attemptId)) {
    refuse(`the observer never saw the original prepared attempt ${pause.attemptId}`)
  }
  return { ok: reasons.length === 0, reasons }
}
