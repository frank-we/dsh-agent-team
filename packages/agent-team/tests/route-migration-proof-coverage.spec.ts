/**
 * The route migration proof module's six refusals, each driven by one input that
 * breaks only that rule: the two tool-pairing cuts of the span, the order of the
 * replacement's own sources, the one-candidate rule, the protected system head,
 * and the message projections the cut is rebuilt through.
 *
 * Every case is a legal control plus a single negative shape, so the assertion
 * that fails names the rule it fails for. The source is a public append-built
 * Session; only the post-cut facts a case needs are rewritten on the readonly
 * source copy, which is this predicate's own input face. That rewrite is a
 * predicate input, never a claim that a real medium stores such a log — the
 * caller, attribution and ledger specs stay the medium's oracle.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionMessageProjection, SessionSeq } from '@deepseek-ai/dsh-session'
import { CompactionId, toolPairingBalancedAfter, toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { ToolCallId, createAssistantMessage, createSystemMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { imageOffloadProjection } from '@deepseek-ai/dsh-compaction-image-offload/projection'
import { bootMemberHarness, ScriptedAdapter } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { committedMigrationProven, migrationTransactionOf } from '../src/route-migration-proof.ts'
import type { RouteTransactionSource } from '../src/route-migration-proof.ts'
import type { MemberRouteAttemptView } from '../src/member-route-admission.ts'

const harnesses: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of harnesses.splice(0).reverse()) {
    await harness.ctx.fiber.dispose().catch(() => {})
    await harness.dispose()
  }
})

type Harness = MemberBootResult
type HarnessSession = Session

/** A Session on a real Member harness, with the projections the read would install. */
async function coverageSession(
  id: string,
  projections?: readonly SessionMessageProjection[],
): Promise<{ session: HarnessSession; harness: Harness; projections: readonly SessionMessageProjection[] }> {
  const harness = await bootMemberHarness(new ScriptedAdapter(), 'jsonl', undefined, false, 'sqlite')
  harnesses.push(harness)
  const installed = projections ?? harness.ctx.sessions.messageProjections
  const session = Session.create(SessionId(id), undefined, undefined, undefined, installed)
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  return { session, harness, projections: installed }
}

/** The proof source for one Session, read exactly as the seam hands it over. */
function sourceOf(session: HarnessSession, projections: readonly SessionMessageProjection[]): RouteTransactionSource {
  return {
    sessionId: session.id,
    header: session.header,
    inheritedEventCount: session.inheritedEventCount,
    events: session.snapshotEvents(),
    projections,
  }
}

interface Committed {
  readonly opening: SessionSeq
  readonly summary: SessionSeq
  readonly replacement: SessionSeq
  readonly closing: SessionSeq
}

/**
 * One complete transaction the engine could have written: opening marker, the
 * one summary, the checkpoint replacement immediately after it, and a clean
 * close, all in one numbered owner turn.
 */
function commitTransaction(
  session: HarnessSession,
  compactionId: CompactionId,
  range: { readonly startSeq: SessionSeq; readonly endSeq: SessionSeq },
  span: readonly SessionSeq[],
  turn = 1,
): Committed {
  const opening = session.append('compaction/start', { compactionId, turn })
  const summary = session.append('compaction/summary', {
    compactionId,
    summary: [{ type: 'text', text: 'checkpoint' }],
    shadowedRange: { start: range.startSeq, end: range.endSeq },
    shadowedSeqs: [...span],
    shadowedTokenCount: 1,
    provider: 'mock',
    model: 'pinned',
  })
  const replacement = session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'checkpoint' }], source: { kind: 'user' },
  }), {
    surfaceOp: { op: 'replace', startSeq: range.startSeq, endSeq: range.endSeq },
    sourceEventSeqs: [opening.seq, summary.seq, ...span],
  })
  const closing = session.append('compaction/end', { compactionId, turn })
  return { opening: opening.seq, summary: summary.seq, replacement: replacement.seq, closing: closing.seq }
}

/** The attempt view that names one committed transaction and the range it compacted. */
function viewOf(
  session: HarnessSession,
  cutoff: number,
  range: { readonly startSeq: SessionSeq; readonly endSeq: SessionSeq },
  committed: Committed,
  compactionId: CompactionId,
): MemberRouteAttemptView {
  return {
    attempt: {
      attemptId: 'proof-coverage',
      sessionId: session.id,
      targetVersion: 0,
      intent: null,
      route: { provider: 'mock', model: 'pinned' },
      fromRoute: { provider: 'mock', model: 'mock' },
    },
    status: 'committed',
    phase: 'migration',
    turn: 1,
    step: 1,
    sessionCutoffSeq: cutoff,
    range: { startSeq: Number(range.startSeq), endSeq: Number(range.endSeq) },
    migration: {
      compactionId,
      startSeq: Number(committed.opening),
      endSeq: Number(committed.closing),
    },
  }
}

/** The source with each `compaction/summary`'s own shadowed range and list rewritten. */
function withClaimedSpan(
  source: RouteTransactionSource,
  start: SessionSeq,
  end: SessionSeq,
  span: readonly SessionSeq[],
): RouteTransactionSource {
  return {
    ...source,
    events: source.events.map(event => event.type === 'compaction/summary'
      ? { ...event, data: { ...event.data, shadowedRange: { start, end }, shadowedSeqs: [...span] } }
      : event),
  }
}

/**
 * The source with one checkpoint replacement's range and own sources rewritten:
 * the replacement already in the log, or the one at `only` when a case adds a
 * second transaction the surface itself could not have written.
 */
function withReplacementRange(
  source: RouteTransactionSource,
  start: SessionSeq,
  end: SessionSeq,
  sources: readonly SessionSeq[],
  only?: SessionSeq,
): RouteTransactionSource {
  return {
    ...source,
    events: source.events.map(event => {
      if (event.type !== 'user/message') return event
      if (only !== undefined ? event.seq !== only : event.surfaceOp === undefined || event.surfaceOp === 'append') return event
      return { ...event, surfaceOp: { op: 'replace' as const, startSeq: start, endSeq: end }, sourceEventSeqs: [...sources] }
    }),
  }
}

describe('the route migration proof: the protected system head', () => {
  it('refuses a span that reaches back over the system prompt at surface node 0', async () => {
    const { session, projections } = await coverageSession('session:coverage-head')
    const system = session.append('system/message', {
      turn: 1, step: 1, message: createSystemMessage('protected head'),
    }, { surfaceOp: 'append' })
    const first = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const last = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'last' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const cutoff = session.seq
    const compactionId = CompactionId('proof-coverage-head')
    const committed = commitTransaction(session, compactionId, { startSeq: first.seq, endSeq: last.seq }, [first.seq, last.seq])
    const source = sourceOf(session, projections)
    const view = viewOf(session, cutoff, { startSeq: first.seq, endSeq: last.seq }, committed, compactionId)
    // The users alone are a legal migration: the head is outside the span.
    expect(session.surface.nodes[0]).toBe(system.seq)
    expect(migrationTransactionOf(source, view)).toEqual(view.migration)
    // The same transaction, claiming the span from the head: the engine never compacts node 0.
    const claimed = [system.seq, first.seq, last.seq]
    const claimedSource = withReplacementRange(
      withClaimedSpan(source, system.seq, last.seq, claimed),
      system.seq, last.seq, [committed.opening, committed.summary, ...claimed],
    )
    const claimedView = { ...view, range: { startSeq: Number(system.seq), endSeq: Number(last.seq) } }
    expect(migrationTransactionOf(claimedSource, claimedView)).toBeUndefined()
    expect(committedMigrationProven(claimedSource, claimedView)).toBe(false)
  })
})

describe('the route migration proof: the two cuts of the span', () => {
  interface Pairing {
    readonly session: HarnessSession
    readonly projections: readonly SessionMessageProjection[]
    readonly cutoff: number
    readonly call: SessionSeq
    readonly inside: SessionSeq
    readonly result: SessionSeq
    readonly after: SessionSeq
  }

  /** A Session holding one answered tool call, with a message between the call and its result. */
  async function pairingFixture(id: string): Promise<Pairing> {
    const { session, projections } = await coverageSession(id)
    const callId = ToolCallId(`${id}-call`)
    const call = session.append('assistant/message', {
      turn: 1, step: 1, stream: [],
      message: createAssistantMessage({
        content: [{ type: 'tool-call', id: callId, name: 'ordinary', arguments: '{}' }],
        source: { provider: 'mock', model: 'mock' },
      }),
    }, { surfaceOp: 'append' })
    const inside = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'inside the tool pair' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const result = session.append('tool/result', {
      turn: 1, step: 1,
      message: createToolResultMessage({ callId, content: [{ type: 'text', text: 'result' }], isError: false }),
    }, { surfaceOp: 'append' })
    const after = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'after the pair' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    return { session, projections, cutoff: session.seq, call: call.seq, inside: inside.seq, result: result.seq, after: after.seq }
  }

  it('refuses a span whose leading cut leaves a tool call opened before it unanswered', async () => {
    const crossing = await pairingFixture('session:coverage-cut-before')
    const compactionId = CompactionId('proof-coverage-cut-before')
    const committed = commitTransaction(
      crossing.session, compactionId,
      { startSeq: crossing.inside, endSeq: crossing.after },
      [crossing.inside, crossing.result, crossing.after],
    )
    const prefix = crossing.session.snapshotEvents().filter(event => event.seq < crossing.cutoff)
    const cutoffSession = Session.create(crossing.session.id, prefix, crossing.session.header, crossing.session.inheritedEventCount, crossing.projections)
    // The official cuts say exactly this: the call is open before the span, closed after it.
    expect(toolPairingBalancedBefore(cutoffSession, crossing.inside)).toBe(false)
    expect(toolPairingBalancedAfter(cutoffSession, crossing.after)).toBe(true)
    const view = viewOf(crossing.session, crossing.cutoff, { startSeq: crossing.inside, endSeq: crossing.after }, committed, compactionId)
    expect(migrationTransactionOf(sourceOf(crossing.session, crossing.projections), view)).toBeUndefined()

    // The same history, with the span widened to the call that opens the pair: both cuts balanced, proved.
    const closed = await pairingFixture('session:coverage-cut-before-closed')
    const closedId = CompactionId('proof-coverage-cut-before-closed')
    const closedCommitted = commitTransaction(
      closed.session, closedId,
      { startSeq: closed.call, endSeq: closed.after },
      [closed.call, closed.inside, closed.result, closed.after],
    )
    const closedPrefix = closed.session.snapshotEvents().filter(event => event.seq < closed.cutoff)
    const closedCutoff = Session.create(closed.session.id, closedPrefix, closed.session.header, closed.session.inheritedEventCount, closed.projections)
    expect(toolPairingBalancedBefore(closedCutoff, closed.call)).toBe(true)
    expect(toolPairingBalancedAfter(closedCutoff, closed.after)).toBe(true)
    const closedView = viewOf(closed.session, closed.cutoff, { startSeq: closed.call, endSeq: closed.after }, closedCommitted, closedId)
    expect(migrationTransactionOf(sourceOf(closed.session, closed.projections), closedView)).toEqual(closedView.migration)
  })

  it('refuses a span whose trailing cut leaves the tool call it contains unanswered', async () => {
    const crossing = await pairingFixture('session:coverage-cut-after')
    const compactionId = CompactionId('proof-coverage-cut-after')
    // The span holds the call and the message after it; the result stays outside the span.
    const committed = commitTransaction(
      crossing.session, compactionId,
      { startSeq: crossing.call, endSeq: crossing.inside },
      [crossing.call, crossing.inside],
    )
    const prefix = crossing.session.snapshotEvents().filter(event => event.seq < crossing.cutoff)
    const cutoffSession = Session.create(crossing.session.id, prefix, crossing.session.header, crossing.session.inheritedEventCount, crossing.projections)
    expect(toolPairingBalancedBefore(cutoffSession, crossing.call)).toBe(true)
    expect(toolPairingBalancedAfter(cutoffSession, crossing.inside)).toBe(false)
    const view = viewOf(crossing.session, crossing.cutoff, { startSeq: crossing.call, endSeq: crossing.inside }, committed, compactionId)
    expect(migrationTransactionOf(sourceOf(crossing.session, crossing.projections), view)).toBeUndefined()

    // The same history with the span closed over the result: both cuts balanced, proved.
    const closed = await pairingFixture('session:coverage-cut-after-closed')
    const closedId = CompactionId('proof-coverage-cut-after-closed')
    const closedCommitted = commitTransaction(
      closed.session, closedId,
      { startSeq: closed.call, endSeq: closed.result },
      [closed.call, closed.inside, closed.result],
    )
    const closedPrefix = closed.session.snapshotEvents().filter(event => event.seq < closed.cutoff)
    const closedCutoff = Session.create(closed.session.id, closedPrefix, closed.session.header, closed.session.inheritedEventCount, closed.projections)
    expect(toolPairingBalancedBefore(closedCutoff, closed.call)).toBe(true)
    expect(toolPairingBalancedAfter(closedCutoff, closed.result)).toBe(true)
    const closedView = viewOf(closed.session, closed.cutoff, { startSeq: closed.call, endSeq: closed.result }, closedCommitted, closedId)
    expect(migrationTransactionOf(sourceOf(closed.session, closed.projections), closedView)).toEqual(closedView.migration)
  })
})

describe('the route migration proof: one candidate transaction', () => {
  it('refuses a read holding two complete transactions, even when each proves alone', async () => {
    const { session, projections } = await coverageSession('session:coverage-candidates')
    const first = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const last = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'last' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const span = [first.seq, last.seq]
    const cutoff = session.seq
    const range = { startSeq: first.seq, endSeq: last.seq }
    const firstId = CompactionId('proof-coverage-candidate-one')
    const secondId = CompactionId('proof-coverage-candidate-two')
    const firstTransaction = commitTransaction(session, firstId, range, span)
    const secondOpening = session.append('compaction/start', { compactionId: secondId, turn: 1 })
    const secondSummary = session.append('compaction/summary', {
      compactionId: secondId,
      summary: [{ type: 'text', text: 'second checkpoint' }],
      shadowedRange: { start: first.seq, end: last.seq },
      shadowedSeqs: span,
      shadowedTokenCount: 1,
      provider: 'mock',
      model: 'pinned',
    })
    // Appended as a plain message: the surface already replaced this range, so the
    // second transaction's own range and sources live on the source copy below.
    const secondReplacement = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'second checkpoint' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const secondClosing = session.append('compaction/end', { compactionId: secondId, turn: 1 })
    const secondTransaction: Committed = {
      opening: secondOpening.seq, summary: secondSummary.seq,
      replacement: secondReplacement.seq, closing: secondClosing.seq,
    }
    const events = session.snapshotEvents()
    const secondSpan = [secondOpening.seq, secondSummary.seq, first.seq, last.seq]
    const both = withReplacementRange(
      {
        ...sourceOf(session, projections),
        events,
      },
      first.seq, last.seq, secondSpan, secondReplacement.seq,
    )
    const firstOnly = { ...both, events: both.events.filter(event => event.seq < secondOpening.seq) }
    const secondOnly = {
      ...both,
      events: both.events.filter(event => event.seq < firstTransaction.opening || event.seq > firstTransaction.closing),
    }
    const firstView = viewOf(session, cutoff, range, firstTransaction, firstId)
    const secondView = viewOf(session, cutoff, range, secondTransaction, secondId)
    // Each complete transaction proves on its own...
    expect(migrationTransactionOf(firstOnly, firstView)).toEqual(firstView.migration)
    expect(migrationTransactionOf(secondOnly, secondView)).toEqual(secondView.migration)
    // ...but a read holding both names neither.
    expect(migrationTransactionOf(both, firstView)).toBeUndefined()
    expect(migrationTransactionOf(both, secondView)).toBeUndefined()
    expect(committedMigrationProven(both, firstView)).toBe(false)
    expect(committedMigrationProven(both, secondView)).toBe(false)
  })
})

describe('the route migration proof: the replacement sources in order', () => {
  it('refuses sources that are not the opening, the summary and that span in order, each rule on its own', async () => {
    const { session, projections } = await coverageSession('session:coverage-source-order')
    const first = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const last = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'last' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const cutoff = session.seq
    const compactionId = CompactionId('proof-coverage-source-order')
    const committed = commitTransaction(session, compactionId, { startSeq: first.seq, endSeq: last.seq }, [first.seq, last.seq])
    const source = sourceOf(session, projections)
    const view = viewOf(session, cutoff, { startSeq: first.seq, endSeq: last.seq }, committed, compactionId)
    expect(migrationTransactionOf(source, view)).toEqual(view.migration)
    // Same length, same span, only the second source wrong: the summary's place is
    // taken by a span node, so nothing but the second half of the order rule can
    // refuse it.
    const secondSource = withReplacementRange(
      source, first.seq, last.seq,
      [committed.opening, first.seq, first.seq, last.seq],
    )
    expect(migrationTransactionOf(secondSource, view)).toBeUndefined()
    expect(committedMigrationProven(secondSource, view)).toBe(false)
    // Same length, same span, only the first source wrong: the opening's place is
    // taken by a span node, so nothing but the first half can refuse it.
    const firstSource = withReplacementRange(
      source, first.seq, last.seq,
      [first.seq, committed.summary, first.seq, last.seq],
    )
    expect(migrationTransactionOf(firstSource, view)).toBeUndefined()
    expect(committedMigrationProven(firstSource, view)).toBe(false)
    // Same length, same leading two, only the span's own order reversed: the tail
    // after the first two is the span, and it must be the span in surface order.
    const tailReversed = withReplacementRange(
      source, first.seq, last.seq,
      [committed.opening, committed.summary, last.seq, first.seq],
    )
    expect(migrationTransactionOf(tailReversed, view)).toBeUndefined()
    expect(committedMigrationProven(tailReversed, view)).toBe(false)
  })
})

describe('the route migration proof: the projections the cut is rebuilt through', () => {
  it('refuses a cut whose surface needs a message projection the read does not install', async () => {
    // The harness registers none of these: the projection is installed here, on both
    // the Session that wrote the log and the source that reads it back.
    const installed = [imageOffloadProjection]
    const { session } = await coverageSession('session:coverage-projections', installed)
    const image = session.append('user/message', createUserMessage({
      content: [
        { type: 'text', text: 'look at this' },
        {
          type: 'image',
          attachment: { attachmentId: AttachmentId('sha256:coverage-image'), mediaType: 'image/png', bytes: 1, width: 1, height: 1 },
        },
      ],
      source: { kind: 'user' },
    } as never), { surfaceOp: 'append' })
    session.append('image/offload', { targets: [{ seq: image.seq, imageIndexes: [0] }] } as never)
    const first = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const last = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'last' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const cutoff = session.seq
    const compactionId = CompactionId('proof-coverage-projections')
    const committed = commitTransaction(session, compactionId, { startSeq: first.seq, endSeq: last.seq }, [first.seq, last.seq])
    const source = sourceOf(session, installed)
    const view = viewOf(session, cutoff, { startSeq: first.seq, endSeq: last.seq }, committed, compactionId)
    expect(migrationTransactionOf(source, view)).toEqual(view.migration)
    // The same log without the interpreter: the cut cannot be rebuilt at all.
    expect(migrationTransactionOf({ ...source, projections: [] }, view)).toBeUndefined()
    expect(committedMigrationProven({ ...source, projections: [] }, view)).toBe(false)
  })
})
