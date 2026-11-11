/**
 * N10 B3.5 ② `append-unflushed` error-capture helpers (N-1, ar 6350).
 *
 * Pure, dependency-free units extracted from the producer child's ② window so
 * the capture logic itself can carry a minimal unit test without booting the
 * installed composition. The child imports this module under its RENDERED
 * sibling name (`__external-agent-team-n10-b35-error-capture.ts` — the same
 * convention the parent uses for `__external-agent-team-n10-b35-support.ts`);
 * the repo-side name resolves only for this file's own narrow test.
 *
 * Contract (unchanged from the delivered N-1):
 * - The observer only records. It never throws into the failure path it
 *   observes, never rewrites the error, and never flushes.
 * - A thrown value's OWN fields are copied verbatim; fields the value does
 *   not carry stay absent. `JSON.stringify(new Error('x'))` is `'{}'`, so it
 *   is never used here — stringifying would fabricate evidence.
 */

import { isDeepStrictEqual } from 'node:util'

/** One captured error entry, as written into the child's report. */
export type CapturedAgentError = Record<string, unknown>

/** The public `agent/error` emit payload: `{ agent, turn, step, error }`. */
export type AgentErrorPayload = {
  agent?: unknown
  turn?: unknown
  step?: unknown
  error?: unknown
}

/**
 * Copy a thrown value's own fields. Non-object values are described by kind
 * (and value, when defined) instead of being invented into an Error shape.
 * `cause` is described one level deep; fields absent from the value stay
 * absent from the description.
 */
export const describeThrown = (value: unknown, position: Record<string, unknown>): Record<string, unknown> => {
  const described: Record<string, unknown> = { ...position }
  if (value === null || typeof value !== 'object') {
    described.thrownKind = typeof value
    if (value !== undefined) described.thrownValue = value
  } else {
    const source = value as { name?: unknown; message?: unknown; stack?: unknown; cause?: unknown }
      & Record<string, unknown>
    described.name = source.name
    described.message = source.message
    for (const field of ['code', 'syscall', 'path', 'errno'] as const) {
      if (source[field] !== undefined && source[field] !== null) described[field] = source[field]
    }
    if (typeof source.stack === 'string') described.stack = source.stack
    if (source.cause !== undefined) described.cause = describeThrown(source.cause, {})
  }
  for (const key of Object.keys(described)) {
    if (described[key] === undefined) delete described[key]
  }
  return described
}

/**
 * The exact-identity observer step: record the payload's error only when it
 * belongs to the target Agent, keyed by the turn/step the seam itself
 * reported. A failed capture is recorded as itself (`captureFailure`), never
 * replaced by an invented error shape, and never thrown.
 */
export const recordAgentError = (
  errors: CapturedAgentError[],
  payload: AgentErrorPayload | undefined,
  agent: unknown,
): void => {
  if (payload === undefined || payload.agent !== agent) return
  const position = { turn: payload.turn, step: payload.step }
  try {
    errors.push(describeThrown(payload.error, position))
  } catch (captureError) {
    errors.push({ ...position, captureFailure: String(captureError) })
  }
}

/** The captured error for the target turn has returned through the seam. */
export const returnedForTurn = (errors: readonly CapturedAgentError[], turn: unknown): boolean =>
  turn !== undefined && errors.some(entry => entry.turn === turn)

/**
 * The ② barrier's conditions, as one testable conjunction: the target input
 * was claimed AND admitted as a notice, the adapter stayed cold, and the
 * target turn's real error returned through the public seam.
 *
 * N-I1 (ar card message:c6008629) adds the identity conditions; N-I2 (ar card
 * message:88919ba5) makes them NON-OPTIONAL: when the unique target input is
 * matched and claimed/admitted hold with a cold adapter, a missing or invalid
 * independent turn/step observation — or the absence of a real captured error
 * whose turn AND step both equal that observation on the SAME entry — keeps
 * the barrier FALSE. There is no legacy three-condition fallback: `undefined`
 * expresses unproven explicitly, and is never filled from an error value, a
 * later start, or a default step.
 */
export const errorBarrierHolds = (state: {
  claimed: number
  noticeAdmissions: number
  adapterRequests: number
  turn: unknown
  errors: readonly CapturedAgentError[]
  targetObserved: boolean
  stepObservation: { turn: unknown; step: unknown } | undefined
}): boolean => {
  if (state.claimed <= 0 || state.noticeAdmissions <= 0 || state.adapterRequests !== 0) return false
  if (state.targetObserved !== true) return false
  const observation = state.stepObservation
  if (observation === undefined) return false
  if (!isPositiveSafeInteger(observation.turn) || !isPositiveSafeInteger(observation.step)) return false
  // The barrier's own turn must BE the independent observation's turn — never
  // a later start or an error value.
  if (state.turn !== observation.turn) return false
  return state.errors.some(entry =>
    entry.captureFailure === undefined
    && entry.turn === observation.turn
    && entry.step === observation.step)
}

// ---------------------------------------------------------------------------
// N-I1 (ar card message:c6008629): the ② window's ORIGINAL-identity
// observation — the target `user/message`'s own `MessageBase.id`, and the
// turn/step that were REALLY open when that input was committed.
//
// Pure units over the events a `session/event` observer already recorded: the
// helper consumes the given events only, opens no Session, writes no history,
// performs no IO, and never consults the `agent/error` payload for identity.
// The facts it reads are the public ones (Harness `dsh-v0.2.1-rc.2`): the loop
// commits `turn/start {turn}` before `step/start {turn, step}`, and the input
// itself is appended afterwards as this Session's `user/message` whose data is
// the original UserMessage (`{ id, role, content, source }`); `session/event`
// observes already-committed events. Missing, closed, out-of-order or
// ambiguous material stays UNPROVEN — nothing is guessed, and no later
// step/start, other Session or arbitrary last turn is borrowed.
// ---------------------------------------------------------------------------

/** One committed Session event as the public `session/event` surface delivers it. */
export type ObservedSessionEvent = {
  type?: unknown
  seq?: unknown
  data?: unknown
}

const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

/** The text of a message's content blocks (or a plain string), concatenated. */
const contentTextOf = (content: unknown): string => {
  if (Array.isArray(content)) {
    return content.map(part =>
      typeof part === 'object' && part !== null && (part as { type?: unknown }).type === 'text'
        ? String((part as { text?: unknown }).text ?? '')
        : '').join('')
  }
  return typeof content === 'string' ? content : ''
}

const eventDataOf = (event: ObservedSessionEvent): Record<string, unknown> =>
  typeof event.data === 'object' && event.data !== null ? event.data as Record<string, unknown> : {}

/**
 * Find THE target input: a `user/message` event whose data is the original
 * user-role message carrying a real Team notice source, AND whose own content
 * TEXT contains the window's non-empty unique marker. Matching anywhere else
 * (a splice body, a rendered context, another source) never qualifies, and
 * several matches are an ambiguity — refused, never resolved by picking one.
 */
const findTargetUserMessage = (
  events: readonly ObservedSessionEvent[],
  marker: string | undefined,
): { ok: true; event: ObservedSessionEvent; index: number } | { ok: false; reasons: string[] } => {
  if (!isNonEmptyString(marker)) {
    return { ok: false, reasons: ['the window target marker is missing or empty'] }
  }
  const matches: Array<{ event: ObservedSessionEvent; index: number }> = []
  for (const [index, event] of events.entries()) {
    if (event.type !== 'user/message') continue
    const data = eventDataOf(event)
    if (data.role !== 'user') continue
    const source = data.source
    if (typeof source !== 'object' || source === null
      || (source as { kind?: unknown }).kind !== '@contexera/dsh-agent-team') continue
    if (!contentTextOf(data.content).includes(marker)) continue
    matches.push({ event, index })
  }
  if (matches.length === 0) {
    return { ok: false, reasons: ['no user/message event carries the target marker in its own notice content text'] }
  }
  if (matches.length > 1) {
    return { ok: false, reasons: [`the target marker matched ${matches.length} user/message events: the target notice is ambiguous`] }
  }
  return { ok: true, event: matches[0]!.event, index: matches[0]!.index }
}

/** The frozen live position of the target notice's own `user/message`. */
export type TargetUserMessageObservation = {
  marker: true
  /**
   * N-I3 (ar card message:e7fcce1e): the target's position in the ORIGINAL
   * Session's FULL log coordinates — equal to the event's own committed seq
   * (the Session contract: seq = log position, continuous from 0). It is
   * NEVER the observer array's local subscript: the observer only records
   * events after its registration, so a local index cannot stand in for the
   * full-log position.
   */
  index: number
  type: 'user/message'
  seq: unknown
  /** The ORIGINAL `MessageBase.id`, taken verbatim; absent stays absent. */
  id: unknown
  binding: unknown
}

/** Freeze the target input's own position AND its original id. */
export const observeTargetUserMessage = (
  events: readonly ObservedSessionEvent[],
  marker: string | undefined,
): { ok: true; observation: TargetUserMessageObservation } | { ok: false; reasons: string[] } => {
  const found = findTargetUserMessage(events, marker)
  if (!found.ok) return found
  const data = eventDataOf(found.event)
  // N-I3: the position is the event's own committed seq in full-log
  // coordinates. A missing, non-integer, negative, -0, or unsafe-range seq is
  // an unproven coordinate — refused with the original refusal shape, so the
  // N-I2 barrier cannot hold on it. No offset is invented, no start guessed,
  // and the local array subscript is never substituted.
  const seq = found.event.seq
  if (!isNonNegativeSafeInteger(seq)) {
    return {
      ok: false,
      reasons: [`the target user/message seq is ${String(seq)}, not a non-negative safe integer: its full-log position is unproven`],
    }
  }
  return {
    ok: true,
    observation: {
      marker: true,
      index: seq,
      type: 'user/message',
      seq,
      id: data.id,
      binding: data.source,
    },
  }
}

/** A safe-integer value ≥ 0 and not -0: a legal full-log position (the seq space). */
function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)
}

/**
 * The independent step observation: the original Session id, the target
 * input's own id/seq, and the `turn/start` + `step/start` events that were
 * really open when that input was committed — kept as the ORIGINAL event
 * fields for review.
 */
export type TargetStepObservation = {
  sessionId: unknown
  userMessageId: unknown
  userMessageSeq: unknown
  turnStart: { type: unknown; seq: unknown; data: unknown }
  stepStart: { type: unknown; seq: unknown; data: unknown }
}

/**
 * Freeze the turn/step that were open at the target input's commit: the
 * nearest preceding `turn/start`, then the nearest preceding `step/start` of
 * that same turn, both strictly before the input's seq, with neither closed
 * (`step/end` for that turn+step, `turn/end` for that turn) before it. The
 * step comes from the SESSION events — never from an `agent/error` payload.
 */
export const observeTargetStep = (
  events: readonly ObservedSessionEvent[],
  marker: string | undefined,
  sessionId: unknown,
): { ok: true; observation: TargetStepObservation } | { ok: false; reasons: string[] } => {
  const found = findTargetUserMessage(events, marker)
  if (!found.ok) return found
  const userMessageSeq = found.event.seq
  if (!isSafeIntegerNumber(userMessageSeq)) {
    return { ok: false, reasons: [`the target user/message seq is ${String(userMessageSeq)}, not a safe integer`] }
  }
  const before = events.filter(event => isSafeIntegerNumber(event.seq) && event.seq < userMessageSeq)
  const turnStart = [...before].reverse().find(event => event.type === 'turn/start')
  if (turnStart === undefined) {
    return { ok: false, reasons: ['no turn/start precedes the target input: the open turn is unproven'] }
  }
  const turn = eventDataOf(turnStart).turn
  if (!isPositiveSafeInteger(turn)) {
    return { ok: false, reasons: [`the preceding turn/start carries turn ${String(turn)}, not a positive safe integer`] }
  }
  const stepStart = [...before].reverse().find(event =>
    event.type === 'step/start' && eventDataOf(event).turn === turn)
  if (stepStart === undefined) {
    return { ok: false, reasons: [`no step/start of turn ${String(turn)} precedes the target input: the open step is unproven`] }
  }
  const step = eventDataOf(stepStart).step
  if (!isPositiveSafeInteger(step)) {
    return { ok: false, reasons: [`the preceding step/start carries step ${String(step)}, not a positive safe integer`] }
  }
  if (!isSafeIntegerNumber(turnStart.seq) || !isSafeIntegerNumber(stepStart.seq)
    || !(turnStart.seq < stepStart.seq)) {
    return { ok: false, reasons: [`the open start events are out of order: turn/start ${String(turnStart.seq)}, step/start ${String(stepStart.seq)}`] }
  }
  const closedBefore = before.some(event => {
    const data = eventDataOf(event)
    if (event.type === 'turn/end') return data.turn === turn
    if (event.type === 'step/end') return data.turn === turn && data.step === step
    return false
  })
  if (closedBefore) {
    return { ok: false, reasons: [`turn ${String(turn)} step ${String(step)} was already closed before the target input: no step was open`] }
  }
  return {
    ok: true,
    observation: {
      sessionId,
      userMessageId: eventDataOf(found.event).id,
      userMessageSeq,
      turnStart: deepDetach({ type: turnStart.type, seq: turnStart.seq, data: turnStart.data }),
      stepStart: deepDetach({ type: stepStart.type, seq: stepStart.seq, data: stepStart.data }),
    },
  }
}

/** A safe-integer value (the seq space); distinct from the positive check above. */
function isSafeIntegerNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

/**
 * N-I5 (ar card message:4d4a2891): derive the turn/step that were REALLY open
 * at a given committed event, from an ordered event RANGE — the ONE ordered
 * open-state derivation both the collector's freeze and the verifier's
 * re-derivation use. Rules: a real `turn/start` opens that turn, a `step/start`
 * of the open turn opens that step, `step/end`/`turn/end` close the matching
 * state; a conflicting start over an open state, a close of a wrong object, a
 * missing start, a wrong turn or an illegal step are all refusals — nothing
 * is guessed ("the most recent one", step = 1). After a lawful step close the
 * same turn's NEXT step may open; a lawful close after the target does not
 * retro-cancel the state that was open at the target's commit. Returns the
 * derived open pair exactly when both were truly open at `atSeq`.
 */
export const deriveOpenStepAt = (
  events: readonly ObservedSessionEvent[],
  atSeq: unknown,
): { ok: true; turn: number; step: number; turnStartSeq: number; stepStartSeq: number }
  | { ok: false; reasons: string[] } => {
  if (!isSafeIntegerNumber(atSeq)) {
    return { ok: false, reasons: [`the derivation point ${String(atSeq)} is not a safe integer`] }
  }
  let openTurn: number | undefined
  let openTurnStartSeq: number | undefined
  let openStep: number | undefined
  let openStepStartSeq: number | undefined
  for (const event of events) {
    if (!isSafeIntegerNumber(event.seq) || event.seq >= atSeq) continue
    const data = eventDataOf(event)
    const turn = data.turn
    if (event.type === 'turn/start') {
      if (!isPositiveSafeInteger(turn)) {
        return { ok: false, reasons: [`event ${String(event.seq)} carries turn ${String(turn)}, not a positive safe integer`] }
      }
      if (openTurn !== undefined) {
        return { ok: false, reasons: [`event ${String(event.seq)} opens turn ${String(turn)} while turn ${String(openTurn)} is still open: conflicting start`] }
      }
      openTurn = turn
      openTurnStartSeq = event.seq
      openStep = undefined
      openStepStartSeq = undefined
    } else if (event.type === 'step/start') {
      if (openTurn === undefined) {
        return { ok: false, reasons: [`event ${String(event.seq)} opens a step before any turn/start`] }
      }
      if (turn !== openTurn) {
        return { ok: false, reasons: [`event ${String(event.seq)} opens a step of turn ${String(turn)}, but the open turn is ${String(openTurn)}`] }
      }
      const step = data.step
      if (!isPositiveSafeInteger(step)) {
        return { ok: false, reasons: [`event ${String(event.seq)} carries step ${String(step)}, not a positive safe integer`] }
      }
      if (openStep !== undefined) {
        return { ok: false, reasons: [`event ${String(event.seq)} opens step ${String(step)} while step ${String(openStep)} is still open: conflicting start`] }
      }
      openStep = step
      openStepStartSeq = event.seq
    } else if (event.type === 'step/end') {
      if (openStep === undefined || turn !== openTurn || data.step !== openStep) {
        return { ok: false, reasons: [`event ${String(event.seq)} closes step ${String(data.step)} of turn ${String(turn)}, which is not the open step`] }
      }
      openStep = undefined
      openStepStartSeq = undefined
    } else if (event.type === 'turn/end') {
      if (openTurn === undefined || turn !== openTurn) {
        return { ok: false, reasons: [`event ${String(event.seq)} closes turn ${String(turn)}, which is not the open turn`] }
      }
      openTurn = undefined
      openTurnStartSeq = undefined
      openStep = undefined
      openStepStartSeq = undefined
    }
  }
  if (openTurn === undefined || openStep === undefined
    || openTurnStartSeq === undefined || openStepStartSeq === undefined) {
    return { ok: false, reasons: [`no step was open at ${String(atSeq)}: the open turn/step are unproven`] }
  }
  return { ok: true, turn: openTurn, step: openStep, turnStartSeq: openTurnStartSeq, stepStartSeq: openStepStartSeq }
}

/**
 * N-I5: the ② original-stream observation material — the bounded registration
 * window [startSeq, endSeqExclusive) of the SAME original Session, with every
 * observed event in arrival order (type/seq/data verbatim), the event count of
 * the prefix up to and including the frozen target, and the window's marker.
 */
export type TargetObservationLog = {
  sessionId: unknown
  startSeq: unknown
  endSeqExclusive: unknown
  targetPrefixEventCount: unknown
  targetMarker: unknown
  events: unknown
}

// ---------------------------------------------------------------------------
// N-I4 (ar card message:3afdfe63): the ② window's FROZEN collection module.
//
// The observation helpers above are pure; the COLLECTION LIFECYCLE around them
// was not: the child accumulated a growable event array, re-ran both helpers
// inside the wait predicate AND again for the report, so the barrier and the
// report could consume re-sampled material from different points in time.
// This module freezes the lifecycle: one instance per ② exact Session +
// non-empty target marker, fed by the child's existing `session/event`
// observer. On the FIRST committed event matching the target rules, it takes
// a detached recursive snapshot of the observed events up to that input IN THE
// SAME synchronous call, runs the SAME two observation helpers once, and
// stores the result as FINAL — success or refusal, nothing later (a later
// start, a smaller fake seq, any newer event) can complete, amend, or lift a
// refusal. A SECOND matching target is a persistent AMBIGUITY: the first
// identity is kept for diagnosis, but the current reading refuses from that
// moment on. There is no reset, retry, or re-freeze; `waiting` is reported
// verbatim and never guessed into a success.
//
// Single authority: the module consumes only what the child's observer passes
// in — it opens no Session, does no IO, keeps no timers, catches no errors
// (error capture stays `recordAgentError`'s job), and the child's exact
// `session === agent.session` check stays outside, in the child.
// ---------------------------------------------------------------------------

/** The frozen lifecycle state, as the child's wait predicate and report read it. */
export type FrozenTargetCollection =
  | { state: 'waiting' }
  | { state: 'frozen'; outcome: { ok: true; observation: TargetUserMessageObservation; stepObservation: TargetStepObservation }
      | { ok: false; reasons: string[] } }
  | { state: 'ambiguous'; frozenOutcome: { ok: true; observation: TargetUserMessageObservation; stepObservation: TargetStepObservation }
      | { ok: false; reasons: string[] }; reasons: string[] }

/**
 * One ② collection instance. Created BEFORE the chmod and the send and wired
 * to the child's exact-Session `session/event` observer; every committed
 * event of that Session is fed to `record()` in arrival order.
 */
export class B35TargetCollector {
  private readonly recorded: ObservedSessionEvent[] = []
  private frozen: FrozenTargetCollection = { state: 'waiting' }
  /** N-I5: the detached event prefix up to AND including the frozen target (its length is the freeze cut). */
  private frozenPrefix: ObservedSessionEvent[] | undefined
  /** N-I5: events that arrived after the freeze cut, recorded detached in arrival order. */
  private readonly suffix: ObservedSessionEvent[] = []

  constructor(
    /** Non-empty target marker; an empty/missing marker is an explicit refusal, never a default. */
    private readonly marker: string | undefined,
    /** The exact Member Session id recorded into the frozen step observation. */
    private readonly sessionId: unknown,
  ) {}

  /**
   * Feed ONE committed original event (in arrival order). On the first
   * target match the collection freezes synchronously; later events only
   * feed ambiguity detection — they never re-run the observation helpers.
   * Never throws: an observer must not break the Session event path.
   */
  record(event: ObservedSessionEvent): void {
    try {
      this.recorded.push(event)
      if (this.frozen.state === 'frozen' || this.frozen.state === 'ambiguous') {
        // N-I5: events after the freeze cut are recorded as the detached
        // SUFFIX (never merged into the frozen prefix). Ambiguity detection
        // continues: a second matching target is a persistent conflict, not
        // an ignored duplicate and not a replacement of the first identity;
        // an already-ambiguous refusal persists whatever arrives.
        this.suffix.push(deepDetach(event))
        if (this.frozen.state === 'frozen' && this.matchesTarget(event)) {
          this.frozen = {
            state: 'ambiguous',
            frozenOutcome: this.frozen.outcome,
            reasons: [`a second user/message event matched the target marker after the first was frozen (recorded seq ${String(event.seq)}): the target notice is ambiguous`],
          }
        }
        return
      }
      if (this.matchesTarget(event)) {
        // Freeze IN THIS synchronous call: detach everything observed up to
        // and including this input from the growable array and the caller's
        // objects, then run the SAME two observation helpers exactly once.
        // N-I5: the detached PREFIX (whose last event IS the target) and its
        // event count are retained for the report's original-stream material.
        const snapshot = deepDetach(this.recorded)
        this.frozenPrefix = snapshot as ObservedSessionEvent[]
        const target = observeTargetUserMessage(snapshot, this.marker)
        const step = observeTargetStep(snapshot, this.marker, this.sessionId)
        this.frozen = target.ok && step.ok
          ? { state: 'frozen', outcome: { ok: true, observation: target.observation, stepObservation: step.observation } }
          : { state: 'frozen', outcome: { ok: false, reasons: [...(target.ok ? [] : target.reasons), ...(step.ok ? [] : step.reasons)] } }
      }
    } catch (collectionFailure) {
      // A collection failure is an explicit refusal of THIS instance — never
      // an exception into the observer, and never a silent success.
      this.frozen = { state: 'frozen', outcome: { ok: false, reasons: [`target collection failed: ${String(collectionFailure)}`] } }
    }
  }

  /** The current read-only lifecycle state — waiting, frozen (either way), or ambiguous. */
  read(): FrozenTargetCollection {
    return this.frozen
  }

  /**
   * N-I5: the original-stream material for the report — the registration
   * window [startSeq, endSeqExclusive) of the SAME Session, the detached
   * frozen prefix (whose last event is the first frozen target) plus the
   * detached suffix in arrival order, and the prefix's event count. Composed
   * from immutable pieces at read time; a failing start/end read is an
   * explicit refusal the verifier accepts, never a guessed coordinate.
   */
  observationLog(startSeq: unknown, endSeqExclusive: unknown, targetMarker: unknown): TargetObservationLog {
    const prefix = this.frozenPrefix ?? []
    const events = [...prefix, ...this.suffix]
    return {
      sessionId: this.sessionId,
      startSeq,
      endSeqExclusive,
      targetPrefixEventCount: this.frozenPrefix === undefined ? undefined : prefix.length,
      targetMarker,
      events: deepDetach(events),
    }
  }

  /** Whether the first matching target has been frozen (successfully or not). */
  get frozeTarget(): boolean {
    return this.frozenPrefix !== undefined
  }

  private matchesTarget(event: ObservedSessionEvent): boolean {
    if (event.type !== 'user/message') return false
    const data = eventDataOf(event)
    if (data.role !== 'user') return false
    const source = data.source
    if (typeof source !== 'object' || source === null
      || (source as { kind?: unknown }).kind !== '@contexera/dsh-agent-team') return false
    return contentTextOf(data.content).includes(this.marker ?? '')
  }
}

/**
 * Recursively detach a value from its producers: plain objects/arrays are
 * rebuilt property by property (frozen), primitives pass through. The
 * snapshot must not share nested `source`/`data` objects with the growable
 * recording array or the caller's event objects, and must keep the original
 * JSON field meanings — this is a structural copy, not a serialization
 * framework, and `Object.freeze` on the outer layer alone would be nothing.
 */
function deepDetach<T>(value: T): T {
  if (Array.isArray(value)) {
    const copy = value.map(item => deepDetach(item))
    return Object.freeze(copy) as unknown as T
  }
  if (typeof value === 'object' && value !== null) {
    const source = value as Record<string, unknown>
    const copy: Record<string, unknown> = {}
    for (const key of Object.keys(source)) copy[key] = deepDetach(source[key])
    return Object.freeze(copy) as unknown as T
  }
  return value
}

// ---------------------------------------------------------------------------
// N-2a (ar 6538) tightened by N-2a-1 (ar 6586, mi 6593): pure evidence
// verification for the ② window.
//
// The parent (wired in N-2b) calls this ONE function on the producer's report
// material; it returns pass only when the original target input (a COMPLETE
// MessageSource binding), the target turn's REAL EACCES/open/original-log-path
// error whose stack LOCATES the shipped `appendLines` — the service class's
// `JsonlSessionPersistence.appendLines` frame or the traceable Proxy's
// `Proxy.appendLines` frame (N-I8, ar card message:71f1f552) — in this
// package's `lib/index.js`, and zero Adapter dispatch all agree, and
// it names every reason it refused otherwise. One error node (root or captured
// cause) must carry ALL of the failure fields itself — fields are never
// stitched across wrapper levels, and a wrapper that repeats code/syscall/path/
// errno must agree with the selected node. It runs no writer, modifies no
// report, and produces no new fact: a pass means the GIVEN material is
// mutually consistent — it is NOT proof the real installed window executed,
// and a synthetic writer-frame sample in tests never counts as a real writer
// incident. N-I1 (ar card message:c6008629) lifts the former identity limit:
// the target input's ORIGINAL UserMessage id and an INDEPENDENT step
// observation are now required inputs, verified here against the same frozen
// live index — the pass evidence carries the original id, the target turn AND
// step, and the step-start seq. `textDigest` is still not checked against body
// text here; a fixture's self-written `fault.reason` string is not an input at
// all and can never be a pass basis.
// ---------------------------------------------------------------------------

/** The producer's `report.targetError` block, as written by N-1. */
export type TargetErrorReport = {
  agentSessionId?: unknown
  capturedCount?: unknown
  errors?: unknown
  targetTurn?: unknown
  /** N-I1: the INDEPENDENT observation's step projection — never an error value. */
  targetStep?: unknown
  turnStartEventCount?: unknown
  targetUserMessage?: unknown
  adapterRequests?: unknown
}

/** The frozen live position of the target notice's own `user/message`. */
export type TargetLiveIndex = {
  marker?: unknown
  index?: unknown
  type?: unknown
  seq?: unknown
  /** N-I1: the target input's ORIGINAL `MessageBase.id`, taken verbatim. */
  id?: unknown
  binding?: unknown
}

/** Everything the verifier receives — and nothing it may invent. */
export type TargetEvidenceInput = {
  targetError: TargetErrorReport | undefined
  targetLiveIndex: TargetLiveIndex | undefined
  /** The exact Member Session id the window drove. */
  memberSessionId: unknown
  /** The ORIGINAL Session log path this window actually made read-only. */
  faultLogPath: unknown
  /** The parent-observed Adapter dispatch count for this window. */
  adapterRequests: unknown
  /** N-I1: the independent turn/step observation, passed through verbatim. */
  targetStepObservation?: unknown
  /** N-I5: the original-stream observation material, passed through verbatim (may be explicitly undefined = unproven). */
  targetObservationLog?: unknown
  /** N-I5: the window's own non-empty target marker (the parent passes its own; the material never picks another). */
  targetMarker?: unknown
}

export type TargetEvidenceVerdict =
  | { ok: true; evidence: { agentSessionId: string; targetTurn: number; targetStep: number; code: string; syscall: string; path: string; seq: number; targetUserMessageId: string; stepStartSeq: number } }
  | { ok: false; reasons: string[] }

const isPositiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0

const isNonNegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0

/** A 16-character hexadecimal string, as the shipped batch ids are generated. */
const HEX16 = /^[0-9a-fA-F]{16}$/

/** A 64-character hexadecimal digest string. */
const HEX64 = /^[0-9a-fA-F]{64}$/

/**
 * The shipped writer symbols that actually perform `open(path, 'a')`, in BOTH
 * receiver representations the shipped runtime can produce (N-I8, ar card
 * message:71f1f552): the service class's own method frame
 * (`JsonlSessionPersistence.appendLines`) and the SAME method invoked through
 * Cordis's traceable service Proxy — the Proxy is the lawful receiver there,
 * so V8 names the frame `Proxy.appendLines`
 * (vendor/cordis/src/utils.ts traceable, reflect.ts service read). Only the
 * receiver representation differs; the file and the appendLines method do not.
 */
const WRITER_FRAME_SYMBOLS = ['JsonlSessionPersistence.appendLines', 'Proxy.appendLines'] as const

/** The shipped file segment that frame must be located in (any host prefix, any line/col). */
const WRITER_FRAME_FILE = 'session-persistence-jsonl/lib/index.js'

/**
 * N-2a-1, receiver forms widened by N-I8 (ar card message:71f1f552): the stack
 * must LOCATE the shipped writer append — one REAL stack-frame line (an
 * `at …` line) naming `JsonlSessionPersistence.appendLines` OR
 * `Proxy.appendLines`, located in this package's shipped `lib/index.js` with
 * a legal row/column (`:row:col`). File URLs and native path separators are
 * both accepted, and no machine root is pinned (any host prefix qualifies).
 * A message line that merely mentions append, a test function's stack, a
 * same-named frame from another package, a `src/` or test-file frame, or
 * checkpoint-only / persistBatch-only frames do not qualify.
 */
const writerStackQualifies = (stack: unknown): boolean =>
  isNonEmptyString(stack) && stack.split('\n').some(line =>
    /^\s*at\s/.test(line)
    && WRITER_FRAME_SYMBOLS.some(symbol => line.includes(symbol))
    && line.replaceAll('\\', '/').includes(WRITER_FRAME_FILE)
    && /:\d+:\d+\)?\s*$/.test(line.trimEnd()))

/** One address of exactly one kind: a Thread ref or a Project ref, never both. */
const hasExactlyOneAddress = (item: Record<string, unknown>): boolean => {
  const thread = isNonEmptyString(item.threadRef)
  const project = isNonEmptyString(item.projectRef)
  return thread !== project
}

/**
 * N-2a-1: the binding is a COMPLETE MessageSource, not a flat lane object —
 * the outer `{ kind, form, summary, teamFacts }` envelope and every
 * `teamFacts` field the shipped `surface-visibility` definition carries.
 * Missing fields never default to empty; empty arrays stay legal on their own
 * and prove nothing about delivery.
 */
const sourceBindingReasons = (binding: unknown): string[] => {
  const reasons: string[] = []
  if (binding === null || binding === undefined || typeof binding !== 'object' || Array.isArray(binding)) {
    return ['notice source binding is not a non-array object: the notice source is incomplete']
  }
  const source = binding as Record<string, unknown>
  if (source.kind !== '@contexera/dsh-agent-team') {
    reasons.push(`notice source kind is ${String(source.kind)}, not '@contexera/dsh-agent-team'`)
  }
  if (source.form !== 'notice') reasons.push(`notice source form is ${String(source.form)}, not 'notice'`)
  if (source.summary !== 'Team Inbox has unread work.') {
    reasons.push(`notice source summary is ${String(source.summary)}, not the shipped notice summary`)
  }
  const teamFacts = source.teamFacts
  if (teamFacts === null || teamFacts === undefined || typeof teamFacts !== 'object' || Array.isArray(teamFacts)) {
    reasons.push('notice source teamFacts is not a non-array object')
    return reasons
  }
  const facts = teamFacts as Record<string, unknown>
  if (facts.lane !== 'timely') reasons.push(`notice source lane is ${String(facts.lane)}, not this window's 'timely'`)
  if (!isNonEmptyString(facts.batch) || !HEX16.test(facts.batch)) {
    reasons.push('notice source batch is not a 16-character hexadecimal string')
  }
  if (!(typeof facts.hintCutoff === 'number' && Number.isSafeInteger(facts.hintCutoff) && facts.hintCutoff >= 0)) {
    reasons.push('notice source hintCutoff is not a non-negative safe integer')
  }
  for (const field of ['factRefs', 'omissions'] as const) {
    const value = facts[field]
    if (!Array.isArray(value)) {
      reasons.push(`notice source ${field} is not an array: a missing field must not default to empty`)
    } else if (value.some(item => !isNonEmptyString(item))) {
      reasons.push(`notice source ${field} carries a non-string ref`)
    }
  }
  if (!isNonEmptyString(facts.textDigest) || !HEX64.test(facts.textDigest)) {
    reasons.push('notice source textDigest is not a 64-character hexadecimal string')
  }
  const messages = facts.messages
  if (!Array.isArray(messages)) {
    reasons.push('notice source messages is not an array: a missing field must not default to empty')
  } else {
    for (const [index, item] of messages.entries()) {
      const message = item as Record<string, unknown>
      if (!isNonEmptyString(message.messageRef)) reasons.push(`notice message ${index} carries no messageRef`)
      if (!isNonEmptyString(message.bodyDigest) || !HEX64.test(message.bodyDigest)) {
        reasons.push(`notice message ${index} bodyDigest is not a 64-character hexadecimal string`)
      }
      if (!hasExactlyOneAddress(message)) {
        reasons.push(`notice message ${index} does not carry exactly one Thread or Project address`)
      }
      const segmented = message.start !== undefined || message.end !== undefined || message.total !== undefined
      if (segmented) {
        const { start, end, total } = message as { start?: unknown; end?: unknown; total?: unknown }
        if (!(isNonNegativeInteger(start) && isNonNegativeInteger(end) && isPositiveInteger(total)
          && start < end && end <= total)) {
          reasons.push(`notice message ${index} start/end/total segment is incomplete or out of range`)
        }
      }
    }
  }
  const activities = facts.activities
  if (!Array.isArray(activities)) {
    reasons.push('notice source activities is not an array: a missing field must not default to empty')
  } else {
    for (const [index, item] of activities.entries()) {
      const activity = item as Record<string, unknown>
      if (!isNonEmptyString(activity.activityRef)) reasons.push(`notice activity ${index} carries no activityRef`)
      if (!isNonEmptyString(activity.factDigest) || !HEX64.test(activity.factDigest)) {
        reasons.push(`notice activity ${index} factDigest is not a 64-character hexadecimal string`)
      }
      if (activity.scope === 'thread' && !isNonEmptyString(activity.threadRef)) {
        reasons.push(`notice activity ${index} declares scope 'thread' without a threadRef`)
      } else if (activity.scope === 'main' && !isNonEmptyString(activity.projectRef)) {
        reasons.push(`notice activity ${index} declares scope 'main' without a projectRef`)
      } else if (activity.scope !== 'thread' && activity.scope !== 'main') {
        reasons.push(`notice activity ${index} scope is ${String(activity.scope)}, not 'thread' or 'main'`)
      }
      if (!hasExactlyOneAddress(activity)) {
        reasons.push(`notice activity ${index} does not carry exactly one Thread or Project address`)
      }
    }
  }
  return reasons
}

/**
 * Verify the ② window's evidence packet. Collects every refusal reason so a
 * failure says exactly what was missing or conflicting.
 */
export const verifyTargetErrorEvidence = (input: TargetEvidenceInput): TargetEvidenceVerdict => {
  const reasons: string[] = []
  const report = input.targetError
  if (report === undefined || report === null || typeof report !== 'object') {
    return { ok: false, reasons: ['targetError report is missing or not an object'] }
  }

  // Identity: the error package must belong to the exact Member Session.
  const agentSessionId = report.agentSessionId
  if (!isNonEmptyString(agentSessionId)) reasons.push('targetError.agentSessionId is not a non-empty string')
  else if (agentSessionId !== input.memberSessionId) {
    reasons.push(`targetError.agentSessionId ${agentSessionId} does not match the target Member Session ${String(input.memberSessionId)}`)
  }

  // Target input: a real `user/message` with a legal position, its ORIGINAL
  // id, and a complete notice source binding, identical to the frozen live
  // index.
  const live = input.targetLiveIndex
  let liveIndexValid = false
  let liveId: unknown
  if (live === undefined || live === null || typeof live !== 'object') {
    reasons.push('targetLiveIndex is missing or not an object')
  } else {
    if (live.marker !== true) reasons.push('targetLiveIndex.marker is not true: the target marker was not found live')
    if (live.index === -1) reasons.push('targetLiveIndex.index is -1: the target user/message was never live')
    else if (!isNonNegativeInteger(live.index)) reasons.push('targetLiveIndex.index is not a non-negative integer')
    if (live.type !== 'user/message') reasons.push(`targetLiveIndex.type is ${String(live.type)}, not 'user/message'`)
    if (!isNonNegativeInteger(live.seq)) reasons.push('targetLiveIndex.seq is not a non-negative integer')
    // N-I3 (ar card message:e7fcce1e): the live position is a FULL-LOG
    // coordinate — index must equal seq value for value; a local observer
    // subscript (or any renumbered position) is refused even when two copies
    // of it agree.
    if (isNonNegativeInteger(live.index) && isNonNegativeInteger(live.seq) && live.index !== live.seq) {
      reasons.push(`targetLiveIndex.index ${String(live.index)} does not equal its seq ${String(live.seq)}: the position is not in the original Session's full-log coordinates`)
    }
    // N-I1: the original UserMessage id, verbatim — a missing or empty id is
    // never defaulted, stringified or replaced by a Team messageRef.
    liveId = live.id
    if (!isNonEmptyString(liveId)) {
      reasons.push('targetLiveIndex.id is not a non-empty string: the original UserMessage id was not captured')
    }
    const sourceReasons = sourceBindingReasons(live.binding)
    reasons.push(...sourceReasons)
    liveIndexValid = isDeepStrictEqual(report.targetUserMessage, live)
      && live.marker === true && live.index !== -1 && isNonNegativeInteger(live.index)
      && live.type === 'user/message' && isNonNegativeInteger(live.seq)
      // N-I3: full-log coordinates — index and seq must be the same value.
      && live.index === live.seq
      && isNonEmptyString(liveId)
      && sourceReasons.length === 0
  }
  if (!isDeepStrictEqual(report.targetUserMessage, live)) {
    reasons.push('targetError.targetUserMessage does not match the frozen targetLiveIndex')
  }

  // N-I1: the INDEPENDENT turn/step observation. Every fact is re-derived
  // here from the frozen original events — a structurally broken or
  // self-contradictory observation is refused even if two equally broken
  // copies agree, and no observation at all is refused outright.
  const stepObs = input.targetStepObservation
  let stepObservationValid = false
  let expectedTurn: unknown
  let expectedStep: unknown
  let stepStartSeq: unknown
  if (stepObs === undefined || stepObs === null || typeof stepObs !== 'object' || Array.isArray(stepObs)) {
    reasons.push('targetStepObservation is missing or not an object: no independent step observation was captured')
  } else {
    const obs = stepObs as Record<string, unknown>
    const turnStart = obs.turnStart
    const stepStart = obs.stepStart
    const turnData = typeof turnStart === 'object' && turnStart !== null
      ? (turnStart as Record<string, unknown>).data : undefined
    const stepData = typeof stepStart === 'object' && stepStart !== null
      ? (stepStart as Record<string, unknown>).data : undefined
    expectedTurn = typeof turnData === 'object' && turnData !== null ? (turnData as { turn?: unknown }).turn : undefined
    expectedStep = typeof stepData === 'object' && stepData !== null ? (stepData as { step?: unknown }).step : undefined
    stepStartSeq = typeof stepStart === 'object' && stepStart !== null ? (stepStart as Record<string, unknown>).seq : undefined
    if (obs.sessionId !== input.memberSessionId) {
      reasons.push(`targetStepObservation.sessionId ${String(obs.sessionId)} does not match the target Member Session ${String(input.memberSessionId)}`)
    }
    if (!isDeepStrictEqual(obs.userMessageId, liveId)) {
      reasons.push(`targetStepObservation.userMessageId ${String(obs.userMessageId)} does not match the captured original UserMessage id ${String(liveId)}`)
    }
    if (!isDeepStrictEqual(obs.userMessageSeq, live?.seq)) {
      reasons.push(`targetStepObservation.userMessageSeq ${String(obs.userMessageSeq)} does not match the captured targetLiveIndex.seq ${String(live?.seq)}`)
    }
    if (typeof turnStart !== 'object' || turnStart === null || typeof stepStart !== 'object' || stepStart === null) {
      reasons.push('targetStepObservation is missing the frozen original turn/start or step/start event')
    } else {
      const ts = turnStart as Record<string, unknown>
      const ss = stepStart as Record<string, unknown>
      if (ts.type !== 'turn/start') reasons.push(`targetStepObservation.turnStart.type is ${String(ts.type)}, not 'turn/start'`)
      if (ss.type !== 'step/start') reasons.push(`targetStepObservation.stepStart.type is ${String(ss.type)}, not 'step/start'`)
      if (!isPositiveInteger(expectedTurn)) {
        reasons.push(`targetStepObservation.turnStart.turn is ${String(expectedTurn)}, not a positive integer`)
      }
      if (!isPositiveInteger(expectedStep)) {
        reasons.push(`targetStepObservation.stepStart.step is ${String(expectedStep)}, not a positive integer`)
      }
      if (isPositiveInteger(expectedTurn) && isPositiveInteger(expectedStep)
        && typeof turnData === 'object' && turnData !== null && typeof stepData === 'object' && stepData !== null
        && (turnData as { turn?: unknown }).turn !== (stepData as { turn?: unknown }).turn) {
        reasons.push(`targetStepObservation turn/start turn ${String(expectedTurn)} differs from step/start turn ${String((stepData as { turn?: unknown }).turn)}`)
      }
      if (!(isSafeIntegerNumber(ts.seq) && isSafeIntegerNumber(ss.seq) && isSafeIntegerNumber(live?.seq)
        && ts.seq < ss.seq && ss.seq < (live?.seq as number))) {
        reasons.push(`targetStepObservation event order is not turn/start ${String(ts.seq)} < step/start ${String(ss.seq)} < user/message ${String(live?.seq)}`)
      }
      stepObservationValid = obs.sessionId === input.memberSessionId
        && isDeepStrictEqual(obs.userMessageId, liveId) && isDeepStrictEqual(obs.userMessageSeq, live?.seq)
        && ts.type === 'turn/start' && ss.type === 'step/start'
        && isPositiveInteger(expectedTurn) && isPositiveInteger(expectedStep)
        && typeof turnData === 'object' && turnData !== null && typeof stepData === 'object' && stepData !== null
        && (turnData as { turn?: unknown }).turn === (stepData as { turn?: unknown }).turn
        && isSafeIntegerNumber(ts.seq) && isSafeIntegerNumber(ss.seq) && isSafeIntegerNumber(live?.seq)
        && ts.seq < ss.seq && ss.seq < (live?.seq as number)
    }
    // The report's own projection must equal the INDEPENDENT observation —
    // never an error value, never a later step/start, never another turn.
    if (!isDeepStrictEqual(report.targetTurn, expectedTurn)) {
      reasons.push(`targetError.targetTurn ${String(report.targetTurn)} does not match the independent turn/start ${String(expectedTurn)}`)
    }
    if (!isDeepStrictEqual(report.targetStep, expectedStep)) {
      reasons.push(`targetError.targetStep ${String(report.targetStep)} does not match the independent step/start ${String(expectedStep)}`)
    }
  }

  // N-I5 (ar card message:4d4a2891): the ORIGINAL-STREAM material, fully
  // re-derived here — never trusted from the collector's own verdict. The
  // window is [startSeq, endSeqExclusive) of the SAME Session; every event's
  // seq must be exactly start + its array subscript; the SAME target-matching
  // rules select exactly ONE target in the whole interval; the prefix count
  // must point at that target; and the open turn/step re-derived over the
  // target's prefix must equal the frozen independent observation.
  const log = input.targetObservationLog
  let streamValid = false
  if (log === undefined || log === null || typeof log !== 'object' || Array.isArray(log)) {
    reasons.push('targetObservationLog is missing or not an object: the original observation stream is unproven')
  } else {
    const material = log as Record<string, unknown>
    if (!isNonEmptyString(material.sessionId)) {
      reasons.push('targetObservationLog.sessionId is not a non-empty string')
    } else if (material.sessionId !== input.memberSessionId) {
      reasons.push(`targetObservationLog.sessionId ${String(material.sessionId)} does not match the target Member Session ${String(input.memberSessionId)}`)
    }
    if (!isNonNegativeSafeInteger(material.startSeq)) {
      reasons.push(`targetObservationLog.startSeq is ${String(material.startSeq)}, not a non-negative safe integer`)
    }
    if (!isNonNegativeSafeInteger(material.endSeqExclusive)) {
      reasons.push(`targetObservationLog.endSeqExclusive is ${String(material.endSeqExclusive)}, not a non-negative safe integer`)
    }
    if (isNonNegativeSafeInteger(material.startSeq) && isNonNegativeSafeInteger(material.endSeqExclusive)
      && !(material.startSeq < material.endSeqExclusive)) {
      reasons.push(`the observation window [${String(material.startSeq)}, ${String(material.endSeqExclusive)}) is empty`)
    }
    if (!isNonEmptyString(material.targetMarker)) {
      reasons.push('targetObservationLog.targetMarker is not a non-empty string')
    } else if (material.targetMarker !== input.targetMarker) {
      reasons.push(`targetObservationLog.targetMarker differs from the window's own target marker`)
    }
    const events = material.events
    if (!Array.isArray(events) || events.length === 0) {
      reasons.push('targetObservationLog.events is missing or empty: no original observation was recorded')
    }
    let windowLength = -1
    if (isNonNegativeSafeInteger(material.startSeq) && isNonNegativeSafeInteger(material.endSeqExclusive)) {
      windowLength = material.endSeqExclusive - material.startSeq
      if (Array.isArray(events) && events.length !== windowLength) {
        reasons.push(`targetObservationLog.events has ${events.length} entries, but the window [${String(material.startSeq)}, ${String(material.endSeqExclusive)}) spans ${windowLength}`)
      }
    }
    let targetPosition = -1
    if (Array.isArray(events) && events.length > 0 && windowLength === events.length
      && isNonNegativeSafeInteger(material.startSeq)
      && isNonEmptyString(material.targetMarker) && material.targetMarker === input.targetMarker) {
      // Every event: non-array object, non-empty type, seq == start + index.
      for (const [index, event] of events.entries()) {
        if (event === null || typeof event !== 'object' || Array.isArray(event)) {
          reasons.push(`targetObservationLog.events[${index}] is not a non-array object`)
          continue
        }
        const entry = event as Record<string, unknown>
        if (!isNonEmptyString(entry.type)) {
          reasons.push(`targetObservationLog.events[${index}].type is not a non-empty string`)
        }
        if (entry.seq !== material.startSeq + index) {
          reasons.push(`targetObservationLog.events[${index}].seq is ${String(entry.seq)}, not the full-log position ${String(material.startSeq + index)}: a gap, reorder, duplicate or renumbered entry cannot be repaired`)
        }
      }
      // The SAME target rules over the whole interval: exactly one match.
      const target = observeTargetUserMessage(events as readonly ObservedSessionEvent[], material.targetMarker as string)
      if (!target.ok) {
        reasons.push(...target.reasons.map(reason => `targetObservationLog: ${reason}`))
      } else {
        targetPosition = (target.observation.seq as number) - (material.startSeq as number)
        // The frozen prefix must END at that target.
        const prefixCount = material.targetPrefixEventCount
        if (!isPositiveSafeInteger(prefixCount)) {
          reasons.push(`targetObservationLog.targetPrefixEventCount is ${String(prefixCount)}, not a positive safe integer`)
        } else if (prefixCount !== targetPosition + 1) {
          reasons.push(`targetObservationLog.targetPrefixEventCount ${String(prefixCount)} does not point at the target's position ${targetPosition} in the interval`)
        }
        // Re-derive the open turn/step over the target's PREFIX ONLY, with
        // the SAME ordered open-state derivation the freeze used, and require
        // it to equal the frozen independent observation — a suffix start,
        // another Session or a later re-derivation cannot substitute.
        const prefix = events.slice(0, prefixCount as number) as readonly ObservedSessionEvent[]
        const derived = deriveOpenStepAt(prefix, target.observation.seq as number)
        if (!derived.ok) {
          reasons.push(...derived.reasons.map(reason => `targetObservationLog prefix re-derivation: ${reason}`))
        } else {
          const stepObs = input.targetStepObservation
          const frozen = stepObs !== null && typeof stepObs === 'object' && !Array.isArray(stepObs)
            ? stepObs as Record<string, unknown> : undefined
          const frozenTurn = frozen !== undefined && typeof frozen.turnStart === 'object' && frozen.turnStart !== null
            ? (frozen.turnStart as Record<string, unknown>).data !== undefined
              ? (frozen.turnStart as { data: { turn?: unknown } }).data.turn : undefined
            : undefined
          const frozenStep = frozen !== undefined && typeof frozen.stepStart === 'object' && frozen.stepStart !== null
            ? (frozen.stepStart as Record<string, unknown>).data !== undefined
              ? (frozen.stepStart as { data: { step?: unknown } }).data.step : undefined
            : undefined
          const frozenTurnStartSeq = frozen !== undefined && typeof frozen.turnStart === 'object' && frozen.turnStart !== null
            ? (frozen.turnStart as Record<string, unknown>).seq : undefined
          const frozenStepStartSeq = frozen !== undefined && typeof frozen.stepStart === 'object' && frozen.stepStart !== null
            ? (frozen.stepStart as Record<string, unknown>).seq : undefined
          if (derived.turn !== frozenTurn || derived.step !== frozenStep
            || derived.turnStartSeq !== frozenTurnStartSeq || derived.stepStartSeq !== frozenStepStartSeq) {
            reasons.push(`the re-derived open pair (turn ${String(derived.turn)} step ${String(derived.step)} from starts ${String(derived.turnStartSeq)}/${String(derived.stepStartSeq)}) does not equal the frozen independent observation (turn ${String(frozenTurn)} step ${String(frozenStep)} from starts ${String(frozenTurnStartSeq)}/${String(frozenStepStartSeq)})`)
          } else {
            streamValid = reasons.length === 0
              && isDeepStrictEqual(material.sessionId, input.memberSessionId)
              && Array.isArray(events)
          }
        }
        // The stream target must agree with the frozen live index: id, seq,
        // source — the live index's own position is already index ≡ seq.
        const liveId = (live as TargetLiveIndex | undefined)?.id
        if (!isDeepStrictEqual(target.observation.id, liveId)) {
          reasons.push(`targetObservationLog target id ${String(target.observation.id)} does not match the frozen live index id ${String(liveId)}`)
        }
        if (!isDeepStrictEqual(target.observation.seq, (live as TargetLiveIndex | undefined)?.seq)) {
          reasons.push(`targetObservationLog target seq ${String(target.observation.seq)} does not match the frozen live index seq ${String((live as TargetLiveIndex | undefined)?.seq)}`)
        }
        if (!isDeepStrictEqual(target.observation.binding, (live as TargetLiveIndex | undefined)?.binding)) {
          reasons.push('targetObservationLog target binding does not match the frozen live index binding')
        }
      }
    }
  }

  // Turn association: a positive-integer target turn the captured errors
  // themselves report, with an actual positive-integer step.
  const targetTurn = report.targetTurn
  if (!isPositiveInteger(targetTurn)) {
    reasons.push(`targetError.targetTurn is ${String(targetTurn)}, not a positive integer`)
  }
  let matched: { code: string; syscall: string; path: string } | undefined
  const errors = report.errors
  if (!Array.isArray(errors) || errors.length === 0) {
    reasons.push('targetError.errors is missing or empty: no real error was captured through the public seam')
  } else if (isPositiveInteger(targetTurn)) {
    const matching = errors.filter((entry): entry is Record<string, unknown> =>
      typeof entry === 'object' && entry !== null && entry.turn === targetTurn
      // N-I1: a real error on the SAME turn but a DIFFERENT step is never the
      // target error — the step must equal the independent observation's.
      && (!isPositiveInteger(expectedStep) || entry.step === expectedStep))
    if (matching.length === 0) {
      const sameTurn = errors.some(entry => typeof entry === 'object' && entry !== null && entry.turn === targetTurn)
      reasons.push(sameTurn
        ? `no captured error for the target turn ${targetTurn} matches the independent expected step ${String(expectedStep)}`
        : `no captured error carries the target turn ${targetTurn}`)
    } else {
      // The real failure, selected on ONE error node (the entry itself or its
      // own captured one-level cause): that node alone must carry EACCES on
      // `open` of THIS window's original log, a non-empty message, and a stack
      // locating the shipped writer append. Fields are never stitched across
      // wrapper levels. A captureFailure entry, a foreign turn/session, or a
      // fixture-only disclosure can never be the basis.
      const real = matching.filter(entry => entry.captureFailure === undefined)
      if (real.length === 0) reasons.push('every captured error for the target turn is a captureFailure, not a real error')
      let selected: { node: Record<string, unknown>; wrapper: Record<string, unknown> | undefined } | undefined
      const candidateReasons: string[] = []
      for (const entry of real) {
        if (!isPositiveInteger(entry.step)) {
          candidateReasons.push(`captured error step is ${String(entry.step)}, not a positive integer`)
          continue
        }
        const wrapper = entry
        const cause = entry.cause !== null && typeof entry.cause === 'object'
          ? entry.cause as Record<string, unknown>
          : undefined
        for (const [via, node] of [['entry itself', wrapper], ['captured cause', cause]] as const) {
          if (node === undefined) continue
          const nodeReasons: string[] = []
          if (node.code !== 'EACCES') nodeReasons.push(`error node code is ${String(node.code)}, not 'EACCES'`)
          if (node.syscall !== 'open') nodeReasons.push(`error node syscall is ${String(node.syscall)}, not 'open'`)
          if (node.path !== input.faultLogPath) {
            nodeReasons.push(`error node path ${String(node.path)} is not this window's original session log ${String(input.faultLogPath)}`)
          }
          if (!isNonEmptyString(node.message)) nodeReasons.push('error node carries no non-empty message')
          if (!writerStackQualifies(node.stack)) {
            nodeReasons.push('error node stack has no frame locating the shipped appendLines (JsonlSessionPersistence.appendLines or the traceable Proxy.appendLines) in session-persistence-jsonl/lib/index.js: the writer append source is not locatable from this capture')
          }
          if (nodeReasons.length === 0 && selected === undefined) {
            selected = { node, wrapper: via === 'captured cause' ? wrapper : undefined }
          }
          if (nodeReasons.length > 0) candidateReasons.push(...nodeReasons)
        }
      }
      // Candidate refusals are only reasons when NO node qualified — a
      // qualifying node must not be blocked by a sibling's failures.
      if (selected === undefined) reasons.push(...candidateReasons)
      if (selected !== undefined) {
        // A wrapper that REPEATS code/syscall/path/errno must agree with the
        // node it wraps; fields it does not provide are never filled in.
        const layers: Array<Record<string, unknown>> = [selected.node]
        if (selected.wrapper !== undefined) layers.push(selected.wrapper)
        for (const layer of layers) {
          if (layer === selected.node) continue
          for (const field of ['code', 'syscall', 'path', 'errno'] as const) {
            const repeated = layer[field]
            if (repeated !== undefined && repeated !== null && selected.node[field] !== undefined
              && selected.node[field] !== repeated) {
              reasons.push(`wrapper-repeated ${field} ${String(repeated)} conflicts with the selected error node's ${String(selected.node[field])}`)
            }
          }
        }
      }
      const code = selected?.node.code
      const syscall = selected?.node.syscall
      const path = selected?.node.path
      if (selected !== undefined && typeof code === 'string' && typeof syscall === 'string' && typeof path === 'string') {
        matched = { code, syscall, path }
      }
    }
  }

  // Zero dispatch: both observers must agree the Adapter stayed cold.
  const reported = report.adapterRequests
  const observed = input.adapterRequests
  if (reported !== 0 || observed !== 0) {
    reasons.push(`adapter dispatch is not zero (report: ${String(reported)}, parent: ${String(observed)})`)
  }
  // Pass only when EVERY check above held — never early, never partial.
  if (reasons.length === 0 && matched !== undefined && liveIndexValid && stepObservationValid && streamValid
    && agentSessionId === input.memberSessionId && isPositiveInteger(targetTurn)
    && isPositiveInteger(expectedStep) && isNonEmptyString(liveId) && isSafeIntegerNumber(stepStartSeq)) {
    return {
      ok: true,
      evidence: {
        agentSessionId: agentSessionId as string,
        targetTurn,
        targetStep: expectedStep as number,
        ...matched,
        seq: (live as TargetLiveIndex).seq as number,
        targetUserMessageId: liveId as string,
        stepStartSeq: stepStartSeq as number,
      },
    }
  }
  return { ok: false, reasons }
}

// ---------------------------------------------------------------------------
// N-I8-P2 (ar card message:403c6eea): the staged-source identity gate for the
// composition's OWN Team entries — one pure decision unit over the per-entry
// facts the child records, so the refusal logic carries its own narrow tests.
// Each row states: the loader entry id, the module the lane's patch DECLARES
// for that row, whether the declared module is a Team staged module, the
// staged file URL the child must have imported, the URL actually imported,
// and whether the loaded namespace IS that imported namespace. The gate holds
// only when EVERY Team row's namespace identity held against ITS OWN staged
// public export — never against the bundle's root entry (different subpath
// files are different modules), never against directory existence, and never
// against a previous run's failure stack. A wrong namespace, a wrong staged
// URL, or an identity check that did not happen all REFUSE; non-Team rows
// (the scope/group builtin, Harness preset modules) are recorded but never
// demanded to be Team modules.
// ---------------------------------------------------------------------------

/** One loader entry's recorded identity facts, as the child assembles them. */
export type TeamEntryIdentityRow = {
  entryId: unknown
  declaredModule: unknown
  isTeamRow: boolean
  /** The staged public-export file URL this row must have been loaded from. */
  expectedUrl: unknown
  /** The URL the child actually imported for the identity comparison. */
  actualUrl: unknown
  /** Whether the entry's loaded namespace IS the imported namespace. */
  namespaceMatches: unknown
}

export type TeamEntryIdentityVerdict =
  | { ok: true; checked: number; teamRows: number }
  | { ok: false; reasons: string[] }

export const teamEntryIdentityHolds = (rows: readonly TeamEntryIdentityRow[]): TeamEntryIdentityVerdict => {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { ok: false, reasons: ['no loader entry identity rows were recorded'] }
  }
  const reasons: string[] = []
  let teamRows = 0
  for (const [index, row] of rows.entries()) {
    const id = String(row.entryId ?? '')
    if (!isNonEmptyString(row.declaredModule)) {
      reasons.push(`entry ${id || String(index)} carries no declared module`)
      continue
    }
    if (row.isTeamRow !== true) continue
    teamRows += 1
    if (!isNonEmptyString(row.expectedUrl)) {
      reasons.push(`team entry ${id} (${String(row.declaredModule)}) has no staged export URL to compare against`)
      continue
    }
    if (row.namespaceMatches !== true) {
      reasons.push(`team entry ${id} (${String(row.declaredModule)}) loaded namespace does not correspond to its staged export`)
    }
    if (row.actualUrl !== undefined && row.actualUrl !== row.expectedUrl) {
      reasons.push(`team entry ${id} (${String(row.declaredModule)}) identity was checked against ${String(row.actualUrl)}, not its staged export ${String(row.expectedUrl)}`)
    }
  }
  if (teamRows === 0) {
    reasons.push('no Team staged entry was present among the recorded rows')
  }
  if (reasons.length > 0) return { ok: false, reasons }
  return { ok: true, checked: rows.length, teamRows }
}
