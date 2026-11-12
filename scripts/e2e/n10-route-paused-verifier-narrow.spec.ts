/**
 * Narrow self-check for the B3.5 safe-stop judge (dated 2026-11-12
 * replacement card §3/O3): the shared route-paused verifier unit-tested
 * directly — no installed composition, no browser, no parent. The positive
 * case proves one accurate safe stop passes; every negative case proves the
 * SAME function rejects a wrong-object, wrong-stage, extra-request,
 * extra-admission, missing-debt, fabricated-association, or missing-witness
 * report. The verifier accepting any of these would let a wrong result wear
 * the safe-stop name.
 *
 * Run: `node --import tsx --test scripts/e2e/n10-route-paused-verifier-narrow.spec.ts`
 * (the filename avoids `-b35` so the browser renderer never picks it up).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeLedgerOperationRow, verifyRoutePausedOutcome,
  ROUTE_PAUSED_FRESH_FACT_REQUEST_ID as FACT_REQUEST } from './n10-b35-route-paused.ts'

const ATTEMPT = 'attempt-n10-narrow-1'
const SESSION = 'session-n10-narrow'
const THREAD = 'thread:n10-narrow'
const PREPARED = { kind: 'team/route-admission-prepared', sequence: 6, requestId: 'route-prepared:1',
  data: { attempt: { attemptId: ATTEMPT, sessionId: SESSION, memberId: 'member:1', targetVersion: 2 },
    workspaceId: 'workspace:1', phase: 'user-append-no-request', sessionCutoffSeq: 4, turn: 1, step: 'writer.append',
    pendingMessageIds: [] } }
const PAUSED = { kind: 'team/route-admission-paused', sequence: 7, requestId: 'route-paused:1',
  data: { attempt: PREPARED.data.attempt, stage: 'commit-unknown', detail: 'prepared and never closed; cannot prove its outcome' } }
const FACT_STARTED = { kind: 'team/thread-started', sequence: 8, requestId: FACT_REQUEST,
  data: { thread: { threadRef: THREAD } } }

const evidence = (overrides: Record<string, unknown> = {}) => ({
  memberSession: SESSION, memberId: 'member:1',
  freshFactRef: THREAD, freshFactMessageRef: 'message:1', newFactUnread: 1,
  routeApplication: { kind: 'paused', code: 'route-admission', detail: 'prepared and never closed' },
  memberDiagnostics: [{ sessionId: SESSION, diagnostic: { class: 'route-admission-paused', detail: 'x' } }],
  adapterRequestsBefore: 0, adapterRequestsAfter: 0,
  admissionsBefore: 1, admissionsAfter: 1,
  ledgerPath: '/lane/ledger.sqlite', sessionsPath: '/lane/sessions',
  ...overrides,
})

const report = (overrides: {
  report?: Record<string, unknown>; routePaused?: Record<string, unknown>; rows?: unknown[]
} = {}) => ({
  ok: true, outcome: 'route-paused',
  ledgerOperations: { ok: true, rows: overrides.rows ?? [PREPARED, PAUSED, FACT_STARTED] },
  routePaused: overrides.routePaused ?? evidence(),
  ...(overrides.report ?? {}),
})

const observer = (rows: unknown[] = [PREPARED], readOk = true) => ({
  memberSession: SESSION, expectRecoveryBefore: 1, observerRows: rows.map(row => decodeLedgerOperationRow(row)), observerReadOk: readOk,
})

test('an accurate safe stop passes the shared verifier', () => {
  const verdict = verifyRoutePausedOutcome({ report: report(), expectation: observer() })
  assert.equal(verdict.ok, true, verdict.reasons.join(' | '))
})

test('the REAL report wiring passes: rows already flat-decoded by the child keep identity (ar 9217 ②)', () => {
  const flat = [PREPARED, PAUSED, FACT_STARTED].map(row => decodeLedgerOperationRow(row))
  assert.notEqual(flat[0]!.attemptId, null, 'the flat decode lost the prepared identity')
  const verdict = verifyRoutePausedOutcome({ report: report({ rows: flat }), expectation: observer() })
  assert.equal(verdict.ok, true, verdict.reasons.join(' | '))
})

test('decodeLedgerOperationRow reads raw fields and leaves absent ones null', () => {
  const row = decodeLedgerOperationRow(PAUSED)
  assert.equal(row.sequence, 7)
  assert.equal(row.attemptId, ATTEMPT)
  assert.equal(row.stage, 'commit-unknown')
  assert.equal(row.threadRef, null)
  const empty = decodeLedgerOperationRow(undefined)
  assert.equal(empty.kind, '')
  assert.equal(empty.sequence, null)
})

test('a resumed outcome is rejected even with otherwise perfect evidence', () => {
  const verdict = verifyRoutePausedOutcome({ report: report({ report: { outcome: 'resumed' } }), expectation: observer() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('route-paused')))
})

test('an incomplete device report (ok:false) is rejected', () => {
  const verdict = verifyRoutePausedOutcome({ report: report({ report: { ok: false } }), expectation: observer() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('did not complete')))
})

test('a pause naming another attempt identity is rejected', () => {
  const foreign = { ...PAUSED, data: { ...PAUSED.data, attempt: { ...PREPARED.data.attempt, attemptId: 'attempt-foreign' } } }
  const verdict = verifyRoutePausedOutcome({ report: report({ rows: [PREPARED, foreign, FACT_STARTED] }), expectation: observer() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('bind to a prepared attempt')))
})

test('a pause of another Session is rejected', () => {
  const foreign = { ...PAUSED, data: { ...PAUSED.data, attempt: { ...PREPARED.data.attempt, sessionId: 'session:other' } } }
  const verdict = verifyRoutePausedOutcome({ report: report({ rows: [PREPARED, foreign, FACT_STARTED] }), expectation: observer() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('another Session')))
})

test('a wrong stop stage is rejected', () => {
  const wrongStage = { ...PAUSED, data: { ...PAUSED.data, stage: 'capacity-unknown' } }
  const verdict = verifyRoutePausedOutcome({ report: report({ rows: [PREPARED, wrongStage, FACT_STARTED] }), expectation: observer() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('commit-unknown')))
})

test('new adapter requests or new admissions are rejected', () => {
  const requests = verifyRoutePausedOutcome({
    report: report({ routePaused: evidence({ adapterRequestsAfter: 1 }) }), expectation: observer() })
  assert.equal(requests.ok, false)
  assert.ok(requests.reasons.some(reason => reason.includes('adapter requests')))
  const admissions = verifyRoutePausedOutcome({
    report: report({ routePaused: evidence({ admissionsAfter: 2 }) }), expectation: observer() })
  assert.equal(admissions.ok, false)
  assert.ok(admissions.reasons.some(reason => reason.includes('new admissions')))
})

test('a fresh fact that never committed, or committed before the pause, is rejected', () => {
  const missing = verifyRoutePausedOutcome({ report: report({ rows: [PREPARED, PAUSED] }), expectation: observer() })
  assert.equal(missing.ok, false)
  assert.ok(missing.reasons.some(reason => reason.includes('thread-started')))
  const early = { ...FACT_STARTED, sequence: 6 }
  const misordered = verifyRoutePausedOutcome({ report: report({ rows: [PREPARED, PAUSED, early] }), expectation: observer() })
  assert.equal(misordered.ok, false)
  assert.ok(misordered.reasons.some(reason => reason.includes('before the pause')))
})

test('a consumed fresh fact (no unread) is rejected', () => {
  const verdict = verifyRoutePausedOutcome({ report: report({ routePaused: evidence({ newFactUnread: 0 }) }), expectation: observer() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('unread')))
})

test('a fabricated association record for the stopped attempt is rejected', () => {
  const associated = { kind: 'team/route-request-associated', sequence: 9, requestId: 'assoc:1',
    data: { attempt: PREPARED.data.attempt, settlementSeq: 5, headerSeq: 5, turn: 1, step: 'writer.append' } }
  const verdict = verifyRoutePausedOutcome({ report: report({ rows: [PREPARED, PAUSED, FACT_STARTED, associated] }), expectation: observer() })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('fabricated')))
})

test('a store-witness-free or unread-free report is rejected', () => {
  const witness = verifyRoutePausedOutcome({ report: report({ routePaused: evidence({ ledgerPath: '', sessionsPath: '' }) }), expectation: observer() })
  assert.equal(witness.ok, false)
  assert.ok(witness.reasons.some(reason => reason.includes('store witness')))
  const application = verifyRoutePausedOutcome({ report: report({ routePaused: evidence({ routeApplication: { kind: 'applied' } }) }), expectation: observer() })
  assert.equal(application.ok, false)
  assert.ok(application.reasons.some(reason => reason.includes('application is not paused')))
})

test('an observer that already saw the pause, or never saw the prepared attempt, is rejected', () => {
  const earlyPause = verifyRoutePausedOutcome({ report: report(), expectation: observer([PREPARED, PAUSED]) })
  assert.equal(earlyPause.ok, false)
  assert.ok(earlyPause.reasons.some(reason => reason.includes('not this run')))
  const blind = verifyRoutePausedOutcome({ report: report(), expectation: observer([]) })
  assert.equal(blind.ok, false)
  assert.ok(blind.reasons.some(reason => reason.includes('never saw the original prepared attempt')))
})

test('a failed observer ledger read is rejected', () => {
  const verdict = verifyRoutePausedOutcome({ report: report(), expectation: observer([], false) })
  assert.equal(verdict.ok, false)
  assert.ok(verdict.reasons.some(reason => reason.includes('observer could not read')))
})
