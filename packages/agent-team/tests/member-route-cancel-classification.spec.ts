import { originSessionFor } from './helpers/member-session.ts'
/**
 * M05 fourth-round rework journeys — cancelling a normal is classified by what
 * its own request really did (§18.1), never by the phase it ran in or by the
 * label its turn ended with. These are the two counter-examples the review axis
 * built against `dd0cf31` (a cancelled normal that had already reached the
 * adapter resumed and sent again, live and after a cold restart) plus the
 * positive that keeps a cancelled session usable when its provider text was
 * really received.
 *
 * What each journey pins down:
 *   C1  a normal whose request reached the adapter and was cancelled leaves
 *       durable evidence of that effect, and the next input is stopped — live,
 *       with zero new calls and the input kept.
 *   C2  the same over a cold restart: the next input still sends nothing, and the
 *       Session stops instead of resuming over an unprovable admission.
 *   C3  a cancel that kept the provider text it had already received is an
 *       execution, not a loss: the text is durable, the admission associates by
 *       its own facts, and the Session keeps admitting normals.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { LlmAdapter, createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { bootMemberHarness, requestId, textResponse, type MemberBootResult } from './helpers/member-boot.ts'
import type { AgentTeamMemberId } from '../src/types.ts'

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
  readonly stage?: string
  readonly attempt: { readonly attemptId: string; readonly route: { provider: string; model: string } }
}

/** The observable adapter: one held stream, an abort-aware seam, and a prefix option. */
class CancelAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  private readonly responses: StreamChunk[][] = []
  /** Called once the next stream has started, for a cancel issued from inside it. */
  onStreamStart: (() => void) | undefined = undefined
  /** Called once the next stream has sent its whole prefix, for a cancel issued after it. */
  onPrefixSent: (() => void) | undefined = undefined
  /** When set, the next prepareCall holds until the abort ends it — the seam before any stream starts. */
  holdPrepare: boolean = false
  /** Called once the next prepareCall is held, for a cancel issued from inside it. */
  onPrepareHeld: (() => void) | undefined = undefined
  /** When set, the next stream holds after its prefix until the abort ends it. */
  holdStream: boolean = false
  /** The chunks the held stream sends before it holds, whatever the queue holds. */
  pendingPrefix: StreamChunk[] | undefined = undefined

  override resolveModel(provider: string, model: string) {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 320_000 }, defaultMaxTokens: OUTPUT_CAP })
  }

  enqueue(response: StreamChunk[]): void { this.responses.push(response) }

  override async prepareCall(provider: string, model: string, signal?: AbortSignal) {
    if (this.holdPrepare) {
      this.holdPrepare = false
      if (this.onPrepareHeld !== undefined) {
        const held = this.onPrepareHeld
        this.onPrepareHeld = undefined
        held()
      }
      // The seam honors the abort contract every real adapter honors: a cancel
      // ends the preparation instead of pinning it on a promise nobody resolves.
      const aborted = new Promise<'aborted'>(resolve => {
        if (signal === undefined) return
        if (signal.aborted) { resolve('aborted'); return }
        signal.addEventListener('abort', () => { resolve('aborted') }, { once: true })
      })
      if (await Promise.race([Promise.resolve('held' as const), aborted]) === 'aborted') throw new Error('prepareCall cancelled')
    }
    return super.prepareCall(provider, model, signal)
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    if (this.onStreamStart !== undefined) {
      const started = this.onStreamStart
      this.onStreamStart = undefined
      started()
    }
    if (this.holdStream) {
      this.holdStream = false
      if (this.pendingPrefix !== undefined) {
        const prefix = this.pendingPrefix
        this.pendingPrefix = undefined
        yield* prefix
        // The prefix the provider had already sent is on the wire: the cancel
        // that follows it is the one that keeps that text.
        if (this.onPrefixSent !== undefined) {
          const sent = this.onPrefixSent
          this.onPrefixSent = undefined
          sent()
        }
      }
      // The seam honors the abort contract every real adapter honors: a cancel
      // ends the stream instead of pinning it on a promise nobody resolves.
      const aborted = new Promise<'aborted'>(resolve => {
        const signal = options.signal
        if (signal === undefined) return
        if (signal.aborted) { resolve('aborted'); return }
        signal.addEventListener('abort', () => { resolve('aborted') }, { once: true })
      })
      if (await Promise.race([Promise.resolve('held' as const), aborted]) === 'aborted') return
    }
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
  readonly adapter: CancelAdapter
  readonly team: MemberBootResult['ctx']['agentTeam']
  readonly memberId: AgentTeamMemberId
  readonly agent: NonNullable<ReturnType<MemberBootResult['ctx']['agents']['get']>>
}

const setup = async (tag: string, root?: string): Promise<Journey> => {
  const adapter = new CancelAdapter()
  const harness = await bootMemberHarness(adapter, 'jsonl', root === undefined ? undefined : { root }, true, 'sqlite')
  harnesses.push(harness)
  const added = root === undefined
    ? await harness.ctx.agentTeam.addMember({
      requestId: requestId(tag), workspaceId: harness.workspaceId,
      handle: tag, description: '', presetId: 'team-member', projectRefs: [],
    })
    : undefined
  const status = added === undefined ? harness.ctx.agentTeam.members()[0]! : { member: { memberId: added.status.member.memberId, sessionId: originSessionFor(harness.ctx.agentTeam, added.status.member) } }
  const agent = harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, status.member))!
  return { harness, adapter, team: harness.ctx.agentTeam, memberId: status.member.memberId, agent }
}

/** Drive one turn and keep the queue fed: a dry queue is a real provider failure. */
const run = async (journey: Journey, text: string, answers = 4): Promise<void> => {
  for (let index = 0; index < answers; index += 1) journey.adapter.enqueue(textResponse(`reply to ${text} (${index})`))
  journey.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  await journey.agent.whenIdle()
}

const attemptsOf = (journey: Journey): readonly RouteAttemptView[] =>
  [...(journey.team as unknown as { requireLedger(): { routeAttemptStates(): Map<string, RouteAttemptView> } }).requireLedger().routeAttemptStates().values()]

const normals = (journey: Journey): readonly GenerateOptions[] => journey.adapter.requests.filter(request => request.purpose !== 'compaction')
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

/** A settled normal first, so the Session has a proven actual route. */
const settleOne = async (journey: Journey): Promise<void> => {
  await run(journey, 'first', 6)
  await drain(journey)
  expect(projection(journey).lastActual).toEqual({ provider: 'mock', model: 'mock' })
}

/** A provider prefix with no finish chunk: one completed text block a stream had already sent. */
const prefixResponse = (text: string): StreamChunk[] => [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text },
  { type: 'block-end', index: 0, block: { type: 'text', text } },
]

/** Cancel a normal from inside its own stream, so the request is really in flight. */
const cancelInFlight = async (journey: Journey, text: string, prefix?: string): Promise<void> => {
  journey.adapter.holdStream = true
  if (prefix === undefined) {
    // No prefix: the cancel fires from inside the stream itself, before any
    // provider text exists.
    journey.adapter.onStreamStart = () => { journey.agent.cancel({ kind: 'user' }) }
    journey.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
    await journey.agent.whenIdle()
    await drain(journey)
    return
  }
  // With a prefix, the cancel waits until the provider text is really sent.
  journey.adapter.onPrefixSent = () => { journey.agent.cancel({ kind: 'user' }) }
  journey.adapter.pendingPrefix = prefixResponse(prefix)
  journey.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  await journey.agent.whenIdle()
  await drain(journey)
}

describe('M05 rework: a cancelled normal that reached the adapter stops the Session (C1/C2)', () => {
  it('C1: the next input sends nothing live, and the Session pauses', async () => {
    const journey = await setup('c1-cancel-empty')
    await settleOne(journey)
    // The request reaches the real adapter and is then cancelled from inside its
    // own stream: the external effect is already unknown.
    await cancelInFlight(journey, 'the cancelled normal')
    const before = journey.adapter.requests.length
    // The Session holds the durable facts of that effect: the attempt the loop
    // opened for it, and the turn the cancel ended.
    const attemptEvent = journey.agent.session.ownEvents().find(event => event.type === 'assistant/attempt')
    expect(attemptEvent).toBeDefined()
    expect(journey.agent.session.ownEvents().some(event => event.type === 'turn/end'
      && (event.data as { readonly reason?: { readonly kind?: unknown } }).reason?.kind === 'aborted')).toBe(true)
    // The admission it ran under is durably paused under its own identity: an
    // outcome nobody can prove is a stop, not a resumed normal.
    const stopped = attemptsOf(journey).filter(view => view.status === 'paused')
    expect(stopped).toHaveLength(1)
    expect(String(stopped[0]!.stage)).toBe('commit-unknown')
    const normalsBefore = normals(journey).length
    // The next input is stopped before any effect: no new call of any kind.
    await run(journey, 'the normal after the cancelled one', 6)
    await drain(journey)
    expect(journey.adapter.requests).toHaveLength(before)
    expect(normals(journey)).toHaveLength(normalsBefore)
    const application = projection(journey).application
    expect(application.kind).toBe('paused')
    expect(String((application as { detail?: unknown }).detail)).toContain('cannot be proven')
    // The input itself is untouched: the same message identity this turn carried
    // is still the Session's own durable fact, so an explicit recovery finds the
    // very input the cancelled turn held — nothing was cleared to make room.
    const carried = journey.agent.session.ownEvents().find(event => event.type === 'user/message'
      && JSON.stringify(event.data).includes('the cancelled normal'))
    expect(carried).toBeDefined()
    const carriedId = (carried!.data as { readonly id?: unknown }).id
    expect(typeof carriedId).toBe('string')
    expect(journey.agent.session.ownEvents().filter(event => event.type === 'user/message'
      && (event.data as { readonly id?: unknown }).id === carriedId)).toHaveLength(1)
  })

  it('C2: the same over a cold restart — no call, and the stop re-derived', async () => {
    const journey = await setup('c2-cancel-cold')
    await settleOne(journey)
    await cancelInFlight(journey, 'the cancelled normal')
    const root = await tearDown(journey)

    const cold = await setup('c2-cold', root)
    const application = projection(cold).application
    expect(application.kind).toBe('paused')
    // The cold reader re-derives the stop from the durable Session, and sends
    // nothing to prove it.
    const before = cold.adapter.requests.length
    await run(cold, 'the normal after the cold boot', 6)
    await drain(cold)
    expect(cold.adapter.requests).toHaveLength(before)
    expect(normals(cold)).toHaveLength(0)
    expect(projection(cold).application.kind).toBe('paused')
  })
})

describe('M05 rework: a cancelled normal that kept its provider text is an execution (C3)', () => {
  it('C3: the retained prefix is durable and the admission associates, so normals keep flowing', async () => {
    const journey = await setup('c3-cancel-prefix')
    await settleOne(journey)
    // The request reached the adapter and the provider text it had already sent
    // is kept when the turn is cancelled.
    await cancelInFlight(journey, 'the cancelled normal with a prefix', 'the answer the provider had already sent')
    const before = journey.adapter.requests.length
    console.log('PROBE-C3', JSON.stringify(journey.agent.session.ownEvents().slice(-8).map(e => ({ t: e.type, s: e.seq, d: JSON.stringify(e.data).slice(0, 240) }))))
    const assistantMessages = journey.agent.session.ownEvents().filter(event => event.type === 'assistant/message')
    const retained = assistantMessages.at(-1)
    expect(retained).toBeDefined()
    expect((retained!.data as { readonly interrupted?: unknown }).interrupted).toBe(true)
    expect(JSON.stringify(retained!.data)).toContain('the answer the provider had already sent')
    // The cancelled admission is not lost work: it is the execution this Session
    // really observed, so it associates by its own facts and closes.
    await drain(journey)
    const associated = attemptsOf(journey).filter(view => view.status === 'associated')
    expect(associated.length).toBeGreaterThanOrEqual(2)
    expect(projection(journey).application.kind).not.toBe('paused')
    // The Session keeps admitting normals on the route that request proved.
    await run(journey, 'the normal after the retained prefix', 6)
    await drain(journey)
    expect(journey.adapter.requests.length).toBeGreaterThan(before)
    expect(normals(journey).at(-1)).toMatchObject({ model: 'mock' })
    expect(projection(journey).application.kind).not.toBe('paused')
  })
})


describe('M05 rework: the zero-effect close is a writer the drain waits for (E2)', () => {
  it('E2: a held stopped put keeps the drain open and the attempt unclosed', async () => {
    const journey = await setup('e2-stopped-drain')
    await settleOne(journey)
    // Hold the real durable write of the zero-effect close at the storage table's
    // own put, the site the ledger writer commits through.
    const table = journey.harness.storageDomain.get('agent_team')!.table('operations')
    const put = table.put.bind(table)
    const held = Promise.withResolvers<void>()
    let holding = false
    ;(table as unknown as { put: (key: string, value: unknown) => Promise<void> }).put = async (key: string, value: unknown) => {
      if ((value as { kind?: unknown }).kind === 'team/route-admission-stopped') {
        holding = true
        await held.promise
      }
      return put(key, value)
    }
    // A cancel while the request is prepared: the adapter never opened a stream,
    // so no settlement exists and nothing was sent. No drain here — the close it
    // starts is the writer this journey holds.
    journey.adapter.holdPrepare = true
    journey.adapter.onPrepareHeld = () => { journey.agent.cancel({ kind: 'user' }) }
    journey.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'the cancelled normal' }], source: { kind: 'user' } }))
    await journey.agent.whenIdle()
    const before = journey.adapter.requests.length
    // The close is in flight, so the drain is still owed work — and the attempt it
    // would close is still the guard: no normal walks past it meanwhile.
    expect(holding).toBe(true)
    let drained = false
    const draining = (async () => { await drain(journey); drained = true })()
    await new Promise(resolve => { setTimeout(resolve, 200) })
    expect(drained).toBe(false)
    expect(attemptsOf(journey).filter(view => view.status === 'prepared')).toHaveLength(1)
    expect(journey.adapter.requests).toHaveLength(before)
    // Released, the close lands and the drain completes.
    held.resolve()
    await draining
    expect(attemptsOf(journey).filter(view => view.status === 'stopped')).toHaveLength(1)
    expect(attemptsOf(journey).filter(view => view.status === 'prepared')).toHaveLength(0)
    ;(table as unknown as { put: typeof put }).put = put
  })
})
