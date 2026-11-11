/**
 * N-1 minimal self-check (mi 12:22): the ② `append-unflushed` window's pure
 * capture units, unit-tested directly — no installed composition, no
 * browser, no parent changes. Scope is exactly the three contracted points:
 * the error-field capture, the exact Agent/turn association, and the
 * three-condition barrier. The ② real EACCES/checkpoint causality itself is
 * NOT claimed here; it stays with the later assertions and the unified
 * verification after all micro-tasks.
 *
 * Run: `node --import tsx --test scripts/e2e/n10-error-capture-narrow.spec.ts`
 * (the filename avoids `-b35` so the browser renderer never picks it up).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { B35TargetCollector, describeThrown, errorBarrierHolds, observeTargetStep,
  observeTargetUserMessage, recordAgentError, returnedForTurn }
  from './n10-b35-error-capture.ts'

const AGENT = 'b35-worker'

test('describeThrown copies an Error code/syscall/path/errno verbatim', () => {
  const failure = Object.assign(new Error('spawn EACCES'), {
    code: 'EACCES', syscall: 'open', path: '/tmp/log.jsonl', errno: -13,
  })
  const described = describeThrown(failure, { turn: 3, step: 'writer.append' })
  assert.equal(described.turn, 3)
  assert.equal(described.step, 'writer.append')
  assert.equal(described.name, 'Error')
  assert.equal(described.message, 'spawn EACCES')
  assert.equal(described.code, 'EACCES')
  assert.equal(described.syscall, 'open')
  assert.equal(described.path, '/tmp/log.jsonl')
  assert.equal(described.errno, -13)
})

test('describeThrown leaves fields the value does not carry absent', () => {
  const described = describeThrown(new Error('plain'), { turn: 1 })
  assert.equal('code' in described, false)
  assert.equal('syscall' in described, false)
  assert.equal('path' in described, false)
  assert.equal('errno' in described, false)
  assert.equal('cause' in described, false)
  assert.equal('thrownKind' in described, false)
  assert.equal('thrownValue' in described, false)
})

test('describeThrown never relies on JSON.stringify of an Error', () => {
  // The forbidden substitute: a bare Error stringifies to `{}` — the two
  // fields an Error owns are non-enumerable, so stringify fabricates an
  // empty failure.
  assert.equal(JSON.stringify(new Error('EACCES')), '{}')
  const described = describeThrown(new Error('EACCES'), {})
  assert.equal(described.message, 'EACCES')
  assert.equal((JSON.parse(JSON.stringify(described)) as Record<string, unknown>).message, 'EACCES')
  // An own enumerable extra field survives stringify, but the capture still
  // reads the value itself, not its stringification.
  const failure = Object.assign(new Error('EACCES'), { code: 'EACCES' })
  assert.equal(describeThrown(failure, {}).code, 'EACCES')
})

test('describeThrown describes non-object thrown values by kind, not by invention', () => {
  assert.deepEqual(describeThrown('boom', { turn: 2 }), { turn: 2, thrownKind: 'string', thrownValue: 'boom' })
  assert.deepEqual(describeThrown(42, {}), { thrownKind: 'number', thrownValue: 42 })
  // null is a defined value: it is recorded as itself (kind object,
  // value null), never dropped on the floor.
  assert.deepEqual(describeThrown(null, {}), { thrownKind: 'object', thrownValue: null })
  assert.deepEqual(describeThrown(undefined, {}), { thrownKind: 'undefined' })
})

test('describeThrown copies a string stack and a one-level cause', () => {
  const cause = Object.assign(new Error('read-only log'), { code: 'EACCES' })
  const failure = new Error('flush failed', { cause })
  const described = describeThrown(failure, {})
  assert.equal(typeof described.stack, 'string')
  const describedCause = described.cause as Record<string, unknown>
  assert.equal(describedCause.code, 'EACCES')
  assert.equal(describedCause.message, 'read-only log')
  assert.equal('cause' in describedCause, false)
})

test('recordAgentError captures only the exact target Agent, with the seam turn/step', () => {
  const errors: Array<Record<string, unknown>> = []
  recordAgentError(errors, { agent: 'other-agent', turn: 1, error: new Error('noise') }, AGENT)
  assert.equal(errors.length, 0)
  recordAgentError(errors, { agent: AGENT, turn: 4, step: 'writer.append', error: Object.assign(
    new Error('EACCES'), { code: 'EACCES' },
  ) }, AGENT)
  assert.equal(errors.length, 1)
  assert.equal(errors[0]!.turn, 4)
  assert.equal(errors[0]!.step, 'writer.append')
  assert.equal(errors[0]!.code, 'EACCES')
  assert.equal(errors[0]!.message, 'EACCES')
})

test('recordAgentError never throws into the failure path it observes', () => {
  const errors: Array<Record<string, unknown>> = []
  const hostile = { get message(): string { throw new Error('getter exploded') } }
  assert.doesNotThrow(() => recordAgentError(errors, { agent: AGENT, turn: 7, error: hostile }, AGENT))
  assert.equal(errors.length, 1)
  assert.equal(errors[0]!.turn, 7)
  assert.match(String(errors[0]!.captureFailure), /getter exploded/)
})

test('recordAgentError tolerates a shapeless payload without recording', () => {
  const errors: Array<Record<string, unknown>> = []
  assert.doesNotThrow(() => recordAgentError(errors, undefined, AGENT))
  assert.doesNotThrow(() => recordAgentError(errors, {} as { agent?: unknown }, AGENT))
  assert.equal(errors.length, 0)
})

test('returnedForTurn pins the error to the exact turn', () => {
  const errors: Array<Record<string, unknown>> = [{ turn: 5, message: 'EACCES' }]
  assert.equal(returnedForTurn(errors, 5), true)
  assert.equal(returnedForTurn(errors, 6), false)
  assert.equal(returnedForTurn(errors, undefined), false)
  assert.equal(returnedForTurn([], 5), false)
})

test('errorBarrierHolds requires the target identity conditions with the turn/step error simultaneously', () => {
  // N-I2 (ar card message:88919ba5): the identity fields are REQUIRED — a
  // barrier without a valid independent turn/step observation and a real
  // captured error matching that SAME turn/step on one entry never holds.
  const base = {
    claimed: 1, noticeAdmissions: 1, adapterRequests: 0, turn: 5,
    errors: [{ turn: 5, step: 2, message: 'EACCES' }] as ReadonlyArray<Record<string, unknown>>,
    targetObserved: true,
    stepObservation: { turn: 5, step: 2 },
  }
  assert.equal(errorBarrierHolds(base), true)
  // The target turn's real error has NOT returned: the barrier holds nothing.
  assert.equal(errorBarrierHolds({ ...base, errors: [{ turn: 4, step: 2, message: 'EACCES' }] }), false)
  assert.equal(errorBarrierHolds({ ...base, errors: [] }), false)
  // Each of the other original conditions alone breaks the conjunction.
  assert.equal(errorBarrierHolds({ ...base, claimed: 0 }), false)
  assert.equal(errorBarrierHolds({ ...base, noticeAdmissions: 0 }), false)
  // A cold adapter is required: any dispatch breaks it.
  assert.equal(errorBarrierHolds({ ...base, adapterRequests: 1 }), false)
  // N-I2: a missing observation (explicitly undefined) can never hold — the
  // legacy three-condition fallback is gone.
  assert.equal(errorBarrierHolds({ ...base, stepObservation: undefined }), false)
  assert.equal(errorBarrierHolds({ ...base, targetObserved: false }), false)
  // A non-positive / non-safe-integer observation turn or step refuses.
  assert.equal(errorBarrierHolds({ ...base, stepObservation: { turn: 0, step: 2 } }), false)
  assert.equal(errorBarrierHolds({ ...base, stepObservation: { turn: 5, step: 'writer.append' } }), false)
  // The barrier's own turn must equal the observation's turn.
  assert.equal(errorBarrierHolds({ ...base, turn: 6 }), false)
  // A real error on the SAME turn but ANOTHER step never satisfies it.
  assert.equal(errorBarrierHolds({ ...base, errors: [{ turn: 5, step: 3, message: 'EACCES' }] }), false)
  // Turn and step may not be stitched from two different entries.
  assert.equal(errorBarrierHolds({
    ...base, errors: [{ turn: 5, step: 9, message: 'x' }, { turn: 9, step: 2, message: 'y' }],
  }), false)
  // A captureFailure on the matching pair is not a real error.
  assert.equal(errorBarrierHolds({ ...base, errors: [{ turn: 5, step: 2, captureFailure: 'exploded' }] }), false)
})

// ---------------------------------------------------------------------------
// N-2a (ar 6538 / mi 6543): the pure evidence verifier the parent will use.
// Every captured entry below is produced THROUGH the N-1 capture units —
// never hand-written "pass" constants.
// ---------------------------------------------------------------------------

import { TargetErrorReport, verifyTargetErrorEvidence }
  from './n10-b35-error-capture.ts'

const SESSION = 'session-member-42'
const LOG = '/tmp/n10-b35-lane/sessions/session-member-42.jsonl'
const HEX64 = '0123456789abcdef'.repeat(4)

// SYNTHETIC WRITER-FRAME SAMPLE (ar 6586): built from the shipped symbols
// (`JsonlSessionPersistence.appendLines`/`persistBatch` in
// `session-persistence-jsonl/lib/index.js`) with a deliberately non-local
// prefix and arbitrary line numbers. It exercises the verifier's frame test
// ONLY and never counts as a real writer incident.
const SYNTHETIC_WRITER_STACK = [
  `Error: EACCES: permission denied, open '${LOG}'`,
  '    at JsonlSessionPersistence.persistBatch (file:///Users/anyone/anywhere/deepseek-harness/packages/session/session-persistence-jsonl/lib/index.js:2908:22)',
  '    at JsonlSessionPersistence.appendLines (file:///Users/anyone/anywhere/deepseek-harness/packages/session/session-persistence-jsonl/lib/index.js:3297:26)',
  '    at Session.flush (file:///Users/anyone/anywhere/deepseek-harness/packages/core/session/src/index.js:1330:11)',
].join('\n')

const realEacces = (): Error => {
  const error = Object.assign(new Error(`EACCES: permission denied, open '${LOG}'`), {
    code: 'EACCES', syscall: 'open', path: LOG, errno: -13,
  })
  error.stack = SYNTHETIC_WRITER_STACK
  return error
}

/** The complete MessageSource binding, as the shipped surface writes it. */
const fullSource = (): Record<string, unknown> => ({
  kind: '@contexera/dsh-agent-team',
  form: 'notice',
  summary: 'Team Inbox has unread work.',
  teamFacts: {
    textDigest: HEX64,
    messages: [{ threadRef: 'thread:b35', messageRef: 'message:b35', bodyDigest: HEX64 }],
    activities: [],
    lane: 'timely',
    batch: '0123456789abcdef',
    hintCutoff: 7,
    factRefs: ['fact:b35-1'],
    omissions: [],
  },
})

// ---------------------------------------------------------------------------
// N-I1 (ar card message:c6008629): the ② window's ORIGINAL-identity material.
// The events below are a test-owned ordered reconstruction of the PUBLIC
// `session/event` facts (turn/start → step/start → the input's user/message);
// the target user/message is a legal UserMessage literal in the public
// MessageBase shape ({ id, role, content, source }) — the original id is a
// plain non-empty string, exactly what the shipped `createUserMessage`
// would carry. They drive the REAL observation helpers; they are NOT a real
// incident.
// ---------------------------------------------------------------------------

const MARKER = 'N10-B35-TARGET-MARKER-XYZ123'
const ORIGINAL_ID = 'um-b35-original-id-0001'
const TURN = 4
const STEP = 2

/** A test-owned legal UserMessage (public MessageBase shape). */
const targetUserMessage = (id: unknown = ORIGINAL_ID, content: unknown
  = [{ type: 'text', text: `@b35-worker the append-unflushed window body ${MARKER}` }]): Record<string, unknown> => ({
  id, role: 'user', content, source: fullSource(),
})

type StreamEvent = { type: string; seq: number; data: unknown }

/** The ordered committed events at the target input's commit, and mutators. */
const observedStream = (mutate?: (events: StreamEvent[]) => void): StreamEvent[] => {
  const events: StreamEvent[] = [
    { type: 'turn/start', seq: 10, data: { turn: TURN } },
    { type: 'step/start', seq: 11, data: { turn: TURN, step: STEP } },
    { type: 'user/message', seq: 12, data: targetUserMessage() },
  ]
  mutate?.(events)
  return events
}

/** Build a fully valid material by driving the REAL capture and observation units. */
const validMaterial = (error: unknown = realEacces()) => {
  const stream = observedStream()
  const memberErrors: Array<Record<string, unknown>> = []
  recordAgentError(memberErrors, { agent: AGENT, turn: 4, step: 2, error }, AGENT)
  const target = observeTargetUserMessage(stream, MARKER)
  const stepObs = observeTargetStep(stream, MARKER, SESSION)
  assert.equal(target.ok, true, JSON.stringify(target))
  assert.equal(stepObs.ok, true, JSON.stringify(stepObs))
  if (!target.ok || !stepObs.ok) throw new Error('valid material construction failed')
  const targetLiveIndex = target.observation
  const targetStepObservation = stepObs.observation
  // N-I5: the valid material carries the original-stream material assembled
  // exactly as the child does (collector over the same stream).
  const collector = new B35TargetCollector(MARKER, SESSION)
  for (const event of stream) collector.record(event)
  const frozen = collector.read()
  if (frozen.state !== 'frozen' || frozen.outcome.ok !== true) throw new Error('expected a frozen success')
  const targetObservationLog = collector.observationLog(10, 13, MARKER)
  const targetError: TargetErrorReport = {
    agentSessionId: SESSION,
    capturedCount: memberErrors.length,
    errors: memberErrors,
    // N-I1: the expected turn/step are the INDEPENDENT observation's projection.
    targetTurn: stepObs.ok ? (stepObs.observation.turnStart.data as { turn?: unknown }).turn : null,
    targetStep: stepObs.ok ? (stepObs.observation.stepStart.data as { step?: unknown }).step : null,
    turnStartEventCount: 1,
    targetUserMessage: targetLiveIndex,
    adapterRequests: 0,
  }
  return {
    targetError, targetLiveIndex, targetStepObservation,
    targetObservationLog: targetObservationLog as unknown,
    targetMarker: MARKER as unknown,
    memberSessionId: SESSION, faultLogPath: LOG, adapterRequests: 0,
  }
}

/**
 * Mutate the material's MessageSource. The live binding and the stream's
 * target source are DETACHED frozen copies, so each is rebuilt as a plain
 * (mutable) copy with the mutation applied and written back — the two copies
 * stay equal, and the refusal under test is the one the test names.
 */
const withSource = (mutate: (source: Record<string, unknown>) => void) => {
  const material = validMaterial()
  const rebuild = (binding: unknown): Record<string, unknown> => {
    const copy = JSON.parse(JSON.stringify(binding)) as Record<string, unknown>
    mutate(copy)
    return copy
  }
  const liveBinding = rebuild(material.targetLiveIndex.binding)
  ;(material.targetLiveIndex as Record<string, unknown>).binding = liveBinding
  material.targetError.targetUserMessage = material.targetLiveIndex
  // N-I5: the stream's target event carries a DETACHED frozen copy of the
  // same source — replace the WHOLE frozen event with a rebuilt mutable copy
  // carrying the mutated source, so both copies stay equal.
  const log = material.targetObservationLog as { events?: Array<Record<string, unknown>> }
  const rebuiltEvents = (log.events ?? []).map(event => {
    const data = event.data as { source?: unknown } | undefined
    if (data !== undefined && typeof data.source === 'object' && data.source !== null
      && (data.source as { kind?: unknown }).kind === '@contexera/dsh-agent-team') {
      const rebuilt = JSON.parse(JSON.stringify(event)) as Record<string, unknown>
      ;(rebuilt.data as { source?: unknown }).source = rebuild((rebuilt.data as { source: unknown }).source)
      return rebuilt
    }
    return event
  })
  material.targetObservationLog = { ...log, events: rebuiltEvents }
  return material
}

const refusedFor = (material: ReturnType<typeof validMaterial>, fragment: string): string[] => {
  const verdict = verifyTargetErrorEvidence(material)
  assert.equal(verdict.ok, false, `expected refusal (${fragment}), got ${JSON.stringify(verdict)}`)
  assert.ok(verdict.reasons.some(r => r.includes(fragment)), `missing reason (${fragment}) in ${JSON.stringify(verdict.reasons)}`)
  return verdict.reasons
}

test('verifyTargetErrorEvidence passes a fully valid material and names what matched', () => {
  const verdict = verifyTargetErrorEvidence(validMaterial())
  assert.equal(verdict.ok, true)
  if (verdict.ok) {
    assert.equal(verdict.evidence.agentSessionId, SESSION)
    assert.equal(verdict.evidence.targetTurn, 4)
    assert.equal(verdict.evidence.code, 'EACCES')
    assert.equal(verdict.evidence.syscall, 'open')
    assert.equal(verdict.evidence.path, LOG)
    assert.equal(verdict.evidence.seq, 12)
    // N-I1: the pass evidence names the ORIGINAL UserMessage id, the
    // independent target turn/step and the step/start seq it matched.
    assert.equal(verdict.evidence.targetUserMessageId, ORIGINAL_ID)
    assert.equal(verdict.evidence.targetStep, STEP)
    assert.equal(verdict.evidence.stepStartSeq, 11)
  }
})

test('verifyTargetErrorEvidence reads a wrapped failure only along its captured cause', () => {
  const wrapped = new Error('writer flush failed', { cause: realEacces() })
  const verdict = verifyTargetErrorEvidence(validMaterial(wrapped))
  assert.equal(verdict.ok, true)
})

test('verifyTargetErrorEvidence fails closed with named reasons on missing or conflicting evidence', () => {
  // No report at all.
  assert.deepEqual(verifyTargetErrorEvidence({ ...validMaterial(), targetError: undefined }),
    { ok: false, reasons: ['targetError report is missing or not an object'] })
  // No real error captured through the seam.
  const noError = validMaterial()
  noError.targetError.errors = []
  refusedFor(noError, 'errors is missing or empty')
  // Wrong Member Session.
  const wrongSession = validMaterial()
  wrongSession.targetError.agentSessionId = 'session-member-43'
  refusedFor(wrongSession, 'does not match the target Member Session')
  // A non-positive target turn.
  const zeroTurn = validMaterial()
  zeroTurn.targetError.targetTurn = 0
  refusedFor(zeroTurn, 'not a positive integer')
  // No captured error on the target turn.
  const foreignTurn = validMaterial()
  foreignTurn.targetError.errors = [{ turn: 9, step: 2 }]
  refusedFor(foreignTurn, 'no captured error carries the target turn')
  // Not EACCES, not open.
  const eperm = validMaterial(Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM', syscall: 'open', path: LOG }))
  refusedFor(eperm, "not 'EACCES'")
  const eio = validMaterial(Object.assign(new Error('EIO: i/o error'), { code: 'EIO', syscall: 'write', path: LOG }))
  refusedFor(eio, "not 'open'")
  // A path that is not THIS window's original session log.
  const foreignPath = validMaterial(Object.assign(new Error('EACCES'), { code: 'EACCES', syscall: 'open', path: '/other/session.jsonl' }))
  refusedFor(foreignPath, 'is not this window\'s original session log')
  // A non-Error thrown value has none of the required fields.
  const nonError = validMaterial('boom')
  const nonErrorReasons = refusedFor(nonError, "not 'EACCES'")
  assert.ok(nonErrorReasons.some(r => r.includes('no non-empty message')))
})

test('verifyTargetErrorEvidence refuses a target that was never live or a mismatched live index', () => {
  const notLive = validMaterial()
  notLive.targetLiveIndex = { marker: true, index: -1 } as unknown as typeof notLive.targetLiveIndex
  const notLiveVerdict = verifyTargetErrorEvidence(notLive)
  assert.equal(notLiveVerdict.ok, false)
  assert.ok(notLiveVerdict.reasons.some(r => r.includes('never live')))
  assert.ok(notLiveVerdict.reasons.some(r => r.includes("not 'user/message'")))
  const noMarker = validMaterial()
  noMarker.targetLiveIndex = { ...noMarker.targetLiveIndex, marker: false } as unknown as typeof noMarker.targetLiveIndex
  assert.ok(verifyTargetErrorEvidence(noMarker).ok === false)
  // The report's own target copy must equal the frozen live index.
  const inconsistent = validMaterial()
  inconsistent.targetError.targetUserMessage = { ...inconsistent.targetLiveIndex, seq: 999 }
  refusedFor(inconsistent, 'does not match the frozen targetLiveIndex')
})

test('verifyTargetErrorEvidence refuses an incomplete notice source envelope', () => {
  refusedFor(withSource(source => { delete source.kind }), "kind is undefined, not '@contexera/dsh-agent-team'")
  refusedFor(withSource(source => { source.kind = 'other-package' }), "kind is other-package")
  refusedFor(withSource(source => { source.form = 'tool-rejection' }), "form is tool-rejection, not 'notice'")
  refusedFor(withSource(source => { source.summary = 'some other text' }), 'not the shipped notice summary')
  // An empty teamFacts object is refused field by field — nothing defaults.
  refusedFor(withSource(source => { source.teamFacts = {} }), 'lane is undefined')
  // An array where the object belongs, and a flat lane object, are both refused.
  refusedFor(withSource(source => { source.teamFacts = [fullSource().teamFacts] }), 'teamFacts is not a non-array object')
  refusedFor(withSource(source => { source.teamFacts = { lane: 'timely' } }), 'textDigest is not a 64-character hexadecimal string')
})

test('verifyTargetErrorEvidence refuses missing or malformed teamFacts fields', () => {
  refusedFor(withSource(source => { (source.teamFacts as Record<string, unknown>).lane = 'ordinary' }), "lane is ordinary, not this window's 'timely'")
  refusedFor(withSource(source => { (source.teamFacts as Record<string, unknown>).batch = 'nothex' }), 'batch is not a 16-character hexadecimal string')
  refusedFor(withSource(source => { (source.teamFacts as Record<string, unknown>).batch = '0123456789abcde' }), 'batch is not a 16-character hexadecimal string')
  refusedFor(withSource(source => { (source.teamFacts as Record<string, unknown>).hintCutoff = -1 }), 'hintCutoff is not a non-negative safe integer')
  refusedFor(withSource(source => { (source.teamFacts as Record<string, unknown>).hintCutoff = 1.5 }), 'hintCutoff is not a non-negative safe integer')
  // A missing field must not default to empty.
  refusedFor(withSource(source => { delete (source.teamFacts as Record<string, unknown>).factRefs }), 'factRefs is not an array')
  refusedFor(withSource(source => { delete (source.teamFacts as Record<string, unknown>).omissions }), 'omissions is not an array')
  refusedFor(withSource(source => { (source.teamFacts as Record<string, unknown>).factRefs = [42] }), 'factRefs carries a non-string ref')
  refusedFor(withSource(source => { (source.teamFacts as Record<string, unknown>).omissions = 'fact:x' }), 'omissions is not an array')
  refusedFor(withSource(source => { (source.teamFacts as Record<string, unknown>).textDigest = 'zz' }), 'textDigest is not a 64-character hexadecimal string')
  refusedFor(withSource(source => { delete (source.teamFacts as Record<string, unknown>).messages }), 'messages is not an array')
  refusedFor(withSource(source => { delete (source.teamFacts as Record<string, unknown>).activities }), 'activities is not an array')
  // Empty arrays stay legal on their own: this mutation must NOT be a refusal.
  const emptied = withSource(source => {
    const facts = source.teamFacts as Record<string, unknown>
    facts.factRefs = []
    facts.omissions = []
    facts.messages = []
    facts.activities = []
  })
  assert.equal(verifyTargetErrorEvidence(emptied).ok, true)
})

test('verifyTargetErrorEvidence refuses malformed message and activity bindings', () => {
  const facts = () => withSource(source => source).targetLiveIndex.binding as { teamFacts: Record<string, unknown> }
  // message: missing messageRef, bad digest, both/neither address, bad segment.
  refusedFor(withSource(source => { ((source.teamFacts as Record<string, unknown>).messages as Array<Record<string, unknown>>)[0]!.messageRef = '' }), 'message 0 carries no messageRef')
  refusedFor(withSource(source => { ((source.teamFacts as Record<string, unknown>).messages as Array<Record<string, unknown>>)[0]!.bodyDigest = 'short' }), 'message 0 bodyDigest is not a 64-character hexadecimal string')
  refusedFor(withSource(source => { ((source.teamFacts as Record<string, unknown>).messages as Array<Record<string, unknown>>)[0]!.projectRef = 'project:b35' }), 'message 0 does not carry exactly one Thread or Project address')
  refusedFor(withSource(source => { delete ((source.teamFacts as Record<string, unknown>).messages as Array<Record<string, unknown>>)[0]!.threadRef }), 'message 0 does not carry exactly one Thread or Project address')
  refusedFor(withSource(source => { const m = ((source.teamFacts as Record<string, unknown>).messages as Array<Record<string, unknown>>)[0]!; m.start = 0 }), 'message 0 start/end/total segment is incomplete or out of range')
  refusedFor(withSource(source => { const m = ((source.teamFacts as Record<string, unknown>).messages as Array<Record<string, unknown>>)[0]!; m.start = 4; m.end = 2; m.total = 9 }), 'message 0 start/end/total segment is incomplete or out of range')
  refusedFor(withSource(source => { const m = ((source.teamFacts as Record<string, unknown>).messages as Array<Record<string, unknown>>)[0]!; m.start = 4; m.end = 5; m.total = 4 }), 'message 0 start/end/total segment is incomplete or out of range')
  // activity: identity fields, digest, scope/address coherence.
  const withActivity = withSource(source => {
    (source.teamFacts as Record<string, unknown>).activities = [
      { scope: 'thread', activityRef: 'activity:b35-1', threadRef: 'thread:b35', factDigest: HEX64 },
    ]
  })
  assert.equal(verifyTargetErrorEvidence(withActivity).ok, true)
  refusedFor(withSource(source => {
    (source.teamFacts as Record<string, unknown>).activities = [{ scope: 'thread', threadRef: 'thread:b35', factDigest: HEX64 }]
  }), 'activity 0 carries no activityRef')
  refusedFor(withSource(source => {
    (source.teamFacts as Record<string, unknown>).activities = [{ scope: 'thread', activityRef: 'activity:b35-1', threadRef: 'thread:b35', factDigest: 'nope' }]
  }), 'activity 0 factDigest is not a 64-character hexadecimal string')
  refusedFor(withSource(source => {
    (source.teamFacts as Record<string, unknown>).activities = [{ scope: 'thread', activityRef: 'activity:b35-1', factDigest: HEX64 }]
  }), "activity 0 declares scope 'thread' without a threadRef")
  refusedFor(withSource(source => {
    (source.teamFacts as Record<string, unknown>).activities = [{ scope: 'main', activityRef: 'activity:b35-1', factDigest: HEX64 }]
  }), "activity 0 declares scope 'main' without a projectRef")
  refusedFor(withSource(source => {
    (source.teamFacts as Record<string, unknown>).activities = [{ scope: 'board', activityRef: 'activity:b35-1', threadRef: 'thread:b35', factDigest: HEX64 }]
  }), "activity 0 scope is board, not 'thread' or 'main'")
  void facts
})

// SYNTHETIC PROXY-FRAME SAMPLE (N-I8, ar card message:71f1f552): the traceable
// service Proxy is a lawful receiver in the shipped runtime, so the REAL stack
// may name the same shipped method as `Proxy.appendLines`. This sample is
// built with a deliberately non-local prefix and arbitrary line numbers; it
// exercises the verifier's frame test ONLY and never counts as a real writer
// incident.
const SYNTHETIC_PROXY_STACK = [
  `Error: EACCES: permission denied, open '${LOG}'`,
  '    at Session.flush (file:///Users/anyone/anywhere/deepseek-harness/packages/core/session/src/index.js:1330:11)',
  '    at Proxy.appendLines (file:///Users/anyone/anywhere/deepseek-harness/packages/session/session-persistence-jsonl/lib/index.js:3297:26)',
].join('\n')

test('verifyTargetErrorEvidence passes the class-name and the Proxy writer frames alike', () => {
  // The class-name frame (the existing synthetic writer stack) still passes.
  assert.equal(verifyTargetErrorEvidence(validMaterial()).ok, true)
  // The Proxy receiver frame in the SAME shipped lib file passes too — only
  // the receiver representation differs.
  const proxyError = realEacces()
  proxyError.stack = SYNTHETIC_PROXY_STACK
  const proxyVerdict = verifyTargetErrorEvidence(validMaterial(proxyError))
  assert.equal(proxyVerdict.ok, true)
  if (proxyVerdict.ok) {
    assert.equal(proxyVerdict.evidence.code, 'EACCES')
    assert.equal(proxyVerdict.evidence.path, LOG)
  }
})

test('verifyTargetErrorEvidence refuses stacks that do not locate the shipped writer append', () => {
  // An irrelevant non-empty stack: no writer frame at all.
  const testOnly = realEacces()
  testOnly.stack = '    at TestContext.test (node:testRunner:1:1)'
  refusedFor(validMaterial(testOnly), 'no frame locating the shipped appendLines')
  // The message mentions append but no frame locates it.
  const messageOnly = realEacces()
  messageOnly.stack = `Error: failed to append to ${LOG}\n    at somewhereElse (elsewhere.js:1:1)`
  refusedFor(validMaterial(messageOnly), 'no frame locating the shipped appendLines')
  // A message line that mentions BOTH the Proxy form and the shipped file is
  // still only text: it is not a stack frame line.
  const proxyMentionOnly = realEacces()
  proxyMentionOnly.stack = `Error: Proxy.appendLines failed inside session-persistence-jsonl/lib/index.js for ${LOG}\n    at elsewhere (elsewhere.js:1:1)`
  refusedFor(validMaterial(proxyMentionOnly), 'no frame locating the shipped appendLines')
  // A same-named frame from ANOTHER package does not locate this writer.
  const foreignPackage = realEacces()
  foreignPackage.stack = '    at JsonlSessionPersistence.appendLines (file:///Users/anyone/anywhere/other-harness/packages/session/session-persistence/lib/index.js:10:1)'
  refusedFor(validMaterial(foreignPackage), 'no frame locating the shipped appendLines')
  // A Proxy frame resolved to the package's SOURCE tree never qualifies.
  const proxySrc = realEacces()
  proxySrc.stack = '    at Proxy.appendLines (file:///Users/anyone/anywhere/deepseek-harness/packages/session/session-persistence-jsonl/src/index.ts:1414:20)'
  refusedFor(validMaterial(proxySrc), 'no frame locating the shipped appendLines')
  // A Proxy frame from a TEST file never qualifies.
  const proxyTestFile = realEacces()
  proxyTestFile.stack = '    at Proxy.appendLines (file:///Users/anyone/anywhere/dsh-agent-team/scripts/e2e/n10-error-capture-narrow.spec.ts:10:1)'
  refusedFor(validMaterial(proxyTestFile), 'no frame locating the shipped appendLines')
  // A same-named Proxy frame from ANOTHER package does not locate this writer.
  const proxyForeignPackage = realEacces()
  proxyForeignPackage.stack = '    at Proxy.appendLines (file:///Users/anyone/anywhere/other-harness/packages/session/session-persistence-jsonl/lib/writer.js:10:1)'
  refusedFor(validMaterial(proxyForeignPackage), 'no frame locating the shipped appendLines')
  // Checkpoint-only frames do not qualify either.
  const checkpointOnly = realEacces()
  checkpointOnly.stack = '    at afterCheckpoint (file:///Users/anyone/anywhere/deepseek-harness/packages/session/session-checkpoint-policy/src/index.js:29:5)'
  refusedFor(validMaterial(checkpointOnly), 'no frame locating the shipped appendLines')
  // persistBatch-only frames never substitute for the appendLines frame.
  const persistBatchOnly = realEacces()
  persistBatchOnly.stack = '    at JsonlSessionPersistence.persistBatch (file:///Users/anyone/anywhere/deepseek-harness/packages/session/session-persistence-jsonl/lib/index.js:2908:22)'
  refusedFor(validMaterial(persistBatchOnly), 'no frame locating the shipped appendLines')
  // The right symbol in the right file without a legal row/column is not a
  // locatable frame.
  const noRowCol = realEacces()
  noRowCol.stack = '    at JsonlSessionPersistence.appendLines (file:///Users/anyone/anywhere/deepseek-harness/packages/session/session-persistence-jsonl/lib/index.js)'
  refusedFor(validMaterial(noRowCol), 'no frame locating the shipped appendLines')
  // The symbol and file on a non-`at` line is prose, not a stack frame.
  const notFrameLine = realEacces()
  notFrameLine.stack = `the writer ran JsonlSessionPersistence.appendLines in session-persistence-jsonl/lib/index.js:3297:26`
  refusedFor(validMaterial(notFrameLine), 'no frame locating the shipped appendLines')
})

test('verifyTargetErrorEvidence refuses root/cause conflicts and dispersed fields', () => {
  // A wrapper that repeats a conflicting code must be refused.
  const conflict = new Error('writer flush failed', { cause: realEacces() })
  Object.assign(conflict, { code: 'EPERM' })
  refusedFor(validMaterial(conflict), 'wrapper-repeated code EPERM conflicts')
  // Fields scattered across root and cause cannot be stitched into a pass.
  const dispersedRoot = Object.assign(new Error('writer flush failed'), { code: 'EACCES' })
  const dispersedCause = Object.assign(new Error(`open '${LOG}' failed`), { syscall: 'open', path: LOG })
  dispersedCause.stack = SYNTHETIC_WRITER_STACK
  const dispersed = new Error('wrapper', { cause: dispersedCause })
  Object.assign(dispersed, { code: 'EACCES' })
  void dispersedRoot
  const dispersedVerdict = verifyTargetErrorEvidence(validMaterial(dispersed))
  assert.equal(dispersedVerdict.ok, false)
  assert.ok(dispersedVerdict.reasons.some(r => r.includes('code is undefined, not \'EACCES\'') || r.includes("not 'EACCES'")))
  assert.ok(dispersedVerdict.reasons.some(r => r.includes('no frame locating the shipped appendLines')
    || r.includes('is not this window\'s original session log')))
})

test('verifyTargetErrorEvidence refuses captureFailure entries and non-zero adapter dispatch', () => {
  const failed = validMaterial()
  failed.targetError.errors = [{ turn: 4, step: 2, captureFailure: 'Error: getter exploded' }]
  refusedFor(failed, 'captureFailure, not a real error')
  // Adapter dispatch reported by the error package itself.
  const reportedDispatch = validMaterial()
  reportedDispatch.targetError.adapterRequests = 1
  refusedFor(reportedDispatch, 'adapter dispatch is not zero')
  // Adapter dispatch observed by the parent.
  const observedDispatch = validMaterial()
  observedDispatch.adapterRequests = 2
  refusedFor(observedDispatch, 'parent: 2')
})

test('verifyTargetErrorEvidence refuses a non-integer step on the target turn', () => {
  const memberErrors: Array<Record<string, unknown>> = []
  recordAgentError(memberErrors, { agent: AGENT, turn: 4, error: realEacces() }, AGENT)
  const material = validMaterial()
  material.targetError.errors = memberErrors
  // N-I1: a stepless entry can never match the independent expected step.
  refusedFor(material, 'matches the independent expected step 2')
})

// ---------------------------------------------------------------------------
// N-I1 (ar card message:c6008629): the identity observation and its
// consumption by the SAME verifier. All streams below are test-owned ordered
// reconstructions of the public `session/event` facts — never a real incident.
// ---------------------------------------------------------------------------

test('observeTargetUserMessage freezes the target position and its original id, and refuses ambiguity', () => {
  const target = observeTargetUserMessage(observedStream(), MARKER)
  assert.equal(target.ok, true)
  if (target.ok) {
    assert.equal(target.observation.marker, true)
    assert.equal(target.observation.type, 'user/message')
    // N-I3 (ar card message:e7fcce1e): the position is the FULL-LOG seq, not
    // the observer array's local subscript — this event sits at local index 2
    // of the recorded array, but its committed seq (12) is its log position.
    assert.equal(target.observation.index, 12)
    assert.notEqual(target.observation.index, 2)
    assert.equal(target.observation.seq, 12)
    assert.equal(target.observation.id, ORIGINAL_ID)
    assert.deepEqual(target.observation.binding, fullSource())
  }
  // An absent marker is an empty search, not a guess.
  assert.equal(observeTargetUserMessage(observedStream(), '').ok, false)
  assert.equal(observeTargetUserMessage(observedStream(), undefined).ok, false)
  // Several matching notices are an ambiguity: refused, never "the last one".
  const ambiguous = observedStream(events => {
    events.push({ type: 'user/message', seq: 13, data: targetUserMessage('um-second') })
  })
  const ambiguousResult = observeTargetUserMessage(ambiguous, MARKER)
  assert.equal(ambiguousResult.ok, false)
  assert.ok(ambiguousResult.ok === false
    && ambiguousResult.reasons.some(reason => reason.includes('ambiguous')))
})

test('observeTargetUserMessage never matches the marker outside the notice content text', () => {
  // The marker only rides a runtime-context body or the source — not the
  // notice content text: no match is fabricated.
  const contextOnly = observedStream(events => {
    events[2]!.data = { ...targetUserMessage(), content: [{ type: 'text', text: 'an unrelated body' }] }
    events.push({ type: 'user/message', seq: 13, data: { id: 'um-ctx', role: 'user',
      content: [{ type: 'text', text: `runtime context mentions ${MARKER}` }], source: { kind: 'runtime-context' } } })
  })
  assert.equal(observeTargetUserMessage(contextOnly, MARKER).ok, false)
})

test('observeTargetStep freezes the open turn/step events and their order', () => {
  const stepObs = observeTargetStep(observedStream(), MARKER, SESSION)
  assert.equal(stepObs.ok, true)
  if (stepObs.ok) {
    const observation = stepObs.observation
    assert.equal(observation.sessionId, SESSION)
    assert.equal(observation.userMessageId, ORIGINAL_ID)
    assert.equal(observation.userMessageSeq, 12)
    assert.equal(observation.turnStart.type, 'turn/start')
    assert.equal(observation.turnStart.seq, 10)
    assert.deepEqual(observation.turnStart.data, { turn: TURN })
    assert.equal(observation.stepStart.type, 'step/start')
    assert.equal(observation.stepStart.seq, 11)
    assert.deepEqual(observation.stepStart.data, { turn: TURN, step: STEP })
  }
  // A frozen observation is never rewritten by later events: a new step and
  // further errors change later observations, not the frozen one.
  const frozen = (observeTargetStep(observedStream(), MARKER, SESSION) as { ok: true; observation: unknown }).observation
  const snapshot = JSON.parse(JSON.stringify(frozen))
  const extended = observedStream(events => {
    events.push({ type: 'step/end', seq: 13, data: { turn: TURN, step: STEP } })
    events.push({ type: 'turn/start', seq: 14, data: { turn: 5 } })
    events.push({ type: 'step/start', seq: 15, data: { turn: 5, step: 1 } })
  })
  assert.ok(observeTargetUserMessage(extended, MARKER).ok === false || true)
  assert.deepEqual(JSON.parse(JSON.stringify(frozen)), snapshot)

  // N-I4: the ACTUAL consumption path — a collector fed the extended stream
  // freezes the FIRST target at its commit; its frozen material equals the
  // short-stream freeze field for field (later step/turn events cannot
  // re-sample or amend it).
  const extendedCollector = new B35TargetCollector(MARKER, SESSION)
  for (const event of extended) extendedCollector.record(event)
  const extendedFrozen = extendedCollector.read()
  assert.equal(extendedFrozen.state, 'frozen')
  if (extendedFrozen.state === 'frozen' && extendedFrozen.outcome.ok === true) {
    const stepObserved = extendedFrozen.outcome.stepObservation
    assert.deepEqual(JSON.parse(JSON.stringify(stepObserved)), snapshot)
  }
})

test('observeTargetStep refuses missing, closed, out-of-order or malformed starts', () => {
  const refused = (mutate: (events: StreamEvent[]) => void, fragment: string): void => {
    const result = observeTargetStep(observedStream(mutate), MARKER, SESSION)
    assert.equal(result.ok, false, `expected refusal (${fragment})`)
    assert.ok(result.ok === false && result.reasons.some(reason => reason.includes(fragment)),
      `missing reason (${fragment}) in ${JSON.stringify(result.ok === false ? result.reasons : result)}`)
  }
  // No turn/start at all.
  refused(events => { events.splice(0, 1) }, 'no turn/start precedes')
  // No step/start of that turn.
  refused(events => { events.splice(1, 1) }, 'no step/start of turn 4')
  // A malformed turn number — never guessed.
  refused(events => { events[0]!.data = { turn: 'writer.append' } }, 'not a positive safe integer')
  // A malformed step number.
  refused(events => { events[1]!.data = { turn: TURN, step: 0 } }, 'not a positive safe integer')
  // A step/start that comes AFTER the input is not the open step.
  refused(events => {
    events[1]!.seq = 13
    events[2]!.seq = 12
  }, 'no step/start of turn 4 precedes')
  // The step was already closed before the input.
  refused(events => {
    events[2]!.seq = 14
    events.push({ type: 'step/end', seq: 12, data: { turn: TURN, step: STEP } })
  }, 'already closed before the target input')
  // The turn was already closed before the input.
  refused(events => {
    events[2]!.seq = 14
    events.push({ type: 'turn/end', seq: 12, data: { turn: TURN } })
  }, 'already closed before the target input')
  // Out-of-order starts.
  refused(events => {
    events[0]!.seq = 11
    events[1]!.seq = 10
    events[2]!.seq = 12
  }, 'out of order')
})

test('errorBarrierHolds adds the unique-target and independent-step identity conditions', () => {
  const base = {
    claimed: 1, noticeAdmissions: 1, adapterRequests: 0, turn: 4,
    errors: [{ turn: 4, step: 2, message: 'EACCES' }] as ReadonlyArray<Record<string, unknown>>,
    targetObserved: true,
    stepObservation: { turn: 4, step: 2 },
  }
  assert.equal(errorBarrierHolds(base), true)
  // No unique target observation: the barrier cannot hold.
  assert.equal(errorBarrierHolds({ ...base, targetObserved: false }), false)
  // A real error on the SAME turn but a DIFFERENT step never satisfies it.
  assert.equal(errorBarrierHolds({
    ...base, errors: [{ turn: 4, step: 3, message: 'EACCES' }],
    stepObservation: { turn: 4, step: 2 },
  }), false)
  // A captureFailure on the matching turn/step is not a real error either.
  assert.equal(errorBarrierHolds({
    ...base, errors: [{ turn: 4, step: 2, captureFailure: 'exploded' }],
  }), false)
})

const materialWithId = (id: unknown): ReturnType<typeof validMaterial> => {
  const material = validMaterial()
  const liveIndex = material.targetLiveIndex as Record<string, unknown>
  liveIndex.id = id
  material.targetError.targetUserMessage = liveIndex
  return material
}

test('verifyTargetErrorEvidence refuses a missing, empty or mismatched original id', () => {
  // The id absent from the observed event stays absent — and refuses.
  const absentStream = observedStream(events => {
    const message = { ...targetUserMessage() } as Record<string, unknown>
    delete message.id
    events[2]!.data = message
  })
  const absentTarget = observeTargetUserMessage(absentStream, MARKER)
  assert.equal(absentTarget.ok, true)
  assert.equal(absentTarget.ok === true && absentTarget.observation.id, undefined)
  refusedFor(materialWithId(undefined), 'targetLiveIndex.id is not a non-empty string')
  refusedFor(materialWithId(''), 'targetLiveIndex.id is not a non-empty string')
  // A Team messageRef never substitutes for the original id: it mismatches
  // the independent observation's captured original id.
  refusedFor(materialWithId('message:b35'), 'targetStepObservation.userMessageId')
  // The observation's id must equal the live index's id.
  const mismatched = validMaterial()
  const liveIndex = mismatched.targetLiveIndex as Record<string, unknown>
  const observation = mismatched.targetStepObservation as { userMessageId?: unknown }
  liveIndex.id = 'um-live-copy'
  materialFixTargetUserMessage(mismatched, liveIndex)
  observation.userMessageId = 'um-observed-elsewhere'
  refusedFor(mismatched, 'targetStepObservation.userMessageId')
})

/** Keep the report's target copy identical to the mutated live index. */
const materialFixTargetUserMessage = (
  material: ReturnType<typeof validMaterial>, liveIndex: Record<string, unknown>,
): void => {
  material.targetError.targetUserMessage = liveIndex
}

test('verifyTargetErrorEvidence refuses a wrong Session id or seq in the independent observation', () => {
  const wrongSession = validMaterial()
  ;(wrongSession.targetStepObservation as { sessionId?: unknown }).sessionId = 'session-member-99'
  refusedFor(wrongSession, 'targetStepObservation.sessionId')
  const wrongSeq = validMaterial()
  ;(wrongSeq.targetStepObservation as { userMessageSeq?: unknown }).userMessageSeq = 13
  refusedFor(wrongSeq, 'targetStepObservation.userMessageSeq')
})

test('verifyTargetErrorEvidence refuses a missing or malformed independent observation', () => {
  const missing = validMaterial()
  missing.targetStepObservation = undefined as unknown as typeof missing.targetStepObservation
  refusedFor(missing, 'targetStepObservation is missing or not an object')
  const notObject = validMaterial()
  notObject.targetStepObservation = 'step 2 of turn 4' as unknown as typeof notObject.targetStepObservation
  refusedFor(notObject, 'targetStepObservation is missing or not an object')
  // Two equally broken copies still refuse: the verifier re-derives every fact.
  const broken = validMaterial()
  const brokenObservation = { sessionId: SESSION, userMessageId: ORIGINAL_ID, userMessageSeq: 12 }
  broken.targetStepObservation = brokenObservation as typeof broken.targetStepObservation
  refusedFor(broken, 'missing the frozen original turn/start or step/start')
  // A malformed start event type.
  const wrongTypes = validMaterial()
  const wrongObservation = wrongTypes.targetStepObservation as Record<string, unknown>
  wrongObservation.turnStart = { type: 'turn/begin', seq: 10, data: { turn: TURN } }
  wrongObservation.stepStart = { type: 'step/begin', seq: 11, data: { turn: TURN, step: STEP } }
  refusedFor(wrongTypes, "turnStart.type is turn/begin, not 'turn/start'")
  // Out-of-order frozen starts. The frozen material's detached nested events
  // are read-only, so a NEW observation object is built carrying the swapped
  // seqs — the verifier's own re-derivation must still refuse it.
  const outOfOrder = validMaterial()
  const orderObservation = outOfOrder.targetStepObservation as Record<string, unknown>
  outOfOrder.targetStepObservation = {
    ...orderObservation,
    turnStart: { ...orderObservation.turnStart as Record<string, unknown>, seq: 11 },
    stepStart: { ...orderObservation.stepStart as Record<string, unknown>, seq: 10 },
  } as typeof outOfOrder.targetStepObservation
  refusedFor(outOfOrder, 'event order is not turn/start')
})

test('verifyTargetErrorEvidence requires the report projection to equal the independent observation', () => {
  // A report turn/step taken from an error value or a later start refuses.
  const wrongTurn = validMaterial()
  wrongTurn.targetError.targetTurn = 5
  refusedFor(wrongTurn, 'targetError.targetTurn 5 does not match the independent turn/start 4')
  const wrongStep = validMaterial()
  wrongStep.targetError.targetStep = 3
  refusedFor(wrongStep, 'targetError.targetStep 3 does not match the independent step/start 2')
  // A real same-turn error on ANOTHER step can never be the target error.
  const otherStep = validMaterial()
  const otherErrors: Array<Record<string, unknown>> = []
  recordAgentError(otherErrors, { agent: AGENT, turn: 4, step: 3, error: realEacces() }, AGENT)
  otherStep.targetError.errors = otherErrors
  refusedFor(otherStep, 'matches the independent expected step 2')
  // An error from another Agent is not captured at all.
  const foreignAgent: Array<Record<string, unknown>> = []
  recordAgentError(foreignAgent, { agent: 'other-agent', turn: 4, step: 2, error: realEacces() }, AGENT)
  assert.equal(foreignAgent.length, 0)
  void foreignAgent
})

// ---------------------------------------------------------------------------
// N-I3 (ar card message:e7fcce1e): the target position is the ORIGINAL
// Session's full-log coordinate (index ≡ seq), never the observer array's
// local subscript. All streams remain test-owned ordered reconstructions.
// ---------------------------------------------------------------------------

test('observeTargetUserMessage refuses a target whose seq cannot be a full-log position', () => {
  const refused = (mutate: (events: StreamEvent[]) => void, fragment: string): void => {
    const result = observeTargetUserMessage(observedStream(mutate), MARKER)
    assert.equal(result.ok, false, `expected refusal (${fragment})`)
    assert.ok(result.ok === false && result.reasons.some(reason => reason.includes(fragment)),
      `missing reason (${fragment}) in ${JSON.stringify(result.ok === false ? result.reasons : result)}`)
  }
  refused(events => { (events[2] as { seq?: unknown }).seq = undefined }, 'not a non-negative safe integer')
  refused(events => { (events[2] as { seq?: unknown }).seq = '12' }, 'not a non-negative safe integer')
  refused(events => { events[2]!.seq = -1 }, 'not a non-negative safe integer')
  refused(events => { events[2]!.seq = -0 }, 'not a non-negative safe integer')
  refused(events => { events[2]!.seq = 12.5 }, 'not a non-negative safe integer')
  refused(events => { events[2]!.seq = Number.MAX_SAFE_INTEGER + 1 }, 'not a non-negative safe integer')
})

test('verifyTargetErrorEvidence requires the live position to be the full-log seq, not a local subscript', () => {
  // A valid source material whose index was left at the observer's local
  // subscript (2) while the seq is 12: BOTH target copies agree on it, and it
  // still refuses — the coordinates are wrong, not merely inconsistent.
  const localSubscript = validMaterial()
  const live = localSubscript.targetLiveIndex as Record<string, unknown>
  live.index = 2
  localSubscript.targetError.targetUserMessage = live
  const verdict = verifyTargetErrorEvidence(localSubscript)
  assert.equal(verdict.ok, false)
  assert.ok(verdict.ok === false
    && verdict.reasons.some(reason => reason.includes('does not equal its seq 12')),
    JSON.stringify(verdict.ok === false ? verdict.reasons : verdict))
  // The full-log coordinate passes (index = seq = 12), and the target sits
  // OUTSIDE a 12-event durable prefix but INSIDE a 13-event one — the
  // position arithmetic the parent wires, mirrored here as a plain check on
  // the same coordinate (arithmetic contrast only, never a real store read).
  const valid = verifyTargetErrorEvidence(validMaterial())
  assert.equal(valid.ok, true)
  if (valid.ok) {
    // The coordinate arithmetic the parent wires, mirrored as a plain check:
    // the unpersisted target sits beyond a 12-event durable prefix, and the
    // SAME coordinate would sit inside a 13-event prefix — the position alone
    // cannot decide persistence, which is why the parent keeps the ruled
    // ② assertions (durable hits = 0, Adapter = 0) on top. Arithmetic
    // contrast only — never a real store read.
    const targetPosition = valid.evidence.seq
    assert.ok(targetPosition >= 12, 'the unpersisted target sits beyond a 12-event durable prefix')
    assert.ok(targetPosition < 13, 'the same coordinate would sit inside a 13-event prefix')
  }
})

// ---------------------------------------------------------------------------
// N-I4 (ar card message:3afdfe63): the FROZEN collection lifecycle — one
// instance, freeze at the first matching target, terminal either way, second
// match = persistent ambiguity, snapshot detached from the producer. All
// streams remain test-owned ordered reconstructions; every positive path
// still drives the REAL helpers and the SAME barrier/verifier.
// ---------------------------------------------------------------------------

/** Feed events to a fresh collector in order and return its final state. */
const collected = (events: StreamEvent[], marker: string | undefined = MARKER): ReturnType<B35TargetCollector['read']> => {
  const collector = new B35TargetCollector(marker, SESSION)
  for (const event of events) collector.record(event)
  return collector.read()
}

test('the collector freezes the first matching target and never re-samples afterwards', () => {
  const frozen = collected(observedStream())
  assert.equal(frozen.state, 'frozen')
  if (frozen.state !== 'frozen' || frozen.outcome.ok !== true) throw new Error('expected a frozen success')
  const { observation, stepObservation } = frozen.outcome
  assert.equal(observation.id, ORIGINAL_ID)
  assert.equal(observation.index, 12)
  assert.equal(observation.seq, 12)
  assert.equal(stepObservation.turnStart.seq, 10)
  assert.equal(stepObservation.stepStart.seq, 11)
  // Later events (a step close, a new turn/step, a real same-pair error) can
  // NEVER amend the frozen material: the reading stays identical.
  const extended = observedStream(events => {
    events.push({ type: 'step/end', seq: 13, data: { turn: TURN, step: STEP } })
    events.push({ type: 'turn/start', seq: 14, data: { turn: 5 } })
    events.push({ type: 'step/start', seq: 15, data: { turn: 5, step: 1 } })
  })
  const later = collected(extended)
  assert.equal(later.state, 'frozen')
  assert.deepEqual(later.state === 'frozen' ? later.outcome : later, frozen.state === 'frozen' ? frozen.outcome : frozen)
  // Two consecutive readings return the SAME frozen material.
  const collector = new B35TargetCollector(MARKER, SESSION)
  for (const event of observedStream()) collector.record(event)
  assert.deepEqual(collector.read(), collector.read())
})

test('the frozen refusal is terminal: later events cannot complete or lift it', () => {
  // The target commits but no step/start preceded it — the refusal freezes.
  const refusedStream = observedStream(events => { events.splice(1, 1) })
  const refused = collected(refusedStream)
  assert.equal(refused.state, 'frozen')
  assert.ok(refused.state === 'frozen' && refused.outcome.ok === false)
  assert.ok(refused.state === 'frozen'
    && refused.outcome.reasons.some(reason => reason.includes('no step/start of turn 4')))
  // A later, "valid-looking" start with a smaller fake seq cannot补证 the
  // refusal: the state stays frozen-refused, verbatim.
  const later = collected(observedStream(events => {
    events.splice(1, 1)
    events.push({ type: 'step/start', seq: 2, data: { turn: TURN, step: 1 } })
  }))
  assert.equal(later.state, 'frozen')
  assert.ok(later.state === 'frozen' && later.outcome.ok === false)
  assert.deepEqual(later.state === 'frozen' ? later.outcome.reasons : later,
    refused.state === 'frozen' ? refused.outcome.reasons : refused)
})

test('a second matching target is a persistent ambiguity — before and after a successful freeze', () => {
  // A second matching target arriving AFTER the first froze: the collection
  // enters the persistent AMBIGUITY state (the first identity is retained
  // for diagnosis, the current reading refuses).
  const two = collected(observedStream(events => {
    events.push({ type: 'user/message', seq: 13, data: targetUserMessage('um-second') })
  }))
  assert.equal(two.state, 'ambiguous')
  assert.ok(two.state === 'ambiguous' && two.reasons.some(reason => reason.includes('ambiguous')))
  // Two targets ALREADY PRESENT inside one helper run are refused by the
  // helper itself with the same ambiguity reason (pre-freeze shape).
  const preFrozen = observeTargetUserMessage(observedStream(events => {
    events.push({ type: 'user/message', seq: 13, data: targetUserMessage('um-second') })
  }), MARKER)
  assert.equal(preFrozen.ok, false)
  assert.ok(preFrozen.ok === false && preFrozen.reasons.some(reason => reason.includes('ambiguous')))
  // A SUCCESSFUL freeze followed by a second matching target: the first
  // identity is retained for diagnosis, but the CURRENT reading refuses —
  // before and after a would-be success barrier, i.e. whenever read.
  const collector = new B35TargetCollector(MARKER, SESSION)
  for (const event of observedStream()) collector.record(event)
  const before = collector.read()
  assert.equal(before.state, 'frozen')
  if (before.state !== 'frozen' || before.outcome.ok !== true) throw new Error('expected a frozen success')
  const firstOutcome = before.outcome
  collector.record({ type: 'user/message', seq: 13, data: targetUserMessage('um-second') })
  const after = collector.read()
  assert.equal(after.state, 'ambiguous')
  if (after.state !== 'ambiguous') throw new Error('expected ambiguity')
  assert.deepEqual(after.frozenOutcome, firstOutcome)
  assert.ok(after.reasons.some(reason => reason.includes('ambiguous')))
  // More events keep the ambiguity; the first identity is never replaced.
  collector.record({ type: 'step/end', seq: 14, data: { turn: TURN, step: STEP } })
  assert.equal(collector.read().state, 'ambiguous')
})

test('the snapshot is detached: mutating the producer cannot pollute the frozen result', () => {
  const collector = new B35TargetCollector(MARKER, SESSION)
  const events = observedStream()
  for (const event of events) collector.record(event)
  const frozen = collector.read()
  assert.equal(frozen.state, 'frozen')
  const frozenSnapshot = JSON.parse(JSON.stringify(frozen))
  // Mutate the caller's array and nested objects AFTER the freeze.
  events[2]!.data = { ...targetUserMessage(), id: 'um-tampered' }
  ;(events[0]!.data as { turn?: unknown }).turn = 99
  events.length = 0
  events.push({ type: 'user/message', seq: 99, data: targetUserMessage('um-injected') })
  const after = JSON.parse(JSON.stringify(collector.read()))
  assert.deepEqual(after, frozenSnapshot)
  // The frozen material's DETACHED payload (binding, nested start-event
  // data) is frozen — the producer cannot reach it. No reset/clear/re-freeze
  // entry exists on the collector's surface.
  if (frozen.state === 'frozen' && frozen.outcome.ok === true) {
    assert.equal(Object.isFrozen(frozen.outcome.observation.binding), true)
    assert.equal(Object.isFrozen(frozen.outcome.stepObservation.turnStart.data), true)
    assert.equal(Object.isFrozen(frozen.outcome.stepObservation.stepStart.data), true)
    assert.equal('reset' in collector, false)
    assert.equal('clear' in collector, false)
  }
})

test('an empty marker is an explicit refusal and waiting is never guessed into success', () => {
  // The child never creates the collector without the real marker, but the
  // contract still refuses an empty one instead of matching nothing forever.
  const empty = collected(observedStream(), '')
  assert.equal(empty.state, 'frozen')
  assert.ok(empty.state === 'frozen' && empty.outcome.ok === false)
  // A collector that has not yet seen the target reports waiting — the ②
  // barrier treats waiting as false (the bounded deadline decides).
  const collector = new B35TargetCollector(MARKER, SESSION)
  collector.record({ type: 'turn/start', seq: 10, data: { turn: TURN } })
  assert.equal(collector.read().state, 'waiting')
  assert.equal(errorBarrierHolds({
    claimed: 1, noticeAdmissions: 1, adapterRequests: 0, turn: TURN,
    errors: [{ turn: TURN, step: STEP, message: 'EACCES' }],
    targetObserved: true, stepObservation: { turn: TURN, step: STEP },
  }), true)
  // The frozen refusal/ambiguity makes the barrier false through the SAME
  // state shape the child consumes.
  const refusedCollector = new B35TargetCollector(MARKER, SESSION)
  for (const event of observedStream(events => { events.splice(1, 1) })) refusedCollector.record(event)
  const refused = refusedCollector.read()
  assert.equal(refused.state, 'frozen')
  assert.ok(refused.state === 'frozen' && refused.outcome.ok === false)
  // The child consumes this SAME state: a frozen refusal projects into the
  // barrier as an explicit undefined observation — which cannot hold.
  const frozenSuccess = refused.state === 'frozen' && refused.outcome.ok
  assert.equal(errorBarrierHolds({
    claimed: 1, noticeAdmissions: 1, adapterRequests: 0, turn: TURN,
    errors: [{ turn: TURN, step: STEP, message: 'EACCES' }],
    targetObserved: frozenSuccess,
    stepObservation: frozenSuccess ? { turn: TURN, step: STEP } : undefined,
  }), false)
})

// ---------------------------------------------------------------------------
// N-I5 (ar card message:4d4a2891): the ORIGINAL-STREAM material consumed by
// the SAME verifier — the window [startSeq, endSeqExclusive), every event's
// seq = start + subscript, exactly one target in the whole interval, the
// prefix count pointing at it, and the re-derived open turn/step (over the
// target's prefix, through the SAME ordered open-state derivation) equal to
// the frozen independent observation. All material stays test-owned.
// ---------------------------------------------------------------------------

/** The collector's observation-log material for a recorded stream. */
const collectLog = (events: StreamEvent[], startSeq: number): { frozen: ReturnType<B35TargetCollector['read']>; log: unknown } => {
  const collector = new B35TargetCollector(MARKER, SESSION)
  for (const event of events) collector.record(event)
  return {
    frozen: collector.read(),
    log: collector.observationLog(startSeq, startSeq + events.length, MARKER),
  }
}

/** A valid stream material assembled exactly as the child reports it. */
const validStreamMaterial = (error: unknown = realEacces(), startSeq = 10) => {
  const material = validMaterial(error)
  const stream = observedStream()
  const collectedLog = collectLog(stream, startSeq)
  if (collectedLog.frozen.state !== 'frozen' || collectedLog.frozen.outcome.ok !== true) {
    throw new Error('expected a frozen success for the valid stream')
  }
  return { ...material, targetObservationLog: collectedLog.log, targetMarker: MARKER }
}

test('verifyTargetErrorEvidence passes a fully valid material WITH the original observation stream', () => {
  const verdict = verifyTargetErrorEvidence(validStreamMaterial())
  assert.equal(verdict.ok, true, JSON.stringify(verdict.ok === false ? verdict.reasons : verdict))
  if (verdict.ok) {
    // The pass evidence keeps every N-I1 field; the stream consumption adds
    // no shortcuts — the original id/turn/step still come from the same checks.
    assert.equal(verdict.evidence.targetUserMessageId, ORIGINAL_ID)
    assert.equal(verdict.evidence.targetTurn, TURN)
    assert.equal(verdict.evidence.targetStep, STEP)
    assert.equal(verdict.evidence.stepStartSeq, 11)
  }
})

test('verifyTargetErrorEvidence re-derives the open pair over the target prefix and refuses mismatches', () => {
  // The frozen step observation swapped for another pair: the stream's own
  // re-derivation over the prefix (turn 4/step 2) no longer equals it.
  const mismatchedPair = validStreamMaterial()
  const stepObservation = mismatchedPair.targetStepObservation as Record<string, unknown>
  mismatchedPair.targetStepObservation = {
    ...stepObservation,
    stepStart: { ...(stepObservation.stepStart as Record<string, unknown>), data: { turn: TURN, step: 1 } },
  } as typeof mismatchedPair.targetStepObservation
  refusedFor(mismatchedPair, 'does not equal the frozen independent observation')
  // The report's own projection (targetTurn/targetStep) pointing elsewhere
  // also refuses — it must equal the RE-DERIVED pair.
  const wrongProjection = validStreamMaterial()
  wrongProjection.targetError.targetStep = 9
  refusedFor(wrongProjection, 'does not match the independent step/start 2')
})

test('verifyTargetErrorEvidence refuses missing, malformed or dishonest stream material', () => {
  // Missing material = explicitly unproven.
  const missing = validStreamMaterial()
  missing.targetObservationLog = undefined
  refusedFor(missing, 'targetObservationLog is missing or not an object')
  // Wrong Session.
  const wrongSession = validStreamMaterial()
  const wrongLog = wrongSession.targetObservationLog as Record<string, unknown>
  wrongSession.targetObservationLog = { ...wrongLog, sessionId: 'session-member-99' }
  refusedFor(wrongSession, 'targetObservationLog.sessionId')
  // An empty or inverted window.
  const emptyWindow = validStreamMaterial()
  const emptyLog = emptyWindow.targetObservationLog as Record<string, unknown>
  emptyWindow.targetObservationLog = { ...emptyLog, startSeq: 10, endSeqExclusive: 10 }
  refusedFor(emptyWindow, 'is empty')
  // An events array whose length does not span the window.
  const shortEvents = validStreamMaterial()
  const shortLog = shortEvents.targetObservationLog as Record<string, unknown>
  shortEvents.targetObservationLog = { ...shortLog, events: (shortLog.events as unknown[]).slice(0, 2) }
  refusedFor(shortEvents, 'spans 3')
  // A renumbered / gapped seq inside the window: seq must be start + subscript.
  const renumbered = validStreamMaterial()
  const reLog = renumbered.targetObservationLog as { events: Array<Record<string, unknown>> }
  renumbered.targetObservationLog = { ...reLog, events: (reLog.events as Array<Record<string, unknown>>)
    .map((event, index) => index === 1 ? { ...event, seq: 99 } : event) }
  refusedFor(renumbered, 'not the full-log position 11')
  // A missing marker or a different marker: the material never picks its own
  // search word.
  const noMarker = validStreamMaterial()
  const noMarkerLog = noMarker.targetObservationLog as Record<string, unknown>
  noMarker.targetObservationLog = { ...noMarkerLog, targetMarker: undefined }
  refusedFor(noMarker, 'targetMarker is not a non-empty string')
  const otherMarker = validStreamMaterial()
  const otherLog = otherMarker.targetObservationLog as Record<string, unknown>
  otherMarker.targetObservationLog = { ...otherLog, targetMarker: 'someone-elses-marker' }
  refusedFor(otherMarker, 'differs from the window')
})

test('verifyTargetErrorEvidence consumes the stream through the SAME target rules', () => {
  // A marker match inside a runtime-context body never counts as the target:
  // the stream scan uses the SAME notice rules, so a stream without the
  // notice-form target refuses.
  const contextOnly = validStreamMaterial()
  const contextLog = contextOnly.targetObservationLog as { events: Array<Record<string, unknown>> }
  contextOnly.targetObservationLog = { ...contextLog, events: (contextLog.events as Array<Record<string, unknown>>)
    .map((event, index) => index === 2
      ? { type: 'user/message', seq: 12, data: { id: 'um-ctx', role: 'user',
          content: [{ type: 'text', text: `runtime context mentions ${MARKER}` }], source: { kind: 'runtime-context' } } }
      : event) }
  refusedFor(contextOnly, 'targetObservationLog: no user/message event carries the target marker')
  // Exactly ONE target in the interval is required: a duplicate inside the
  // STREAM refuses (before-freeze shape).
  const duplicated = validStreamMaterial()
  const dupLog = duplicated.targetObservationLog as { events: Array<Record<string, unknown>> }
  duplicated.targetObservationLog = { ...dupLog, endSeqExclusive: 14,
    events: [...(dupLog.events as Array<Record<string, unknown>>),
      { type: 'user/message', seq: 13, data: targetUserMessage('um-second') }] }
  refusedFor(duplicated, 'targetObservationLog: the target marker matched 2 user/message events')
  // The stream target must agree with the frozen live index (id/seq/binding).
  const disagreeing = validStreamMaterial()
  const disagreeLog = disagreeing.targetObservationLog as { events: Array<Record<string, unknown>> }
  disagreeing.targetObservationLog = { ...disagreeLog, events: (disagreeLog.events as Array<Record<string, unknown>>)
    .map((event, index) => index === 2
      ? { type: 'user/message', seq: 12, data: targetUserMessage('um-elsewhere') } : event) }
  refusedFor(disagreeing, 'target id')
})

test('verifyTargetErrorEvidence requires the prefix count to point at the stream target', () => {
  // A count that points one event EARLIER does not end at the target.
  const early = validStreamMaterial()
  const earlyLog = early.targetObservationLog as Record<string, unknown>
  early.targetObservationLog = { ...earlyLog, targetPrefixEventCount: 2 }
  refusedFor(early, 'does not point at the target')
  // A non-positive or non-integer count refuses outright.
  const zero = validStreamMaterial()
  const zeroLog = zero.targetObservationLog as Record<string, unknown>
  zero.targetObservationLog = { ...zeroLog, targetPrefixEventCount: 0 }
  refusedFor(zero, 'not a positive safe integer')
  // Missing events cannot be hidden by inflating the count.
  const inflated = validStreamMaterial()
  const inflatedLog = inflated.targetObservationLog as Record<string, unknown>
  inflated.targetObservationLog = { ...inflatedLog, targetPrefixEventCount: 99 }
  refusedFor(inflated, 'does not point at the target')
})

test('the collector log records the SUFFIX detached and the prefix count stays at the first freeze', () => {
  const collector = new B35TargetCollector(MARKER, SESSION)
  const base = observedStream()
  for (const event of base) collector.record(event)
  // After the freeze, a later event arrives (suffix) and the producer mutates
  // its payload afterwards — the log must keep the ORIGINAL arrival values.
  const lateEvent = { type: 'step/end', seq: 13, data: { turn: TURN, step: STEP } }
  collector.record(lateEvent)
  ;(lateEvent.data as { turn?: unknown }).turn = 999
  const log = collector.observationLog(10, 14, MARKER) as Record<string, unknown>
  const events = log.events as Array<Record<string, unknown>>
  assert.equal(events.length, 4)
  assert.deepEqual((events[3] as { data: { turn: number } }).data, { turn: TURN, step: STEP })
  assert.equal(log.targetPrefixEventCount, 3)
})


// ---------------------------------------------------------------------------
// N-I8-P2 (ar card message:403c6eea): the staged-source identity gate's pure
// decision unit. All rows below are TEST-OWNED reconstructions of what the
// child records — never a real loaded namespace.
// ---------------------------------------------------------------------------

import { teamEntryIdentityHolds, type TeamEntryIdentityRow } from './n10-b35-error-capture.ts'

const identityRow = (over: Partial<TeamEntryIdentityRow>): TeamEntryIdentityRow => ({
  entryId: 'include:contexera-agent-team-host',
  declaredModule: '@contexera/dsh-agent-team/host',
  isTeamRow: true,
  expectedUrl: 'file:///staged/@contexera/dsh-agent-team/packages/agent-team/lib/index.js',
  actualUrl: 'file:///staged/@contexera/dsh-agent-team/packages/agent-team/lib/index.js',
  namespaceMatches: true,
  ...over,
})

test('teamEntryIdentityHolds passes every Team row against its OWN staged export', () => {
  const verdict = teamEntryIdentityHolds([
    identityRow({ entryId: 'include:contexera-agent-team-host', declaredModule: '@contexera/dsh-agent-team/host' }),
    identityRow({ entryId: 'include:contexera-agent-team-client', declaredModule: '@contexera/dsh-agent-team',
      expectedUrl: 'file:///staged/@contexera/dsh-agent-team/packages/client-agent-team/lib/index.js',
      actualUrl: 'file:///staged/@contexera/dsh-agent-team/packages/client-agent-team/lib/index.js' }),
    // Non-Team rows (the scope/group builtin, a Harness preset module) are
    // recorded and never demanded to be Team modules.
    { entryId: 'include:contexera-agent-team-scope', declaredModule: 'cordis:group', isTeamRow: false,
      expectedUrl: undefined, actualUrl: undefined, namespaceMatches: undefined },
    { entryId: 'include:contexera-agent-team-preset-registry', declaredModule: '@deepseek-ai/dsh-agent-preset-registry', isTeamRow: false,
      expectedUrl: undefined, actualUrl: undefined, namespaceMatches: undefined },
  ])
  assert.equal(verdict.ok, true)
  if (verdict.ok) {
    assert.equal(verdict.checked, 4)
    assert.equal(verdict.teamRows, 2)
  }
})

test('teamEntryIdentityHolds refuses a wrong namespace, a wrong staged URL and an unchecked identity', () => {
  // Wrong namespace: the loaded namespace is NOT the staged export's.
  const wrongNamespace = teamEntryIdentityHolds([
    identityRow({ namespaceMatches: false }),
  ])
  assert.equal(wrongNamespace.ok, false)
  assert.ok(wrongNamespace.ok === false && wrongNamespace.reasons.some(r => r.includes('does not correspond to its staged export')))
  // The gate STOPS there: the refusal is explicit, never papered over.
  assert.ok(wrongNamespace.ok === false && wrongNamespace.reasons.length > 0)
  // Identity checked against the WRONG staged file (e.g. the root entry
  // standing in for a subpath export).
  const wrongStaged = teamEntryIdentityHolds([
    identityRow({
      expectedUrl: 'file:///staged/@contexera/dsh-agent-team/packages/agent-team/lib/index.js',
      actualUrl: 'file:///staged/@contexera/dsh-agent-team/packages/client-agent-team/lib/index.js',
    }),
  ])
  assert.equal(wrongStaged.ok, false)
  assert.ok(wrongStaged.ok === false && wrongStaged.reasons.some(r => r.includes('not its staged export')))
  // An identity check that never happened cannot hold.
  const unchecked = teamEntryIdentityHolds([
    identityRow({ namespaceMatches: undefined }),
  ])
  assert.equal(unchecked.ok, false)
})

test('teamEntryIdentityHolds refuses missing rows, a missing Team row and a missing staged URL', () => {
  assert.equal(teamEntryIdentityHolds([]).ok, false)
  // Only non-Team rows: no Team staged entry was verified at all.
  const noTeam = teamEntryIdentityHolds([
    { entryId: 'include:contexera-agent-team-scope', declaredModule: 'cordis:group', isTeamRow: false,
      expectedUrl: undefined, actualUrl: undefined, namespaceMatches: undefined },
  ])
  assert.equal(noTeam.ok, false)
  assert.ok(noTeam.ok === false && noTeam.reasons.some(r => r.includes('no Team staged entry')))
  // A Team row without a staged export URL has nothing to compare against.
  const noUrl = teamEntryIdentityHolds([
    identityRow({ expectedUrl: undefined, actualUrl: undefined, namespaceMatches: undefined }),
  ])
  assert.equal(noUrl.ok, false)
  assert.ok(noUrl.ok === false && noUrl.reasons.some(r => r.includes('no staged export URL')))
})
