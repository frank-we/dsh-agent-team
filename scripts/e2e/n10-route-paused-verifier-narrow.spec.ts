/**
 * Narrow self-check for the B3.5 safe-stop judge (contract repair R1–R6): the
 * verifier unit-tested directly. The positive case is the REAL contract — raw
 * operations, JSON serialized, fed to the production function the parent
 * consumes; every negative proves the SAME function refuses a bad report.
 * Run: `node --import tsx --test scripts/e2e/n10-route-paused-verifier-narrow.spec.ts`
 * (the filename avoids `-b35` so the browser renderer never picks it up).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeLedgerOperationRow, verifyRoutePausedOutcome,
  ROUTE_PAUSED_FRESH_FACT_REQUEST_ID as FACT_REQUEST } from './n10-b35-route-paused.ts'

const ATTEMPT = 'attempt-n10-narrow-1'
const SESSION = 'session-n10-narrow'
const MEMBER = 'member:1'
const THREAD = 'thread:n10-narrow'
const MESSAGE = 'message:n10-narrow'
const WORKSPACE = 'workspace:1'
const DEBT_THREAD = 'thread:n10-narrow-debt'
const DEBT_MESSAGE = 'message:n10-narrow-debt'
const DEBT_THREAD_STARTED = {
  sequence: 5, kind: 'team/thread-started', requestId: 'producer-thread',
  actor: { kind: 'member', memberId: MEMBER },
  data: { workspaceId: WORKSPACE, projectRef: 'project:1', thread: { threadRef: DEBT_THREAD },
    anchor: { messageRef: DEBT_MESSAGE }, mentions: [MEMBER] },
}
const PREPARED = {
  sequence: 6, kind: 'team/route-admission-prepared', requestId: 'route-prepared:1',
  actor: { kind: 'host' },
  data: {
    attempt: { attemptId: ATTEMPT, sessionId: SESSION, memberId: MEMBER, targetVersion: 2,
      intent: { provider: 'p', model: 'm' }, route: { provider: 'p', model: 'm' }, receiptRef: 'receipt:n10-narrow' },
    workspaceId: WORKSPACE, phase: 'first', sessionCutoffSeq: 4,
    turn: 1, step: 1, pendingMessageIds: ['msg-1'],
  },
}
const PAUSED = {
  sequence: 7, kind: 'team/route-admission-paused', requestId: 'route-paused:1',
  actor: { kind: 'host' },
  data: { attempt: PREPARED.data.attempt, stage: 'commit-unknown', detail: 'prepared and never closed; cannot prove its outcome' },
}
const FACT_STARTED = {
  sequence: 8, kind: 'team/thread-started', requestId: FACT_REQUEST,
  actor: { kind: 'member', memberId: MEMBER },
  data: { workspaceId: WORKSPACE, projectRef: 'project:1', thread: { threadRef: THREAD },
    anchor: { messageRef: MESSAGE }, mentions: [MEMBER] },
}

const routePaused = (overrides: Record<string, unknown> = {}) => ({
  memberSession: SESSION, memberId: MEMBER,
  freshFactRef: THREAD, freshFactMessageRef: MESSAGE,
  freshFactWorkspaceId: WORKSPACE, freshFactProjectRef: 'project:1',
  originalDebt: { found: true, threadRef: DEBT_THREAD, messageRef: DEBT_MESSAGE, unreadCount: 1 },
  newFactUnread: 1,
  routeApplication: { kind: 'paused', detail: `attempt ${ATTEMPT} was prepared and never closed` },
  memberDiagnostics: [{ sessionId: SESSION, diagnostic: { class: 'route-admission-paused', detail: `attempt ${ATTEMPT} was prepared and never closed; the Session stays stopped` } }],
  adapterRequestsBefore: 0, adapterRequestsAfter: 0,
  admissionsBefore: 1, admissionsAfter: 1,
  sessionEventsAfter: [{ seq: 9, type: 'turn/end' }],
  convergence: { completed: true }, finalFlushBounded: true,
  ledgerPath: '/lane/ledger.sqlite', sessionsPath: '/lane/sessions',
  ...overrides,
})

const ship = (report: Record<string, unknown>, operations: readonly unknown[], withDebtRow = true): unknown =>
  JSON.parse(JSON.stringify({
    ok: true, outcome: 'route-paused',
    admissionsBefore: 1, admissionsAfter: 1,
    ledgerOperations: { ok: true, rows: withDebtRow ? [DEBT_THREAD_STARTED, ...operations] : operations },
    routePaused: routePaused(),
    ...report,
  }))

const expectation = (observerOperations: readonly unknown[] = [DEBT_THREAD_STARTED, PREPARED], readOk = true) => ({
  memberSession: SESSION, memberId: MEMBER, expectRecoveryBefore: 1,
  originalDebtThreadRef: DEBT_THREAD, originalDebtMessageRef: DEBT_MESSAGE,
  originalWorkspaceId: WORKSPACE, originalProjectRef: 'project:1',
  observerOperations, observerReadOk: readOk,
})

test('a real JSON-serialized safe-stop report passes the shared verifier', () => {
  const verdict = verifyRoutePausedOutcome({ report: ship({}, [PREPARED, PAUSED, FACT_STARTED]), expectation: expectation() })
  assert.equal(verdict.ok, true, verdict.reasons.join(' | '))
})

test('a flat pre-decoded substitute is refused — the ONE decode lives in the verifier (R1)', () => {
  const flat = [PREPARED, PAUSED, FACT_STARTED].map(row => decodeLedgerOperationRow(row))
  const verdict = verifyRoutePausedOutcome({ report: ship({}, flat), expectation: expectation() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('no prepared route attempt') || reason.includes('identity')))
})

test('top-level and routePaused admission counts must agree (R1)', () => {
  const verdict = verifyRoutePausedOutcome({
    report: ship({ admissionsAfter: 2 }, [PREPARED, PAUSED, FACT_STARTED]), expectation: expectation() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('disagree')))
})

test('a foreign Member or Session is refused (R2)', () => {
  const member = verifyRoutePausedOutcome({
    report: ship({ routePaused: routePaused({ memberId: 'member:other' }) }, [PREPARED, PAUSED, FACT_STARTED]),
    expectation: expectation() })
  assert.equal(member.ok, false)
  assert.ok(member.reasons.some(reason => reason.includes('different Member')))
  const session = verifyRoutePausedOutcome({
    report: ship({ routePaused: routePaused({ memberSession: 'session:other' }) }, [PREPARED, PAUSED, FACT_STARTED]),
    expectation: expectation() })
  assert.equal(session.ok, false)
  assert.ok(session.reasons.some(reason => reason.includes('different Member Session')))
})

test('a prepared attempt frozen for another Member/Session is refused (R2)', () => {
  const foreignAttempt = { ...PREPARED, data: { ...PREPARED.data,
    attempt: { ...PREPARED.data.attempt, sessionId: 'session:other', memberId: 'member:2' } } }
  const foreignPause = { ...PAUSED, data: { ...PAUSED.data, attempt: foreignAttempt.data.attempt } }
  const verdict = verifyRoutePausedOutcome({ report: ship({}, [foreignAttempt, foreignPause, FACT_STARTED]), expectation: expectation() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('another Session')))
})

test('a differing targetVersion/intent/route between prepared and pause is refused (R2)', () => {
  const drifted = { ...PAUSED, data: { ...PAUSED.data,
    attempt: { ...PREPARED.data.attempt, targetVersion: 9, intent: null } } }
  const verdict = verifyRoutePausedOutcome({ report: ship({}, [PREPARED, drifted, FACT_STARTED]), expectation: expectation() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('targetVersion 9') || reason.includes('intent/route/receiptRef')))
})

test('a missing plan field on the prepared attempt is refused (R2)', () => {
  const incomplete = { ...PREPARED, data: { ...PREPARED.data, sessionCutoffSeq: undefined } }
  const verdict = verifyRoutePausedOutcome({ report: ship({}, [incomplete, PAUSED, FACT_STARTED]), expectation: expectation() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('plan fields')))
})

test('a non-Host actor is refused (R2)', () => {
  const foreign = { ...PAUSED, actor: { kind: 'member', memberId: MEMBER } }
  const verdict = verifyRoutePausedOutcome({ report: ship({}, [PREPARED, foreign, FACT_STARTED]), expectation: expectation() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('Host actor')))
})

test('a missing, non-integer or reversed sequence is refused (R2.4)', () => {
  const missing = { ...PAUSED, sequence: undefined }
  const missingVerdict = verifyRoutePausedOutcome({ report: ship({}, [PREPARED, missing, FACT_STARTED]), expectation: expectation() })
  assert.equal(missingVerdict.ok, false)
  assert.ok(missingVerdict.reasons.some(reason => reason.includes('safe integers')))
  const nan = { ...PAUSED, sequence: Number.NaN }
  const nanVerdict = verifyRoutePausedOutcome({ report: ship({}, [PREPARED, nan, FACT_STARTED]), expectation: expectation() })
  assert.equal(nanVerdict.ok, false)
  assert.ok(nanVerdict.reasons.some(reason => reason.includes('safe integers')))
  const reversed = { ...PAUSED, sequence: 5 }
  const reversedVerdict = verifyRoutePausedOutcome({ report: ship({}, [PREPARED, reversed, FACT_STARTED]), expectation: expectation() })
  assert.equal(reversedVerdict.ok, false)
  assert.ok(reversedVerdict.reasons.some(reason => reason.includes('did not land after')))
})

test('a fresh fact with a wrong/missing request, thread, anchor or workspace binding is refused (R2.5)', () => {
  const wrongThread = { ...FACT_STARTED, data: { ...FACT_STARTED.data, thread: { threadRef: 'thread:other' } } }
  const threadVerdict = verifyRoutePausedOutcome({ report: ship({}, [PREPARED, PAUSED, wrongThread]), expectation: expectation() })
  assert.equal(threadVerdict.ok, false)
  assert.ok(threadVerdict.reasons.some(reason => reason.includes('ledger thread')))
  const noAnchor = { ...FACT_STARTED, data: { ...FACT_STARTED.data, anchor: undefined } }
  const anchorVerdict = verifyRoutePausedOutcome({ report: ship({}, [PREPARED, PAUSED, noAnchor]), expectation: expectation() })
  assert.equal(anchorVerdict.ok, false)
  assert.ok(anchorVerdict.reasons.some(reason => reason.includes('anchor')))
  const foreignWorkspace = { ...FACT_STARTED, data: { ...FACT_STARTED.data, workspaceId: 'workspace:other' } }
  const workspaceVerdict = verifyRoutePausedOutcome({ report: ship({}, [PREPARED, PAUSED, foreignWorkspace]), expectation: expectation() })
  assert.equal(workspaceVerdict.ok, false)
  assert.ok(workspaceVerdict.reasons.some(reason => reason.includes('Workspace')))
  const noFactRow = verifyRoutePausedOutcome({ report: ship({}, [PREPARED, PAUSED]), expectation: expectation() })
  assert.equal(noFactRow.ok, false)
  assert.ok(noFactRow.reasons.some(reason => reason.includes('thread-started')))
})

test('a contradictory closing record for the stopped attempt is refused (R2.6)', () => {
  const associated = { sequence: 9, kind: 'team/route-request-associated', requestId: 'assoc:1',
    actor: { kind: 'host' },
    data: { attempt: PREPARED.data.attempt, settlementSeq: 5, headerSeq: 5, turn: 1, step: 'writer.append' } }
  const verdict = verifyRoutePausedOutcome({ report: ship({}, [PREPARED, PAUSED, FACT_STARTED, associated]), expectation: expectation() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('contradictory')))
})

test('the original debt must be bound, unread, and not replaceable by the fresh fact (R3)', () => {
  const unbound = verifyRoutePausedOutcome({
    report: ship({ routePaused: routePaused({ originalDebt: { found: true, threadRef: THREAD, messageRef: null, unreadCount: 1 } }) },
      [PREPARED, PAUSED, FACT_STARTED]), expectation: expectation() })
  assert.equal(unbound.ok, false)
  assert.ok(unbound.reasons.some(reason => reason.includes('ORIGINAL debt')))
  const unread = verifyRoutePausedOutcome({
    report: ship({ routePaused: routePaused({ originalDebt: { found: true, threadRef: THREAD, messageRef: MESSAGE, unreadCount: 0 } }) },
      [PREPARED, PAUSED, FACT_STARTED]), expectation: expectation() })
  assert.equal(unread.ok, false)
  assert.ok(unread.reasons.some(reason => reason.includes('original debt')))
  const absent = verifyRoutePausedOutcome({
    report: ship({ routePaused: routePaused({ originalDebt: { found: false, threadRef: null, messageRef: null, unreadCount: 0 } }) },
      [PREPARED, PAUSED, FACT_STARTED]), expectation: expectation() })
  assert.equal(absent.ok, false)
  assert.ok(absent.reasons.some(reason => reason.includes('ORIGINAL debt')))
})

test('a fresh fact without unread, message ref, or workspace binding is refused (R3)', () => {
  const noUnread = verifyRoutePausedOutcome({
    report: ship({ routePaused: routePaused({ newFactUnread: 0 }) }, [PREPARED, PAUSED, FACT_STARTED]), expectation: expectation() })
  assert.equal(noUnread.ok, false)
  assert.ok(noUnread.reasons.some(reason => reason.includes('fresh fact is not discoverable')))
  const noMessage = verifyRoutePausedOutcome({
    report: ship({ routePaused: routePaused({ freshFactMessageRef: '' }) }, [PREPARED, PAUSED, FACT_STARTED]), expectation: expectation() })
  assert.equal(noMessage.ok, false)
  assert.ok(noMessage.reasons.some(reason => reason.includes('message reference')))
  const noBinding = verifyRoutePausedOutcome({
    report: ship({ routePaused: routePaused({ freshFactWorkspaceId: undefined, freshFactProjectRef: undefined }) },
      [PREPARED, PAUSED, FACT_STARTED]), expectation: expectation() })
  assert.equal(noBinding.ok, false)
  assert.ok(noBinding.reasons.some(reason => reason.includes('Workspace/Project')))
})

test('recovery adapter counts must be cumulative 0/0 (R4)', () => {
  const verdict = verifyRoutePausedOutcome({
    report: ship({ routePaused: routePaused({ adapterRequestsBefore: 1, adapterRequestsAfter: 1 }) },
      [PREPARED, PAUSED, FACT_STARTED]), expectation: expectation() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('0/0')))
})

test('a new ordinary user/message after the fresh fact is refused (R4)', () => {
  const verdict = verifyRoutePausedOutcome({
    report: ship({ routePaused: routePaused({
      sessionEventsAfter: [{ seq: 9, type: 'user/message' }] }) }, [PREPARED, PAUSED, FACT_STARTED]), expectation: expectation() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('ordinary user/message')))
})

test('an unconverged observation, missed evidence block, or wrong outcome is refused (R5, declared outcome)', () => {
  const unconverged = verifyRoutePausedOutcome({
    report: ship({ routePaused: routePaused({ convergence: { completed: false, reason: 'the observation did not converge within the shared budget' } }) },
      [PREPARED, PAUSED, FACT_STARTED]), expectation: expectation() })
  assert.equal(unconverged.ok, false)
  assert.ok(unconverged.reasons.some(reason => reason.includes('did not converge')))
  const noBlock = verifyRoutePausedOutcome({
    report: { ok: true, outcome: 'route-paused', admissionsBefore: 1, admissionsAfter: 1,
      ledgerOperations: { ok: true, rows: [PREPARED, PAUSED, FACT_STARTED] } }, expectation: expectation() })
  assert.equal(noBlock.ok, false)
  assert.ok(noBlock.reasons.some(reason => reason.includes('no routePaused evidence block')))
  const resumed = verifyRoutePausedOutcome({
    report: ship({ outcome: 'resumed' }, [PREPARED, PAUSED, FACT_STARTED]), expectation: expectation() })
  assert.equal(resumed.ok, false)
  assert.ok(resumed.reasons.some(reason => reason.includes('route-paused')))
})

test('an incomplete device report is refused (R5)', () => {
  const verdict = verifyRoutePausedOutcome({
    report: ship({ ok: false }, [PREPARED, PAUSED, FACT_STARTED]), expectation: expectation() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('did not complete')))
})

test('an observer that already saw a pause, never saw the prepared attempt, or read a different tuple is refused (R2.6)', () => {
  const earlyPause = verifyRoutePausedOutcome({ report: ship({}, [PREPARED, PAUSED, FACT_STARTED]), expectation: expectation([PREPARED, PAUSED]) })
  assert.equal(earlyPause.ok, false)
  assert.ok(earlyPause.reasons.some(reason => reason.includes('not this run')))
  const blind = verifyRoutePausedOutcome({ report: ship({}, [PREPARED, PAUSED, FACT_STARTED]), expectation: expectation([]) })
  assert.equal(blind.ok, false)
  assert.ok(blind.reasons.some(reason => reason.includes('never saw the original prepared')))
  const drifted = { ...PREPARED, data: { ...PREPARED.data, sessionCutoffSeq: 99 } }
  const tuple = verifyRoutePausedOutcome({ report: ship({}, [PREPARED, PAUSED, FACT_STARTED]), expectation: expectation([drifted]) })
  assert.equal(tuple.ok, false)
  assert.ok(tuple.reasons.some(reason => reason.includes('differs from the observer')))
})

test('a failed observer read is refused (R2.6)', () => {
  const verdict = verifyRoutePausedOutcome({ report: ship({}, [PREPARED, PAUSED, FACT_STARTED]), expectation: expectation([PREPARED], false) })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('observer could not read')))
})


test('R3: the debt ledger row removed is refused (ar #1)', () => {
  const verdict = verifyRoutePausedOutcome({ report: ship({}, [PREPARED, PAUSED, FACT_STARTED], false), expectation: expectation() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('no anchor')))
})

test('R3: a fresh fact with empty mentions is refused (ar #2)', () => {
  const noMentions = { ...FACT_STARTED, data: { ...FACT_STARTED.data, mentions: [] } }
  const verdict = verifyRoutePausedOutcome({ report: ship({}, [DEBT_THREAD_STARTED, PREPARED, PAUSED, noMentions]), expectation: expectation() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('does not mention')))
})

test('R3: a fresh fact moved to another Workspace is refused (ar #3)', () => {
  const foreign = { ...FACT_STARTED, data: { ...FACT_STARTED.data, workspaceId: 'workspace:other' } }
  const verdict = verifyRoutePausedOutcome({
    report: ship({ routePaused: routePaused({ freshFactWorkspaceId: 'workspace:other' }) },
      [DEBT_THREAD_STARTED, PREPARED, PAUSED, foreign]), expectation: expectation() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('Workspace')))
})

test('R2: a paused application with a foreign cause is refused (ar #4)', () => {
  const verdict = verifyRoutePausedOutcome({
    report: ship({ routePaused: routePaused({
      routeApplication: { kind: 'paused', detail: 'capacity unknown for this window' },
      memberDiagnostics: [{ sessionId: SESSION, diagnostic: { class: 'route-admission-paused', detail: 'capacity unknown' } }] }) },
      [DEBT_THREAD_STARTED, PREPARED, PAUSED, FACT_STARTED]), expectation: expectation() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('does not name this attempt')))
})

test('R2: a real unbound-model Member passes (ar 9551)', () => {
  const unbound = { attemptId: ATTEMPT, sessionId: SESSION, memberId: MEMBER, targetVersion: 0,
    intent: null, route: { provider: 'p', model: 'm' } }
  const unboundPrepared = { ...PREPARED, data: { ...PREPARED.data, attempt: unbound } }
  const unboundPaused = { ...PAUSED, data: { ...PAUSED.data, attempt: unbound } }
  const verdict = verifyRoutePausedOutcome({
    report: ship({ routePaused: routePaused() },
      [DEBT_THREAD_STARTED, unboundPrepared, unboundPaused, FACT_STARTED]),
    expectation: expectation([DEBT_THREAD_STARTED, unboundPrepared]) })
  assert.equal(verdict.ok, true, 'the real unbound-model report must pass: ' + verdict.reasons.join(' | '))
})

test('R2: a truly missing intent field is refused (ar #5)', () => {
  const stripped = { ...PREPARED, data: { ...PREPARED.data,
    attempt: { ...PREPARED.data.attempt, intent: undefined, targetVersion: undefined, route: undefined } } }
  const verdict = verifyRoutePausedOutcome({ report: ship({}, [DEBT_THREAD_STARTED, stripped, PAUSED, FACT_STARTED]), expectation: expectation() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('legal null') || reason.includes('targetVersion')))
})

test('R2: an illegal phase or negative turn/cutoff is refused (ar #6)', () => {
  const illegal = { ...PREPARED, data: { ...PREPARED.data, phase: 42, turn: -1 } }
  const verdict = verifyRoutePausedOutcome({ report: ship({}, [DEBT_THREAD_STARTED, illegal, PAUSED, FACT_STARTED]), expectation: expectation() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('illegal turn/cutoff') || reason.includes('plan fields')))
})

test('R2: a differing fromRoute between prepared and pause is refused (ar #7)', () => {
  const drifted = { ...PAUSED, data: { ...PAUSED.data,
    attempt: { ...PREPARED.data.attempt, fromRoute: { provider: 'other' } } } }
  const verdict = verifyRoutePausedOutcome({ report: ship({}, [DEBT_THREAD_STARTED, PREPARED, drifted, FACT_STARTED]), expectation: expectation() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('fromRoute')))
})

test('decodeLedgerOperationRow reads raw fields and leaves absent ones null', () => {
  const row = decodeLedgerOperationRow(PAUSED)
  assert.equal(row.sequence, 7)
  assert.equal(row.attemptId, ATTEMPT)
  assert.equal(row.stage, 'commit-unknown')
  assert.equal(row.actorIsHost, true)
  assert.equal(row.threadRef, null)
  const empty = decodeLedgerOperationRow(undefined)
  assert.equal(empty.kind, '')
  assert.equal(empty.sequence, null)
})
