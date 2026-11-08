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

import { afterEach, describe, expect, it } from 'vitest'
import { LlmAdapter, createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { Context } from '@deepseek-ai/cordis'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { join } from 'node:path'
import { bootMemberHarness, requestId, textResponse, type MemberBootResult } from './helpers/member-boot.ts'
import { readSession } from './helpers/durable-reader.ts'
import type { AgentTeamMemberId, AgentTeamModelSelection } from '../src/types.ts'
import { migrationTransactionOf, surfaceBeforeCutOf } from '../src/member-route-admission.ts'

/** The output cap a route declares, which the request itself carries. */
const OUTPUT_CAP = 20_000

const harnesses: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of harnesses.splice(0).reverse()) {
    await harness.ctx.fiber.dispose().catch(() => {})
    await harness.dispose()
  }
})


/** Append one already-shaped event through the public Session API, whatever its surface intent. */
const appendRawEvent = (
  session: { append: unknown },
  type: string,
  data: unknown,
  intent: { readonly surfaceOp?: unknown; readonly sourceEventSeqs?: readonly number[] },
): void => {
  (session.append as (t: string, d: unknown, i?: unknown) => unknown)(type, data, intent)
}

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
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, true, 'sqlite')
  harnesses.push(harness)
  const added = await harness.ctx.agentTeam.addMember({
    requestId: requestId(tag), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [],
  })
  const agent = harness.ctx.agents.get(added.status.member.sessionId)!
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
    hostDefault === undefined ? undefined : { hostDefaultSelection: hostDefault })
  harnesses.push(harness)
  const status = harness.ctx.agentTeam.members()[0]!
  const agent = harness.ctx.agents.get(status.member.sessionId)!
  return { harness, adapter, team: harness.ctx.agentTeam, memberId: status.member.memberId, agent }
}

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
 *   F3  cold layer — same medium path, a span that carries a node created after
 *       the cut, so the summary's list disagrees with the pre-cut surface.
 */

describe('M05 rework: the transaction is proved against the rebuilt surface (F1/F2/F3)', () => {
  /** The shape the transaction proof reads off one attempt: identity, cut, turn, range. */
type ForgedView = Pick<RouteAttemptView, 'turn' | 'sessionCutoffSeq' | 'range'> & {
  readonly attempt: Pick<RouteAttemptView['attempt'], 'sessionId' | 'route' | 'fromRoute'>
}

/** A prepared migration attempt whose summary really failed: its Session holds no successful transaction yet. */
  const preparedAfterFailedSummary = async (tag: string): Promise<{ journey: Journey; prepared: RouteAttemptView }> => {
    const journey = await setup(tag)
    await seedTurns(journey, 4)
    await save(journey, { provider: 'mock', model: 'pinned' })
    journey.adapter.failCompactionWith = new Error('f2 the summary provider failed')
    // Refuse the ledger's own pause write as well: the failed transaction and the
    // Session events are real, so the attempt stays prepared and the proof below
    // has to decide from the Session alone.
    const table = journey.harness.storageDomain.get('agent_team')!.table('operations')
    const put = table.put.bind(table)
    ;(table as unknown as { put: (key: string, value: unknown) => Promise<void> }).put = async (key: string, value: unknown) => {
      if ((value as { kind?: unknown }).kind === 'team/route-admission-paused') {
        throw new Error('f2 refused the pause write')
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

/**
 * One tampered compaction transaction, appended to a real Member's durable
 * Session through the public persistence seam and then read back by a fresh
 * reader: a span the surface never held (F3), or a replacement that does not
 * immediately follow its summary (F2). The turn holding it is opened by the
 * tamper itself, so the stored log stays a legal stored Session.
 */
const tamperMedium = async (
  tag: string,
  options: { readonly interleave?: boolean; readonly postCutNode?: boolean },
): Promise<{ readonly root: string; readonly sessionId: string; readonly view: never }> => {
  const { journey, prepared } = await preparedAfterFailedSummary(tag)
  await journey.harness.ctx.sessions.flush(journey.agent.session)
  const root = await tearDown(journey)
  const span = surfaceBeforeCutOf(journey.agent.session, prepared.sessionCutoffSeq)!
  const from = span.indexOf(prepared.range!.startSeq)
  const to = span.indexOf(prepared.range!.endSeq)
  const realSpan = span.slice(from, to + 1)
  const turn = prepared.turn + 1
  const base = journey.agent.session.ownEvents().at(-1)!.seq + 1
  const events: { type: string; seq: number; time: number; data: unknown; surfaceOp?: unknown; sourceEventSeqs?: readonly number[] }[] = []
  const append = (type: string, data: unknown, extra?: { surfaceOp?: unknown; sourceEventSeqs?: readonly number[] }): number => {
    const seq = base + events.length
    events.push({ type, seq, time: Date.now(), data, ...(extra ?? {}) })
    return seq
  }
  append('turn/start', { turn })
  append('step/start', { turn, step: 1 })
  let listed = [...realSpan]
  if (options.postCutNode === true) {
    // A legitimate replacement of the span's middle node after the cut: the
    // surface the summary will run against now holds a new node there, so the
    // reader accepts a summary that lists it — while the attempt's range still
    // names the history the Session held before its cut.
    const middle = realSpan[Math.floor(realSpan.length / 2)]!
    const replaced = append('user/message', {
      content: [{ type: 'text', text: 'a legitimate later replacement' }],
      source: { kind: 'user' }, role: 'user', id: `tampered-post-cut-${tag}`,
    }, { surfaceOp: { op: 'replace', startSeq: middle, endSeq: middle }, sourceEventSeqs: [middle] })
    listed = realSpan.map(seq => (seq === middle ? replaced : seq))
  }
  const startSeq = append('compaction/start', { compactionId: `${tag}-transaction`, turn })
  const summarySeq = append('compaction/summary', {
    compactionId: `${tag}-transaction`,
    summary: [{ type: 'text', text: 'tampered checkpoint' }],
    shadowedRange: { start: prepared.range!.startSeq, end: prepared.range!.endSeq },
    shadowedSeqs: listed,
    shadowedTokenCount: 1,
    provider: 'mock',
    model: 'pinned',
  })
  if (options.interleave === true) append('session/title', { title: 'between the summary and its replacement', messageSeqs: [], source: { kind: 'user' } })
  append('user/message', {
    content: [{ type: 'text', text: 'tampered checkpoint' }],
    source: { kind: 'user' }, role: 'user', id: `tampered-${tag}`,
  }, {
    surfaceOp: { op: 'replace', startSeq: prepared.range!.startSeq, endSeq: prepared.range!.endSeq },
    sourceEventSeqs: [startSeq, summarySeq, ...listed],
  })
  append('compaction/end', { compactionId: `${tag}-transaction`, turn })
  append('step/end', { turn, step: 1 })
  append('turn/end', { turn, reason: { kind: 'completed' } })
  const ctx = new Context()
  try {
    await ctx.plugin(JsonlSessionPersistence, { root: join(root, 'sessions') })
    const persistence = ctx.get('sessionPersistence') as {
      open: (id: never, access: 'write') => Promise<{ append: (events: readonly unknown[]) => Promise<void>; flush: () => Promise<unknown>; close: () => Promise<void> }>
    }
    const handle = await persistence.open(prepared.attempt.sessionId as never, 'write')
    try {
      await handle.append(events as readonly unknown[])
      await handle.flush()
    } finally {
      await handle.close()
    }
  } finally {
    await ctx.fiber.dispose()
  }
  const view = {
    attempt: { route: { provider: 'mock', model: 'pinned' }, fromRoute: { provider: 'mock', model: 'mock' } },
    phase: 'migration',
    status: 'prepared',
    sessionCutoffSeq: base,
    turn,
    step: 1,
    range: { startSeq: prepared.range!.startSeq, endSeq: prepared.range!.endSeq },
  }
  return { root: join(root, 'sessions'), sessionId: String(prepared.attempt.sessionId), view: view as never }
}

  /** The events of the tampered transaction this attempt's Session will carry. */
  const forgedTransaction = (
    journey: Journey,
    prepared: ForgedView,
    options: { readonly span: readonly number[]; readonly compactionId: string; readonly interleave?: boolean },
  ): readonly unknown[] => {
    const session = journey.agent.session
    const startSeq = session.ownEvents().at(-1)!.seq + 1
    const summarySeq = startSeq + 1
    const compactionId = options.compactionId as never
    const events: unknown[] = [{
      type: 'compaction/start', seq: startSeq, time: Date.now(),
      data: { compactionId, turn: prepared.turn },
    }, {
      type: 'compaction/summary', seq: summarySeq, time: Date.now(),
      data: {
        compactionId,
        summary: [{ type: 'text', text: 'forged checkpoint' }],
        shadowedRange: { start: prepared.range!.startSeq, end: prepared.range!.endSeq },
        shadowedSeqs: [...options.span],
        shadowedTokenCount: 1,
        provider: 'mock',
        model: 'pinned',
      },
    }]
    if (options.interleave === true) {
      events.push({
        type: 'session/title', seq: summarySeq + 1, time: Date.now(),
        data: { title: 'between the summary and its replacement', messageSeqs: [], source: { kind: 'user' } },
      })
    }
    events.push({
      type: 'user/message', seq: events.length + startSeq, time: Date.now(),
      data: {
        content: [{ type: 'text', text: 'forged checkpoint' }],
        source: { kind: 'user' }, role: 'user', id: `forged-${options.compactionId}`,
      },
      surfaceOp: { op: 'replace', startSeq: prepared.range!.startSeq, endSeq: prepared.range!.endSeq },
      sourceEventSeqs: [startSeq, summarySeq, ...options.span],
    }, {
      type: 'compaction/end', seq: events.length + startSeq + 1, time: Date.now(),
      data: { compactionId, turn: prepared.turn },
    })
    return events
  }

  it('F1: a span naming a log-only event as a source node proves nothing (live layer)', async () => {
    const { journey, prepared } = await preparedAfterFailedSummary('f1-logonly-source')
    const events = journey.agent.session.ownEvents()
    const logOnly = events.find(event => event.type === 'step/start' || event.type === 'step/end')
    expect(logOnly).toBeDefined()
    const surface = surfaceBeforeCutOf(journey.agent.session, prepared.sessionCutoffSeq)
    expect(surface).toBeDefined()
    const from = surface!.indexOf(prepared.range!.startSeq)
    const span = [logOnly!.seq, ...surface!.slice(from)]
    for (const event of forgedTransaction(journey, prepared, { span, compactionId: 'f1-forged-transaction' })) {
      const typed = event as { readonly type: string; readonly data: unknown; readonly surfaceOp?: unknown; readonly sourceEventSeqs?: readonly number[] }
      appendRawEvent(journey.agent.session, typed.type, typed.data, {
        ...(typed.surfaceOp === undefined ? {} : { surfaceOp: typed.surfaceOp }),
        ...(typed.sourceEventSeqs === undefined ? {} : { sourceEventSeqs: typed.sourceEventSeqs }),
      })
    }
    await drain(journey)
    // The rebuilt surface holds no log-only event, so the span the summary names
    // is not the span this attempt compacted.
    expect(migrationTransactionOf(journey.agent.session, prepared as never)).toBeUndefined()
  })

  it('F2: a replacement that does not immediately follow its summary proves nothing (cold reader layer)', async () => {
    const tampered = await tamperMedium('f2-not-adjacent', { interleave: true })
    // A genuinely fresh reader over the durable medium restores the Session
    // successfully — and the proof still refuses the transaction, because the
    // replacement is not the event the engine commits a summary with.
    const restored = await readSession(tampered.root, tampered.sessionId as never)
    try {
      expect(restored.events.some((event: { type: string }) => event.type === 'compaction/summary')).toBe(true)
      expect(migrationTransactionOf({ ownEvents: () => restored.events as never }, tampered.view)).toBeUndefined()
    } finally {
      await restored.dispose()
    }
  })

  it('F3: a span carrying a node created after the cut proves nothing (cold reader layer)', async () => {
    const tampered = await tamperMedium('f3-post-cut-node', { postCutNode: true })
    const restored = await readSession(tampered.root, tampered.sessionId as never)
    try {
      expect(restored.events.some((event: { type: string }) => event.type === 'compaction/summary')).toBe(true)
      // The range endpoints are untouched and the summary's list is internally
      // consistent; the span simply is not the surface this Session held before
      // the cut, because it carries a node created after it.
      expect(migrationTransactionOf({ ownEvents: () => restored.events as never }, tampered.view)).toBeUndefined()
    } finally {
      await restored.dispose()
    }
  })
})
