import { describe, expect, it } from 'vitest'
import { verifyRoutePaused, type RoutePausedEvidence, type RoutePausedExpectation } from './helpers/n09-route-paused-verifier.ts'

const attempt = {
  attemptId: 'attempt:1', memberId: 'member:1', sessionId: 'session:1',
  targetVersion: 2, receiptRef: 'receipt:1', intent: { provider: 'p', model: 'm' },
  route: { provider: 'p', model: 'm' },
} as const

const REASON = "the route admission 'attempt:1' was prepared and never closed; the Session stays stopped"

const expectation: RoutePausedExpectation = {
  window: 'verifier-negative',
  outcome: 'route-paused',
  memberId: 'member:1',
  sessionId: 'session:1',
  declaredReason: 'was prepared and never closed',
  declaredPauseDetail: REASON,
  frozenAttempt: attempt,
  frozenPlan: { phase: 'first', turn: 1, step: 1, sessionCutoffSeq: 4, pendingMessageIds: ['notice:1'] },
  originalDebt: { threadRef: 'thread:debt', messageRef: 'message:debt' },
  noticeQueuedBefore: 1,
  oldInputStillQueued: true,
}


/** One evidence bundle that fits the declared window; each control below breaks one fact. */
const valid = (): RoutePausedEvidence => ({
  actor: { memberId: 'member:1', sessionId: 'session:1' },
  prepared: {
    sequence: 5, attemptId: 'attempt:1', sessionId: 'session:1', memberId: 'member:1',
    phase: 'first', turn: 1, step: 1, sessionCutoffSeq: 4, pendingMessageIds: ['notice:1'],
    attempt,
  },
  pause: { sequence: 7, attemptId: 'attempt:1', sessionId: 'session:1', memberId: 'member:1', stage: 'commit-unknown', detail: REASON, attempt },
  application: { kind: 'paused', code: 'preparation-failed', detail: REASON },
  stops: [{ kind: 'migration-unsafe', detail: REASON }],
  diagnosticClass: null,
  requests: { before: 2, after: 2 },
  admission: { preparedRowsAfter: 0, userMessagesBefore: 4, userMessagesAfter: 4 },
  input: { noticeId: 'notice:1', noticeQueuedBefore: 1, noticeQueuedAfter: 1, oldBodyRequested: false, oldBodyStillQueued: true },
  originalDebt: { threadRef: 'thread:debt', messageRef: 'message:debt', unreadCount: 1 },
  freshFact: { threadRef: 'thread:1', ledgerThreadRef: 'thread:1', sequence: 8, commitKind: 'committed', unread: 1 },
  session: { settlementsBefore: [30], settlementsAfter: [30], headersBefore: [12], headersAfter: [12] },
  store: { ledger: '/tmp/n09-ledger.sqlite', sessions: '/tmp/n09-sessions', witness: true },
})

describe('N09 stopped-window verifier — the declared outcome is the only acceptance', () => {
  it('accepts one accurate declared route-paused window', () => {
    expect(() => verifyRoutePaused(valid(), expectation)).not.toThrow()
  })

  it('accepts a live-latch window whose exact fault detail the parent froze before the heal', () => {
    const liveReason = 'the route association could not be recorded (flush listener rejected (test seam)); the Session stops admitting new normals'
    const live: RoutePausedExpectation = {
      ...expectation,
      declaredReason: 'the route association could not be recorded',
      declaredPauseDetail: liveReason,
      originalDebt: { ...expectation.originalDebt, unreadCount: 2 },
    }
    expect(() => verifyRoutePaused({
      ...valid(),
      pause: { ...valid().pause!, detail: liveReason },
      application: { kind: 'paused', detail: liveReason },
      stops: [{ kind: 'migration-unsafe', detail: liveReason }],
      originalDebt: { ...valid().originalDebt!, unreadCount: 2 },
    }, live)).not.toThrow()
  })

  it('refuses a resumed window posing as paused: a fresh request was spent', () => {
    expect(() => verifyRoutePaused({ ...valid(), requests: { before: 2, after: 3 } }, expectation)).toThrow(/new Adapter request/)
  })

  it('refuses a pause that belongs to another attempt', () => {
    expect(() => verifyRoutePaused({
      ...valid(),
      pause: { ...valid().pause!, attemptId: 'attempt:2', attempt: { ...attempt, attemptId: 'attempt:2' } },
    }, expectation)).toThrow(/not the prepared attempt/)
  })

  it('refuses evidence from another Session even when the evidence agrees with itself', () => {
    const swapped = { sessionId: 'session:2', memberId: 'member:2' }
    expect(() => verifyRoutePaused({
      ...valid(),
      actor: { memberId: swapped.memberId, sessionId: swapped.sessionId },
      prepared: { ...valid().prepared!, sessionId: swapped.sessionId, memberId: swapped.memberId, attempt: { ...attempt, ...swapped } },
      pause: { ...valid().pause!, sessionId: swapped.sessionId, memberId: swapped.memberId, attempt: { ...attempt, ...swapped } },
    }, expectation)).toThrow(/not the frozen Member/)
  })

  it('refuses an actor that does not match the frozen Member', () => {
    expect(() => verifyRoutePaused({
      ...valid(),
      actor: { memberId: 'member:9', sessionId: 'session:1' },
    }, expectation)).toThrow(/not the frozen Member/)
  })

  it('refuses a pause whose stage is not the declared one', () => {
    expect(() => verifyRoutePaused({ ...valid(), pause: { ...valid().pause!, stage: 'normal-capacity' } }, expectation)).toThrow(/not commit-unknown/)
  })

  it('refuses the same attempt carrying another window\'s reason', () => {
    const other = 'the route association could not be recorded (flush listener rejected (test seam)); the Session stops admitting new normals'
    expect(() => verifyRoutePaused({
      ...valid(),
      pause: { ...valid().pause!, detail: other },
      application: { kind: 'paused', detail: other },
      stops: [{ kind: 'migration-unsafe', detail: other }],
    }, expectation)).toThrow(/does not carry the declared reason/)
  })

  it('refuses a reason superset in the application projection: the detail must be verbatim the durable pause detail', () => {
    expect(() => verifyRoutePaused({
      ...valid(),
      application: { kind: 'paused', detail: `${REASON} (and something else went wrong)` },
    }, expectation)).toThrow(/not verbatim the durable pause detail/)
  })

  it('refuses a reworded typed stop that merely contains the declared phrase', () => {
    expect(() => verifyRoutePaused({
      ...valid(),
      stops: [{ kind: 'migration-unsafe', detail: `${REASON}; also the adapter was slow` }],
    }, expectation)).toThrow(/typed stop's detail is not verbatim/)
  })

  it('refuses a cold pause detail that does not name this run\'s prepared attempt', () => {
    expect(() => verifyRoutePaused({
      ...valid(),
      pause: { ...valid().pause!, detail: 'the route admission was prepared and never closed; the Session stays stopped' },
    }, expectation)).toThrow(/not the declared exact template/)
  })

  it('refuses a live-latch window whose pause detail drifted from the frozen fault fact', () => {
    const live: RoutePausedExpectation = {
      ...expectation,
      declaredReason: 'the route association could not be recorded',
      declaredPauseDetail: 'the route association could not be recorded (flush listener rejected (test seam)); the Session stops admitting new normals',
    }
    expect(() => verifyRoutePaused({
      ...valid(),
      pause: { ...valid().pause!, detail: 'the route association could not be recorded (flush listener rejected (OTHER seam)); the Session stops admitting new normals' },
    }, live)).toThrow(/not the declared exact template/)
  })

  it('refuses a pause row whose durable attempt tuple differs from the parent-frozen one', () => {
    expect(() => verifyRoutePaused({
      ...valid(),
      pause: { ...valid().pause!, attempt: { ...attempt, targetVersion: 3 } },
    }, expectation)).toThrow(/pause attempt is not the parent-frozen attempt/)
  })

  it('refuses a prepared attempt without a valid target version', () => {
    expect(() => verifyRoutePaused({
      ...valid(),
      prepared: { ...valid().prepared!, attempt: { ...attempt, targetVersion: -1 } },
    }, expectation)).toThrow(/targetVersion/)
  })

  it('refuses a prepared attempt with no resolved route', () => {
    const routeless = { ...attempt, route: undefined } as unknown as typeof attempt
    expect(() => verifyRoutePaused({
      ...valid(),
      prepared: { ...valid().prepared!, attempt: routeless },
      pause: { ...valid().pause!, attempt: routeless },
    }, expectation)).toThrow(/prepared attempt is not the parent-frozen attempt/)
  })

  it('refuses a prepared attempt missing its durable attempt facts', () => {
    expect(() => verifyRoutePaused({
      ...valid(),
      prepared: { sequence: 5, attemptId: 'attempt:1', sessionId: 'session:1', memberId: 'member:1', phase: 'first', turn: 1, step: 1, sessionCutoffSeq: 4, pendingMessageIds: ['notice:1'] },
    }, expectation)).toThrow(/no durable attempt facts/)
  })

  it('refuses a prepared attempt missing its session cutoff', () => {
    const { sessionCutoffSeq: _dropped, ...preparedWithoutCutoff } = valid().prepared!
    expect(() => verifyRoutePaused({ ...valid(), prepared: preparedWithoutCutoff }, expectation)).toThrow(/sessionCutoffSeq/)
  })

  // Both rows drifting together to the same legal values must still fail: the
  // judgment anchors to the parent-frozen attempt, not to the rows' own
  // agreement.
  for (const [field, value] of [
    ['targetVersion', 999],
    ['receiptRef', 'receipt:mutated'],
    ['intent', { provider: 'other-provider', model: 'other-model' }],
    ['route', { provider: 'other-provider', model: 'other-model' }],
    ['fromRoute', { provider: 'other-provider', model: 'other-model' }],
  ] as const) {
    it(`refuses both attempt rows carrying another ${field}`, () => {
      const drifted = { ...attempt, [field]: value } as typeof attempt
      expect(() => verifyRoutePaused({
        ...valid(),
        prepared: { ...valid().prepared!, attempt: drifted },
        pause: { ...valid().pause!, attempt: drifted },
      }, expectation)).toThrow(/parent-frozen attempt/)
    })
  }

  for (const [field, value] of [
    ['phase', 'migration'],
    ['turn', 999],
    ['step', 999],
    ['sessionCutoffSeq', 999],
    ['pendingMessageIds', ['not-the-original-notice']],
  ] as const) {
    it(`refuses the prepared plan carrying another ${field}`, () => {
      expect(() => verifyRoutePaused({
        ...valid(),
        prepared: { ...valid().prepared!, [field]: value },
      }, expectation)).toThrow(new RegExp(field))
    })
  }

  it('refuses a cold reason that gains an unrelated suffix in all three projections', () => {
    const expanded = `${REASON}; an unrelated fault`
    expect(() => verifyRoutePaused({
      ...valid(),
      pause: { ...valid().pause!, detail: expanded },
      application: { kind: 'paused', detail: expanded },
      stops: [{ kind: 'migration-unsafe', detail: expanded }],
    }, expectation)).toThrow(/not the declared exact template/)
  })

  it('refuses a cold reason naming another attempt of the same shape', () => {
    const wrong = REASON.replace('attempt:1', 'attempt:999999')
    expect(() => verifyRoutePaused({
      ...valid(),
      pause: { ...valid().pause!, detail: wrong },
      application: { kind: 'paused', detail: wrong },
      stops: [{ kind: 'migration-unsafe', detail: wrong }],
    }, expectation)).toThrow(/not the declared exact template/)
  })

  it('refuses a negative prepared row sequence', () => {
    expect(() => verifyRoutePaused({
      ...valid(),
      prepared: { ...valid().prepared!, sequence: -1 },
    }, expectation)).toThrow(/prepared row sequence/)
  })

  it('refuses a fractional pause row sequence', () => {
    expect(() => verifyRoutePaused({
      ...valid(),
      pause: { ...valid().pause!, sequence: 0.5 },
    }, expectation)).toThrow(/pause row sequence/)
  })

  it('refuses a fresh fact whose durable ledger row carries another thread', () => {
    expect(() => verifyRoutePaused({
      ...valid(),
      freshFact: { ...valid().freshFact, ledgerThreadRef: 'thread:forged' },
    }, expectation)).toThrow(/durable ledger row carries thread/)
  })

  it('refuses a fresh fact with no ledger thread binding at all', () => {
    const { ledgerThreadRef: _dropped, ...freshFactWithoutLedger } = valid().freshFact
    expect(() => verifyRoutePaused({ ...valid(), freshFact: freshFactWithoutLedger }, expectation))
      .toThrow(/durable ledger row carries thread/)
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

  it('refuses an original debt that lost its frozen thread identity', () => {
    expect(() => verifyRoutePaused({
      ...valid(),
      originalDebt: { threadRef: 'thread:other', messageRef: 'message:debt', unreadCount: 1 },
    }, expectation)).toThrow(/not the frozen/)
  })

  it('refuses an original debt whose unread count drifted from the frozen one', () => {
    const frozenUnread: RoutePausedExpectation = {
      ...expectation,
      originalDebt: { ...expectation.originalDebt, unreadCount: 2 },
    }
    expect(() => verifyRoutePaused({
      ...valid(),
      originalDebt: { ...valid().originalDebt!, unreadCount: 3 },
    }, frozenUnread)).toThrow(/unread count/)
  })

  it('refuses a consumed original debt: unread zero is not discoverable', () => {
    expect(() => verifyRoutePaused({
      ...valid(),
      originalDebt: { ...valid().originalDebt!, unreadCount: 0 },
    }, expectation)).toThrow(/not discoverable as unread/)
  })

  it('refuses a non-safe-integer unread count on the original debt', () => {
    expect(() => verifyRoutePaused({
      ...valid(),
      originalDebt: { ...valid().originalDebt!, unreadCount: 1.5 },
    }, expectation)).toThrow(/not discoverable as unread/)
  })

  it('refuses equal-but-impossible adapter request counts (no safe-integer gap)', () => {
    expect(() => verifyRoutePaused({
      ...valid(),
      requests: { before: 1.5, after: 1.5 },
    }, expectation)).toThrow(/safe non-negative integers/)
  })

  it('refuses equal-but-negative adapter request counts', () => {
    expect(() => verifyRoutePaused({
      ...valid(),
      requests: { before: -1, after: -1 },
    }, expectation)).toThrow(/safe non-negative integers/)
  })

  it('refuses a missing freshFact block with a readable reason, not a TypeError', () => {
    const broken = { ...valid() } as Record<string, unknown>
    delete broken.freshFact
    expect(() => verifyRoutePaused(broken as unknown as RoutePausedEvidence, expectation))
      .toThrow(/no freshFact evidence block/)
  })

  it('refuses a fabricated association row', () => {
    expect(() => verifyRoutePaused({ ...valid(), association: { sequence: 9, attemptId: 'attempt:1' } }, expectation)).toThrow(/fabricated/)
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
