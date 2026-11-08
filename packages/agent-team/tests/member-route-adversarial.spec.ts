/**
 * M05 adversarial journeys — the contract gaps the review axis reproduced
 * against `86d7263`, re-derived here by the author as this version's acceptance
 * gates. Every journey drives the real composition (the real Loader, the real
 * Member preset, sqlite ledger, JSONL Session, real Loader restarts); every
 * failure is a real throw, a real abort, or a real durable-write refusal at a
 * real site — never a synthetic stand-in for one.
 *
 * What each journey pins down:
 *   A1  a request header whose call never reached the adapter proves nothing:
 *       no applied, and lastActual keeps whatever a real request proved.
 *   A2  a second real successful normal that reuses its series' header (zero
 *       new headers) still closes by its own settlement and proves applied.
 *   A3  a real non-default-effort normal associates: the effort is proven from
 *       the active header the association names, never from a message source
 *       that carries only provider and model.
 *   A4  a real provider failure during a normal leaves durable unresolved
 *       evidence and blocks the next normal — in this process and after a cold
 *       restart alike.
 *   A5  a second normal never overtakes the first one's in-flight association
 *       writer: it waits for that writer's explicit outcome.
 *   A6  a cold restart re-derives applied from the durable association plus
 *       the settled request's own Session events, with no fresh model call.
 *   A7  an ordinary association never counts as a committed migration: a null
 *       target whose inherited default moves re-migrates after a cold restart.
 *   A8  a real durable-write refusal inside the association chain stops the
 *       Session with the attempt left unresolved — injected at the storage
 *       table's own put, not by replacing the ledger's method.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { LlmAdapter, createUserMessage, type GenerateOptions, type ReasoningEffortId, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { bootMemberHarness, requestId, textResponse, waitFor, type MemberBootResult } from './helpers/member-boot.ts'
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
  readonly turn: number
  readonly step: number
  readonly settlementType?: string
  readonly settlementSeq?: number
  readonly headerSeq?: number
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

/** The observable adapter these journeys drive: windows, efforts, failures, one held dispatch. */
class AdversaryAdapter extends LlmAdapter {
  reasoningEfforts: readonly string[] | undefined = undefined
  readonly requests: GenerateOptions[] = []
  readonly windows = new Map<string, number>()
  /** When set, the next `stream` call throws this instead of answering. */
  failWith: unknown = undefined
  /** When set, the next `prepareCall` awaits until `release()` — the held dispatch seam. */
  holdResolve: ((release: () => void) => void) | undefined = undefined
  /** When set, the next `stream` awaits this once it has started — the mid-stream seam. */
  holdStream: Promise<void> | undefined = undefined
  /** Called once the next `stream` has started, for a cancel issued from inside it. */
  onStreamStart: (() => void) | undefined = undefined
  private releaseResolve: (() => void) | undefined = undefined
  private readonly responses: StreamChunk[][] = []

  override resolveModel(provider: string, model: string) {
    const window = this.windows.get(model)
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      ...(window === undefined ? {} : { context: { contextWindow: window } }),
      // The route's own output cap, which the loop carries into the request.
      defaultMaxTokens: OUTPUT_CAP,
      ...(this.reasoningEfforts === undefined ? {} : { reasoning: { efforts: this.reasoningEfforts.map(id => ({ id: id as ReasoningEffortId, name: id })) } }),
    })
  }

  override async prepareCall(provider: string, model: string, signal?: AbortSignal) {
    if (this.holdResolve !== undefined) {
      const hold = this.holdResolve
      this.holdResolve = undefined
      await new Promise<void>(resolve => {
        this.releaseResolve = resolve
        hold(resolve)
      })
    }
    return super.prepareCall(provider, model, signal)
  }

  release(): void {
    this.releaseResolve?.()
    this.releaseResolve = undefined
  }

  enqueue(response: StreamChunk[]): void {
    this.responses.push(response)
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    if (this.onStreamStart !== undefined) {
      const started = this.onStreamStart
      this.onStreamStart = undefined
      started()
    }
    if (this.holdStream !== undefined) {
      const held = this.holdStream
      this.holdStream = undefined
      // The seam honors the abort contract every real adapter honors: a cancel
      // ends the stream instead of pinning it on a promise nobody resolves.
      const aborted = new Promise<'aborted'>(resolve => {
        const signal = options.signal
        if (signal === undefined) return
        if (signal.aborted) { resolve('aborted'); return }
        signal.addEventListener('abort', () => { resolve('aborted') }, { once: true })
      })
      if (await Promise.race([held.then(() => 'held' as const), aborted]) === 'aborted') return
    }
    if (this.failWith !== undefined) throw this.failWith
    const response = this.responses.shift()
    if (response === undefined) throw new Error('AdversaryAdapter response queue is empty')
    yield* response
  }
}

interface Journey {
  readonly harness: MemberBootResult
  readonly adapter: AdversaryAdapter
  readonly team: MemberBootResult['ctx']['agentTeam']
  readonly memberId: AgentTeamMemberId
  readonly agent: NonNullable<ReturnType<MemberBootResult['ctx']['agents']['get']>>
}

const setup = async (tag: string, realCompaction = true): Promise<Journey> => {
  const adapter = new AdversaryAdapter()
  adapter.windows.set('mock', 320_000).set('pinned', 320_000)
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, realCompaction, 'sqlite')
  harnesses.push(harness)
  const added = await harness.ctx.agentTeam.addMember({
    requestId: requestId(tag), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [],
  })
  const agent = harness.ctx.agents.get(added.status.member.sessionId)!
  expect(agent).toBeDefined()
  return { harness, adapter, team: harness.ctx.agentTeam, memberId: added.status.member.memberId, agent }
}

/**
 * Drive one turn and keep the adapter's queue fed. One followup really costs
 * several ordinary requests: the Member's own model-change notice and time
 * context each drive their own turn. A dry queue is a real provider failure,
 * which §17.3 leaves unresolved — so a journey that does not mean to test one
 * must feed it, and the journeys that do set `failWith` explicitly.
 */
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
  // A fresh requestId each time: the identity check precedes the version fence,
  // so a reused id with a changed payload answers conflict, not acceptance.
  saveCounter += 1
  const answer = await journey.team.submitMemberModelTarget({
    requestId: requestId(`adversary-save-${saveCounter}`), memberId: journey.memberId,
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
  const adapter = new AdversaryAdapter()
  adapter.windows.set('mock', 320_000).set('pinned', 320_000)
  const harness = await bootMemberHarness(adapter, 'jsonl', { root }, true, 'sqlite',
    hostDefault === undefined ? undefined : { hostDefaultSelection: hostDefault })
  harnesses.push(harness)
  const status = harness.ctx.agentTeam.members()[0]!
  const agent = harness.ctx.agents.get(status.member.sessionId)!
  return { harness, adapter, team: harness.ctx.agentTeam, memberId: status.member.memberId, agent }
}

describe('M05 adversarial journeys', () => {
  it('B1: a zero-send header never becomes the actual route, so a target change after it does not fake a migration', async () => {
    const journey = await setup('b1-stale-header')
    await save(journey, { provider: 'mock', model: 'pinned' })
    // A header the request never completed: cancel at the header, as A1 does.
    const off = journey.harness.ctx.on('session/event', (session, event) => {
      if (session === journey.agent.session && event.type === 'request/header') journey.agent.cancel({ kind: 'user' })
    })
    await run(journey, 'the request that never runs')
    off()
    await drain(journey)
    // No real request ran, so this Session has no actual route at all.
    expect(projection(journey).lastActual).toBeNull()
    // A different target now: the gate must not read the dead header as the
    // actual route and fake a migration it cannot summarize.
    await save(journey, { provider: 'mock', model: 'mock' }, 1)
    await run(journey, 'the first real request')
    await drain(journey)
    expect(normals(journey).at(-1)).toMatchObject({ model: 'mock' })
    expect(projection(journey).application.kind).not.toBe('paused')
  })

  it('B2: cancelling while the predecessor writer is held releases this admission instead of pinning it', async () => {
    const journey = await setup('b2-cancel-drain')
    await save(journey, { provider: 'mock', model: 'pinned' })
    const held = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let first = true
    const off = journey.harness.ctx.on('session/flush', session => {
      if (session !== journey.agent.session || !first) return
      first = false
      held.resolve()
      return release.promise
    })
    try {
      await run(journey, 'first')
      await held.promise
      // Start a second turn — it waits for the held writer — and cancel it: the
      // wait must be interruptible, so the Agent reaches idle.
      journey.adapter.enqueue(textResponse('cancelled answer'))
      journey.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'cancelled while waiting' }], source: { kind: 'user' } }))
      await new Promise(resolve => { setTimeout(resolve, 200) })
      journey.agent.cancel({ kind: 'user' })
      await journey.agent.whenIdle()
      expect(journey.agent.status).toBe('idle')
    } finally {
      release.resolve()
      off()
      await journey.agent.whenIdle()
      await drain(journey)
    }
  })

  it('B3: a cold boot completes a migration whose Session transaction is durable but whose ledger commit was refused', async () => {
    const journey = await setup('b3-cold-commit')
    await seedTurns(journey, 4)
    await save(journey, { provider: 'mock', model: 'pinned' })
    // Refuse every route record the ledger would write for this migration — the
    // completion and the pause alike: the compaction and the Session flush are
    // real and land, so only the ledger's own words are missing.
    const table = journey.harness.storageDomain.get('agent_team')!.table('operations')
    const put = table.put.bind(table)
    ;(table as unknown as { put: (key: string, value: unknown) => Promise<void> }).put = async (key: string, value: unknown) => {
      const kind = (value as { kind?: unknown }).kind
      if (kind === 'team/route-migration-committed' || kind === 'team/route-admission-paused') {
        throw new Error('b3 refused the migration route records')
      }
      return put(key, value)
    }
    await run(journey, 'migrate')
    await drain(journey)
    ;(table as unknown as { put: typeof put }).put = put
    // The original Session holds the real compaction transaction: one marker pair.
    const markers = journey.agent.session.ownEvents().filter(event => event.type === 'compaction/start' || event.type === 'compaction/end')
    expect(markers.length).toBeGreaterThanOrEqual(2)
    const root = await tearDown(journey)

    const cold = await coldBoot(root)
    // The cold boot claims the durable transaction instead of pausing over it:
    // the migration is complete on the medium, so the next normal runs on it.
    await run(cold, 'the first real request after the cold boot', 4)
    await drain(cold)
    expect(attemptsOf(cold).filter(view => view.status === 'committed')).toHaveLength(1)
    expect(normals(cold).at(-1)).toMatchObject({ model: 'pinned' })
    expect(projection(cold).application.kind).not.toBe('paused')
  })

  it('B4: a cancelled turn whose summary already reached the adapter stops the next normal', async () => {
    const journey = await setup('b4-cancel-effect')
    await seedTurns(journey, 4)
    await save(journey, { provider: 'mock', model: 'pinned' })
    // The migration's summary request reaches the real adapter and is then
    // cancelled: the external effect is already unknown, so the Session may not
    // send a second summary or walk past the unclosed attempt.
    // The cancel is issued from inside the summary's own stream, so the request
    // is genuinely in flight when the turn is cancelled.
    journey.adapter.onStreamStart = () => { journey.agent.cancel({ kind: 'user' }) }
    // The stream stays in flight until the cancel's abort resolves it, so the
    // request really is mid-adapter when the turn is cancelled.
    journey.adapter.holdStream = new Promise<void>(() => { /* never resolved: the abort ends it */ })
    const turn = (async () => {
      journey.adapter.enqueue(textResponse('never completed'))
      journey.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'migrate and cancel' }], source: { kind: 'user' } }))
      await journey.agent.whenIdle()
    })()
    await turn
    await drain(journey)
    const summaries = compactions(journey).length
    const normalsBefore = normals(journey).length
    // Exactly one summary ever went out: the cancelled one, and no second.
    await run(journey, 'the normal after the cancelled summary')
    await drain(journey)
    expect(compactions(journey)).toHaveLength(summaries)
    expect(normals(journey)).toHaveLength(normalsBefore)
    expect(projection(journey).application.kind).toBe('paused')
  })

  it('B5: the final normal is verified against the request\'s own output cap, not a fixed reserve', async () => {
    const journey = await setup('b5-output-cap')
    // The new route's window is far below the request's own output cap, so the
    // migration's summary rides the still-approved old route and the normal that
    // follows it cannot fit: the final re-verification must refuse it.
    journey.adapter.windows.set('pinned', 8_000)
    await seedTurns(journey, 4)
    await save(journey, { provider: 'mock', model: 'pinned' })
    const normalsBefore = normals(journey).length
    const before = journey.adapter.requests.length
    await run(journey, 'migrate')
    // The summary ran on a route that could meter it...
    expect(compactions(journey)).toHaveLength(1)
    expect(journey.adapter.requests.length).toBeGreaterThan(before)
    // ...and the normal that follows it never went out on a route whose window
    // cannot hold the request's own output allowance.
    await run(journey, 'the normal whose output cap cannot fit', 4)
    await drain(journey)
    expect(normals(journey)).toHaveLength(normalsBefore)
    expect(projection(journey).application.kind).toBe('paused')
    expect(JSON.stringify(projection(journey).application)).toContain('exceeds the frozen route')
  })


  it('A1: a header whose request never reached the adapter proves nothing', async () => {
    const journey = await setup('a1-header-cancel')
    await save(journey, { provider: 'mock', model: 'pinned' })
    // Cancel for real at the moment the request header lands: the header is a
    // complete configuration record, but no call ever reaches the adapter.
    const off = journey.harness.ctx.on('session/event', (session, event) => {
      if (session === journey.agent.session && event.type === 'request/header') journey.agent.cancel({ kind: 'user' })
    })
    await run(journey, 'the request that never runs')
    off()
    await drain(journey)
    expect(journey.adapter.requests).toHaveLength(0)
    const read = projection(journey)
    expect(read.application.kind, 'a header is not a request').not.toBe('applied')
    expect(read.lastActual, 'a zero-call header never rewrites the actual').toBeNull()
  })

  it('A2: a reused-series header with zero new headers still closes and proves applied', async () => {
    // Zero priced input keeps the normal output clamp constant, so the second
    // request reuses its series' header: the second call appends none.
    const journey = await setup('a2-reused-header', false)
    await save(journey, { provider: 'mock', model: 'pinned' })
    await run(journey, 'first')
    await drain(journey)
    const cutoff = journey.agent.session.seq
    await run(journey, 'second')
    await drain(journey)
    expect(journey.agent.session.ownEvents().filter(event => event.seq >= cutoff && event.type === 'request/header')).toHaveLength(0)
    expect(normals(journey)).toHaveLength(2)
    // Both normals closed by their own settlements, and each association names
    // the active header it ran under — a headerSeq, not an omitted field.
    const attempts = attemptsOf(journey)
    expect(attempts.every(view => view.status === 'associated')).toBe(true)
    expect(attempts.every(view => Number.isSafeInteger(view.headerSeq))).toBe(true)
    expect(projection(journey).application.kind).toBe('applied')
  })

  it('A3: a real non-default-effort normal associates through the header it names', async () => {
    const journey = await setup('a3-effort')
    const resolveModel = journey.adapter.resolveModel.bind(journey.adapter)
    journey.adapter.resolveModel = async (provider: string, model: string) => ({
      ...await resolveModel(provider, model),
      reasoning: { efforts: [{ id: 'high' as ReasoningEffortId, name: 'high' }] },
    })
    await save(journey, { provider: 'mock', model: 'pinned', reasoningEffort: 'high' as never })
    await run(journey, 'the high-effort normal')
    await drain(journey)
    // The request really ran and its admission closed by its own settlement;
    // the effort is proven from the active header, not from the message source.
    const attempts = attemptsOf(journey)
    expect(attempts.every(view => view.status === 'associated')).toBe(true)
    expect(attempts.every(view => Number.isSafeInteger(view.headerSeq))).toBe(true)
    expect(projection(journey).application.kind).toBe('applied')
    expect(projection(journey).lastActual).toEqual({ provider: 'mock', model: 'pinned', reasoningEffort: 'high' })
  })

  it('A4: a real provider failure during a normal leaves unresolved evidence and blocks the next normal', async () => {
    const journey = await setup('a4-failure')
    await save(journey, { provider: 'mock', model: 'pinned' })
    journey.adapter.failWith = new Error('adversary injected real provider failure')
    await run(journey, 'the failing normal')
    await drain(journey)
    expect(attemptsOf(journey).some(view => view.status === 'prepared')).toBe(true)
    const before = journey.adapter.requests.length
    journey.adapter.failWith = undefined
    await run(journey, 'the normal after the failure')
    await drain(journey)
    expect(journey.adapter.requests, 'no normal runs after a real failure').toHaveLength(before)
    const read = projection(journey)
    expect(read.application.kind).toBe('paused')
    expect(read.application).toMatchObject({ detail: expect.stringContaining('adversary injected real provider failure') })
    // The failure is not an effect-before-stop: nothing was recorded stopped.
    expect(attemptsOf(journey).filter(view => view.status === 'stopped')).toHaveLength(0)

    // The same guard holds cold: a normal shutdown, then the original mediums
    // replayed — the unresolved evidence survives and still blocks a normal.
    const root = await tearDown(journey)
    const cold = await coldBoot(root)
    await run(cold, 'the normal after the cold restart')
    await drain(cold)
    expect(cold.adapter.requests, 'the cold Session admits no normal over an unresolved failure').toHaveLength(0)
    expect(projection(cold).application.kind).toBe('paused')
  })

  it('A5: a second normal waits for the first association writer instead of overtaking it', async () => {
    const journey = await setup('a5-writer-window')
    await save(journey, { provider: 'mock', model: 'pinned' })
    // Hold the first association chain inside its real Session flush.
    const held = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let first = true
    const off = journey.harness.ctx.on('session/flush', session => {
      if (session !== journey.agent.session || !first) return
      first = false
      held.resolve()
      return release.promise
    })
    try {
      await run(journey, 'first')
      await held.promise
      // Start the second turn without waiting for it: the gate holds its
      // admission while the predecessor writer is unsettled, so the turn stays
      // running with exactly one ordinary request on the adapter.
      journey.adapter.enqueue(textResponse('second normal answer'))
      journey.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'second while the predecessor writer is held' }], source: { kind: 'user' } }))
      await waitFor(() => journey.agent.status === 'running' && normals(journey).length === 1 ? 'held' : undefined, 5_000)
      expect(journey.adapter.requests, 'the second normal waits for the first writer').toHaveLength(1)
    } finally {
      release.resolve()
      off()
      await journey.agent.whenIdle()
      await drain(journey)
    }
    expect(normals(journey)).toHaveLength(2)
    const attempts = attemptsOf(journey)
    expect(attempts.filter(view => view.status === 'associated').length).toBeGreaterThanOrEqual(2)
  })

  it('A6: a cold restart re-derives applied without a fresh model call', async () => {
    const journey = await setup('a6-cold-applied')
    await save(journey, { provider: 'mock', model: 'pinned' })
    await run(journey, 'first')
    await drain(journey)
    expect(projection(journey).application.kind).toBe('applied')
    const root = await tearDown(journey)
    const cold = await coldBoot(root)
    // No model call happens on the cold boot: the proof is re-derived from the
    // durable association plus the settled request's own Session events.
    const read = projection(cold)
    expect(cold.adapter.requests).toHaveLength(0)
    expect(read.application.kind).toBe('applied')
    expect(read.lastActual).toEqual({ provider: 'mock', model: 'pinned' })
    expect(attemptsOf(cold).every(view => view.status === 'associated')).toBe(true)
  })

  it('A7: a moved inherited default re-migrates instead of reusing an ordinary association', async () => {
    const journey = await setup('a7-inherit-cold')
    // Four real large-history normals under the inherited default: ordinary
    // associations at version 0, none of them a migration.
    for (let index = 0; index < 4; index += 1) await run(journey, `seed ${index} ${'e'.repeat(24_000)}`)
    await drain(journey)
    expect(attemptsOf(journey).filter(view => view.status === 'committed')).toHaveLength(0)
    const root = await tearDown(journey)

    // The inherited default moves while the Member keeps the same Session and
    // the same version: a real route change that must migrate.
    const cold = await coldBoot(root, { provider: 'mock', model: 'pinned' })
    await run(cold, 'inherit the changed default')
    await drain(cold)
    expect(compactions(cold), 'the real route change migrates').toHaveLength(1)
    expect(compactions(cold).at(-1)).toMatchObject({ model: 'pinned' })
    expect(normals(cold), 'nothing sends before the migration commits').toHaveLength(0)
    await run(cold, 'run on the migrated route')
    await drain(cold)
    // The migrated route's own normal really ran. A null target projects idle by
    // M04's vocabulary — there is no pinned version to apply — and the route the
    // real request ran on is still the proven one.
    expect(normals(cold).at(-1)).toMatchObject({ model: 'pinned' })
    expect(projection(cold).application.kind).toBe('idle')
    expect(projection(cold).lastActual).toEqual({ provider: 'mock', model: 'pinned' })
    const committed = attemptsOf(cold).filter(view => view.status === 'committed')
    expect(committed).toHaveLength(1)
    expect(committed[0]).toMatchObject({
      attempt: { targetVersion: 0, route: { provider: 'mock', model: 'pinned' }, fromRoute: { provider: 'mock', model: 'mock' } },
    })
  })

  it('B6: a committed label this Session cannot prove re-migrates instead of resuming over it', async () => {
    const journey = await setup('b6-unproven-label')
    await seedTurns(journey, 4)
    // The durable actual is proven by a real settled request on the old route,
    // so the route change below really migrates rather than opening a first.
    expect(projection(journey).lastActual).toEqual({ provider: 'mock', model: 'mock' })
    await save(journey, { provider: 'mock', model: 'pinned' })
    await run(journey, 'migrate')
    await drain(journey)
    // The real transaction: one marker pair on the Session, one label naming it.
    const markers = journey.agent.session.ownEvents().filter(event => event.type === 'compaction/start' || event.type === 'compaction/end')
    expect(markers).toHaveLength(2)
    const committed = attemptsOf(journey).filter(view => view.status === 'committed')
    expect(committed).toHaveLength(1)
    const proven = { compactionId: committed[0]!.compactionId!, startSeq: committed[0]!.startSeq!, endSeq: committed[0]!.endSeq! }
    expect(markers.map(marker => marker.seq)).toEqual([proven.startSeq, proven.endSeq])
    // A label whose transaction this Session does not hold — the state a ledger
    // replayed over a medium that lost its compaction, or a hand-written record,
    // produces. Both records land at the ledger's own storage table, the same
    // site B3 refuses at, and replay through the ledger's own validators.
    const table = journey.harness.storageDomain.get('agent_team')!.table('operations')
    const envelope = [...table.entries()].map(([, value]) => value as unknown as {
      readonly sequence: number; readonly operationId: string; readonly requestId: string
      readonly previousOperationId: string | null; readonly occurredAt: string; readonly actor: unknown
    }).sort((left, right) => right.sequence - left.sequence)[0]!
    const forgedId = 'attempt:b6-forged'
    // The forged attempt opens before the real transaction and claims a range of
    // its own, so both records replay through the ledger's own validators.
    const cutoff = 0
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
    const forgedAttempt = {
      attemptId: forgedId, memberId: committed[0]!.attempt.memberId, sessionId: journey.agent.session.id,
      targetVersion: committed[0]!.attempt.targetVersion, receiptRef: committed[0]!.attempt.receiptRef,
      intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      fromRoute: { provider: 'mock', model: 'mock' },
    }
    await write(1, 'team/route-admission-prepared', {
      attempt: forgedAttempt,
      workspaceId: journey.harness.workspaceId,
      phase: 'migration', sessionCutoffSeq: cutoff, turn: 0, step: 0,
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

    const cold = await coldBoot(root)
    // The newest label for this exact from/to pair names a transaction this
    // Session does not hold, so it is not a claim: the next real normal migrates
    // again, on the real medium, rather than resuming over it.
    const labels = attemptsOf(cold).filter(view => view.status === 'committed')
    expect(labels).toHaveLength(2)
    expect(labels.at(-1)!.compactionId).toBe('b6-forged-transaction')
    expect(cold.agent.session.ownEvents().some(event => event.type === 'compaction/start'
      && (event.data as { readonly compactionId?: unknown }).compactionId === 'b6-forged-transaction')).toBe(false)
    const normalsBefore = normals(cold).length
    await run(cold, 'the normal after the unproven label')
    await drain(cold)
    // A real second migration ran: this Host's own one summary, one more marker
    // pair, and no normal went out on the unproven claim.
    expect(compactions(cold)).toHaveLength(1)
    expect(normals(cold)).toHaveLength(normalsBefore)
    const claimed = attemptsOf(cold).filter(view => view.status === 'committed')
    expect(claimed).toHaveLength(3)
    const transaction = { compactionId: claimed.at(-1)!.compactionId! }
    expect(cold.agent.session.ownEvents().some(event => event.type === 'compaction/start'
      && (event.data as { readonly compactionId?: unknown }).compactionId === transaction.compactionId)).toBe(true)
    // The migration it re-ran closes this route change for good: the next normal
    // really runs on the frozen route and applies the accepted target.
    // The first settled normal on the migrated route closes the whole route
    // change, and the turns it wakes (the model-change notice, the time context)
    // each need their own answer: a dry queue is a real provider failure.
    await run(cold, 'run on the migrated route', 8)
    await drain(cold)
    expect(normals(cold).at(-1)).toMatchObject({ model: 'pinned' })
    expect(projection(cold).application.kind).toBe('applied')
  })

  it('A8: a real durable-write refusal inside the association chain stops the Session', async () => {
    const journey = await setup('a8-durable-write')
    await save(journey, { provider: 'mock', model: 'pinned' })
    await run(journey, 'first')
    await drain(journey)
    // Refuse one real durable write at the storage table's own put — the exact
    // site the ledger writer commits through, not a replaced method.
    const table = journey.harness.storageDomain.get('agent_team')!.table('operations')
    const put = table.put.bind(table)
    let refused = false
    ;(table as unknown as { put: (key: string, value: unknown) => Promise<void> }).put = async (key: string, value: unknown) => {
      // Refuse the durable write of the association record itself: the exact
      // write the ledger commits through, not a replaced method above it.
      const kind = (value as { kind?: unknown }).kind
      if (!refused && kind === 'team/route-request-associated') {
        refused = true
        throw new Error('adversary refused the durable put')
      }
      return put(key, value)
    }
    await run(journey, 'the normal whose association cannot be recorded')
    await drain(journey)
    ;(table as unknown as { put: typeof put }).put = put
    // The request went out; proving it durably failed, so the Session stops.
    const read = projection(journey)
    expect(read.application.kind).toBe('paused')
    expect(read.application).toMatchObject({ detail: expect.stringContaining('adversary refused the durable put') })
    const attempts = attemptsOf(journey)
    expect(attempts.filter(view => view.status === 'stopped')).toHaveLength(0)
    expect(attempts.filter(view => view.status === 'paused' && view.stage === 'commit-unknown').length).toBeGreaterThanOrEqual(1)
    const before = journey.adapter.requests.length
    await run(journey, 'the normal after the refused write')
    await drain(journey)
    expect(journey.adapter.requests, 'the latched Session admits no further normal').toHaveLength(before)
  })
})
