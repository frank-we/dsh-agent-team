/**
 * The route migration proof module on its own terms: its three exported
 * functions are called with plain readonly facts — a stored read and an attempt
 * view — never through a gate, a ledger, a Host, or a Context. The caller,
 * attribution and ledger specs stay the real-medium oracle for the same rules;
 * this one pins the module's own contract: which complete transaction a source
 * proves, and which source proves nothing.
 *
 * The source here is built from a public append-built Session, so the facts are
 * the predicate layer's own shapes rather than a hand-written raw log. It does
 * not stand in for the medium: a real SQLite read and a cold rebuild stay in the
 * existing specs.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionSeq } from '@deepseek-ai/dsh-session'
import { CompactionId } from '@deepseek-ai/dsh-compaction'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { bootMemberHarness, ScriptedAdapter } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { committedMigrationProven, migrationTransactionOf, transactionSourceOf } from '../src/route-migration-proof.ts'
import type { RouteTransactionSource } from '../src/route-migration-proof.ts'
import type { MemberRouteAttemptView } from '../src/member-route-admission.ts'

const harnesses: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of harnesses.splice(0).reverse()) {
    await harness.ctx.fiber.dispose().catch(() => {})
    await harness.dispose()
  }
})

interface ProofFixture {
  readonly source: RouteTransactionSource
  readonly view: MemberRouteAttemptView
  readonly projections: MemberBootResult['ctx']['sessions']['messageProjections']
}

/**
 * One committed migration transaction on a public append-built Session: two
 * messages compacted into a checkpoint, opened and closed inside one numbered
 * owner turn, exactly as the engine writes one.
 */
async function proofFixture(compactionId = CompactionId('proof-direct-transaction')): Promise<ProofFixture> {
  const harness = await bootMemberHarness(new ScriptedAdapter(), 'jsonl', undefined, false, 'sqlite')
  harnesses.push(harness)
  const projections = harness.ctx.sessions.messageProjections
  const session = Session.create(SessionId('session:proof-direct'), undefined, undefined, undefined, projections)
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  const first = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  const last = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'last' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  const span = [...session.surface.nodes]
  const cutoff = session.seq
  const opening = session.append('compaction/start', { compactionId, turn: 1 })
  const summary = session.append('compaction/summary', {
    compactionId,
    summary: [{ type: 'text', text: 'checkpoint' }],
    shadowedRange: { start: first.seq, end: last.seq },
    shadowedSeqs: span,
    shadowedTokenCount: 1,
    provider: 'mock',
    model: 'pinned',
  })
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'checkpoint' }], source: { kind: 'user' } }), {
    surfaceOp: { op: 'replace', startSeq: first.seq, endSeq: last.seq },
    sourceEventSeqs: [opening.seq, summary.seq, ...span],
  })
  const closing = session.append('compaction/end', { compactionId, turn: 1 })
  const view: MemberRouteAttemptView = {
    attempt: {
      attemptId: 'proof-direct',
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
    range: { startSeq: Number(first.seq), endSeq: Number(last.seq) },
    migration: { compactionId, startSeq: Number(opening.seq), endSeq: Number(closing.seq) },
  }
  const source = {
    sessionId: session.id,
    header: session.header,
    inheritedEventCount: session.inheritedEventCount,
    events: session.snapshotEvents(),
    projections,
  }
  return { source, view, projections }
}

describe('the route migration proof module', () => {
  it('proves the one complete transaction the attempt names, at the offsets and id it records', async () => {
    const { source, view } = await proofFixture()
    expect(migrationTransactionOf(source, view)).toEqual(view.migration)
    expect(committedMigrationProven(source, view)).toBe(true)
  })

  it('turns a successful stored read into the proof source field for field, keeping the projections by reference', async () => {
    const { source, view } = await proofFixture()
    const read = {
      ok: true as const,
      inspection: {
        header: source.header,
        inheritedEventCount: source.inheritedEventCount,
        events: source.events,
        persistedOn: undefined,
      },
    }
    const converted = transactionSourceOf(source.sessionId, read as never, source.projections)
    expect(converted).toEqual(source)
    expect(converted?.projections).toBe(source.projections)
    expect(converted?.events).toBe(source.events)
    expect(committedMigrationProven(converted!, view)).toBe(true)
  })

  it('proves nothing from a refused read, and names no source', async () => {
    const { source } = await proofFixture()
    const refused = {
      ok: false as const,
      persistedOn: undefined,
      failure: { kind: 'missing', sessionId: source.sessionId, detail: 'test missing read' },
    }
    expect(transactionSourceOf(source.sessionId, refused as never, source.projections)).toBeUndefined()
  })

  it('proves a label only when it matches the transaction the medium holds', async () => {
    const { source, view } = await proofFixture()
    const moved = { ...view, migration: { ...view.migration!, endSeq: view.migration!.endSeq - 1 } }
    // The transaction read never consults the label: it answers from the medium.
    expect(migrationTransactionOf(source, moved)).toEqual(view.migration)
    // The label is what the committed verdict compares, so a moved one proves nothing.
    expect(committedMigrationProven(source, moved)).toBe(false)
    expect(committedMigrationProven(source, { ...view, migration: { ...view.migration!, startSeq: view.migration!.startSeq + 1 } })).toBe(false)
    expect(committedMigrationProven(source, { ...view, migration: { ...view.migration!, startSeq: view.migration!.startSeq - 1 } })).toBe(false)
    expect(committedMigrationProven(source, { ...view, migration: { ...view.migration!, compactionId: 'another-transaction' } })).toBe(false)
    expect(committedMigrationProven(source, { ...view, status: 'prepared' })).toBe(false)
    expect(committedMigrationProven(source, { ...view, migration: undefined })).toBe(false)
  })

  it('proves nothing for an attempt that names no range, whatever the medium holds', async () => {
    const { source, view } = await proofFixture()
    expect(migrationTransactionOf(source, { ...view, range: undefined })).toBeUndefined()
    expect(committedMigrationProven(source, { ...view, range: undefined })).toBe(false)
  })

  it('proves nothing when the cut cannot be rebuilt from the read', async () => {
    const { source, view } = await proofFixture()
    expect(migrationTransactionOf(source, { ...view, sessionCutoffSeq: -1 })).toBeUndefined()
    expect(committedMigrationProven(source, { ...view, sessionCutoffSeq: source.inheritedEventCount + source.events.length + 1 })).toBe(false)
  })

  it('proves nothing from a read that stops short of the cut, whatever it does hold', async () => {
    const { source, view } = await proofFixture()
    const short = { ...source, events: source.events.slice(0, 2) }
    expect(migrationTransactionOf(short, view)).toBeUndefined()
    expect(committedMigrationProven(short, view)).toBe(false)
  })

  it('refuses a read whose inherited prefix overruns the cut: the rebuild would start inside the fork', async () => {
    const { source, view } = await proofFixture()
    const overrun = { ...source, inheritedEventCount: (view.sessionCutoffSeq + 1) as never }
    expect(migrationTransactionOf(overrun, view)).toBeUndefined()
    expect(committedMigrationProven(overrun, view)).toBe(false)
  })

  it('refuses a replacement whose sources are not the opening, the summary and exactly that span, in order', async () => {
    const { source, view } = await proofFixture()
    const missing = withReplacement(source, sources => sources.slice(1))
    expect(migrationTransactionOf(missing, view)).toBeUndefined()
    // Only the leading two sources swapped: the length and the span after them still
    // hold, so the order rule alone refuses this one.
    const swapped = withReplacement(source, sources => [sources[1]!, sources[0]!, ...sources.slice(2)])
    expect(migrationTransactionOf(swapped, view)).toBeUndefined()
    const reordered = withReplacement(source, sources => [...sources].reverse())
    expect(migrationTransactionOf(reordered, view)).toBeUndefined()
  })

  it('refuses a summary whose own list is not the span the complete cutoff surface held', async () => {
    const { source, view } = await proofFixture()
    const swapped = withSummary(source, list => [...list].reverse())
    expect(migrationTransactionOf(swapped, view)).toBeUndefined()
    const short = withSummary(source, list => list.slice(0, 1))
    expect(migrationTransactionOf(short, view)).toBeUndefined()
  })

  it('proves only a migration-phase attempt: no other phase names a transaction at all', async () => {
    const { source, view } = await proofFixture()
    for (const phase of ['first', 'same', 'effort-only'] as const) {
      expect(migrationTransactionOf(source, { ...view, phase }), `phase ${phase} names no transaction`).toBeUndefined()
      expect(committedMigrationProven(source, { ...view, phase })).toBe(false)
    }
  })

  it('answers only from the facts it is handed: the input it reads is not written', async () => {
    const { source, view } = await proofFixture()
    const before = structuredClone({ header: source.header, events: source.events, view })
    const seqBefore = source.events.length
    expect(committedMigrationProven(source, view)).toBe(true)
    expect({ header: source.header, events: source.events, view }).toEqual(before)
    expect(source.events.length).toBe(seqBefore)
  })
})


/** The proof source with the checkpoint replacement's own event sources rewritten. */
function withReplacement(source: RouteTransactionSource, edit: (sources: readonly SessionSeq[]) => readonly SessionSeq[]): RouteTransactionSource {
  return {
    ...source,
    events: source.events.map(event => event.type === 'user/message' && event.sourceEventSeqs !== undefined
      ? { ...event, sourceEventSeqs: [...edit(event.sourceEventSeqs)] }
      : event),
  }
}

/** The proof source with the one summary's own shadowed list rewritten. */
function withSummary(source: RouteTransactionSource, edit: (list: readonly SessionSeq[]) => readonly SessionSeq[]): RouteTransactionSource {
  return {
    ...source,
    events: source.events.map(event => event.type === 'compaction/summary'
      ? { ...event, data: { ...event.data, shadowedSeqs: [...edit((event.data as { readonly shadowedSeqs: readonly SessionSeq[] }).shadowedSeqs)] } }
      : event),
  }
}
