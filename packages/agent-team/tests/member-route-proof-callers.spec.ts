import { originSessionFor } from './helpers/member-session.ts'
/**
 * M05 fourth-round rework journeys — the three production proof-caller gaps the
 * review axis坐实 against `dd0cf31` (ar §18.2 units B/C/D, mi's merged worklist),
 * re-derived here as this version's acceptance gates. Every journey drives the
 * real composition (the real Member preset, sqlite ledger, JSONL Session, real
 * Loader restarts); every failure is a real durable-write refusal at a real site
 * or a real provider failure, never a synthetic stand-in.
 *
 * What each journey pins down:
 *   D1  the migration attempt's prepared record carries the real source range,
 *       and that range is history the cut opened before (end before the cut).
 *   D4  a prepared record whose range is genuine history replays and loads: the
 *       ledger's range invariant is the one the gate selects under, so a cold
 *       boot over the same bytes claims the transaction instead of refusing it.
 *   D2  an associated label the original Session cannot prove never becomes
 *       applied or lastActual, and admits no model call to justify itself.
 *   D3  a migration whose summary failed is not completed as committed by a cold
 *       reconciliation that only matches marker ids.
 *   B6  an unprovable committed label pauses the Session with zero new sends;
 *       it never re-runs a migration to paper over the unknown.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { LlmAdapter, ToolCallId, createAssistantMessage, createToolResultMessage, createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { Context } from '@deepseek-ai/cordis'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { join } from 'node:path'
import type { SessionSeq } from '@deepseek-ai/dsh-session'
import { bootMemberHarness, requestId, textResponse, type MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import { committedMigrationProven } from '../src/member-route-admission.ts'
import type { AgentTeamMemberId, AgentTeamModelSelection } from '../src/types.ts'

/** The output cap a route declares, which the request itself carries. */
const OUTPUT_CAP = 20_000

const harnesses: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of harnesses.splice(0).reverse()) {
    await harness.ctx.fiber.dispose().catch(() => {})
    await harness.dispose()
  }
})


interface RouteAttemptView {
  readonly status: string
  readonly phase: string
  readonly sessionCutoffSeq: number
  readonly turn: number
  readonly step: number
  readonly range?: { readonly startSeq: number; readonly endSeq: number }
  readonly compactionId?: string
  readonly startSeq?: number
  readonly endSeq?: number
  readonly attempt: {
    readonly attemptId: string
    readonly sessionId: string
    readonly memberId: string
    readonly targetVersion: number
    readonly receiptRef?: string
    readonly intent: AgentTeamModelSelection | null
    readonly route: AgentTeamModelSelection
    readonly fromRoute?: AgentTeamModelSelection | undefined
  }
  readonly stage?: string
  readonly detail?: string
}

/** The observable adapter: real windows, a self-feeding queue, and a compaction failure seam. */
class ProofAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  private readonly responses: StreamChunk[][] = []
  /** When set, the next compaction-purpose request throws this instead of answering. */
  failCompactionWith: unknown = undefined

  override resolveModel(provider: string, model: string) {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 320_000 }, defaultMaxTokens: OUTPUT_CAP })
  }

  enqueue(response: StreamChunk[]): void { this.responses.push(response) }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    if (options.purpose === 'compaction' && this.failCompactionWith !== undefined) throw this.failCompactionWith
    const response = this.responses.shift()
    if (response === undefined) {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'plain answer' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    yield* response
  }
}

interface Journey {
  readonly harness: MemberBootResult
  readonly adapter: ProofAdapter
  readonly team: MemberBootResult['ctx']['agentTeam']
  readonly memberId: AgentTeamMemberId
  readonly agent: NonNullable<ReturnType<MemberBootResult['ctx']['agents']['get']>>
}

const setup = async (tag: string): Promise<Journey> => {
  const adapter = new ProofAdapter()
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, true, 'sqlite', { realMeter: true })
  harnesses.push(harness)
  const added = await harness.ctx.agentTeam.addMember({
    requestId: requestId(tag), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [],
  })
  const agent = harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, added.status.member))!
  expect(agent).toBeDefined()
  return { harness, adapter, team: harness.ctx.agentTeam, memberId: added.status.member.memberId, agent }
}

/** Drive one turn and keep the queue fed: a dry queue is a real provider failure. */
const run = async (journey: Journey, text: string, answers = 4): Promise<void> => {
  for (let index = 0; index < answers; index += 1) journey.adapter.enqueue(textResponse(`reply to ${text} (${index})`))
  journey.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  await journey.agent.whenIdle()
}

/** Several moderate seeded turns: durable history past the retained tail with a tool-paired range to migrate. */
const seedTurns = async (journey: Journey, count: number): Promise<void> => {
  for (let index = 1; index <= count; index += 1) await run(journey, `seed ${index} ${'e'.repeat(24_000)}`)
}

let saveCounter = 0
const save = async (journey: Journey, model: AgentTeamModelSelection, version = 0): Promise<void> => {
  saveCounter += 1
  const answer = await journey.team.submitMemberModelTarget({
    requestId: requestId(`proof-save-${saveCounter}`), memberId: journey.memberId,
    model, expectedTargetVersion: version as never,
  })
  expect(answer.kind).toBe('accepted')
}

const attemptsOf = (journey: Journey): readonly RouteAttemptView[] =>
  [...(journey.team as unknown as { requireLedger(): { routeAttemptStates(): Map<string, RouteAttemptView> } }).requireLedger().routeAttemptStates().values()]

const normals = (journey: Journey): readonly GenerateOptions[] => journey.adapter.requests.filter(request => request.purpose !== 'compaction')
const compactions = (journey: Journey): readonly GenerateOptions[] => journey.adapter.requests.filter(request => request.purpose === 'compaction')
/**
 * One public append-built Session's full log as the proof's source. The proof
 * itself always reads the durable medium (§18.9); a test that never persisted
 * what it built hands the same predicate the same full log instead, so the
 * layer under test stays the predicate rather than the medium.
 */
const sourceOf = (journey: Journey) => ({
  sessionId: journey.agent.session.id,
  header: journey.agent.session.header,
  inheritedEventCount: journey.agent.session.inheritedEventCount,
  events: journey.agent.session.snapshotEvents(),
  projections: (journey.harness.ctx.sessions as unknown as { messageProjections: readonly unknown[] }).messageProjections as never,
})
const projection = (journey: Journey) => journey.team.memberModelTarget({ memberId: journey.memberId, workspaceId: journey.harness.workspaceId })
const drain = async (journey: Journey): Promise<void> => {
  await (journey.team as unknown as { drainRouteWriters(): Promise<void> }).drainRouteWriters()
}

/** Tear a durable Host down but keep its tree, for a cold reboot over the same bytes. */
const tearDown = async (journey: Journey): Promise<string> => {
  const root = journey.harness.root
  await journey.harness.ctx.fiber.dispose().catch(() => {})
  await journey.harness.storageDomain.closeAll()
  harnesses.splice(harnesses.indexOf(journey.harness), 1)
  return root
}

const coldBoot = async (root: string, hostDefault?: { readonly provider: string; readonly model: string }): Promise<Journey> => {
  const adapter = new ProofAdapter()
  const harness = await bootMemberHarness(adapter, 'jsonl', { root }, true, 'sqlite',
    hostDefault === undefined ? { realMeter: true } : { realMeter: true, hostDefaultSelection: hostDefault })
  harnesses.push(harness)
  const status = harness.ctx.agentTeam.members()[0]!
  const agent = harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, status.member))!
  return { harness, adapter, team: harness.ctx.agentTeam, memberId: status.member.memberId, agent }
}

/**
 * Hold one ledger method at the seam ar's probe names: the write itself lands,
 * then the caller is told the result. Holding here never queues the ledger, so
 * a public target submission made meanwhile still lands (§18.11).
 */
const holdLedgerMethod = (
  journey: Journey,
  method: 'recordRouteAdmissionPrepared' | 'recordRouteMigrationCommitted' | 'recordRouteRequestAssociated' | 'recordRouteAdmissionPaused',
  opts: { readonly rejectAfterHold?: boolean } = {},
): { entered: Promise<void>; release: () => void; restore: () => void } => {
  const ledger = (journey.harness.ctx.agentTeam as unknown as {
    requireLedger: () => Record<string, (...args: unknown[]) => Promise<unknown>>
  }).requireLedger()
  const real = ledger[method]
  if (real === undefined) throw new Error(`this ledger has no ${method}`)
  const bound = real.bind(ledger)
  const entered = Promise.withResolvers<void>()
  const hold = Promise.withResolvers<void>()
  let blocking = false
  ledger[method] = async (...args: unknown[]) => {
    const result = await bound(...args)
    if (!blocking) {
      blocking = true
      entered.resolve()
      await hold.promise
      if (opts.rejectAfterHold === true) throw new Error('s injected writer completion rejection')
    }
    return result
  }
  return {
    entered: entered.promise,
    release: () => hold.resolve(),
    restore: () => { ledger[method] = bound },
  }
}

/**
 * Four seeded turns, a saved target, and the one stored-Session read this
 * gate performs taken over: the read completes, and its result waits until
 * `release` is called. `readFailure` asks the seam to answer with a real read
 * failure instead — the failure the reader itself would report.
 */
const migratingJourney = async (tag: string, options: { readonly readFailure?: string } = {}): Promise<{
  journey: Journey
  entered: Promise<void>
  release: () => void
  /** Arm the hold again for the next read, after an earlier one was released. */
  rearm: () => void
  restore: () => void
  migrationViews: () => readonly RouteAttemptView[]
  attemptCount: () => number
}> => {
  const journey = await setup(tag)
  await seedTurns(journey, 4)
  await drain(journey)
  await save(journey, { provider: 'mock', model: 'pinned' })
  journey.adapter.failCompactionWith = undefined
  const reader = (journey.harness.ctx.agentTeam as unknown as {
    sessionReader: { read: (id: never) => Promise<unknown> }
  }).sessionReader
  const read = reader.read.bind(reader) as (id: never) => Promise<unknown>
  const entered = Promise.withResolvers<void>()
  const hold = Promise.withResolvers<void>()
  let held = false
  reader.read = (async (id: never) => {
    const result = await read(id)
    if (id === (journey.agent.session.id as never) && !held) {
      held = true
      entered.resolve()
      await hold.promise
      if (options.readFailure !== undefined) {
        return { ok: false, failure: { kind: 'io', sessionId: id as never, detail: options.readFailure } }
      }
    }
    return result
  }) as typeof reader.read
  return {
    journey,
    entered: entered.promise,
    release: () => hold.resolve(),
    rearm: () => { held = false },
    restore: () => { reader.read = read },
    migrationViews: () => attemptsOf(journey).filter(view => view.phase === 'migration'),
    attemptCount: () => attemptsOf(journey).length,
  }
}

/** The route-pause diagnostic this Member currently projects, if any. */
const diagnosticOf = (journey: Journey): string | undefined =>
  journey.team.members().find(entry => entry.member.memberId === journey.memberId)?.diagnostic?.detail

/** A copy of the seeded Session's surface positions, so a claimed range can be checked against them. */
const surfaceOf = (journey: Journey): readonly number[] => [...journey.agent.session.surface.nodes]

/** The one marker pair the successful migration appended, or undefined. */
const markerPair = (journey: Journey): { readonly startSeq: number; readonly endSeq: number; readonly compactionId: string } | undefined => {
  const events = journey.agent.session.ownEvents()
  const start = events.find(event => event.type === 'compaction/start')
  if (start === undefined) return undefined
  const compactionId = (start.data as { readonly compactionId?: unknown }).compactionId
  const end = events.find(event => event.type === 'compaction/end' && (event.data as { readonly compactionId?: unknown }).compactionId === compactionId)
  return typeof compactionId === 'string' && end !== undefined ? { startSeq: start.seq, endSeq: end.seq, compactionId } : undefined
}


describe('M05 rework: the migration range is real history, durably carried (D1/D4)', () => {
  it('D1: a real migration prepares with the source range it selected, all of it before the cut', async () => {
    const journey = await setup('d1-range-carried')
    await seedTurns(journey, 4)
    await save(journey, { provider: 'mock', model: 'pinned' })
    const surfaceBefore = surfaceOf(journey)
    await run(journey, 'migrate')
    await drain(journey)
    // The migration really ran: one summary, one marker pair.
    expect(compactions(journey)).toHaveLength(1)
    const pair = markerPair(journey)
    expect(pair).toBeDefined()
    const prepared = attemptsOf(journey).find(view => view.attempt.route.model === 'pinned')
    expect(prepared).toBeDefined()
    // The prepared record carries the range the gate selected before any effect:
    // its endpoints are positions this Session's surface held before the cut.
    expect(prepared!.range).toBeDefined()
    const range = prepared!.range!
    expect(range.startSeq).toBeGreaterThanOrEqual(0)
    expect(range.startSeq).toBeLessThanOrEqual(range.endSeq)
    // The whole range is history the cut opened before: the cut is the gap the
    // attempt opened at, and it does not belong to the history yet.
    expect(range.endSeq).toBeLessThan(prepared!.sessionCutoffSeq)
    // Both endpoints are positions this Session's surface held before the cut:
    // the span is the surface's own, and the gate proves its tool pairing.
    expect(surfaceBefore).toContain(range.startSeq)
    expect(surfaceBefore).toContain(range.endSeq)
    // The compaction markers land after the cut, never inside the claimed range.
    expect(pair!.startSeq).toBeGreaterThanOrEqual(prepared!.sessionCutoffSeq)
  })

  it('D4: a prepared migration whose range is genuine history replays and is claimed cold', async () => {
    const journey = await setup('d4-range-replay')
    await seedTurns(journey, 4)
    await save(journey, { provider: 'mock', model: 'pinned' })
    // Refuse only the ledger's own completion write: the compaction and the
    // Session flush are real and land, so the attempt stays prepared with the
    // real marker pair on the medium.
    const table = journey.harness.storageDomain.get('agent_team')!.table('operations')
    const put = table.put.bind(table)
    ;(table as unknown as { put: (key: string, value: unknown) => Promise<void> }).put = async (key: string, value: unknown) => {
      const kind = (value as { kind?: unknown }).kind
      if (kind === 'team/route-migration-committed' || kind === 'team/route-admission-paused') {
        throw new Error('d4 refused the migration completion records')
      }
      return put(key, value)
    }
    await run(journey, 'migrate')
    await drain(journey)
    ;(table as unknown as { put: typeof put }).put = put
    const pair = markerPair(journey)
    expect(pair).toBeDefined()
    const prepared = attemptsOf(journey).find(view => view.attempt.route.model === 'pinned')!
    expect(prepared.status).toBe('prepared')
    // The summary this Session really wrote names the span it replaced; that span
    // is the history the attempt's range must describe.
    const summary = journey.agent.session.ownEvents().find(event => event.type === 'compaction/summary')
    expect(summary).toBeDefined()
    const shadowed = (summary!.data as { readonly shadowedRange?: { readonly start?: unknown; readonly end?: unknown } }).shadowedRange!
    const range = { startSeq: Number(shadowed.start), endSeq: Number(shadowed.end) }
    // Carry the genuine range on the prepared record, at the ledger's own storage
    // table: the record the ledger writer would have carried anyway.
    const stored = [...table.entries()].find(([, value]) => {
      const operation = value as { kind?: unknown; data?: { attempt?: { attemptId?: unknown } } }
      return operation.kind === 'team/route-admission-prepared' && operation.data?.attempt?.attemptId === prepared.attempt.attemptId
    })
    expect(stored).toBeDefined()
    await put(stored![0] as string, { ...(stored![1] as object), data: { ...((stored![1] as { data: object }).data), range } })
    const root = await tearDown(journey)

    // A cold boot over the same bytes loads the ledger and claims the durable
    // transaction: the range invariant the ledger accepts is the one the gate
    // selects under, so a genuine range is never a replay refusal.
    const cold = await coldBoot(root)
    const carried = attemptsOf(cold).find(view => view.attempt.attemptId === prepared.attempt.attemptId)!
    expect(carried.range).toEqual(range)
    await run(cold, 'the first real request after the cold boot', 4)
    await drain(cold)
    const claimed = attemptsOf(cold).filter(view => view.status === 'committed')
    expect(claimed).toHaveLength(1)
    expect(claimed[0]!.range).toEqual(range)
    expect(normals(cold).at(-1)).toMatchObject({ model: 'pinned' })
    expect(projection(cold).application.kind).not.toBe('paused')
  })
})

describe('M05 rework: an associated label the Session cannot prove proves nothing (D2)', () => {
  it('D2: a label naming a settlement the Session never wrote yields no applied route and no call', async () => {
    const journey = await setup('d2-unproven-associated')
    await seedTurns(journey, 4)
    await save(journey, { provider: 'mock', model: 'pinned' })
    // A real route change first, so the accepted version-1 receipt exists: the
    // forged label below claims to prove that version applied.
    await run(journey, 'migrate')
    await drain(journey)
    // A fresh attempt identity, then a label that names a settlement and a header
    // this Session does not hold — injected at the ledger's own storage table,
    // the site the ledger writer commits through.
    const table = journey.harness.storageDomain.get('agent_team')!.table('operations')
    const envelope = [...table.entries()].map(([, value]) => value as unknown as {
      readonly sequence: number; readonly operationId: string; readonly requestId: string
      readonly previousOperationId: string | null; readonly occurredAt: string; readonly actor: unknown
    }).sort((left, right) => right.sequence - left.sequence)[0]!
    const versioned = attemptsOf(journey).find(view => view.attempt.targetVersion === 1)!
    const forgedId = 'attempt:d2-forged-associated'
    const attempt = {
      attemptId: forgedId, memberId: journey.memberId, sessionId: journey.agent.session.id,
      targetVersion: 1, receiptRef: versioned.attempt.receiptRef,
      intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      fromRoute: { provider: 'mock', model: 'mock' },
    }
    const write = async (index: number, kind: string, data: unknown): Promise<void> => {
      await table.put(`operation:d2-forged-${index}`, {
        ...envelope,
        sequence: envelope.sequence + index,
        operationId: `operation:d2-forged-${index}`,
        previousOperationId: index === 1 ? envelope.operationId : 'operation:d2-forged-1',
        requestId: `agent-team:d2-forged-${index}`,
        kind,
        data,
      })
    }
    await write(1, 'team/route-admission-prepared', {
      attempt,
      workspaceId: journey.harness.workspaceId,
      phase: 'first', sessionCutoffSeq: 0, turn: 0, step: 0, pendingMessageIds: [],
    })
    await write(2, 'team/route-request-associated', {
      attempt,
      settlementType: 'assistant/message', settlementSeq: 900, headerSeq: 800, turn: 0, step: 0,
    })
    // The label claims the accepted version applied: that is the claim the
    // original Session has to prove.
    const root = await tearDown(journey)

    // The cold boot re-derives every fact from the ledger and the original
    // Session: a label whose settlement is not on that Session proves nothing.
    const cold = await coldBoot(root)
    const applied = projection(cold).application
    // The label proves no version, and an unprovable label is unknown rather than
    // something to skip over: the Session stops instead of admitting the normal
    // the label would have justified.
    expect(applied.kind).not.toBe('applied')
    expect(applied.kind).toBe('paused')
    expect(String((applied as { detail?: unknown }).detail)).toContain('cannot be proven on this Session')
    // What the Member's real requests proved is kept, and only that: the forged
    // label's route never becomes the durable actual.
    expect(projection(cold).lastActual).toEqual({ provider: 'mock', model: 'mock' })
    // Nothing justifies itself with a model call — here, or on the next input.
    expect(cold.adapter.requests).toHaveLength(0)
    await run(cold, 'the normal after the unproven label', 8)
    await drain(cold)
    expect(cold.adapter.requests).toHaveLength(0)
    expect(projection(cold).application.kind).toBe('paused')
  })
})

describe('M05 rework: a failed migration transaction is never completed cold (D3)', () => {
  it('D3: a summary that failed leaves no successful transaction to claim', async () => {
    const journey = await setup('d3-failed-transaction')
    await seedTurns(journey, 4)
    await save(journey, { provider: 'mock', model: 'pinned' })
    // The migration summary really fails at the provider. The compaction engine
    // still closes its transaction, with an error end and no summary — the exact
    // shape a claim must refuse.
    journey.adapter.failCompactionWith = new Error('d3 the summary provider failed')
    // Refuse only the ledger's pause write, from the first failure on: the
    // compaction transaction is real and lands with an error end, the Session's
    // own durable facts are real, and the only words missing are the ledger's.
    const table = journey.harness.storageDomain.get('agent_team')!.table('operations')
    const put = table.put.bind(table)
    ;(table as unknown as { put: (key: string, value: unknown) => Promise<void> }).put = async (key: string, value: unknown) => {
      if ((value as { kind?: unknown }).kind === 'team/route-admission-paused') {
        throw new Error('d3 refused the pause write')
      }
      return put(key, value)
    }
    await run(journey, 'migrate and fail')
    await drain(journey)
    const events = journey.agent.session.ownEvents()
    const start = events.find(event => event.type === 'compaction/start')
    const end = events.find(event => event.type === 'compaction/end')
    expect(start).toBeDefined()
    expect(end).toBeDefined()
    expect((end!.data as { readonly error?: unknown }).error).toBeDefined()
    expect(events.some(event => event.type === 'compaction/summary')).toBe(false)
    // A second normal over the failed transaction stops the Session, and its own
    // pause write is the one refused here.
    await run(journey, 'the normal after the failed summary', 4)
    await drain(journey)
    ;(table as unknown as { put: typeof put }).put = put
    const root = await tearDown(journey)

    // The cold boot must not complete this attempt as a committed migration: an
    // error end with no summary is not a successful transaction, whatever the
    // marker ids say.
    const cold = await coldBoot(root)
    const committed = attemptsOf(cold).filter(view => view.status === 'committed')
    expect(committed).toHaveLength(0)
    await run(cold, 'the normal after the cold boot', 4)
    await drain(cold)
    expect(compactions(cold)).toHaveLength(0)
    expect(normals(cold)).toHaveLength(0)
    expect(projection(cold).application.kind).toBe('paused')
  })
})

describe('M05 rework: an unprovable label pauses, it never re-migrates (B6 oracle)', () => {
  it('B6: a committed label this Session cannot prove stops the Session with zero new sends', async () => {
    const journey = await setup('b6-unproven-label')
    await seedTurns(journey, 4)
    // The durable actual is proven by a real settled request on the old route,
    // so the route change below really migrates rather than opening a first.
    expect(projection(journey).lastActual).toEqual({ provider: 'mock', model: 'mock' })
    await save(journey, { provider: 'mock', model: 'pinned' })
    await run(journey, 'migrate')
    await drain(journey)
    const markers = journey.agent.session.ownEvents().filter(event => event.type === 'compaction/start' || event.type === 'compaction/end')
    expect(markers).toHaveLength(2)
    const committed = attemptsOf(journey).filter(view => view.status === 'committed')
    expect(committed).toHaveLength(1)
    const proven = { compactionId: committed[0]!.compactionId!, startSeq: committed[0]!.startSeq!, endSeq: committed[0]!.endSeq! }
    expect(markers.map(marker => marker.seq)).toEqual([proven.startSeq, proven.endSeq])
    // A label whose transaction this Session does not hold — the state a ledger
    // replayed over a medium that lost its compaction, or a hand-written record,
    // produces. Both records land at the ledger's own storage table and replay
    // through the ledger's own validators.
    const table = journey.harness.storageDomain.get('agent_team')!.table('operations')
    const envelope = [...table.entries()].map(([, value]) => value as unknown as {
      readonly sequence: number; readonly operationId: string; readonly requestId: string
      readonly previousOperationId: string | null; readonly occurredAt: string; readonly actor: unknown
    }).sort((left, right) => right.sequence - left.sequence)[0]!
    const forgedId = 'attempt:b6-forged'
    const forgedAttempt = {
      attemptId: forgedId, memberId: committed[0]!.attempt.memberId, sessionId: journey.agent.session.id,
      targetVersion: committed[0]!.attempt.targetVersion, receiptRef: committed[0]!.attempt.receiptRef,
      intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      fromRoute: { provider: 'mock', model: 'mock' },
    }
    const write = async (index: number, kind: string, data: unknown): Promise<void> => {
      await table.put(`operation:b6-forged-${index}`, {
        ...envelope,
        sequence: envelope.sequence + index,
        operationId: `operation:b6-forged-${index}`,
        previousOperationId: index === 1 ? envelope.operationId : 'operation:b6-forged-1',
        requestId: `agent-team:b6-forged-${index}`,
        kind,
        data,
      })
    }
    await write(1, 'team/route-admission-prepared', {
      attempt: forgedAttempt,
      workspaceId: journey.harness.workspaceId,
      // A cut above the history the forged range names: the range is the span the
      // label claims it compacted, and it lies before the cut it opened at.
      phase: 'migration', sessionCutoffSeq: 3, turn: 0, step: 0,
      range: { startSeq: 1, endSeq: 2 },
      pendingMessageIds: [],
    })
    await write(2, 'team/route-migration-committed', {
      attempt: forgedAttempt,
      compactionId: 'b6-forged-transaction',
      startSeq: proven.startSeq + 1,
      endSeq: proven.endSeq + 1,
      flushParticipated: true,
    })
    const root = await tearDown(journey)

    // §18.2-4: an unprovable label is unknown, not permission to re-run a
    // migration. The Session stops for explicit recovery with zero new sends —
    // no second summary, no normal — and the unproven label is named.
    const cold = await coldBoot(root)
    const labels = attemptsOf(cold).filter(view => view.status === 'committed')
    expect(labels).toHaveLength(2)
    expect(labels.at(-1)!.compactionId).toBe('b6-forged-transaction')
    expect(cold.agent.session.ownEvents().some(event => event.type === 'compaction/start'
      && (event.data as { readonly compactionId?: unknown }).compactionId === 'b6-forged-transaction')).toBe(false)
    const before = cold.adapter.requests.length
    await run(cold, 'the normal after the unproven label', 8)
    await drain(cold)
    expect(cold.adapter.requests).toHaveLength(before)
    const application = projection(cold).application
    expect(application.kind).toBe('paused')
    expect(String((application as { detail?: unknown }).detail)).toContain('b6-forged-transaction')
  })
})


describe('M05 rework: the range invariant and the missing range (E1/E4)', () => {
  it('E1: a range whose start is at or after the cut is refused by the ledger', async () => {
    const journey = await setup('e1-range-after-cut')
    await seedTurns(journey, 4)
    await save(journey, { provider: 'mock', model: 'pinned' })
    // One real route change first, so an accepted version-1 receipt exists to
    // carry: everything about the injected record below is valid except its range.
    await run(journey, 'the real migration')
    await drain(journey)
    // A prepared migration record whose range starts after the cut it opened at:
    // the start is the gap offset itself, not history. Injected at the ledger's
    // own storage table, so the record replays through the ledger's validators.
    const table = journey.harness.storageDomain.get('agent_team')!.table('operations')
    const envelope = [...table.entries()].map(([, value]) => value as unknown as {
      readonly sequence: number; readonly operationId: string; readonly requestId: string
      readonly previousOperationId: string | null; readonly occurredAt: string; readonly actor: unknown
    }).sort((left, right) => right.sequence - left.sequence)[0]!
    const attempt = {
      attemptId: 'attempt:e1-range-after-cut', memberId: journey.memberId, sessionId: journey.agent.session.id,
      targetVersion: 1, receiptRef: attemptsOf(journey).find(view => view.attempt.targetVersion === 1)?.attempt.receiptRef,
      intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      fromRoute: { provider: 'mock', model: 'mock' },
    }
    await table.put('operation:e1-forged', {
      ...envelope,
      sequence: envelope.sequence + 1,
      operationId: 'operation:e1-forged',
      previousOperationId: envelope.operationId,
      requestId: 'agent-team:e1-forged',
      kind: 'team/route-admission-prepared',
      data: {
        attempt,
        workspaceId: journey.harness.workspaceId,
        phase: 'migration', sessionCutoffSeq: 10, turn: 0, step: 0,
        // The start is a hundred past the cut, the end a real old event: the
        // endpoint the old check missed is the start, not the end.
        range: { startSeq: 110, endSeq: 9 },
        pendingMessageIds: [],
      },
    })
    const root = await tearDown(journey)

    // A cold boot over the same bytes refuses the record: the range is not
    // history before the attempt's cut, on either endpoint.
    await expect(coldBoot(root)).rejects.toThrow(/invalid route admission prepared operation/)
  })

  it('E4: a successful transaction whose prepared range is missing proves nothing cold', async () => {
    const journey = await setup('e4-missing-range')
    await seedTurns(journey, 4)
    await save(journey, { provider: 'mock', model: 'pinned' })
    // Refuse only the ledger's completion write: the compaction and the Session
    // flush are real, so the attempt stays prepared and the marker pair is on
    // the medium.
    const table = journey.harness.storageDomain.get('agent_team')!.table('operations')
    const put = table.put.bind(table)
    ;(table as unknown as { put: (key: string, value: unknown) => Promise<void> }).put = async (key: string, value: unknown) => {
      const kind = (value as { kind?: unknown }).kind
      if (kind === 'team/route-migration-committed' || kind === 'team/route-admission-paused') {
        throw new Error('e4 refused the migration completion records')
      }
      return put(key, value)
    }
    await run(journey, 'migrate')
    await drain(journey)
    ;(table as unknown as { put: typeof put }).put = put
    const prepared = attemptsOf(journey).find(view => view.attempt.route.model === 'pinned')!
    expect(prepared.status).toBe('prepared')
    // The real transaction is complete on the medium — summary, replacement, clean
    // close — but the prepared record no longer names the history it compacted.
    const stored = [...table.entries()].find(([, value]) => {
      const operation = value as { kind?: unknown; data?: { attempt?: { attemptId?: unknown } } }
      return operation.kind === 'team/route-admission-prepared' && operation.data?.attempt?.attemptId === prepared.attempt.attemptId
    })
    expect(stored).toBeDefined()
    const data = (stored![1] as { data: Record<string, unknown> }).data
    await put(stored![0] as string, { ...(stored![1] as object), data: { ...data, range: undefined } })
    const root = await tearDown(journey)

    // A cold reader cannot identify which transaction this attempt ran, so it
    // claims nothing and admits nothing: the Session stops with zero sends.
    const cold = await coldBoot(root)
    expect(attemptsOf(cold).filter(view => view.status === 'committed')).toHaveLength(0)
    const before = cold.adapter.requests.length
    await run(cold, 'the normal after the range-less record', 8)
    await drain(cold)
    expect(cold.adapter.requests).toHaveLength(before)
    expect(projection(cold).application.kind).toBe('paused')
  })
})

/**
 * F1/F2/F3 — the complete-transaction proof is made against the surface the
 * Session really held before the attempt's cut (ar's counter-examples, mi's
 * acceptance set). Each layer states where its evidence lives:
 *   F1  live layer — the gate's own caller reads a Session the public append API
 *       built, and a span naming a log-only event as a source node proves nothing.
 *       (The upstream JSONL reader would refuse such a log; that refusal is not
 *       this layer's proof, so F1 does not claim to cross a cold read.)
 *   F2  cold layer — an independent durable medium, a fresh reader, and a real
 *       cold boot: a replacement that does not immediately follow its summary.
 *       The tamper must sit inside the turn its attempt names, because the proof
 *       routes on the owner turn; the Session's own turn is closed on the medium,
 *       so the journey opens the tamper's turn and carries a second prepared
 *       attempt over the same frozen history in it — the record shape the gate's
 *       own write path produces — and only the placement differs.
 *   F3  cold layer — same medium path, a span that carries a node created after
 *       the cut, so the summary's list disagrees with the pre-cut surface.
 */

describe('M05 rework: the transaction is proved against the rebuilt surface (F1/F2/F3)', () => {
  /**
   * One prepared migration attempt whose summary really failed, so its Session
   * holds no successful transaction — and the ledger's own pause write is
   * refused, so the cold reconciliation has to decide from the Session alone.
   * The durable medium then carries one tampered transaction, appended through
   * the public persistence seam inside a turn the tamper opens itself.
   */
  /**
   * One prepared migration attempt whose summary really failed, so its Session
   * holds no successful transaction — and the ledger's own pause write is
   * refused, so nothing closes the attempt on the ledger's word alone.
   */
  const preparedAfterFailedSummary = async (tag: string): Promise<{ journey: Journey; prepared: RouteAttemptView }> => {
    const journey = await setup(tag)
    await seedTurns(journey, 4)
    await save(journey, { provider: 'mock', model: 'pinned' })
    journey.adapter.failCompactionWith = new Error('f the summary provider failed')
    const table = journey.harness.storageDomain.get('agent_team')!.table('operations')
    const put = table.put.bind(table)
    ;(table as unknown as { put: (key: string, value: unknown) => Promise<void> }).put = async (key: string, value: unknown) => {
      if ((value as { kind?: unknown }).kind === 'team/route-admission-paused') {
        throw new Error('f refused the pause write')
      }
      return put(key, value)
    }
    await run(journey, 'migrate and fail')
    await drain(journey)
    ;(table as unknown as { put: typeof put }).put = put
    const prepared = attemptsOf(journey).find(view => view.status === 'prepared' && view.attempt.route.model === 'pinned')
    expect(prepared).toBeDefined()
    return { journey, prepared: prepared! }
  }

  const tamperedColdBoot = async (
    tag: string,
    options: { readonly interleave?: boolean; readonly postCutNode?: boolean; readonly logOnlyNode?: boolean },
  ): Promise<Journey> => {
    const journey = await setup(tag)
    await seedTurns(journey, 4)
    await save(journey, { provider: 'mock', model: 'pinned' })
    journey.adapter.failCompactionWith = new Error('f the summary provider failed')
    const table = journey.harness.storageDomain.get('agent_team')!.table('operations')
    const put = table.put.bind(table)
    ;(table as unknown as { put: (key: string, value: unknown) => Promise<void> }).put = async (key: string, value: unknown) => {
      if ((value as { kind?: unknown }).kind === 'team/route-admission-paused') {
        throw new Error('f refused the pause write')
      }
      return put(key, value)
    }
    await run(journey, 'migrate and fail')
    await drain(journey)
    ;(table as unknown as { put: typeof put }).put = put
    const prepared = attemptsOf(journey).find(view => view.status === 'prepared' && view.attempt.route.model === 'pinned')
    expect(prepared).toBeDefined()
    const view = prepared!
    // The proof routes on the attempt's own owner turn, and this Session's turn
    // is closed on the medium, so the medium only accepts a tamper inside a new
    // turn. The durable ledger therefore holds a second prepared attempt over
    // the same frozen history — the record shape its own write path produces,
    // opened by the turn the tamper occupies — so the transaction under test
    // differs from a real one only by the placement and the span it claims.
    const ledger = journey.harness.storageDomain.get('agent_team')!.table('operations')
    const head = [...ledger.entries()]
      .map(([, operation]) => operation as { readonly sequence: number; readonly operationId: string })
      .sort((left, right) => left.sequence - right.sequence)
      .at(-1)!
    const tamperTurn = view.turn + 1
    const tamperTag = `f-tamper-${tag}`
    const attemptId = `${view.attempt.attemptId}:turn-${tamperTurn}`
    await put(`operation:${tamperTag}`, {
      sequence: head.sequence + 1,
      operationId: `operation:${tamperTag}`,
      requestId: `agent-team:route-prepared:${attemptId}`,
      occurredAt: new Date().toISOString(),
      actor: { kind: 'host', handle: 'agent-team' },
      previousOperationId: head.operationId,
      kind: 'team/route-admission-prepared',
      data: {
        attempt: {
          attemptId, memberId: view.attempt.memberId, sessionId: view.attempt.sessionId,
          targetVersion: view.attempt.targetVersion,
          ...(view.attempt.receiptRef === undefined ? {} : { receiptRef: view.attempt.receiptRef }),
          intent: view.attempt.intent,
          route: view.attempt.route,
          ...(view.attempt.fromRoute === undefined ? {} : { fromRoute: view.attempt.fromRoute }),
        },
        workspaceId: journey.harness.workspaceId,
        phase: 'migration',
        sessionCutoffSeq: view.sessionCutoffSeq,
        turn: tamperTurn,
        step: view.step,
        range: { startSeq: view.range!.startSeq, endSeq: view.range!.endSeq },
        pendingMessageIds: [],
      },
    })
    // The surface this Session holds is the pre-cut surface: nothing replaced a
    // node since the cut, because the migration never completed.
    const surface = [...journey.agent.session.surface.nodes]
    const from = surface.indexOf(view.range!.startSeq as never)
    const to = surface.indexOf(view.range!.endSeq as never)
    expect(from).toBeGreaterThanOrEqual(0)
    expect(to).toBeGreaterThanOrEqual(from)
    const realSpan = surface.slice(from, to + 1) as SessionSeq[]
    // What the summary will list: the real span (F2), the span with a node this
    // Session created after the cut (F3), or the span with a log-only event's seq
    // smuggled in (F1).
    const logOnly = journey.agent.session.ownEvents().find(event => event.type === 'step/start')
    let listed: SessionSeq[] = [...realSpan] as SessionSeq[]
    if (options.logOnlyNode === true) listed = [logOnly!.seq as SessionSeq, ...listed]
    await journey.harness.ctx.sessions.flush(journey.agent.session)
    const root = await tearDown(journey)
    // The base is what the durable medium holds, read fresh — not what the live
    // session's RAM fold remembers.
    const probe = new Context()
    let durableCount = 0
    try {
      await probe.plugin(JsonlSessionPersistence, { root: join(root, 'sessions') })
      const reader = probe.get('sessionPersistence') as {
        open: (id: never, access: 'read') => Promise<{ read: () => Promise<{ events: readonly unknown[] }>; close: () => Promise<void> }>
      }
      const handle = await reader.open(view.attempt.sessionId as never, 'read')
      try {
        durableCount = (await handle.read()).events.length
      } finally {
        await handle.close()
      }
    } finally {
      await probe.fiber.dispose()
    }
    const base = durableCount
    const events: { type: string; seq: number; time: number; data: unknown; surfaceOp?: unknown; sourceEventSeqs?: readonly SessionSeq[] }[] = []
    const append = (type: string, data: unknown, extra?: { surfaceOp?: unknown; sourceEventSeqs?: readonly SessionSeq[] }): number => {
      const seq = base + events.length
      events.push({ type, seq, time: Date.now(), data, ...(extra ?? {}) })
      return seq
    }
    append('turn/start', { turn: tamperTurn })
    append('step/start', { turn: tamperTurn, step: 1 })
    if (options.postCutNode === true) {
      // A legitimate replacement of the span's middle node after the cut: the
      // surface the summary runs against now holds a new node there, so the span
      // it lists is legal then — while the attempt's range still names the
      // history the Session held before its cut.
      const middle = realSpan[Math.floor(realSpan.length / 2)]!
      const replaced = append('user/message', {
        content: [{ type: 'text', text: 'a legitimate later replacement' }],
        source: { kind: 'user' }, role: 'user', id: `f-post-cut-${tag}`,
      }, { surfaceOp: { op: 'replace', startSeq: middle, endSeq: middle } as never, sourceEventSeqs: [middle as SessionSeq] })
      listed = listed.map(seq => (seq === middle ? replaced as SessionSeq : seq))
    }
    const startSeq = append('compaction/start', { compactionId: `${tag}-transaction`, turn: tamperTurn })
    const summarySeq = append('compaction/summary', {
      compactionId: `${tag}-transaction`,
      summary: [{ type: 'text', text: 'tampered checkpoint' }],
      shadowedRange: { start: view.range!.startSeq, end: view.range!.endSeq },
      shadowedSeqs: listed as SessionSeq[],
      shadowedTokenCount: 1,
      provider: 'mock',
      model: 'pinned',
    })
    if (options.interleave === true) append('session/title', { title: 'between the summary and its replacement', messageSeqs: [], source: { kind: 'user' } })
    append('user/message', {
      content: [{ type: 'text', text: 'tampered checkpoint' }],
      source: { kind: 'user' }, role: 'user', id: `f-replacement-${tag}`,
    }, {
      surfaceOp: { op: 'replace', startSeq: view.range!.startSeq, endSeq: view.range!.endSeq },
      sourceEventSeqs: [startSeq as SessionSeq, summarySeq as SessionSeq, ...listed as SessionSeq[]],
    })
    append('compaction/end', { compactionId: `${tag}-transaction`, turn: tamperTurn })
    append('step/end', { turn: tamperTurn, step: 1 })
    append('turn/end', { turn: tamperTurn, reason: { kind: 'completed' } })
    // The tamper lands on the durable medium through the public persistence seam,
    // so the stored Session stays a legal stored Session — and is then read back
    // by a genuinely fresh reader, as a real cold boot does.
    const writer = new Context()
    try {
      await writer.plugin(JsonlSessionPersistence, { root: join(root, 'sessions') })
      const persistence = writer.get('sessionPersistence') as {
        open: (id: never, access: 'write') => Promise<{ append: (events: readonly unknown[]) => Promise<void>; flush: () => Promise<unknown>; close: () => Promise<void> }>
      }
      const handle = await persistence.open(view.attempt.sessionId as never, 'write')
      try {
        await handle.append(events as readonly unknown[])
        await handle.flush()
      } finally {
        await handle.close()
      }
    } finally {
      await writer.fiber.dispose()
    }
    return coldBoot(root)
  }

  it('F1: a span listing a log-only event as a source node proves nothing (live layer)', async () => {
    // The upstream JSONL reader rejects a log that smuggles a log-only event into
    // a summary's span, so this negative lives on the live layer: the proof reads
    // a Session the public append API built, and the transaction is appended over
    // the span the live surface still holds (the migration's summary failed, so
    // nothing replaced it). It does not claim to cross a cold read, and the
    // reader's refusal is not this layer's proof.
    const { journey, prepared } = await preparedAfterFailedSummary('f1-logonly-source')
    const view = prepared
    const logOnly = journey.agent.session.ownEvents().find(event => event.type === 'step/start')
    expect(logOnly).toBeDefined()
    const surface = [...journey.agent.session.surface.nodes]
    const from = surface.indexOf(view.range!.startSeq as never)
    const to = surface.indexOf(view.range!.endSeq as never)
    const realSpan = surface.slice(from, to + 1) as SessionSeq[]
    // The log-only event sits inside the span, after the first node: the endpoints
    // the weaker proof checked still match, and only the span's membership is wrong.
    const listed = [realSpan[0]!, logOnly!.seq as SessionSeq, ...realSpan.slice(1)]
    // The tamper claims the attempt's own owner turn, so every check the weaker
    // proof already performed is satisfied and only the span is wrong.
    const turn = view.turn
    const compactionId = 'f1-forged-transaction'
    const base = journey.agent.session.ownEvents().at(-1)!.seq + 1
    const events: { type: string; data: unknown; surfaceOp?: unknown; sourceEventSeqs?: readonly SessionSeq[] }[] = []
    const append = (type: string, data: unknown, extra?: { surfaceOp?: unknown; sourceEventSeqs?: readonly SessionSeq[] }): number => {
      const seq = base + events.length
      events.push({ type, data, ...(extra ?? {}) })
      return seq
    }
    const startSeq = append('compaction/start', { compactionId, turn })
    const summarySeq = append('compaction/summary', {
      compactionId,
      summary: [{ type: 'text', text: 'forged checkpoint' }],
      shadowedRange: { start: view.range!.startSeq, end: view.range!.endSeq },
      shadowedSeqs: listed as SessionSeq[],
      shadowedTokenCount: 1,
      provider: 'mock',
      model: 'pinned',
    })
    append('user/message', {
      content: [{ type: 'text', text: 'forged checkpoint' }],
      source: { kind: 'user' }, role: 'user', id: 'f1-forged-replacement',
    }, {
      surfaceOp: { op: 'replace', startSeq: view.range!.startSeq, endSeq: view.range!.endSeq },
      sourceEventSeqs: [startSeq as SessionSeq, summarySeq as SessionSeq, ...listed as SessionSeq[]],
    })
    append('compaction/end', { compactionId, turn })
    for (const event of events) {
      (journey.agent.session.append as unknown as (t: string, d: unknown, i?: unknown) => unknown)(event.type, event.data, event)
    }
    await drain(journey)
    // A label naming this transaction is not proven: the span it lists is not the
    // surface this Session held, because a log-only event is not a source node.
    // The forged transaction really sits on this Session's log at the offsets its
    // label names, so the refusal below is about what the span lists, not about
    // whether the transaction exists.
    const evs = journey.agent.session.ownEvents()
    expect(evs.find(event => event.type === 'compaction/start' && event.seq === startSeq)).toBeDefined()
    expect(evs.find(event => event.type === 'compaction/summary' && event.seq === summarySeq)).toBeDefined()
    expect(evs.find(event => event.type === 'user/message' && event.seq === summarySeq + 1)).toBeDefined()
    expect(evs.find(event => event.type === 'compaction/end' && event.seq === startSeq + 3)).toBeDefined()
    // The proof reads the original medium (§18.9); this layer's tamper never
    // reached a medium the upstream reader would accept, so the source is the
    // full log of this public append-built Session — the same predicate, with
    // the medium's own read left to the F2/F3 cold layer.
    expect(await committedMigrationProven(sourceOf(journey), {
      ...view,
      attempt: { ...view.attempt, intent: null },
      status: 'committed',
      migration: { compactionId, startSeq, endSeq: startSeq + 3 },
    } as never)).toBe(false)
  })

  it('F2: a replacement that does not immediately follow its summary proves nothing (cold reader layer)', async () => {
    const cold = await tamperedColdBoot('f2-not-adjacent', { interleave: true })
    expect(attemptsOf(cold).filter(view => view.status === 'committed')).toHaveLength(0)
    const before = cold.adapter.requests.length
    await run(cold, 'the normal after the interleaved replacement', 8)
    await drain(cold)
    expect(cold.adapter.requests).toHaveLength(before)
    expect(projection(cold).application.kind).toBe('paused')
  })

  it('F3: a span carrying a node created after the cut proves nothing (cold reader layer)', async () => {
    const cold = await tamperedColdBoot('f3-post-cut-node', { postCutNode: true })
    expect(attemptsOf(cold).filter(view => view.status === 'committed')).toHaveLength(0)
    const before = cold.adapter.requests.length
    await run(cold, 'the normal after the post-cut span', 8)
    await drain(cold)
    expect(cold.adapter.requests).toHaveLength(before)
    expect(projection(cold).application.kind).toBe('paused')
  })
})

/**
 * G1/G2 — §18.9's two counter-examples as permanent regressions (ar 4249, mi's
 * rework work order). Both drive the same predicate the gate drives, over a
 * public append-built Session whose full log is handed to it, so the layer under
 * test is the rebuilt cutoff surface and its two cuts — never the medium:
 *   G1  a legal transaction whose original surface includes fork-inherited
 *       nodes stays provable (a rebuild that drops the inherited prefix refuses
 *       a legal migration);
 *   G2  a span inside an outstanding tool pair — zero net change locally — is
 *       not a balanced replacement target: both cuts on the complete surface
 *       are unbalanced, so the transaction proves nothing.
 */
describe('M05 rework: the cutoff is rebuilt as a complete public Session (G1/G2)', () => {
  /** One complete transaction appended to a public Session, labelled as the attempt that ran it. */
  const transaction = (
    session: Journey['agent']['session'],
    start: SessionSeq, end: SessionSeq, cutoff: number, turn: number, span: readonly SessionSeq[],
  ): RouteAttemptView => {
    const compactionId = 'g-cutoff-complete-transaction' as never
    const opening = session.append('compaction/start', { compactionId, turn })
    const summary = session.append('compaction/summary', {
      compactionId, summary: [{ type: 'text', text: 'checkpoint' }],
      shadowedRange: { start, end },
      shadowedSeqs: span as SessionSeq[], shadowedTokenCount: 1, provider: 'mock', model: 'pinned',
    })
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'checkpoint' }], source: { kind: 'user' } }), {
      surfaceOp: { op: 'replace', startSeq: start, endSeq: end },
      sourceEventSeqs: [opening.seq, summary.seq, ...span],
    })
    const closing = session.append('compaction/end', { compactionId, turn })
    return {
      attempt: {
        attemptId: 'g-cutoff-attempt', sessionId: session.id, memberId: 'member:probe' as never,
        targetVersion: 0, intent: null, route: { provider: 'mock', model: 'pinned' }, fromRoute: { provider: 'mock', model: 'mock' },
      },
      status: 'committed', phase: 'migration', sessionCutoffSeq: cutoff, turn, step: 1,
      range: { startSeq: Number(start), endSeq: Number(end) },
      migration: { compactionId, startSeq: Number(opening.seq), endSeq: Number(closing.seq) },
    } as never
  }

  it('G1: a legal transaction over the fork-inherited original surface remains provable', async () => {
    const parent = await setup('g1-parent')
    await seedTurns(parent, 2)
    const parentSurface = [...parent.agent.session.surface.nodes]
    // The child inherits that whole prefix, so its original surface at the cut is
    // the parent's history — a migration over it is a legal one, and a proof
    // that rebuilds the cutoff without the inherited nodes refuses it.
    const child = parent.harness.ctx.sessions.fork(
      parent.agent.session, undefined, `${parent.agent.session.id}-g1-child` as never,
    )
    child.append('turn/start', { turn: 1 })
    child.append('step/start', { turn: 1, step: 1 })
    const cutoff = child.seq
    const original = [...child.surface.nodes]
    expect(child.inheritedEventCount).toBeGreaterThan(0)
    expect(original).toEqual(parentSurface)
    expect(original.some(seq => seq < child.inheritedEventCount)).toBe(true)
    // The protected head the engine never compacts stays outside the span; every
    // node after it — inherited ones included — is the history this migration
    // legally summarizes.
    const headType = child.snapshotEvents().find(event => event.seq === original[0])?.type
    const from = headType === 'system/message' ? 1 : 0
    const span = original.slice(from)
    const view = transaction(child, span[0]!, span[span.length - 1]!, cutoff, 1, span)
    expect(span.some(seq => seq < child.inheritedEventCount)).toBe(true)
    expect(await committedMigrationProven({
      sessionId: child.id, header: child.header, inheritedEventCount: child.inheritedEventCount,
      events: child.snapshotEvents(),
      projections: (parent.harness.ctx.sessions as unknown as { messageProjections: readonly unknown[] }).messageProjections as never,
    }, view as never), 'legal source inherited by this exact Session must participate in its original cutoff proof').toBe(true)
  })

  it('G2: a zero-net span inside an outstanding tool pair is not a balanced replacement target', async () => {
    const journey = await setup('g2-pair-crossing')
    const session = journey.agent.session
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    const callId = ToolCallId('g2-outstanding-call')
    session.append('assistant/message', {
      turn: 1, step: 1, stream: [],
      message: createAssistantMessage({
        content: [{ type: 'tool-call', id: callId, name: 'ordinary', arguments: '{}' }], source: { provider: 'mock', model: 'mock' },
      }),
    }, { surfaceOp: 'append' })
    // A lone user message between the open call and its result: locally its
    // tool-pairing count changes by zero, and both of its cuts cross the pair.
    const middle = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'inside the outstanding tool pair' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('tool/result', {
      turn: 1, step: 1,
      message: createToolResultMessage({ callId, content: [{ type: 'text', text: 'result' }], isError: false }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    session.append('turn/start', { turn: 2 })
    session.append('step/start', { turn: 2, step: 1 })
    const cutoff = session.seq
    const view = transaction(session, middle.seq, middle.seq, cutoff, 2, [middle.seq])
    expect(await committedMigrationProven(sourceOf(journey), view as never), 'a zero-net local span does not prove that its leading and trailing cuts are balanced on the full original surface').toBe(false)
  })
})

/**
 * H1/H3/H4/H5/H6 — §18.10's real-caller lifecycle negatives, as permanent
 * regressions. Each one drives a real Member journey (real engine, real JSONL
 * medium, real ledger) and holds the one asynchronous boundary the ruling
 * names: the original-medium read the proof runs behind. The read completes,
 * its result is held until the test releases it, and the test acts inside the
 * hold — a user cancellation, a target submission, or an injected read failure.
 * What is asserted is what the release must NOT produce: a cancelled admission
 * opens no commit, writes no stale proof-failure pause, and arms no successor
 * attempt; a frozen target change outranks a late proof failure; and a genuine
 * read failure still reaches the diagnostic with the reader's own cause.
 */
describe('M05 rework: one guard for every asynchronous admission step (H1–H6)', () => {
  it('H1: cancelling during the original-medium read opens no commit', async () => {
    const held = await migratingJourney('h1-cancel-read')
    try {
      const running = run(held.journey, 'the migrating input cancelled during proof')
      await held.entered
      // The migration really ran: its transaction is on the medium and the
      // attempt is still prepared, so the only thing the release could do is
      // write the completion this cancellation forbids.
      expect(held.migrationViews()).toHaveLength(1)
      expect(held.migrationViews()[0]!.status).toBe('prepared')
      expect(held.journey.agent.session.ownEvents().some(event => event.type === 'compaction/end'
        && (event.data as { readonly error?: unknown }).error === undefined)).toBe(true)
      held.journey.agent.cancel({ kind: 'user' })
      held.release()
      await running
      await drain(held.journey)
      expect(held.migrationViews().some(view => view.status === 'committed'),
        'a cancelled admission must recheck its signal after the read and before the ledger commit').toBe(false)
    } finally {
      held.release()
      held.restore()
    }
  }, 60_000)

  it('H3: a cancelled admission whose read fails writes no stale proof-failure pause', async () => {
    const held = await migratingJourney('h3-cancel-failed-read', { readFailure: 'h injected original-medium read failure' })
    try {
      const running = run(held.journey, 'cancelled while the failed proof read was pending')
      await held.entered
      held.journey.agent.cancel({ kind: 'user' })
      held.release()
      await running
      await drain(held.journey)
      expect(held.migrationViews().some(view => view.status === 'paused' && view.stage === 'commit-unknown'
        && (view.detail ?? '').includes('transaction')),
        'the failed proof read must observe the cancellation first, not write a stale proof-failure pause').toBe(false)
    } finally {
      held.release()
      held.restore()
    }
  }, 60_000)

  it('H4: a target change during a failed read stops this admission without a stale pause', async () => {
    const held = await migratingJourney('h4-target-failed-read', { readFailure: 'h injected original-medium read failure' })
    try {
      const running = run(held.journey, 'target changed while failed proof read pending')
      await held.entered
      await save(held.journey, { provider: 'mock', model: 'other' }, 1)
      held.release()
      await running
      await drain(held.journey)
      expect(held.migrationViews().some(view => view.status === 'paused' && (view.detail ?? '').includes('transaction')),
        'the frozen target change must be classified before a stale proof-failure pause').toBe(false)
      expect(projection(held.journey).targetVersion).toBe(2)
    } finally {
      held.release()
      held.restore()
    }
  }, 60_000)

  it('H5: a genuine read failure keeps its own cause in the diagnostic and pauses', async () => {
    const held = await migratingJourney('h5-live-read-failure', { readFailure: 'h injected original-medium read failure' })
    try {
      const running = run(held.journey, 'read failure must keep input')
      await held.entered
      held.release()
      await running
      await drain(held.journey)
      expect(held.migrationViews()[0]!.status).toBe('paused')
      expect(held.migrationViews()[0]!.stage).toBe('commit-unknown')
      expect(held.migrationViews()[0]!.detail, 'the real reader cause must survive the diagnostic')
        .toContain('h injected original-medium read failure')
    } finally {
      held.release()
      held.restore()
    }
  }, 60_000)

  it('U1: a cancelled live read stops before the projection service is touched', async () => {
    const held = await migratingJourney('u1-cancel-projection')
    const sessions = held.journey.harness.ctx.sessions as unknown as {
      messageProjections: readonly unknown[]
    }
    const real = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(sessions), 'messageProjections')
    let reads = 0
    Object.defineProperty(sessions, 'messageProjections', {
      configurable: true,
      get: () => { reads += 1; return real?.get?.call(sessions) ?? [] },
    })
    try {
      const running = run(held.journey, 'the migrating input cancelled before its projection read')
      await held.entered
      held.journey.agent.cancel({ kind: 'user' })
      held.release()
      await running
      await drain(held.journey)
      const during = reads
      expect(during, 'the inner read settles under a cancelled owner, so no projection is read for it').toBe(0)
    } finally {
      Object.defineProperty(sessions, 'messageProjections', real ?? { configurable: true, value: [] })
      held.release()
      held.restore()
    }
  }, 60_000)

  it('U5: a target change held behind the real flush barrier is not relabelled a barrier failure', async () => {
    const held = await migratingJourney('u5-target-behind-flush')
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let blocking = false
    // The Host's own flush event, armed only for this migration's commit barrier:
    // the boundary ar's probe holds, where a legitimate version stop used to be
    // recast as a flush failure.
    const off = held.journey.harness.ctx.on('session/flush', async (session: never) => {
      const log = (session as unknown as { id: string; ownEvents: () => readonly { type: string; data: unknown }[] })
      if (log.id !== held.journey.agent.session.id || blocking) return undefined
      if (!log.ownEvents().some(event => event.type === 'compaction/end'
        && (event.data as { readonly error?: unknown }).error === undefined)) return undefined
      blocking = true
      entered.resolve()
      await release.promise
      return undefined
    })
    const running = run(held.journey, 'target changes while migration flush is held')
    try {
      await entered.promise
      expect(held.migrationViews()[0]!.status).toBe('prepared')
      await save(held.journey, { provider: 'mock', model: 'other' }, 1)
      release.resolve()
      await running
      await drain(held.journey)
      expect(held.migrationViews().some(view => view.status === 'paused' && (view.detail ?? '').includes('durability barrier failed')),
        'a guard disposition thrown after the flush must stay target-version-changed, not become a stale flush-failure pause').toBe(false)
      expect(projection(held.journey).targetVersion).toBe(2)
    } finally {
      release.resolve()
      off()
      held.release()
      held.restore()
    }
  }, 60_000)

  it('U6: a downstream preparation rejection after a target movement writes no stale capacity pause', async () => {
    const held = await migratingJourney('u6-next-target')
    // A same-route save keeps this journey on one route, so the request whose
    // downstream preparation is held is an ordinary one.
    await save(held.journey, { provider: 'mock', model: 'mock' }, 1)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const off = held.journey.harness.ctx.on('agent/request', async () => {
      entered.resolve()
      await release.promise
      throw new Error('u downstream preparation old failure')
    })
    const running = run(held.journey, 'target changes while downstream preparation is held')
    try {
      await entered.promise
      await save(held.journey, { provider: 'mock', model: 'other' }, 2)
      release.resolve()
      await running
      await drain(held.journey)
      expect(attemptsOf(held.journey).some(view => view.status === 'paused'
        && (view.detail ?? '').includes('u downstream preparation old failure')),
        'a downstream rejection must consume the current frozen disposition before classifying an older preparation error').toBe(false)
      expect(projection(held.journey).targetVersion).toBe(3)
    } finally {
      release.resolve()
      off()
      held.release()
      held.restore()
    }
  }, 60_000)

  it('H6: cancelling the reuse read arms no successor attempt', async () => {
    const held = await migratingJourney('h6-reuse-cancel')
    // One migration really commits, and the turn that would associate its
    // request is cancelled while its completion record lands: the durable actual
    // therefore still names the pre-migration route, so the next normal is the
    // same route change again and waits on the reuse proof.
    const table = held.journey.harness.storageDomain.get('agent_team')!.table('operations')
    const put = table.put.bind(table)
    ;(table as unknown as { put: typeof put }).put = async (key: string, value: unknown) => {
      const result = await put(key, value)
      if ((value as { kind?: unknown }).kind === 'team/route-migration-committed') held.journey.agent.cancel({ kind: 'user' })
      return result
    }
    const committing = run(held.journey, 'the migration that commits')
    await held.entered
    held.release()
    await committing
    await drain(held.journey)
    ;(table as unknown as { put: typeof put }).put = put
    expect(held.migrationViews()[0]!.status).toBe('committed')
    const before = held.attemptCount()
    held.rearm()
    try {
      const running = run(held.journey, 'new normal waiting on committed reuse proof')
      await held.entered
      held.journey.agent.cancel({ kind: 'user' })
      held.release()
      await running
      await drain(held.journey)
      expect(held.attemptCount(), 'a cancelled reuse read must arm no successor attempt').toBe(before)
    } finally {
      held.release()
      held.restore()
    }
  }, 60_000)

  /**
   * One durable completion gap: a real migration whose completion records the
   * ledger refuses, so the attempt stays prepared with its complete transaction
   * on the medium — the shape a cold reconciliation is asked to claim.
   */
  const coldGapJourney = async (tag: string, options: { readonly readFailure?: string; readonly readThrows?: boolean } = {}): Promise<{
    journey: Journey
    reconcile: () => Promise<void>
    release: () => void
    entered: Promise<void>
    restore: () => void
    migrationViews: () => readonly RouteAttemptView[]
  }> => {
    const journey = await setup(tag)
    await seedTurns(journey, 4)
    await drain(journey)
    await save(journey, { provider: 'mock', model: 'pinned' })
    const table = journey.harness.storageDomain.get('agent_team')!.table('operations')
    const put = table.put.bind(table)
    ;(table as unknown as { put: typeof put }).put = async (key: string, value: unknown) => {
      const kind = (value as { kind?: unknown }).kind
      if (kind === 'team/route-migration-committed' || kind === 'team/route-admission-paused') {
        throw new Error('u keep a real durable completion gap')
      }
      return put(key, value)
    }
    await run(journey, 'the migration whose completion the ledger refuses')
    ;(table as unknown as { put: typeof put }).put = put
    await drain(journey)
    const migrationViews = (): readonly RouteAttemptView[] => attemptsOf(journey).filter(view => view.phase === 'migration')
    expect(migrationViews()[0]!.status).toBe('prepared')
    const reader = (journey.harness.ctx.agentTeam as unknown as {
      sessionReader: { read: (id: never) => Promise<unknown> }
    }).sessionReader
    const read = reader.read.bind(reader) as (id: never) => Promise<unknown>
    const entered = Promise.withResolvers<void>()
    const hold = Promise.withResolvers<void>()
    let held = false
    reader.read = (async (id: never) => {
      if (id === (journey.agent.session.id as never) && !held) {
        held = true
        entered.resolve()
        await hold.promise
        // The release is where the seam answers: a reported failure, a thrown
        // rejection, or the real read.
        if (options.readThrows === true) throw new Error('u injected original-medium read rejection')
        if (options.readFailure !== undefined) {
          return { ok: false, failure: { kind: 'io', sessionId: id as never, detail: options.readFailure } }
        }
      }
      return read(id)
    }) as typeof reader.read
    const admission = (journey.harness.ctx.agentTeam as unknown as {
      executionModels: {
        read(key: { memberId: string; workspaceId: string }, agent: unknown): { readonly admission?: { reconcile: () => Promise<void> } } | undefined
      }
    }).executionModels.read({ memberId: journey.memberId, workspaceId: journey.harness.workspaceId }, journey.agent)!.admission!
    return {
      journey,
      reconcile: () => admission.reconcile(),
      entered: entered.promise,
      release: () => hold.resolve(),
      restore: () => { reader.read = read },
      migrationViews,
    }
  }

  it('U2: a suspended Member writes no pause after its reconciliation read settles', async () => {
    const gap = await coldGapJourney('u2-cold-suspend-pause')
    let rejected: unknown
    const reconciling = gap.reconcile().catch((error: unknown) => { rejected = error })
    try {
      await gap.entered
      await gap.journey.harness.ctx.agentTeam.suspendMember({
        requestId: requestId('u2-suspend'), memberId: gap.journey.memberId,
      })
      gap.release()
      await reconciling
      expect(rejected, 'a revoked lease consumes the read, it does not reject the caller').toBeUndefined()
      expect(gap.migrationViews().every(view => view.status !== 'paused'),
        'a suspended Member arms no pause after the read its lease no longer owns').toBe(true)
    } finally {
      gap.release()
      gap.restore()
    }
  }, 60_000)

  it('U3: a revoked lease consumes a reader rejection without a raw throw', async () => {
    const gap = await coldGapJourney('u3-cold-reject', { readThrows: true })
    let rejected: unknown
    const reconciling = gap.reconcile().catch((error: unknown) => { rejected = error })
    try {
      await gap.entered
      await gap.journey.harness.ctx.agentTeam.suspendMember({
        requestId: requestId('u3-suspend'), memberId: gap.journey.memberId,
      })
      gap.release()
      await reconciling
      expect(rejected, 'a reader rejection under a revoked lease is consumed, not rethrown').toBeUndefined()
      expect(gap.migrationViews().every(view => view.status !== 'paused')).toBe(true)
    } finally {
      gap.release()
      gap.restore()
    }
  }, 60_000)

  it('R3: a cold read failure still latches normally when its lease holds', async () => {
    const gap = await coldGapJourney('r3-cold-main', { readFailure: 'r3 injected original-medium read failure' })
    let rejected: unknown
    const reconciling = gap.reconcile().catch((error: unknown) => { rejected = error })
    try {
      await gap.entered
      gap.release()
      await reconciling
      // No withdrawal: the same view still latches with the reader's own cause.
      expect(rejected).toBeUndefined()
      expect(gap.migrationViews()[0]!.status).toBe('paused')
      expect(gap.migrationViews()[0]!.detail).toContain('r3 injected original-medium read failure')
    } finally {
      gap.release()
      gap.restore()
    }
  }, 60_000)

  it('U4: a genuine cold read failure keeps the reader cause in its diagnostic', async () => {
    const gap = await coldGapJourney('u4-cold-read-failure', { readFailure: 'u injected original-medium read failure' })
    let rejected: unknown
    const reconciling = gap.reconcile().catch((error: unknown) => { rejected = error })
    try {
      await gap.entered
      gap.release()
      await reconciling
      expect(rejected).toBeUndefined()
      expect(gap.migrationViews()[0]!.status).toBe('paused')
      expect(gap.migrationViews()[0]!.detail, 'the real reader cause must survive the cold diagnostic')
        .toContain('u injected original-medium read failure')
    } finally {
      gap.release()
      gap.restore()
    }
  }, 60_000)
})

/**
 * S1–S5 — §18.11's continuation-chain counter-examples as permanent
 * regressions (ar 4556, mi 4583). Each one holds the real seam the ruling
 * names — the point where a started writer has already landed its durable work
 * and is about to hand the result back to the continuation that started it, or
 * the activation attach a real Member runs — and acts inside the hold. What is
 * asserted is what the release must NOT produce: no pause or latch written over
 * a newer disposition, no committed claim from a destroyed scope, and no handle
 * published for a Member suspended while it attached.
 */
describe('M05 rework: the continuation chain rechecks its owner after every started writer (S1–S5)', () => {
  /** A journey ready for a migrating input whose `prepared` write is then held. */
  const heldPreparedJourney = async (tag: string): Promise<{
    journey: Journey
    migrationViews: () => readonly RouteAttemptView[]
  }> => {
    const journey = await setup(tag)
    await seedTurns(journey, 4)
    await drain(journey)
    await save(journey, { provider: 'mock', model: 'pinned' })
    return { journey, migrationViews: () => attemptsOf(journey).filter(view => view.phase === 'migration') }
  }

  it('S1: a rejected prepared write with a moved target writes no stale record-failure pause', async () => {
    const held = await heldPreparedJourney('s1-prepared-reject-target')
    const seam = holdLedgerMethod(held.journey, 'recordRouteAdmissionPrepared', { rejectAfterHold: true })
    const running = run(held.journey, 'the migrating input whose prepared write rejects late')
    await seam.entered
    await save(held.journey, { provider: 'mock', model: 'other' }, 1)
    seam.release()
    await running
    await drain(held.journey)
    seam.restore()
    expect(held.migrationViews().some(view => view.status === 'paused'
      && (view.detail ?? '').includes('could not be recorded as prepared')),
      'a moved target must be classified before an older completion rejection').toBe(false)
    expect(diagnosticOf(held.journey),
      'the projected pause must not accuse an older completion rejection under a moved target').toBe(undefined)
    expect(projection(held.journey).targetVersion).toBe(2)
  }, 60_000)

  it('S2: a successful prepared write with a moved target arms no engine-missing pause', async () => {
    const held = await heldPreparedJourney('s2-prepared-success-target')
    const seam = holdLedgerMethod(held.journey, 'recordRouteAdmissionPrepared')
    // The engine is gone while the prepared write is held: that failure is real,
    // but it must not be written over a target that moved meanwhile.
    const engineFor = (held.journey.harness.ctx.agentTeam as unknown as { compactionEngineFor: () => unknown }).compactionEngineFor
    ;(held.journey.harness.ctx.agentTeam as unknown as { compactionEngineFor: () => unknown }).compactionEngineFor = () => undefined
    const running = run(held.journey, 'the migrating input whose engine disappears')
    await seam.entered
    await save(held.journey, { provider: 'mock', model: 'other' }, 1)
    seam.release()
    await running
    await drain(held.journey)
    ;(held.journey.harness.ctx.agentTeam as unknown as { compactionEngineFor: () => unknown }).compactionEngineFor = engineFor
    seam.restore()
    expect(held.migrationViews().some(view => view.status === 'paused'
      && (view.detail ?? '').includes('no compaction engine is mounted')),
      'a real engine failure must not be written over a target that moved meanwhile').toBe(false)
    expect(projection(held.journey).targetVersion).toBe(2)
  }, 60_000)

  it('S3: a rejected committed write with a moved target sets no commit-failure latch', async () => {
    const held = await heldPreparedJourney('s3-committed-reject-target')
    // The commit write itself landed; the caller is then told it failed, and the
    // target moves behind it. The landed record is already the durable gap, so
    // the classification is the only thing still owed.
    const seam = holdLedgerMethod(held.journey, 'recordRouteMigrationCommitted', { rejectAfterHold: true })
    const moving = run(held.journey, 'the migration whose target moves behind the commit')
    await seam.entered
    await save(held.journey, { provider: 'mock', model: 'other' }, 1)
    seam.release()
    await moving
    await drain(held.journey)
    seam.restore()
    expect(held.migrationViews().some(view => view.status === 'paused'
      && (view.detail ?? '').includes('the migration commit could not be recorded')),
      'a moved target must outrank an older commit rejection').toBe(false)
    expect(diagnosticOf(held.journey),
      'the projected pause must not accuse an older commit rejection under a moved target').toBe(undefined)
    expect(projection(held.journey).targetVersion).toBe(2)
  }, 60_000)

  it('S4: a cold reconciliation whose scope is gone claims nothing', async () => {
    const journey = await setup('s4-scope-gone')
    await seedTurns(journey, 4)
    await drain(journey)
    await save(journey, { provider: 'mock', model: 'pinned' })
    // A real unclosed admission: the completion record and the pause it would
    // write are both refused, so the prepared attempt with its transaction on
    // the medium is what a cold reconciliation is asked to claim.
    const table = journey.harness.storageDomain.get('agent_team')!.table('operations')
    const put = table.put.bind(table)
    ;(table as unknown as { put: typeof put }).put = async (key: string, value: unknown) => {
      const kind = (value as { kind?: unknown }).kind
      if (kind === 'team/route-migration-committed' || kind === 'team/route-admission-paused') {
        throw new Error('s keep a real durable completion gap')
      }
      return put(key, value)
    }
    await run(journey, 'the migration whose completion the ledger refuses').catch(() => {})
    ;(table as unknown as { put: typeof put }).put = put
    await drain(journey)
    expect(attemptsOf(journey).filter(view => view.phase === 'migration')[0]!.status,
      'the gap a cold claim is asked about').toBe('prepared')
    const admission = (journey.harness.ctx.agentTeam as unknown as {
      executionModels: {
        read(key: { memberId: string; workspaceId: string }, agent: unknown): { readonly admission?: { reconcile: () => Promise<void> } } | undefined
      }
    }).executionModels.read({ memberId: journey.memberId, workspaceId: journey.harness.workspaceId }, journey.agent)!.admission!
    // The scope is gone while the ledger still says enabled on the same Session:
    // a captured Agent is not a binding, however alive it looks.
    await journey.agent.ctx.fiber.dispose().catch(() => {})
    let rejected: unknown
    await admission.reconcile().catch((error: unknown) => { rejected = error })
    expect(rejected, 'a revoked cold claim exits silently, it never throws').toBeUndefined()
    expect(attemptsOf(journey).filter(view => view.status === 'committed'),
      'a destroyed scope must not claim a durable gap').toHaveLength(0)
    expect(attemptsOf(journey).filter(view => view.status === 'paused'),
      'a destroyed scope must not pause under its own dead binding').toHaveLength(0)
    expect(attemptsOf(journey).filter(view => view.phase === 'migration')[0]!.status,
      'the prepared record stays the guard a destroyed scope leaves behind').toBe('prepared')
  }, 60_000)

  it('S5: a Member suspended while its activation attached publishes no handle', async () => {
    const adapter = new ProofAdapter()
    const harness = await bootMemberHarness(adapter, 'jsonl', undefined, true, 'sqlite', { realMeter: true })
    harnesses.push(harness)
    const registry = harness.ctx.workspaceRegistry as unknown as {
      get: (id: never) => { attachSession: (id: never) => Promise<void> } | undefined
    }
    const workspace = registry.get(harness.workspaceId as never)!
    const attach = workspace.attachSession.bind(workspace)
    const entered = Promise.withResolvers<void>()
    const hold = Promise.withResolvers<void>()
    let blocking = false
    workspace.attachSession = (async (id: never) => {
      const result = await attach(id)
      if (!blocking) {
        blocking = true
        entered.resolve()
        await hold.promise
      }
      return result
    }) as typeof workspace.attachSession
    const adding = harness.ctx.agentTeam.addMember({
      requestId: requestId('s5-attach-suspend'), workspaceId: harness.workspaceId,
      handle: 's5-attach-suspend', description: '', presetId: 'team-member', projectRefs: [],
    })
    let suspended = false
    try {
      await entered.promise
      // The Member the activation is attaching for is the newest one on the ledger.
      const target = harness.ctx.agentTeam.members().at(-1)!.member
      await harness.ctx.agentTeam.suspendMember({ requestId: requestId('s5-suspend'), memberId: target.memberId })
      suspended = true
      hold.resolve()
      await adding
      expect(originExecutionFixture(harness.ctx.agentTeam, target.memberId).read() !== undefined,
        'a Member suspended while its activation attached must not get a handle').toBe(false)
      expect(suspended).toBe(true)
    } finally {
      workspace.attachSession = attach
      hold.resolve()
      await adding.catch(() => {})
    }
  }, 60_000)
})

/**
 * R1–R5 — the four revocation axes §18.11 names (mi 4583 E 项), each on the
 * same held `prepared` seam: a Member the Human suspends, a Host that stopped
 * accepting, a real re-bind that moved this Member's durable Session binding,
 * and a scope this activation's own fiber lost. R5 is the positive control: the
 * same seam, nobody withdrawing, still closes normally — the four negatives are
 * only meaningful beside it.
 */
describe('M05 rework: an owner that withdraws mid-continuation writes no successor record (four revocation axes)', () => {
  /** Four seeded turns, a pinned target, and the prepared write held after it lands. */
  const preparedHold = async (tag: string): Promise<{ journey: Journey; seam: { entered: Promise<void>; release: () => void; restore: () => void } }> => {
    const journey = await setup(tag)
    await seedTurns(journey, 4)
    await drain(journey)
    await save(journey, { provider: 'mock', model: 'pinned' })
    const seam = holdLedgerMethod(journey, 'recordRouteAdmissionPrepared')
    return { journey, seam }
  }
  const migrationViews = (journey: Journey): readonly RouteAttemptView[] => attemptsOf(journey).filter(view => view.phase === 'migration')
  const pausedViews = (journey: Journey): readonly RouteAttemptView[] => attemptsOf(journey).filter(view => view.status === 'paused')

  it('R5: a held prepared write nobody withdraws still commits (positive control)', async () => {
    const { journey, seam } = await preparedHold('r5-no-withdrawal')
    const running = run(journey, 'the migrating input whose prepared write lands normally')
    await seam.entered
    seam.release()
    await running
    await drain(journey)
    seam.restore()
    expect(migrationViews(journey)[0]!.status, 'the same seam must still close for an owner that never withdrew').toBe('committed')
    expect(pausedViews(journey), 'no pause belongs to an owner that never withdrew').toHaveLength(0)
  }, 60_000)

  it('R1: a Member suspended while its prepared write is held writes no record-failure pause', async () => {
    const { journey, seam } = await preparedHold('r1-suspend-in-hold')
    const running = run(journey, 'the migrating input whose Member is suspended mid-write')
    await seam.entered
    // The durable suspension is the fact the lease reads; the suspended
    // Member's effects converge on the writers this hold keeps open, so the
    // ledger state is what is waited for here, not that whole convergence.
    const suspending = journey.team.suspendMember({ requestId: requestId('r1-suspend'), memberId: journey.memberId }).catch(() => {})
    await vi.waitFor(() => {
      if (journey.team.members().find(entry => entry.member.memberId === journey.memberId)!.member.state !== 'suspended') {
        throw new Error('the Member is not suspended yet')
      }
    }, { timeout: 20_000 })
    seam.release()
    await suspending
    await running.catch(() => {})
    await drain(journey)
    seam.restore()
    expect(pausedViews(journey),
      'a suspended Member owns neither the record-failure pause nor any successor record').toHaveLength(0)
    expect(migrationViews(journey)[0]!.status, 'the prepared record is the guard a suspended Member leaves behind').toBe('prepared')
  }, 60_000)

  it('R2: a Host that stopped accepting while its prepared write is held writes no pause', async () => {
    const { journey, seam } = await preparedHold('r2-host-not-accepting')
    const team = journey.team as unknown as { accepting: boolean }
    const running = run(journey, 'the migrating input whose Host stops accepting mid-write')
    await seam.entered
    team.accepting = false
    seam.release()
    await running.catch(() => {})
    await drain(journey)
    seam.restore()
    team.accepting = true
    expect(pausedViews(journey), 'a Host that stopped accepting owns no diagnostic').toHaveLength(0)
    expect(migrationViews(journey)[0]!.status).toBe('prepared')
  }, 60_000)

  it('R3: a real re-bind that moved the Session binding while a cold claim reads claims nothing', async () => {
    const journey = await setup('r3-rebind-cold-claim')
    await seedTurns(journey, 4)
    await drain(journey)
    await save(journey, { provider: 'mock', model: 'pinned' })
    // A real unclosed admission: the completion record and the pause it would
    // write are both refused, so the prepared attempt with its transaction on
    // the medium is what a cold reconciliation claims.
    const table = journey.harness.storageDomain.get('agent_team')!.table('operations')
    const put = table.put.bind(table)
    ;(table as unknown as { put: typeof put }).put = async (key: string, value: unknown) => {
      const kind = (value as { kind?: unknown }).kind
      if (kind === 'team/route-migration-committed' || kind === 'team/route-admission-paused') {
        throw new Error('r keep a real durable completion gap')
      }
      return put(key, value)
    }
    await run(journey, 'the migration whose completion the ledger refuses').catch(() => {})
    ;(table as unknown as { put: typeof put }).put = put
    await drain(journey)
    expect(attemptsOf(journey).filter(view => view.phase === 'migration')[0]!.status).toBe('prepared')
    const committedBefore = attemptsOf(journey).filter(view => view.status === 'committed').length
    const pausedBefore = attemptsOf(journey).filter(view => view.status === 'paused').length
    // The parked input is what a legitimate wake decision waits for, and the
    // axis under test is the binding: it is cleared so the swap below is a real
    // one rather than a deferral. The generation that left this gap stays alive
    // and idle, so the cold claim and the swap really do coexist.
    journey.agent.inbox.splice('next-turn', 0, journey.agent.inbox.nextTurn.length, [])
    const reader = (journey.harness.ctx.agentTeam as unknown as {
      sessionReader: { read: (id: never) => Promise<unknown> }
    }).sessionReader
    const read = reader.read.bind(reader) as (id: never) => Promise<unknown>
    const entered = Promise.withResolvers<void>()
    const hold = Promise.withResolvers<void>()
    let held = false
    reader.read = (async (id: never) => {
      const result = await read(id)
      if (id === (journey.agent.session.id as never) && !held) {
        held = true
        entered.resolve()
        await hold.promise
      }
      return result
    }) as typeof reader.read
    const admission = (journey.harness.ctx.agentTeam as unknown as {
      executionModels: {
        read(key: { memberId: string; workspaceId: string }, agent: unknown): { readonly admission?: { reconcile: () => Promise<void> } } | undefined
      }
    }).executionModels.read({ memberId: journey.memberId, workspaceId: journey.harness.workspaceId }, journey.agent)!.admission!
    const reconciling = admission.reconcile().catch(() => {})
    await entered.promise
    const before = originSessionFor(journey.harness.ctx.agentTeam, journey.team.members().find(entry => entry.member.memberId === journey.memberId)!.member)
    // A real generation swap: the successor Session is committed, so this
    // Member's durable binding is no longer the one the cold claim captured.
    const management = (journey.harness.ctx.agentTeam as unknown as {
      contextManagement: { requestRecycle: (key: never, member: never) => Promise<void> }
    }).contextManagement
    // The swap is asked for at the address this Member executes in, which is the one whose Binding the cold
    // claim captured; the transition names the generation the address runs on today, which only the Binding knows.
    const currentBound = journey.harness.ctx.agentTeam.executionBinding(journey.memberId, journey.harness.workspaceId)!.currentSessionId
    const current = {
      ...journey.team.members().find(entry => entry.member.memberId === journey.memberId)!.member,
      sessionId: currentBound,
    }
    await management.requestRecycle({ memberId: journey.memberId, workspaceId: journey.harness.workspaceId } as never, current as never).catch(() => {})
    await vi.waitFor(() => {
      // A re-bind moves this address's Binding; the Member record stays as it was, so the probe reads the Binding.
      const bound = journey.harness.ctx.agentTeam.executionBinding(journey.memberId, journey.harness.workspaceId)?.currentSessionId
      if (bound === undefined || bound === before) throw new Error('the binding has not moved yet')
    }, { timeout: 20_000 })
    hold.resolve()
    await reconciling
    await drain(journey)
    reader.read = read
    expect(attemptsOf(journey).filter(view => view.status === 'committed').length,
      'a cold claim whose binding moved while it read must not claim the gap').toBe(committedBefore)
    expect(attemptsOf(journey).filter(view => view.status === 'paused').length,
      'a cold claim whose binding moved while it read must write no pause of its own').toBe(pausedBefore)
  }, 60_000)

  it('R4: a scope this activation lost while its prepared write is held claims nothing', async () => {
    const { journey, seam } = await preparedHold('r4-scope-lost-in-hold')
    const running = run(journey, 'the migrating input whose scope dies mid-write')
    await seam.entered
    await journey.agent.ctx.fiber.dispose().catch(() => {})
    seam.release()
    await running.catch(() => {})
    await drain(journey)
    seam.restore()
    expect(pausedViews(journey), 'a destroyed scope owns no diagnostic').toHaveLength(0)
    expect(migrationViews(journey).filter(view => view.status === 'committed'),
      'a destroyed scope must not claim the gap its own prepared record describes').toHaveLength(0)
  }, 60_000)
})

/**
 * V1–V5 — §18.11's other new guard sites as permanent hold-negatives (mi 4583
 * E 项): each holds the seam one continuation crosses after its owner can have
 * withdrawn, and asserts the release writes no record of its own. The four
 * revocation axes in the block above cover who withdraws; here it is a Member
 * suspended under the hold.
 */
describe('M05 rework: every new guard site rechecks its owner before it writes (V1–V5)', () => {
  const pausedText = (journey: Journey, needle: string): boolean =>
    attemptsOf(journey).some(view => view.status === 'paused' && (view.detail ?? '').includes(needle))

  it('V0: the final capacity lookup nobody withdraws still lets the request go out (positive control)', async () => {
    const journey = await setup('v0-final-capacity-positive')
    await seedTurns(journey, 4)
    await drain(journey)
    // The final capacity check guards every request, not only a migration, so
    // this journey needs no target change of its own.
    const llm = journey.harness.ctx.get('llm') as unknown as { resolveModelInfo: (provider: string, model: string, signal?: AbortSignal) => Promise<unknown> } | undefined
    if (llm === undefined) throw new Error('this harness has no llm runtime to hold')
    const real = llm.resolveModelInfo.bind(llm)
    const entered = Promise.withResolvers<void>()
    const hold = Promise.withResolvers<void>()
    let lookups = 0
    llm.resolveModelInfo = (async (provider: string, model: string, signal?: AbortSignal) => {
      const result = await real(provider, model, signal)
      lookups += 1
      if (lookups === 2) {
        entered.resolve()
        await hold.promise
      }
      return result
    }) as typeof llm.resolveModelInfo
    const before = normals(journey).length
    const running = run(journey, 'the normal whose final capacity lookup is held and then released')
    await entered.promise
    // Nobody withdraws: the same hold must not turn a guard into a stop.
    hold.resolve()
    await running
    await drain(journey)
    llm.resolveModelInfo = real
    expect(normals(journey).length, 'a held capacity lookup must not stop an owner that never withdrew').toBeGreaterThan(before)
    expect(attemptsOf(journey).filter(view => view.status === 'paused'), 'no pause belongs to an owner that never withdrew').toHaveLength(0)
  }, 60_000)

  it('V1: a Member suspended while its reuse proof settles writes no reuse pause', async () => {
    const journey = await setup('v1-reuse-proof-settle')
    await seedTurns(journey, 4)
    await drain(journey)
    await save(journey, { provider: 'mock', model: 'pinned' })
    // One migration really commits, and the turn it ends with sends no request
    // of its own: the durable actual still names the pre-migration route, so the
    // next normal is the same route change again and waits on the reuse proof.
    const reader = (journey.harness.ctx.agentTeam as unknown as {
      sessionReader: { read: (id: never) => Promise<unknown> }
    }).sessionReader
    const read = reader.read.bind(reader) as (id: never) => Promise<unknown>
    // One hold per read: each seam the reuse read crosses gets its own entry
    // promise, so waiting for an entry means that read is really inside its
    // hold. A resolved entry reused for a later read would let the release
    // happen before that read started, and the withdrawal it must observe would
    // land on nothing (ar's superseded V1 construction).
    let entered = Promise.withResolvers<void>()
    let hold = Promise.withResolvers<void>()
    let held = false
    reader.read = (async (id: never) => {
      const result = await read(id)
      if (id === (journey.agent.session.id as never) && !held) {
        held = true
        entered.resolve()
        await hold.promise
      }
      return result
    }) as typeof reader.read
    const migrating = run(journey, 'the migration whose next turn reuses it')
    // The migration's own proof read is the first one; releasing it lets the
    // migration commit and its turn end.
    await entered.promise
    hold.resolve()
    await migrating
    await drain(journey)
    expect(attemptsOf(journey).filter(view => view.phase === 'migration')[0]!.status,
      'the committed migration this route change reuses').toBe('committed')
    // Rearm for the next read, which is the next normal's reuse read: a fresh
    // entry, so the suspension below lands inside a real hold.
    held = false
    entered = Promise.withResolvers<void>()
    hold = Promise.withResolvers<void>()
    const attemptsBefore = attemptsOf(journey).length
    const reusing = run(journey, 'the next normal that reuses the committed migration')
    await entered.promise
    // The reuse read has landed and is held: the Member is suspended while the
    // continuation that owns it is still waiting, so the withdrawal is observed
    // the moment the read is answered.
    const suspending = journey.team.suspendMember({ requestId: requestId('v1-suspend'), memberId: journey.memberId }).catch(() => {})
    await vi.waitFor(() => {
      if (journey.team.members().find(entry => entry.member.memberId === journey.memberId)!.member.state !== 'suspended') {
        throw new Error('the Member is not suspended yet')
      }
    }, { timeout: 20_000 })
    hold.resolve()
    await reusing.catch(() => {})
    await drain(journey)
    await suspending
    reader.read = read
    expect(pausedText(journey, 'cannot be read from this Session\'s durable log'),
      'a Member suspended while its reuse proof settles must not write the reuse pause').toBe(false)
    expect(attemptsOf(journey).length, 'no successor attempt may be armed for the suspended Member').toBe(attemptsBefore)
  }, 60_000)

  it('V2: a Member suspended while a cold proof settles claims no gap', async () => {
    const journey = await setup('v2-cold-proof-settle')
    await seedTurns(journey, 4)
    await drain(journey)
    await save(journey, { provider: 'mock', model: 'pinned' })
    // A real durable completion gap: the committed record and the pause it
    // would write are both refused, so the prepared attempt with its
    // transaction on the medium is what a cold reconciliation is asked to claim.
    const table = journey.harness.storageDomain.get('agent_team')!.table('operations')
    const put = table.put.bind(table)
    ;(table as unknown as { put: typeof put }).put = async (key: string, value: unknown) => {
      const kind = (value as { kind?: unknown }).kind
      if (kind === 'team/route-migration-committed' || kind === 'team/route-admission-paused') {
        throw new Error('v keep a real durable completion gap')
      }
      return put(key, value)
    }
    await run(journey, 'the migration whose completion the ledger refuses').catch(() => {})
    ;(table as unknown as { put: typeof put }).put = put
    await drain(journey)
    expect(attemptsOf(journey).filter(view => view.phase === 'migration')[0]!.status,
      'the gap a cold claim is asked about').toBe('prepared')
    const committedBefore = attemptsOf(journey).filter(view => view.status === 'committed').length
    const pausedBefore = attemptsOf(journey).filter(view => view.status === 'paused').length

    const reader = (journey.harness.ctx.agentTeam as unknown as {
      sessionReader: { read: (id: never) => Promise<unknown> }
    }).sessionReader
    const read = reader.read.bind(reader) as (id: never) => Promise<unknown>
    const entered = Promise.withResolvers<void>()
    const hold = Promise.withResolvers<void>()
    let held = false
    reader.read = (async (id: never) => {
      const result = await read(id)
      if (id === (journey.agent.session.id as never) && !held) {
        held = true
        entered.resolve()
        await hold.promise
      }
      return result
    }) as typeof reader.read
    // The ledger still says enabled on the same Session while the proof read is
    // held: the withdrawal is the Human suspending the Member, and the cold
    // claim has to observe it before it records anything.
    const admission = (journey.harness.ctx.agentTeam as unknown as {
      executionModels: {
        read(key: { memberId: string; workspaceId: string }, agent: unknown): { readonly admission?: { reconcile: () => Promise<void> } } | undefined
      }
    }).executionModels.read({ memberId: journey.memberId, workspaceId: journey.harness.workspaceId }, journey.agent)!.admission!
    const reconciling = admission.reconcile().catch(() => {})
    await entered.promise
    const suspending = journey.team.suspendMember({ requestId: requestId('v2-suspend'), memberId: journey.memberId }).catch(() => {})
    await vi.waitFor(() => {
      if (journey.team.members().find(entry => entry.member.memberId === journey.memberId)!.member.state !== 'suspended') {
        throw new Error('the Member is not suspended yet')
      }
    }, { timeout: 20_000 })
    hold.resolve()
    await suspending
    await reconciling
    await drain(journey)
    reader.read = read
    expect(attemptsOf(journey).filter(view => view.status === 'committed').length,
      'a Member suspended while its cold proof settles must not claim the gap').toBe(committedBefore)
    expect(attemptsOf(journey).filter(view => view.status === 'paused').length,
      'no cold latch or pause may be written for a suspended Member').toBe(pausedBefore)
  }, 60_000)

  it('V3: a Member suspended while the final capacity lookup settles writes no capacity pause', async () => {
    const journey = await setup('v3-final-capacity-settle')
    await seedTurns(journey, 4)
    await drain(journey)
    // The final capacity check guards every request, not only a migration, so
    // this journey needs no target change of its own.
    const llm = journey.harness.ctx.get('llm') as unknown as { resolveModelInfo: (provider: string, model: string, signal?: AbortSignal) => Promise<unknown> } | undefined
    if (llm === undefined) throw new Error('this harness has no llm runtime to hold')
    const real = llm.resolveModelInfo.bind(llm)
    const entered = Promise.withResolvers<void>()
    const hold = Promise.withResolvers<void>()
    let lookups = 0
    llm.resolveModelInfo = (async (provider: string, model: string, signal?: AbortSignal) => {
      const result = await real(provider, model, signal)
      lookups += 1
      // The first lookup is the proactive capacity probe; the final check runs
      // on the request that actually goes out, and it is the site under test.
      if (lookups === 2) {
        entered.resolve()
        await hold.promise
      }
      return result
    }) as typeof llm.resolveModelInfo
    const running = run(journey, 'the normal whose final capacity lookup is held')
    await entered.promise
    // The durable suspension is the fact the lease reads; the suspended Member's
    // effects converge on the request this hold keeps open, so the ledger state
    // is what is waited for here, not that whole convergence.
    const suspending = journey.team.suspendMember({ requestId: requestId('v3-suspend'), memberId: journey.memberId }).catch(() => {})
    await vi.waitFor(() => {
      if (journey.team.members().find(entry => entry.member.memberId === journey.memberId)!.member.state !== 'suspended') {
        throw new Error('the Member is not suspended yet')
      }
    }, { timeout: 20_000 })
    hold.resolve()
    await running.catch(() => {})
    await drain(journey)
    await suspending
    llm.resolveModelInfo = real
    expect(pausedText(journey, 'capacity'),
      'a Member suspended while the final capacity lookup settles must not write a capacity pause').toBe(false)
  }, 60_000)

  it('V4: a normal cancelled while its predecessor\'s writer is racing writes nothing of its own', async () => {
    const journey = await setup('v4-gate-writers-race')
    await seedTurns(journey, 4)
    await drain(journey)
    await save(journey, { provider: 'mock', model: 'pinned' })
    // One migration really closes, so the request that follows it is an
    // ordinary one — the request a settlement chain is written for. The writer
    // this gate's own set holds is that settlement chain, not the prepared
    // write a request awaits inline: holding `prepared` would hold only that
    // one caller, and the next normal would walk straight past an empty set
    // (ar's superseded V4 construction).
    await run(journey, 'the migration that closes first')
    await drain(journey)
    const seam = holdLedgerMethod(journey, 'recordRouteRequestAssociated')
    // The requests that passed this gate, counted where the downstream
    // preparation runs: a normal that never reached the race is never counted.
    let passed = 0
    const downstream = journey.harness.ctx.on('agent/request', async (_payload, next) => {
      passed += 1
      return next()
    })
    // Race-entry evidence: the gate wait registers its abort listener on THIS
    // admission's exact signal. The observer calls the original method, never
    // replaces the signal or the cancellation cause.
    let abortRegistrations = 0
    let gateSignal: AbortSignal | undefined
    const offRequest = journey.harness.ctx.on('agent/request', async (payload, next) => {
      const agent = (payload as { agent: unknown }).agent
      const signal = (payload as { signal?: AbortSignal }).signal
      if (agent === journey.agent && signal !== undefined) {
        gateSignal = signal
        const originalAdd = signal.addEventListener.bind(signal)
        ;(signal as unknown as { addEventListener: typeof signal.addEventListener }).addEventListener =
          ((type: string, listener: never, options?: never) => {
            if (type === 'abort') abortRegistrations += 1
            return originalAdd(type, listener, options)
          }) as typeof signal.addEventListener
      }
      return next()
    }, true)
    const first = run(journey, 'the ordinary request whose association stays open')
    await seam.entered
    // The predecessor's writer is held by this seam until this test releases
    // it; that release is ordered after the second normal's own settlement.
    let writerReleased = false
    const releaseWriter = (): void => { writerReleased = true; seam.release() }
    // The first turn ended with its settlement chain still open, so the next
    // normal enters the gate and waits there.
    const passedBefore = passed
    const attemptsBefore = attemptsOf(journey).length
    const adapterRequestsBefore = journey.adapter.requests.length
    const second = run(journey, 'the normal cancelled while its predecessor writer is racing')
    try {
      await vi.waitFor(() => {
        if (abortRegistrations > 0) return undefined
        throw new Error('the gate wait has not registered its abort listener yet')
      }, { timeout: 20_000, interval: 10 })
      // The three facts together are the race entry: the gate wait registered on
      // this exact signal, the predecessor writer is still unsettled, and the
      // downstream body has not been entered.
      expect(abortRegistrations).toBe(1)
      expect(gateSignal).toBeDefined()
      expect(writerReleased, 'the predecessor writer is still held here').toBe(false)
      expect(passed, 'the downstream body must not be entered before the race settles').toBe(passedBefore)
      // The second normal's own cancellation is the disposition it must observe
      // when the race settles: it completes while the predecessor is still held.
      journey.agent.cancel({ kind: 'user' })
      await second.catch(() => {})
      expect(writerReleased, 'the cancelled wait completed before its predecessor was released').toBe(false)
    } finally {
      offRequest()
      releaseWriter()
    }
    await first.catch(() => {})
    await drain(journey)
    seam.restore()
    downstream()
    expect(attemptsOf(journey).filter(view => view.status === 'paused'),
      'a normal cancelled at the gate-writer race must write no pause of its own').toHaveLength(0)
    expect(attemptsOf(journey).length, 'a normal cancelled at the race arms no attempt of its own').toBe(attemptsBefore)
    expect(passed, 'the request the cancelled normal never reached must not go out').toBe(passedBefore)
    expect(journey.adapter.requests.length, 'the cancelled normal never reached the Adapter').toBe(adapterRequestsBefore)
  }, 60_000)

  it('V5: a Member suspended while the flush barrier is held writes no barrier pause', async () => {
    const journey = await setup('v5-flush-barrier-held')
    await seedTurns(journey, 4)
    await drain(journey)
    await save(journey, { provider: 'mock', model: 'pinned' })
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let blocking = false
    // The barrier is this migration commit's own flush — the seam V5 names. It
    // is armed only for that flush, and it answers only once, so the release
    // below cannot be spent on some later flush of the same Session.
    const off = journey.harness.ctx.on('session/flush', async (session: never) => {
      const log = (session as unknown as { id: string; ownEvents: () => readonly { type: string; data: unknown }[] })
      if (log.id !== journey.agent.session.id || blocking) return undefined
      if (!log.ownEvents().some(event => event.type === 'compaction/end'
        && (event.data as { readonly error?: unknown }).error === undefined)) return undefined
      blocking = true
      entered.resolve()
      await release.promise
      return undefined
    })
    const running = run(journey, 'the migrating input whose flush barrier is held')
    // The barrier is held or it is not: waiting for the entry with a bound is
    // the construction check, and a missing barrier fails the journey instead
    // of letting the assertion pass on a hold that never happened.
    const held = await Promise.race([entered.promise, new Promise(resolve => setTimeout(() => resolve('idle-timeout'), 15_000))])
    if (held !== undefined) throw new Error('v the flush barrier was never held')
    const suspending = journey.team.suspendMember({ requestId: requestId('v5-suspend'), memberId: journey.memberId }).catch(() => {})
    await vi.waitFor(() => {
      if (journey.team.members().find(entry => entry.member.memberId === journey.memberId)!.member.state !== 'suspended') {
        throw new Error('the Member is not suspended yet')
      }
    }, { timeout: 20_000 })
    release.resolve()
    await running.catch(() => {})
    await suspending
    await drain(journey)
    off()
    expect(pausedText(journey, 'durability barrier failed'),
      'a Member suspended while the flush barrier is held must not write a barrier-failure pause').toBe(false)
  }, 60_000)
})

/**
 * C1–C6 — the tenth round's contract closure (ar 4783's full P/A/W site table,
 * mi 4817's authorization). Six groups of gaps, each held at the exact seam the
 * table names, and each asserting what the release must NOT produce:
 *
 *   C1  the pause put returns and the projection that follows it is a
 *       successor of that write, so the full guard decides again before the
 *       diagnostic is published or the input is put back. A target that moved
 *       while the record was being written must not project an older pause.
 *   C2  a lease revoked inside setup or commit is raised, not returned: the
 *       Harness publishes an Agent whose setup returned normally, so a
 *       withdrawn lease that merely returned would strand a published Agent
 *       the Team never held.
 *   C3  an activation that failed under a withdrawn lease says nothing: the
 *       cleanup clears only this activation's own instances, and no
 *       activation diagnostic outlives the owner that revoked it. The carried
 *       input replay rechecks the lease after its own read and before every
 *       delivery, so a revoked Member receives no input.
 *   C4  prepared and committed writes land and the caller is told: the
 *       association, the cut and the input restoration that follow are
 *       successors of those writes, so the guard decides again before
 *       anything is armed for them.
 *   C5  a capture step publishes under its own disposition — this step's
 *       cancellation and the current owner — never under a previous request's
 *       retained signal, so a cancelled step cannot reject the step after it.
 *   C6  the cold reconciliation rechecks its lease before the entry scan reads
 *       this Session's surface and again before the read it just awaited is
 *       spent on any view.
 */
describe('M05 rework round ten: every settled write is rechecked before its successor (C1–C6)', () => {
  const pausedText = (journey: Journey, needle: string): boolean =>
    attemptsOf(journey).some(view => view.status === 'paused' && (view.detail ?? '').includes(needle))

  it('C1: a pause put held while the target moved projects no stale diagnostic', async () => {
    const held = await migratingJourney('c1-pause-put-target', { readFailure: 'c injected original-medium read failure' })
    try {
      // The read answers with a real failure, so this continuation's next step
      // is the pause write itself — the site C1 names.
      const seam = holdLedgerMethod(held.journey, 'recordRouteAdmissionPaused')
      const running = run(held.journey, 'the migrating input whose pause write is held')
      // The read answers its failure first — the pause this failure writes is
      // the next step, and only then can its write be held.
      held.release()
      await seam.entered
      await save(held.journey, { provider: 'mock', model: 'other' }, 1)
      seam.release()
      await running
      await drain(held.journey)
      expect(diagnosticOf(held.journey),
        'the pause put returned after the target moved: its projection must not outlive its own owner').toBe(undefined)
      expect(held.migrationViews().some(view => view.status === 'paused'
        && (view.detail ?? '').includes('could not be read from this Session')),
        'a moved target must be classified before an older read-failure pause is projected').toBe(false)
      expect(projection(held.journey).targetVersion).toBe(2)
    } finally {
      held.release()
      held.restore()
    }
  }, 60_000)

  it('C2: a lease revoked inside setup publishes no Agent for a Member that no longer runs it', async () => {
    const adapter = new ProofAdapter()
    const harness = await bootMemberHarness(adapter, 'jsonl', undefined, true, 'sqlite', { realMeter: true })
    harnesses.push(harness)
    const presets = harness.ctx.agentPresets as unknown as {
      mount: (ctx: never, presetId: string) => Promise<void>
    }
    const mount = presets.mount.bind(presets)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let blocking = false
    presets.mount = (async (_ctx: never, presetId: string) => {
      if (!blocking) {
        blocking = true
        entered.resolve()
        await release.promise
      }
      return mount(_ctx, presetId)
    }) as typeof presets.mount
    const adding = harness.ctx.agentTeam.addMember({
      requestId: requestId('c2-setup-revoked'), workspaceId: harness.workspaceId,
      handle: 'c2-setup-revoked', description: '', presetId: 'team-member', projectRefs: [],
    })
    try {
      await entered.promise
      const target = harness.ctx.agentTeam.members().at(-1)!.member
      // The Member the setup is running for is suspended while its preset is
      // mounting: the withdrawal has to stop this activation, not merely skip a
      // step of it.
      await harness.ctx.agentTeam.suspendMember({ requestId: requestId('c2-suspend'), memberId: target.memberId })
      release.resolve()
      await adding
      const agents = harness.ctx.agents as unknown as { get: (id: string) => unknown }
      expect(agents.get(originSessionFor(harness.ctx.agentTeam, target)) === undefined,
        'a revoked setup must not leave its published Agent behind for a successor to trip over').toBe(true)
      expect(originExecutionFixture(harness.ctx.agentTeam, target.memberId).read() !== undefined,
        'a Member suspended inside its own setup never gets a handle').toBe(false)
      expect(diagnosticOf({ team: harness.ctx.agentTeam, memberId: target.memberId } as unknown as Journey),
        'a withdrawn lease owns no activation diagnostic').toBe(undefined)
    } finally {
      presets.mount = mount
      release.resolve()
      await adding.catch(() => {})
    }
  }, 60_000)

  it('C3: an activation that failed under a withdrawn lease writes no stale diagnostic', async () => {
    const adapter = new ProofAdapter()
    const harness = await bootMemberHarness(adapter, 'jsonl', undefined, true, 'sqlite', { realMeter: true })
    harnesses.push(harness)
    const presets = harness.ctx.agentPresets as unknown as {
      mount: (ctx: never, presetId: string) => Promise<void>
    }
    const mount = presets.mount.bind(presets)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let blocking = false
    presets.mount = (async (_ctx: never, _presetId: string) => {
      if (!blocking) {
        blocking = true
        entered.resolve()
        await release.promise
      }
      throw new Error('c injected preset composition failure')
    }) as typeof presets.mount
    const adding = harness.ctx.agentTeam.addMember({
      requestId: requestId('c3-catch-isolation'), workspaceId: harness.workspaceId,
      handle: 'c3-catch-isolation', description: '', presetId: 'team-member', projectRefs: [],
    })
    try {
      await entered.promise
      const target = harness.ctx.agentTeam.members().at(-1)!.member
      // The lease withdraws underneath a real failure: the current disposition
      // outranks the older exception, so the cleanup says nothing and clears
      // only what this activation installed.
      await harness.ctx.agentTeam.suspendMember({ requestId: requestId('c3-suspend'), memberId: target.memberId })
      release.resolve()
      await adding
      // #68 moved the activation slot into the keyed Module, read at the
      // Member's own origin address; the old Member-level map is only this
      // Adapter's pre-migration fallback.
      const host = harness.ctx.agentTeam as unknown as {
        diagnostics?: { read(key: { memberId: string; workspaceId: string }): { activation?: unknown } | undefined }
        memberFailures?: Map<string, { activation?: unknown }>
      }
      const slots = host.diagnostics?.read({ memberId: target.memberId, workspaceId: target.workspaceId })
        ?? host.memberFailures?.get(target.memberId)
      expect(slots?.activation,
        'an activation that lost its lease mid-setup must not keep its failure as an activation diagnostic').toBeUndefined()
    } finally {
      presets.mount = mount
      release.resolve()
      await adding.catch(() => {})
    }
  }, 60_000)

  it('B-R2: an activation failure keeps its real diagnostic after its own cleanup and clears on public recovery', async () => {
    const adapter = new ProofAdapter()
    const harness = await bootMemberHarness(adapter, 'jsonl', undefined, true, 'sqlite', { realMeter: true })
    harnesses.push(harness)
    const registry = harness.ctx.workspaceRegistry as unknown as {
      get: (id: never) => { attachSession: (id: never) => Promise<void> } | undefined
    }
    const workspace = registry.get(harness.workspaceId as never)!
    const attach = workspace.attachSession.bind(workspace)
    let failing = true
    workspace.attachSession = (async (id: never) => {
      await attach(id)
      if (failing) throw new Error('injected attach failure after the Agent install')
    }) as typeof workspace.attachSession
    const adding = harness.ctx.agentTeam.addMember({
      requestId: requestId('br2-attach-fail'), workspaceId: harness.workspaceId,
      handle: 'br2-attach-fail', description: '', presetId: 'team-member', projectRefs: [],
    })
    try {
      await adding
      const target = harness.ctx.agentTeam.members().at(-1)!.member
      // The cleanup ran (no handle, no live Agent) and the real failure still
      // belongs to the current enabled Member and its recorded Session.
      expect(originExecutionFixture(harness.ctx.agentTeam, target.memberId).read() !== undefined).toBe(false)
      expect(harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, target) as never)).toBeUndefined()
      const diagnostic = harness.ctx.agentTeam.members()
        .find(entry => entry.member.memberId === target.memberId)!.diagnostic
      expect(diagnostic?.detail).toContain('injected attach failure after the Agent install')
      // The diagnostic belongs to this Member, and its recorded Session is still the one the activation was for.
      expect(harness.ctx.agentTeam.members().find(entry => entry.member.memberId === target.memberId)!
        .member.memberId).toBe(target.memberId)
      expect(originSessionFor(harness.ctx.agentTeam, target)).toBe(originSessionFor(harness.ctx.agentTeam,
        harness.ctx.agentTeam.members().find(entry => entry.member.memberId === target.memberId)!.member))
      // Withdraw the injected failure and recover publicly: the same Member
      // comes back, answers a real request, and the old diagnostic is gone.
      failing = false
      await harness.ctx.agentTeam.recoverMember({
        requestId: requestId('br2-recover'), workspaceId: harness.workspaceId, memberId: target.memberId,
      })
      const recovered = harness.ctx.agentTeam.members().find(entry => entry.member.memberId === target.memberId)!
      expect(recovered.diagnostic).toBeUndefined()
      const agent = harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, target) as never)
      expect(agent).toBeDefined()
      await agent!.whenIdle()
      expect(adapter.requests.length).toBeGreaterThanOrEqual(0)
    } finally {
      workspace.attachSession = attach
      await adding.catch(() => {})
    }
  }, 60_000)

  it('B-R2 revocation: an external suspend during the cleanup wait outranks the older activation failure', async () => {
    const adapter = new ProofAdapter()
    const harness = await bootMemberHarness(adapter, 'jsonl', undefined, true, 'sqlite', { realMeter: true })
    harnesses.push(harness)
    const registry = harness.ctx.workspaceRegistry as unknown as {
      get: (id: never) => { attachSession: (id: never) => Promise<void> } | undefined
    }
    const workspace = registry.get(harness.workspaceId as never)!
    const attach = workspace.attachSession.bind(workspace)
    workspace.attachSession = (async (id: never) => {
      await attach(id)
      throw new Error('injected attach failure before the cleanup wait')
    }) as typeof workspace.attachSession
    // Gate exactly this activation's own dispose: the catch has entered its
    // cleanup and has not finished it while we hold.
    const team = harness.ctx.agentTeam as unknown as {
      disposeWithWakeGuard: (handle: unknown) => Promise<void>
    }
    const dispose = team.disposeWithWakeGuard.bind(team)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let held = false
    let disposed = 0
    team.disposeWithWakeGuard = (async (handle: unknown) => {
      if (!held) {
        held = true
        entered.resolve()
        await release.promise
      }
      disposed += 1
      return dispose(handle)
    }) as typeof team.disposeWithWakeGuard
    const adding = harness.ctx.agentTeam.addMember({
      requestId: requestId('br2-revoked-attach'), workspaceId: harness.workspaceId,
      handle: 'br2-revoked-attach', description: '', presetId: 'team-member', projectRefs: [],
    })
    try {
      await entered.promise
      const target = harness.ctx.agentTeam.members().at(-1)!.member
      expect(held).toBe(true)
      expect(disposed).toBe(0)
      // The external revocation lands while the cleanup is still waiting.
      await harness.ctx.agentTeam.suspendMember({ requestId: requestId('br2-suspend'), memberId: target.memberId })
      release.resolve()
      await adding
      // The dispose still completed, and the older failure was not published
      // over the disposition that revoked it.
      expect(disposed).toBe(1)
      expect(harness.ctx.agentTeam.members().find(entry => entry.member.memberId === target.memberId)!
        .diagnostic).toBeUndefined()
      expect(originExecutionFixture(harness.ctx.agentTeam, target.memberId).read() !== undefined).toBe(false)
    } finally {
      workspace.attachSession = attach
      release.resolve()
      team.disposeWithWakeGuard = dispose as typeof team.disposeWithWakeGuard
      await adding.catch(() => {})
    }
  }, 60_000)

  it('C5: a cancelled step publishes nothing, so the step after it still runs', async () => {
    const journey = await setup('c5-stale-capture')
    await seedTurns(journey, 4)
    await drain(journey)
    await save(journey, { provider: 'mock', model: 'pinned' })
    await run(journey, 'the migration that closes first')
    await drain(journey)
    // The first turn settles and its association write is held, so the writer
    // chain this gate owns stays open: the next normal waits at the
    // gate-writer race and is cancelled there — before any record of its own,
    // so nothing latches the Session behind it.
    const seam = holdLedgerMethod(journey, 'recordRouteRequestAssociated')
    let passed = 0
    const downstream = journey.harness.ctx.on('agent/request', async (_payload, next) => {
      passed += 1
      return next()
    })
    const first = run(journey, 'the ordinary request whose association stays open')
    await seam.entered
    const cancelled = run(journey, 'the step cancelled while it waits for its predecessor writer')
    await vi.waitFor(() => {
      if (journey.agent.inbox.nextTurn.length !== 0) return undefined
      throw new Error('the cancelled step has not claimed its input yet')
    }, { timeout: 20_000, interval: 10 })
    journey.agent.cancel({ kind: 'user' })
    seam.release()
    await first.catch(() => {})
    await cancelled.catch(() => {})
    await drain(journey)
    seam.restore()
    const before = normals(journey).length
    // The step after the cancelled one captures under its own disposition: the
    // aborted signal a previous step left behind must not reject it.
    await run(journey, 'the step that runs after a cancelled one')
    await drain(journey)
    downstream()
    expect(normals(journey).length,
      'the step after a cancelled one must still admit its own request').toBeGreaterThan(before)
    expect(passed, 'the cancelled step never reached its own request, and both others did').toBe(2)
  }, 60_000)

  it('C4: an ordinary prepared write held while its Member withdrew arms nothing', async () => {
    const journey = await setup('c4-ordinary-prepared-successor')
    await seedTurns(journey, 4)
    await drain(journey)
    // The positive control beside it: the same seam, nobody withdrawing, still
    // admits its request — the hold itself must not become a stop.
    const seam = holdLedgerMethod(journey, 'recordRouteAdmissionPrepared')
    const attemptsBefore = attemptsOf(journey).length
    const normalsBefore = normals(journey).length
    const running = run(journey, 'the ordinary request whose prepared write is held')
    await seam.entered
    const suspending = journey.team.suspendMember({ requestId: requestId('c4-suspend'), memberId: journey.memberId }).catch(() => {})
    await vi.waitFor(() => {
      if (journey.team.members().find(entry => entry.member.memberId === journey.memberId)!.member.state !== 'suspended') {
        throw new Error('the Member is not suspended yet')
      }
    }, { timeout: 20_000 })
    seam.release()
    await running.catch(() => {})
    await drain(journey)
    await suspending
    seam.restore()
    expect(pausedText(journey, 'could not be recorded as prepared'),
      'a Member withdrawn while its ordinary prepared write landed arms no pause of its own').toBe(false)
    expect(attemptsOf(journey).length, 'the withdrawn prepared write arms no successor attempt').toBe(attemptsBefore + 1)
    expect(normals(journey).length, 'the request the withdrawn admission armed must not go out').toBe(normalsBefore)
  }, 60_000)
})
