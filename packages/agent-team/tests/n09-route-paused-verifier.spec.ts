import { describe, expect, it } from 'vitest'
import { verifyRoutePaused, type RoutePausedEvidence, type RoutePausedExpectation } from './helpers/n09-route-paused-verifier.ts'

const expectation: RoutePausedExpectation = {
  window: 'verifier-negative',
  outcome: 'route-paused',
  reasonIncludes: 'was prepared and never closed',
  noticeQueuedBefore: 1,
  oldInputStillQueued: true,
}

const REASON = "the route admission 'attempt:1' was prepared and never closed; the Session stays stopped"

/** One evidence bundle that fits the declared window; each control below breaks one fact. */
const valid = (): RoutePausedEvidence => ({
  window: expectation.window,
  actor: { memberId: 'member:1', sessionId: 'session:1' },
  prepared: { sequence: 5, attemptId: 'attempt:1', sessionId: 'session:1', memberId: 'member:1', phase: 'first', turn: 1, step: 1 },
  pause: { sequence: 7, attemptId: 'attempt:1', stage: 'commit-unknown', detail: REASON },
  application: { kind: 'paused', code: 'preparation-failed', detail: REASON },
  stops: [{ kind: 'migration-unsafe', detail: REASON }],
  diagnosticClass: null,
  requests: { before: 2, after: 2 },
  admission: { preparedRowsAfter: 0, userMessagesBefore: 4, userMessagesAfter: 4 },
  input: { noticeId: 'notice:1', noticeQueuedBefore: 1, noticeQueuedAfter: 1, oldBodyRequested: false, oldBodyStillQueued: true },
  freshFact: { threadRef: 'thread:1', sequence: 8, commitKind: 'committed', unread: 1 },
  session: { settlementsBefore: [30], settlementsAfter: [30], headersBefore: [12], headersAfter: [12] },
  store: { ledger: '/tmp/n09-ledger.sqlite', sessions: '/tmp/n09-sessions', witness: true },
})

describe('N09 stopped-window verifier — the declared outcome is the only acceptance', () => {
  it('accepts one accurate declared route-paused window', () => {
    expect(() => verifyRoutePaused(valid(), expectation)).not.toThrow()
  })

  it('refuses a resumed window posing as paused: a fresh request was spent', () => {
    expect(() => verifyRoutePaused({ ...valid(), requests: { before: 2, after: 3 } }, expectation)).toThrow(/new Adapter request/)
  })

  it('refuses a pause that belongs to another attempt', () => {
    expect(() => verifyRoutePaused({ ...valid(), pause: { ...valid().pause!, attemptId: 'attempt:2' } }, expectation)).toThrow(/not the prepared attempt/)
  })

  it('refuses evidence from another Session', () => {
    expect(() => verifyRoutePaused({ ...valid(), prepared: { ...valid().prepared!, sessionId: 'session:2' } }, expectation)).toThrow(/belongs to Session/)
  })

  it('refuses a pause whose stage is not the declared one', () => {
    expect(() => verifyRoutePaused({ ...valid(), pause: { ...valid().pause!, stage: 'normal-capacity' } }, expectation)).toThrow(/not commit-unknown/)
  })

  it('refuses another window\'s reason', () => {
    const other = 'the route association could not be recorded (flush listener rejected (test seam)); the Session stops admitting new normals'
    expect(() => verifyRoutePaused({
      ...valid(),
      pause: { ...valid().pause!, detail: other },
      application: { kind: 'paused', detail: other },
      stops: [{ kind: 'migration-unsafe', detail: other }],
    }, expectation)).toThrow(/does not name the declared reason/)
  })

  it('refuses a new route admission prepared after the pause', () => {
    expect(() => verifyRoutePaused({ ...valid(), admission: { ...valid().admission, preparedRowsAfter: 1 } }, expectation)).toThrow(/new route admission/)
  })

  it('refuses an admission that spliced input into the Session', () => {
    expect(() => verifyRoutePaused({ ...valid(), admission: { ...valid().admission, userMessagesAfter: 5 } }, expectation)).toThrow(/spliced input/)
  })

  it('refuses a fresh fact that did not commit', () => {
    expect(() => verifyRoutePaused({ ...valid(), freshFact: { ...valid().freshFact, commitKind: 'rejected' } }, expectation)).toThrow(/did not commit/)
  })

  it('refuses a fresh fact that is not discoverable as unread', () => {
    expect(() => verifyRoutePaused({ ...valid(), freshFact: { ...valid().freshFact, unread: 0 } }, expectation)).toThrow(/not discoverable as unread/)
  })

  it('refuses a fresh fact that precedes the pause', () => {
    expect(() => verifyRoutePaused({ ...valid(), freshFact: { ...valid().freshFact, sequence: 6 } }, expectation)).toThrow(/does not follow the pause/)
  })

  it('refuses a fabricated association row', () => {
    expect(() => verifyRoutePaused({ ...valid(), association: { sequence: 9, attemptId: 'attempt:1' } }, expectation)).toThrow(/association row/)
  })

  it('refuses a fabricated settlement the Session does not hold', () => {
    expect(() => verifyRoutePaused({ ...valid(), settlement: { seq: 999, headerSeq: 12, type: 'assistant/message' } }, expectation)).toThrow(/settlement sequence 999 is not on the Session/)
  })

  it('refuses a fabricated settlement header the Session does not hold', () => {
    expect(() => verifyRoutePaused({ ...valid(), settlement: { seq: 30, headerSeq: 999, type: 'assistant/message' } }, expectation)).toThrow(/header sequence 999 is not on the Session/)
  })

  it('refuses a stopped window that added a settlement', () => {
    expect(() => verifyRoutePaused({ ...valid(), session: { ...valid().session, settlementsAfter: [30, 31] } }, expectation)).toThrow(/added a settlement/)
  })

  it('refuses a stopped window that started a request', () => {
    expect(() => verifyRoutePaused({ ...valid(), session: { ...valid().session, headersAfter: [12, 13] } }, expectation)).toThrow(/started a request/)
  })

  it('refuses an unrelated failure class posing as the stop', () => {
    expect(() => verifyRoutePaused({ ...valid(), diagnosticClass: 'runtime' }, expectation)).toThrow(/unrelated failure class/)
  })

  it('refuses a wrong stop kind', () => {
    expect(() => verifyRoutePaused({ ...valid(), stops: [{ kind: 'member-retired', detail: REASON }] }, expectation)).toThrow(/not the typed migration-unsafe/)
  })

  it('refuses two stops for one window', () => {
    expect(() => verifyRoutePaused({ ...valid(), stops: [...valid().stops, ...valid().stops] }, expectation)).toThrow(/typed stops were observed/)
  })

  it('refuses a consumed original notice', () => {
    expect(() => verifyRoutePaused({ ...valid(), input: { ...valid().input, noticeQueuedAfter: 0 } }, expectation)).toThrow(/consumed or stacked/)
  })

  it('refuses a missing store witness', () => {
    expect(() => verifyRoutePaused({ ...valid(), store: { ...valid().store, witness: false } }, expectation)).toThrow(/store witness is missing/)
  })

  it('refuses a pause that carries no attempt identity', () => {
    const { attemptId: _dropped, ...pauseWithoutAttempt } = valid().pause!
    expect(() => verifyRoutePaused({ ...valid(), pause: pauseWithoutAttempt }, expectation)).toThrow(/names no attempt|not the prepared attempt/)
  })

  it('refuses a window with no prepared attempt', () => {
    const { prepared: _dropped, ...evidenceWithoutAttempt } = valid()
    expect(() => verifyRoutePaused(evidenceWithoutAttempt, expectation)).toThrow(/no prepared attempt/)
  })
})
