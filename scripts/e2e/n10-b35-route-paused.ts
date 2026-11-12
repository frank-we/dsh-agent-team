/**
 * The B3.5 safe-stop oracle's ONE judge (R1–R6): the three stopped windows
 * declare `route-paused` statically and this module alone judges a report —
 * the parent adds no criterion, the child only collects. child/observer hand
 * over RAW ledger operations, decoded here ONCE; a pre-flattened substitute
 * is refused, never repaired. Missing or foreign evidence fails; M06 is NOT
 * delivered.
 */
/** The requestId the recovery child posts its new external fact under. */
export const ROUTE_PAUSED_FRESH_FACT_REQUEST_ID = 'b35-recovery-fact'

/** One row, decoded once from the RAW operation; a field the operation lacks stays null and fails the verdict where required. */
export interface RoutePausedLedgerRow {
  readonly sequence: number | null
  readonly kind: string
  readonly requestId: string | null
  readonly actorIsHost: boolean
  readonly attemptId: string | null
  readonly sessionId: string | null
  readonly memberId: string | null
  readonly targetVersion: number | null
  readonly intent: unknown
  readonly route: unknown
  readonly receiptRef: string | null
  readonly fromRoute: unknown
  readonly intentPresent: boolean
  readonly phase: string | null
  readonly turn: number | null
  readonly step: number | null
  readonly sessionCutoffSeq: number | null
  readonly pendingMessageIds: readonly string[] | null
  readonly workspaceId: string | null
  readonly stage: string | null
  readonly detail: string | null
  readonly threadRef: string | null
  readonly anchorMessageRef: string | null
  readonly projectRef: string | null
  readonly mentions: readonly string[] | null
}

/** Decode one RAW ledger operation. Pure; exactly ONE accepted shape — the operation's own fields. */
export function decodeLedgerOperationRow(operation: unknown): RoutePausedLedgerRow {
  const source = (operation ?? {}) as {
    sequence?: unknown
    kind?: unknown
    requestId?: unknown
    actor?: unknown
    data?: {
      attempt?: {
        attemptId?: unknown; sessionId?: unknown; memberId?: unknown; targetVersion?: unknown
        intent?: unknown; route?: unknown; receiptRef?: unknown; fromRoute?: unknown
      }
      intent?: unknown
      workspaceId?: unknown
      phase?: unknown
      turn?: unknown
      step?: unknown
      sessionCutoffSeq?: unknown
      pendingMessageIds?: unknown
      stage?: unknown
      detail?: unknown
      thread?: { threadRef?: unknown }
      anchor?: { messageRef?: unknown }
      projectRef?: unknown
      mentions?: unknown
    }
  }
  const attempt = source.data?.attempt
  const stringList = (value: unknown): readonly string[] | null =>
    Array.isArray(value) && value.every(item => typeof item === 'string') ? value : null
  return {
    sequence: typeof source.sequence === 'number' ? source.sequence : null,
    kind: typeof source.kind === 'string' ? source.kind : '',
    requestId: typeof source.requestId === 'string' ? source.requestId : null,
    actorIsHost: typeof source.actor === 'object' && source.actor !== null
      && (source.actor as { kind?: unknown }).kind === 'host',
    attemptId: typeof attempt?.attemptId === 'string' ? attempt.attemptId : null,
    sessionId: typeof attempt?.sessionId === 'string' ? attempt.sessionId : null,
    memberId: typeof attempt?.memberId === 'string' ? attempt.memberId : null,
    targetVersion: typeof attempt?.targetVersion === 'number' ? attempt.targetVersion : null,
    // ar 9551/9573: `intent: null` legally inherits; only a MISSING field on the attempt OBJECT is illegal; a non-object attempt decodes to all-null, never throws.
    intent: attempt?.intent ?? null,
    intentPresent: typeof attempt === 'object' && attempt !== null && 'intent' in attempt,
    route: attempt?.route ?? null,
    receiptRef: typeof attempt?.receiptRef === 'string' ? attempt.receiptRef : null,
    fromRoute: attempt?.fromRoute ?? null,
    phase: typeof source.data?.phase === 'string' ? source.data.phase : null,
    turn: typeof source.data?.turn === 'number' ? source.data.turn : null,
    step: typeof source.data?.step === 'number' ? source.data.step : null,
    sessionCutoffSeq: typeof source.data?.sessionCutoffSeq === 'number' ? source.data.sessionCutoffSeq : null,
    pendingMessageIds: stringList(source.data?.pendingMessageIds),
    workspaceId: typeof source.data?.workspaceId === 'string' ? source.data.workspaceId : null,
    stage: typeof source.data?.stage === 'string' ? source.data.stage : null,
    detail: typeof source.data?.detail === 'string' ? source.data.detail : null,
    threadRef: typeof source.data?.thread?.threadRef === 'string' ? source.data.thread.threadRef : null,
    anchorMessageRef: typeof source.data?.anchor?.messageRef === 'string' ? source.data.anchor.messageRef : null,
    projectRef: typeof source.data?.projectRef === 'string' ? source.data.projectRef : null,
    mentions: stringList(source.data?.mentions),
  }
}

/** The recovery report's `routePaused` evidence block (facts, not booleans). */
export interface RoutePausedEvidence {
  readonly memberSession?: unknown
  readonly memberId?: unknown
  readonly freshFactRef?: unknown
  readonly freshFactMessageRef?: unknown
  readonly freshFactWorkspaceId?: unknown
  readonly freshFactProjectRef?: unknown
  readonly originalDebt?: unknown
  readonly newFactUnread?: unknown
  readonly routeApplication?: unknown
  readonly memberDiagnostics?: unknown
  readonly adapterRequestsBefore?: unknown
  readonly adapterRequestsAfter?: unknown
  readonly admissionsBefore?: unknown
  readonly admissionsAfter?: unknown
  readonly sessionEventsAfter?: unknown
  readonly finalFlushBounded?: unknown
  readonly convergence?: unknown
  readonly ledgerPath?: unknown
  readonly sessionsPath?: unknown
}

/** The parent's pre-frozen expectation: identity, counts, the observer's RAW rows. */
export interface RoutePausedExpectation {
  readonly memberSession: string
  readonly memberId: string
  readonly expectRecoveryBefore: number
  /** The ORIGINAL debt's thread/message identity, frozen from the producer's own input — never taken from the recovery report. */
  readonly originalDebtThreadRef: string
  readonly originalDebtMessageRef: string
  /** The ORIGINAL Workspace/Project, frozen on the parent's side. */
  readonly originalWorkspaceId: string
  readonly originalProjectRef: string
  /** The observer's RAW original-ledger operations; the verifier decodes them here, once, by the same contract. */
  readonly observerOperations: readonly unknown[]
  readonly observerReadOk: boolean
}

const PREPARED = 'team/route-admission-prepared'
const PAUSED = 'team/route-admission-paused'
const ASSOCIATED = 'team/route-request-associated'
const STOPPED = 'team/route-admission-stopped'
const MIGRATION_COMMITTED = 'team/route-migration-committed'
const THREAD_STARTED = 'team/thread-started'
/** The cold reconcile's stage for a prepared attempt whose outcome cannot be proven. */
const COMMIT_UNKNOWN = 'commit-unknown'

const isSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value)
const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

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
    admissionsBefore?: unknown
    admissionsAfter?: unknown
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
  // R1: top-level and block admission counts come from ONE measurement.
  if (paused.admissionsBefore !== report.admissionsBefore
    || paused.admissionsAfter !== report.admissionsAfter) {
    refuse('the top-level and routePaused admission counts disagree')
  }
  if (paused.memberSession !== expectation.memberSession) {
    refuse(`the paused report names a different Member Session: ${String(paused.memberSession)}`)
  }
  if (paused.memberId !== expectation.memberId) {
    refuse(`the paused report names a different Member: ${String(paused.memberId)}`)
  }
  if (!isText(paused.ledgerPath) || !isText(paused.sessionsPath)) {
    refuse('the paused report is missing its original store witness paths')
  }
  // R3: BOTH identities, one snapshot, each unread.
  const originalDebt = (paused.originalDebt ?? {}) as {
    found?: unknown; threadRef?: unknown; messageRef?: unknown; unreadCount?: unknown
  }
  if (originalDebt.found !== true || !isText(originalDebt.threadRef) || !isText(originalDebt.messageRef)) {
    refuse('the report does not bind the ORIGINAL debt thread/message identity')
  }
  // The debt identity is the PARENT'S frozen one.
  if (originalDebt.threadRef !== expectation.originalDebtThreadRef
    || originalDebt.messageRef !== expectation.originalDebtMessageRef) {
    refuse(`the reported original debt (${String(originalDebt.threadRef)}/${String(originalDebt.messageRef)}) is not the frozen original (${expectation.originalDebtThreadRef}/${expectation.originalDebtMessageRef})`)
  }
  const anchorOf = (decoded: ReturnType<typeof decodeLedgerOperationRow>): string | null =>
    decoded.kind === THREAD_STARTED && decoded.threadRef === expectation.originalDebtThreadRef
      ? decoded.anchorMessageRef : null
  const observerAnchor = expectation.observerOperations.map(row => anchorOf(decodeLedgerOperationRow(row)))
    .find(ref => ref !== null) ?? null
  if (observerAnchor === null || observerAnchor !== expectation.originalDebtMessageRef) {
    refuse(`the observer's original ledger carries no anchor ${expectation.originalDebtMessageRef} for the debt thread`)
  }
  const observerDebtRow = expectation.observerOperations.map(row => decodeLedgerOperationRow(row))
    .find(row => row.kind === THREAD_STARTED && row.threadRef === expectation.originalDebtThreadRef)
  if (observerDebtRow === undefined || (observerDebtRow.workspaceId ?? null) !== expectation.originalWorkspaceId) {
    refuse(`the observer's debt thread lives in ${String(observerDebtRow?.workspaceId)}, not the frozen original ${expectation.originalWorkspaceId}`)
  }
  // re 9594: the observer's debt row also carries the FROZEN project.
  if (observerDebtRow !== undefined && (observerDebtRow.projectRef ?? null) !== expectation.originalProjectRef) {
    refuse(`the observer's debt thread carries Project ${String(observerDebtRow?.projectRef)}, not the frozen original ${expectation.originalProjectRef}`)
  }
  if (!isText(paused.freshFactWorkspaceId) || paused.freshFactWorkspaceId === null) {
    refuse('the fresh fact carries no Workspace binding')
  }
  if (!isSafeInteger(originalDebt.unreadCount) || originalDebt.unreadCount <= 0) {
    refuse('the original debt is not discoverable as unread')
  }
  if (!isText(paused.freshFactRef)) refuse('the fresh fact committed no thread reference')
  if (!isText(paused.freshFactMessageRef)) refuse('the fresh fact committed no message reference')
  if (!isText(paused.freshFactWorkspaceId) && !isText(paused.freshFactProjectRef)) {
    refuse('the fresh fact carries no Workspace/Project binding')
  }
  if (!isSafeInteger(paused.newFactUnread) || paused.newFactUnread <= 0) {
    refuse('the fresh fact is not discoverable as unread')
  }
  // R4: the WHOLE recovery ran zero adapter requests (cumulative 0/0).
  if (paused.adapterRequestsBefore !== 0 || paused.adapterRequestsAfter !== 0) {
    refuse(`the recovery adapter ran ${String(paused.adapterRequestsBefore)}→${String(paused.adapterRequestsAfter)} requests; a stopped window must be 0/0`)
  }
  if (!isSafeInteger(paused.admissionsBefore) || !isSafeInteger(paused.admissionsAfter)) {
    refuse('the admission counts are missing or not safe integers')
  } else if (paused.admissionsAfter !== paused.admissionsBefore) {
    refuse(`the stopped window admitted new notices: ${String(paused.admissionsBefore)} → ${String(paused.admissionsAfter)}`)
  } else if (paused.admissionsBefore !== expectation.expectRecoveryBefore) {
    refuse(`the original durable admissions are ${String(paused.admissionsBefore)}, expected ${expectation.expectRecoveryBefore}`)
  }
  // R4: no NON-notice ordinary user/message after the fresh fact.
  if (!Array.isArray(paused.sessionEventsAfter)) {
    refuse('the report carries no post-fact Session event boundary evidence')
  } else if ((paused.sessionEventsAfter as ReadonlyArray<{ type?: unknown }>)
    .some(event => event.type === 'user/message')) {
    refuse('an ordinary user/message entered the Session after the fresh fact')
  }
  // R5: convergence must have COMPLETED; a timed-out break shipping the normal report is a device failure.
  const convergence = (paused.convergence ?? {}) as { completed?: unknown; reason?: unknown }
  if (convergence.completed !== true) {
    refuse(`the observation did not converge within the shared budget: ${String(convergence.reason ?? 'no convergence record')}`)
  }
  if (paused.finalFlushBounded !== true) {
    refuse(`the final evidence flush did not complete within the shared budget: ${String(paused.finalFlushBounded)}`)
  }
  const application = (paused.routeApplication ?? {}) as { kind?: unknown; code?: unknown; detail?: unknown }
  if (application.kind !== 'paused') refuse(`the member model target application is not paused: ${String(application.kind)}`)
  const diagnostics = Array.isArray(paused.memberDiagnostics) ? paused.memberDiagnostics : undefined
  if (diagnostics === undefined) {
    refuse('the report carries no member diagnostics projection')
  } else {
    const own = diagnostics.find(entry =>
      String((entry as { sessionId?: unknown }).sessionId ?? '') === expectation.memberSession)
    if (own === undefined) {
      refuse('the member diagnostics carry no row for the paused Member Session')
    } else {
      const ownDiagnostic = (own as { diagnostic?: unknown }).diagnostic as
        { class?: unknown; detail?: unknown } | null | undefined
      if (ownDiagnostic !== null && ownDiagnostic !== undefined
        && ownDiagnostic.class !== 'route-admission-paused') {
        refuse(`the member diagnostic is not a route-admission-paused projection: ${JSON.stringify(ownDiagnostic).slice(0, 200)}`)
      }
    }
  }
  const ledger = report.ledgerOperations
  if (ledger?.ok !== true || !Array.isArray(ledger.rows)) {
    refuse(`the recovery's own ledger read failed: ${String(ledger?.reason ?? 'no rows')}`)
    return { ok: false, reasons }
  }
  const rows = ledger.rows.map(row => decodeLedgerOperationRow(row))
  // R3 (recovery plane): the debt's anchor row must exist HERE too.
  const recoveryAnchor = rows.find(row => row.kind === THREAD_STARTED
    && row.threadRef === expectation.originalDebtThreadRef)
  if (recoveryAnchor === undefined || recoveryAnchor.anchorMessageRef !== expectation.originalDebtMessageRef) {
    refuse(`the recovery ledger carries no anchor ${expectation.originalDebtMessageRef} for the debt thread`)
  }
  if (recoveryAnchor === undefined || recoveryAnchor.workspaceId !== expectation.originalWorkspaceId) {
    refuse(`the recovery's debt thread lives in ${String(recoveryAnchor?.workspaceId)}, not the frozen original ${expectation.originalWorkspaceId}`)
  }
  // re 9594 ③: the recovery's debt row must also carry the FROZEN project.
  if (recoveryAnchor !== undefined && recoveryAnchor.projectRef !== expectation.originalProjectRef) {
    refuse(`the recovery's debt thread carries Project ${String(recoveryAnchor.projectRef)}, not the frozen original ${expectation.originalProjectRef}`)
  }
  const preparedRows = rows.filter(row => row.kind === PREPARED)
  const pausedRows = rows.filter(row => row.kind === PAUSED)
  if (preparedRows.length === 0) refuse('the ledger carries no prepared route attempt')
  if (pausedRows.length !== 1) refuse(`the ledger carries ${pausedRows.length} paused attempts, expected exactly one`)
  const pause = pausedRows[0]
  const bound = pause === undefined ? undefined : preparedRows.find(row => row.attemptId !== null && row.attemptId === pause.attemptId)
  if (pause === undefined || bound === undefined) {
    refuse('the paused attempt does not bind to a prepared attempt identity')
  } else {
    // R2: the FULL frozen tuple binds — identity, target, route, plan, and the Host actor that wrote both records.
    if (!pause.actorIsHost) refuse(`the pause record was not written by the Host actor: ${JSON.stringify(pause.actorIsHost)}`)
    if (!bound.actorIsHost) refuse('the prepared record was not written by the Host actor')
    if (pause.memberId !== expectation.memberId || bound.memberId !== expectation.memberId) {
      refuse(`the attempt tuple names another Member (pause ${String(pause.memberId)}, prepared ${String(bound.memberId)})`)
    }
    if (pause.sessionId !== expectation.memberSession || bound.sessionId !== expectation.memberSession) {
      refuse(`the attempt tuple names another Session (pause ${String(pause.sessionId)}, prepared ${String(bound.sessionId)})`)
    }
    if (pause.targetVersion !== bound.targetVersion) {
      refuse(`the pause targetVersion ${String(pause.targetVersion)} differs from the prepared ${String(bound.targetVersion)}`)
    }
    // R2: only a truly MISSING intent field is illegal (ar 9551); `intent: null` legally inherits.
    for (const [side, row] of [['pause', pause], ['prepared', bound]] as const) {
      if (row.targetVersion === null || !isSafeInteger(row.targetVersion) || row.targetVersion < 0) {
        refuse(`the ${side} attempt carries no valid non-negative targetVersion: ${String(row.targetVersion)}`)
      }
      if (row.route === null) refuse(`the ${side} attempt carries no resolved route`)
      if (!row.intentPresent) refuse(`the ${side} attempt carries no intent field at all (missing, not the legal null)`)
    }
    if (!sameValue(pause.intent, bound.intent) || !sameValue(pause.route, bound.route)
      || !sameValue(pause.fromRoute, bound.fromRoute) || pause.receiptRef !== bound.receiptRef) {
      refuse('the frozen intent/route/fromRoute/receiptRef differ between prepared and pause')
    }
    if (bound.phase === null || bound.workspaceId === null || bound.turn === null
      || bound.step === null || bound.sessionCutoffSeq === null || bound.pendingMessageIds === null) {
      refuse('the prepared attempt is missing its workspace/phase/turn/step/cutoff/pendingMessageIds plan fields')
    }
    if (!isSafeInteger(bound.turn) || !isSafeInteger(bound.sessionCutoffSeq)
      || bound.turn < 0 || bound.sessionCutoffSeq < 0) {
      refuse('the prepared attempt carries an illegal turn/cutoff (negative or non-integer)')
    }
    // R2 (ar 9573): phase is the four-value admission schema; step is a non-negative integer.
    const PHASES = ['first', 'same', 'effort-only', 'migration']
    if (bound.phase === null || !PHASES.includes(bound.phase)) {
      refuse(`the prepared attempt carries an illegal phase: ${String(bound.phase)}`)
    }
    if (!isSafeInteger(bound.step) || bound.step < 0) {
      refuse(`the prepared attempt carries an illegal step: ${String(bound.step)}`)
    }
    if (!isText(application.detail) || !application.detail.includes(pause.attemptId ?? '')) {
      refuse(`the paused application's reason does not name this attempt (${String(pause.attemptId)}): ${String(application.detail)}`)
    }
    // re 9594: the projection must carry THIS attempt's durable pause detail verbatim.
    const ownRow = diagnostics?.find(entry =>
      String((entry as { sessionId?: unknown }).sessionId ?? '') === expectation.memberSession)
    const ownDiagnostic = ownRow === undefined ? undefined
      : (ownRow as { diagnostic?: { class?: unknown; detail?: unknown } | null }).diagnostic ?? undefined
    // The version-0 contract: receiptRef absent exactly when version is 0.
    if ((bound.targetVersion === 0) !== (bound.receiptRef === null)) {
      refuse(`the prepared attempt's receiptRef/receiptless state disagrees with targetVersion ${String(bound.targetVersion)}`)
    }
    if (pause.stage !== COMMIT_UNKNOWN) refuse(`the pause stage is not ${COMMIT_UNKNOWN}: ${String(pause.stage)}`)
    if (!isText(pause.detail)) refuse('the pause carries no diagnostic detail')
    // re 9594: both projections equal the pause row's real detail — no id/keyword shortcut.
    if (application.detail !== pause.detail) {
      refuse(`the paused application's detail differs from the durable pause detail (${String(application.detail)})`)
    }
    if (ownDiagnostic !== null && ownDiagnostic !== undefined
      && ownDiagnostic.detail !== pause.detail) {
      refuse(`the member diagnostic's detail differs from the durable pause detail (${String(ownDiagnostic.detail)})`)
    }
    // R2.4: sequences are REQUIRED safe integers, ordered prepared < pause < fresh fact; NaN or missing never passes.
    if (!isSafeInteger(bound.sequence) || !isSafeInteger(pause.sequence)) {
      refuse('the prepared/pause sequences are missing or not safe integers')
    } else if (pause.sequence <= bound.sequence) {
      refuse(`the pause did not land after its prepared attempt (${String(bound.sequence)} → ${String(pause.sequence)})`)
    }
    // R2.6: no contradictory closing record exists for THIS attempt — settlement/stop/migration must be absent.
    const contradictions = rows.filter(row =>
      (row.kind === ASSOCIATED || row.kind === STOPPED || row.kind === MIGRATION_COMMITTED)
      && row.attemptId === pause.attemptId)
    if (contradictions.length > 0) {
      refuse(`the stopped attempt carries contradictory closing records: ${contradictions.map(row => row.kind).join(', ')}`)
    }
    const freshStart = rows.find(row => row.kind === THREAD_STARTED && row.requestId === ROUTE_PAUSED_FRESH_FACT_REQUEST_ID)
    // R2.5: the fresh fact binds fully — request, thread, anchor, workspace — and lands strictly after the pause.
    if (freshStart === undefined) {
      refuse(`the ledger carries no ${THREAD_STARTED} row for the new fact's request`)
    } else {
      if (freshStart.threadRef === null || freshStart.threadRef !== paused.freshFactRef) {
        refuse(`the new fact's ledger thread is ${String(freshStart.threadRef)}, not the reported ${String(paused.freshFactRef)}`)
      }
      if (freshStart.anchorMessageRef === null || freshStart.anchorMessageRef !== paused.freshFactMessageRef) {
        refuse(`the new fact's ledger anchor is ${String(freshStart.anchorMessageRef)}, not the reported ${String(paused.freshFactMessageRef)}`)
      }
      if (freshStart.workspaceId === null || freshStart.workspaceId !== paused.freshFactWorkspaceId) {
        refuse(`the new fact's ledger Workspace is ${String(freshStart.workspaceId)}, not the reported ${String(paused.freshFactWorkspaceId)}`)
      }
      // R3: the SAME workspace AND project as the original debt's anchor row.
      if (recoveryAnchor !== undefined && freshStart.workspaceId !== recoveryAnchor.workspaceId) {
        refuse(`the fresh fact's Workspace ${String(freshStart.workspaceId)} differs from the original ledger's ${String(recoveryAnchor.workspaceId)}`)
      }
      if (paused.freshFactProjectRef !== expectation.originalProjectRef) {
        refuse(`the fresh fact's Project ${String(paused.freshFactProjectRef)} is not the frozen original ${expectation.originalProjectRef}`)
      }
      // re 9594: the fresh fact's project is the PARENT'S frozen value.
      if (freshStart.projectRef !== expectation.originalProjectRef) {
        refuse(`the fresh fact's Project ${String(freshStart.projectRef)} is not the frozen original ${expectation.originalProjectRef}`)
      }
      if (recoveryAnchor !== undefined && freshStart.projectRef !== recoveryAnchor.projectRef) {
        refuse(`the fresh fact's Project ${String(freshStart.projectRef)} differs from the original ledger's ${String(recoveryAnchor.projectRef)}`)
      }
      // R3: the fresh fact must actually target THIS Member.
      if (freshStart.mentions === null || !freshStart.mentions.includes(expectation.memberId)) {
        refuse(`the fresh fact's ledger row does not mention the paused Member (${String(expectation.memberId)})`)
      }
      if (!isSafeInteger(freshStart.sequence)) {
        refuse('the fresh fact ledger row carries no sequence')
      } else if (isSafeInteger(pause.sequence) && freshStart.sequence <= pause.sequence) {
        refuse(`the fresh fact committed before the pause (${String(freshStart.sequence)} ≤ ${String(pause.sequence)})`)
      }
    }
  }
  // R2.6 + observer: the observer saw THIS exact prepared operation and NO pause before the recovery ran.
  if (expectation.observerReadOk !== true) {
    refuse('the observer could not read the original ledger operations')
  } else {
    const observerRows = expectation.observerOperations.map(row => decodeLedgerOperationRow(row))
    if (observerRows.some(row => row.kind === PAUSED)) {
      refuse('the observer already saw a pause before the recovery ran: the pause is not this run’s cold reconcile')
    }
    if (pause?.attemptId !== undefined && pause?.attemptId !== null) {
      const observerPrepared = observerRows.find(row => row.kind === PREPARED && row.attemptId === pause.attemptId)
      if (observerPrepared === undefined) {
        refuse(`the observer never saw the original prepared attempt ${pause.attemptId}`)
      } else if (!sameValue(
        {
          attemptId: observerPrepared.attemptId, sessionId: observerPrepared.sessionId, memberId: observerPrepared.memberId,
          targetVersion: observerPrepared.targetVersion, intent: observerPrepared.intent, route: observerPrepared.route,
          receiptRef: observerPrepared.receiptRef, fromRoute: observerPrepared.fromRoute, phase: observerPrepared.phase, turn: observerPrepared.turn,
          step: observerPrepared.step, sessionCutoffSeq: observerPrepared.sessionCutoffSeq,
          pendingMessageIds: observerPrepared.pendingMessageIds, workspaceId: observerPrepared.workspaceId,
        },
        {
          attemptId: bound?.attemptId, sessionId: bound?.sessionId, memberId: bound?.memberId,
          targetVersion: bound?.targetVersion, intent: bound?.intent, route: bound?.route,
          receiptRef: bound?.receiptRef, fromRoute: bound?.fromRoute, phase: bound?.phase, turn: bound?.turn,
          step: bound?.step, sessionCutoffSeq: bound?.sessionCutoffSeq,
          pendingMessageIds: bound?.pendingMessageIds, workspaceId: bound?.workspaceId,
        })) {
        refuse('the prepared tuple differs from the observer\'s original prepared operation')
      }
    }
  }
  return { ok: reasons.length === 0, reasons }
}
