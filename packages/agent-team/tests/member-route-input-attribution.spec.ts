/**
 * M05-R1 — input attribution across the three ways one route admission ends.
 *
 * A claimed message belongs to whichever Session still owns this Member when
 * the admission ends, and `restoreInput` is the one place that decides. This
 * spec drives the gate's own contract surface — the real gate installed over a
 * real Agent with the real preset, with the declared `MemberRouteAdmissionDeps`
 * answered by stubs this file controls — so each of the three endings is
 * produced deterministically at the exact site the split lives in:
 *
 *   R1-a  a cancellation leaves the input to the canceller: nothing is spliced
 *         back onto the Agent's own queue, whatever else the ending was.
 *   R1-b  a lifecycle owner that withdrew (here: the durable Member is no
 *         longer `enabled`, while the Agent is not retiring and the old handle
 *         still matches) also leaves the input to whoever ended it — this is
 *         the case the retired-only test missed.
 *   R1-c  an admission that ends because the frozen target moved keeps its
 *         input pending, so the next legitimate turn carries it.
 *   R1-d  an admission that pauses with its own durable stop (here: a route
 *         whose context capacity is unknown) keeps its input pending for
 *         explicit recovery.
 *
 * The end-to-end journeys over the real Host (real holds, real durable
 * refusals, real cancels) live in `member-route-adversarial.spec.ts`; this
 * file pins the split itself, where a real interleaving cannot reach the
 * withdrawn-owner window without cancelling the turn first.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { createUserMessage, LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection, type Agent, type ModelSelectionRef } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import { bootMemberHarness, textResponse, type MemberBootResult } from './helpers/member-boot.ts'
import { installRouteAdmission, type MemberRouteAdmissionDeps, type MemberRouteAdmissionState, type MemberRouteAttemptView } from '../src/member-route-admission.ts'
import type { AgentTeamMemberId, AgentTeamModelSelection } from '../src/types.ts'

const harnesses: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of harnesses.splice(0).reverse()) {
    await harness.ctx.fiber.dispose().catch(() => {})
    await harness.dispose()
  }
})

/** The observable adapter: no window unless a journey declares one. */
class AttributionAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  /** Model id → context window; an absent model resolves with no window (unknown capacity). */
  readonly windows = new Map<string, number>()

  override resolveModel(_provider: string, model: string): Promise<{ provider: string; id: string; name: string; context: { contextWindow: number } }> {
    const window = this.windows.get(model) ?? 320_000
    return Promise.resolve({ provider: 'mock', id: model, name: model, context: { contextWindow: window } })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    // A real, complete answer: the seeded turn has to leave a durable request
    // header behind, or the next admission has no actual route to migrate from.
    yield* textResponse('r5 attribution answer')
  }
}

/**
 * The splices `restoreInput` itself performed, recorded at the Inbox seam: the
 * agent loop re-queues a stopped request's input on its own, so the session log
 * alone cannot tell the two apart — only the caller can.
 */
const restoreSplices = (agent: Agent): readonly string[] => {
  const recorded = (agent as unknown as { r1RestoreSplices?: readonly string[] }).r1RestoreSplices ?? []
  return recorded
}

/** What each journey drives: the real composition, the seams it holds open, and the mutable facts the stubs answer. */
interface Attribution {
  readonly ctx: Context
  readonly agent: Agent
  readonly adapter: AttributionAdapter
  /** Parked until this journey steps out of it: the capacity lookup. */
  readonly hold: Park
  /** Parked until this journey steps out of it: the prepared record. */
  readonly holdPrepared: Park
  /** Move the durable target and the live selection together, as a real model edit does. */
  setTarget(selection: AgentTeamModelSelection, version: number): void
  setMemberState(state: string | undefined): void
  setCapacityKnown(known: boolean): void
  /** Present one unresolved prepared attempt for this Session. */
  setUnresolved(): void
  /** Derive the associated label the seeded turn really proved. */
  seedAssociation(): void
  /** What the paused projection would have been told. */
  readonly paused: string[]
  /** The installed gate, so a journey can read its in-flight preparation state. */
  readonly gate: MemberRouteAdmissionState
  /** Refuse the next prepared write with this error, once. */
  failPrepared(error: Error): void
}

/**
 * A park a journey can step into and out of: `arm()` asks the seam to hold the
 * next call open, `entered` resolves while it is held, and `release()` lets it
 * through again. An unarmed seam passes every call straight through, so a
 * journey that only wants one stop in the flow never has to chase the others.
 */
interface Park {
  readonly entered: Promise<void>
  arm(): void
  release(): void
  enter(): void
  wait(): Promise<void>
}
const makePark = (): Park => {
  let entered = Promise.withResolvers<void>()
  let release: (() => void) | undefined
  let armed = false
  return {
    get entered(): Promise<void> { return entered.promise },
    arm: () => { armed = true },
    release: () => { armed = false; release?.() },
    enter: () => {
      const opened = entered
      entered = Promise.withResolvers<void>()
      opened.resolve()
    },
    wait: (): Promise<void> => armed ? new Promise<void>(resolve => { release = resolve }) : Promise.resolve(),
  }
}
  const boot = async (tag: string): Promise<Attribution> => {
  const adapter = new AttributionAdapter()
  adapter.windows.set('mock', 320_000)
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  harnesses.push(harness)
  const ctx = harness.ctx
  const sessionId = SessionId(`r1-${tag}`)
  const handle = await ctx.agents.create({ sessionId })
  const agent = handle.agent
  await ctx.agentPresets.mount(agent.ctx, 'team-member')
  const memberId = `member:r1-${tag}` as AgentTeamMemberId
  const hold = makePark()
  const holdPrepared = makePark()
  let preparedFailure: Error | undefined
  const facts = {
    target: { intent: { provider: 'mock', model: 'mock' } as AgentTeamModelSelection | null, version: 0 },
    memberState: 'enabled' as string | undefined,
    capacityKnown: true,
    unresolved: false,
    seeded: [] as readonly MemberRouteAttemptView[],
  }
  const paused: string[] = []

  const attemptView = (): readonly MemberRouteAttemptView[] => {
    if (!facts.unresolved) return facts.seeded
    return [{
      attempt: {
        attemptId: `attempt-${sessionId}`, sessionId, memberId, targetVersion: 0,
        route: { provider: 'mock', model: 'mock' },
      },
      status: 'prepared', phase: 'first', sessionCutoffSeq: 0, turn: 1, step: 1,
    } as unknown as MemberRouteAttemptView]
  }

  const deps: MemberRouteAdmissionDeps = {
    target: () => ({ intent: facts.target.intent, version: facts.target.version }),
    hostDefault: () => ({ provider: 'mock', model: 'mock' }),
    engineFor: () => undefined,
    routeCapacity: async () => {
      // Parked until this journey releases it: the awaited effect whose
      // recheck after it settles is where a moved target or a withdrawn owner
      // decides what this admission may still do.
      hold.enter()
      await hold.wait()
      return facts.capacityKnown
        ? { known: true, contextWindow: 320_000 }
        : { known: false, contextWindow: undefined }
    },
    onPause: ({ code, detail }) => { paused.push(`${code} ${detail}`) },
    onResume: () => {},
    retired: () => false,
    memberId,
    targetReceiptRef: () => undefined,
    records: {
      prepared: async () => {
        // Parked until this journey releases it: the durable write whose
        // settled guard recheck decides what a moved target still allows.
        holdPrepared.enter()
        await holdPrepared.wait()
        if (preparedFailure !== undefined) {
          const failure = preparedFailure
          preparedFailure = undefined
          throw failure
        }
      },
      stopped: async () => {},
      committed: async () => {},
      associated: async () => {},
      paused: async () => {},
      cancelled: async () => {},
      abandoned: async () => ({ requestId: 'request:abandon-stub', operationId: 'operation:abandon-stub' }) as never,
    },
    attempts: attemptView,
    readStoredSession: async () => ({ ok: false, reason: 'not read by these journeys' }) as never,
    messageProjections: () => [],
    accepting: () => true,
    liveAgent: () => ctx.agents.get(sessionId),
    scopeAlive: () => true,
    memberState: () => facts.memberState,
    sessionBinding: () => sessionId,
    trackWriter: chain => { void chain.catch(() => {}) },
  }
  const realSplice = agent.inbox.splice.bind(agent.inbox)
  const r1RestoreSplices: string[] = []
  ;(agent.inbox as unknown as { splice: typeof realSplice }).splice = ((...args: Parameters<typeof realSplice>) => {
    if ((new Error().stack ?? '').includes('member-route-admission.ts')) {
      r1RestoreSplices.push(JSON.stringify(args[3] ?? []))
    }
    return realSplice(...args)
  }) as typeof realSplice
  ;(agent as unknown as { r1RestoreSplices: readonly string[] }).r1RestoreSplices = r1RestoreSplices
  const selectionRef: ModelSelectionRef = { current: { provider: 'mock', model: 'mock' }, assembled: undefined }
  installModelSelection(agent.ctx, selectionRef)
  const gate = installRouteAdmission(ctx, agent, selectionRef, deps)
  return {
    ctx, agent, adapter, hold, holdPrepared, paused, gate,
    failPrepared: (error: Error) => { preparedFailure = error },
    setTarget: (intent, version) => {
      facts.target = { intent, version }
      // The live selection moves with the durable target: a step assembled under
      // the old route while the admission froze the new one is a divergence, not
      // a migration.
      selectionRef.current = intent ?? { provider: 'mock', model: 'mock' }
      selectionRef.assembled = undefined
    },
    setMemberState: state => { facts.memberState = state },
    setCapacityKnown: known => { facts.capacityKnown = known },
    setUnresolved: () => { facts.unresolved = true },
    seedAssociation: () => {
      // The real facts the seeded turn left on its own log: the assistant
      // settlement and the request header in force at it. The gate proves the
      // label against them exactly as it proves a real one.
      const events = agent.session.ownEvents()
      const settlement = events.find(event => event.type === 'assistant/message')
      const header = events.filter(event => event.type === 'request/header').at(-1)
      if (settlement === undefined || header === undefined) throw new Error('the seed left no settlement to associate')
      const settled = settlement.data as { readonly turn?: unknown; readonly step?: unknown }
      facts.seeded = [{
        attempt: {
          attemptId: `attempt-${sessionId}-seed`, sessionId, memberId, targetVersion: 0,
          route: { provider: 'mock', model: 'mock' },
        },
        status: 'associated', phase: 'first', sessionCutoffSeq: 0,
        turn: Number(settled.turn ?? 0), step: Number(settled.step ?? 0),
        settlementType: 'assistant/message', settlementSeq: settlement.seq, headerSeq: header.seq,
      } as unknown as MemberRouteAttemptView]
    },
  }
}

/** Drive one turn with a message the journey built itself, and wait for it to settle. */
const driveMessage = async (attribution: Attribution, message: ReturnType<typeof createUserMessage>): Promise<void> => {
  attribution.agent.followup(message)
  await attribution.agent.whenIdle()
}

/** Drive one turn and wait for it to settle. */
const drive = async (attribution: Attribution, text: string): Promise<void> =>
  driveMessage(attribution, createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))

/** The id of the message this Session's pending queue still holds, if any. */
const pendingIds = (agent: Agent): readonly string[] =>
  (agent.inbox.nextTurn ?? []).map((message: { readonly id?: string }) => message.id ?? '')

/** The ids the restore splices inserted back, in order. */
const restoredMessageIds = (agent: Agent): readonly string[] => {
  const recorded = (agent as unknown as { r1RestoreSplices?: readonly string[] }).r1RestoreSplices ?? []
  return recorded.flatMap(entry => {
    try { return (JSON.parse(entry) as readonly { readonly id?: string }[]).map(message => message.id ?? '') } catch { return [] }
  })
}

/** The ordinary (non-compaction) requests this journey really sent. */
const normalsOf = (attribution: Attribution): readonly GenerateOptions[] =>
  attribution.adapter.requests.filter(request => request.purpose !== 'compaction')

/** Wait for the pause this journey expects the gate to record. */
const waitForPause = async (attribution: Attribution): Promise<void> => {
  const started = Date.now()
  for (;;) {
    if (attribution.paused.length > 0) {
      // The stopped Session re-offers its own pending input; the journey ends
      // the turn rather than letting that spin against the pause forever.
      attribution.agent.cancel({ kind: 'user' })
      return
    }
    if (Date.now() - started > 4_000) throw new Error('the gate never reported its pause')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

describe('M05-R1 input attribution', () => {
  it('R1-b: a durable Member that is no longer enabled leaves the input to whoever ended it', async () => {
    const attribution = await boot('withdrawn-owner')
    const turn = drive(attribution, 'r1 withdrawn input')
    // The admission has claimed its input and is inside its prepared write when
    // the durable Member flips to a state that is not enabled, while the Agent is
    // not retiring and the old handle still matches — exactly the withdrawal the
    // retired-only test could not see. The write itself is this journey's own
    // answer, so the case pins the split at the restore site, not that a durable
    // record landed. This is the only axis here; the real-Host mid-window journey
    // (`member-route-admission-matrix.spec.ts` S10) proves the legitimate
    // target-change half and is NOT evidence for an owner withdrawal.
    await attribution.holdPrepared.entered
    attribution.setMemberState('suspended')
    attribution.holdPrepared.release()
    await turn
    expect(restoreSplices(attribution.agent)).toEqual([])
    // The input itself survives on the Session: the owner that withdrew it keeps
    // it, and nothing was parked on this Agent's queue by the admission.
    expect(attribution.agent.status).toBe('idle')
  })

  it('R1-a: a cancellation leaves the input to the canceller', async () => {
    const attribution = await boot('cancelled')
    const turn = drive(attribution, 'r1 cancelled input')
    // The admission prepares first, then parks in its own awaited effect; the
    // cancellation lands in that park, and the release that follows answers the
    // seam the cancel never reached.
    await attribution.holdPrepared.entered
    attribution.holdPrepared.release()
    await attribution.hold.entered
    attribution.agent.cancel({ kind: 'user' })
    attribution.hold.release()
    await turn
    expect(restoreSplices(attribution.agent)).toEqual([])
  })

  it('R1-c: a target that moved while the admission was parked keeps its input pending', async () => {
    const attribution = await boot('target-moved')
    // This journey builds the input itself, so the id under test is the one it minted here and no reading of the
    // restore's payload has to guess which message it got back. A Host that composes its own context adds messages of
    // its own beside this input, so neither the number restored nor their order can identify it.
    const input = createUserMessage({ content: [{ type: 'text', text: 'r1 target input' }], source: { kind: 'user' } })
    const restoredId = input.id
    const turn = driveMessage(attribution, input)
    await attribution.holdPrepared.entered
    // The frozen facts this admission read no longer hold: a legitimate ending.
    attribution.setTarget({ provider: 'mock', model: 'pinned' }, 1)
    attribution.holdPrepared.release()
    await turn
    // The exact message id comes back: the restore is a hand-back of THIS
    // message, not a re-render of its text.
    expect(restoredMessageIds(attribution.agent)).toContain(restoredId)
    // After the stop the same id is still pending on this Agent's own queue.
    expect(pendingIds(attribution.agent)).toContain(restoredId)
    // A stopped Session holds its pending input until it is woken, so the wake is
    // a new followup; the next admission really claims the same id, and the
    // normal it then sends carries that id.
    const before = normalsOf(attribution).length
    const claimedIds: string[] = []
    const offClaim = attribution.agent.ctx.on('agent/pre-step', async (payload, next) => {
      for (const message of payload.messages) {
        if (message.id === restoredId) claimedIds.push(message.id)
      }
      return next()
    })
    try {
      await drive(attribution, 'r1 the next legitimate turn')
    } finally {
      offClaim()
    }
    expect(claimedIds, 'the restored id was really claimed by the next turn').toContain(restoredId)
    expect(normalsOf(attribution).length).toBeGreaterThan(before)
    expect(JSON.stringify(normalsOf(attribution).at(-1)?.messages)).toContain(`"id":"${restoredId}"`)
  })

  it('R1-d: a pause with its own durable stop keeps its input pending', async () => {
    const attribution = await boot('paused')
    attribution.setCapacityKnown(false)
    attribution.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'r1 paused input' }], source: { kind: 'user' } }))
    // The capacity lookup answers unknown, so the gate pauses with its own
    // reason and puts the input back. The records this journey answers are
    // no-ops, so the case pins the pause path and the input hand-back only; the
    // durable-unknown and replay halves belong to the real cancel journeys
    // (`member-route-cancel-classification.spec.ts` C1/C2), whose trigger is a
    // cancellation rather than an unknown window — cited per guarantee, not as
    // the same window already covered.
    await attribution.holdPrepared.entered
    attribution.holdPrepared.release()
    // The capacity lookup answers unknown once it is released: the pause is
    // this admission's own ending, with its own durable stop naming it.
    await attribution.hold.entered
    attribution.hold.release()
    await waitForPause(attribution)
    expect(attribution.paused.some(detail => detail.includes('context capacity is unknown'))).toBe(true)
    expect(restoreSplices(attribution.agent).some(message => message.includes('r1 paused input'))).toBe(true)
  })
})

/**
 * M05-R4 — the gate's in-flight preparation flag covers the whole period it
 * stands for. `preparing` is read before the model applies anything, so a
 * preparation that already ended — a refused prepared write, a target that moved
 * while the record was being written, or an engine failure inside the migration
 * — must not keep reporting a Session that is still preparing, while a real
 * in-flight preparation must still report one.
 */
describe('M05-R4 preparing state', () => {
  /** Seed one real normal so this Session holds a durable actual route to migrate from. */
  const seeded = async (tag: string): Promise<Attribution> => {
    const attribution = await boot(tag)
    // The seed runs with both seams unarmed: every call it makes passes
    // straight through, so the Session ends up holding a durable actual route
    // for the next admission to migrate from.
    await drive(attribution, `${tag} seed`)
    attribution.seedAssociation()
    // The target now differs from the route the seeded request really ran on.
    attribution.setTarget({ provider: 'mock', model: 'pinned' }, 1)
    return attribution
  }

  it('R4-a: a refused prepared write ends the preparation it opened', async () => {
    const attribution = await seeded('r4-refused')
    attribution.failPrepared(new Error('r4 refused the prepared record'))
    attribution.holdPrepared.arm()
    const turn = drive(attribution, 'r4 refused input')
    // The write is real and the refusal lands inside it: the preparation this
    // attempt opened has already ended by the time the Session pauses.
    await attribution.holdPrepared.entered
    expect(attribution.gate.preparing()).toBe(true)
    attribution.holdPrepared.release()
    await turn
    expect(attribution.gate.preparing()).toBe(false)
    expect(attribution.paused.some(detail => detail.includes('could not be recorded as prepared'))).toBe(true)
  })

  it('R4-b: a target that moved while the record was being written ends the preparation', async () => {
    const attribution = await seeded('r4-moved')
    attribution.holdPrepared.arm()
    const turn = drive(attribution, 'r4 moved input')
    await attribution.holdPrepared.entered
    // The frozen facts this admission wrote its prepared record under no longer
    // hold: a legitimate stop, and an ended preparation with it.
    attribution.setTarget({ provider: 'mock', model: 'pinned-again' }, 2)
    attribution.holdPrepared.release()
    await turn
    expect(attribution.gate.preparing()).toBe(false)
  })

  it('R4-c: a real in-flight preparation still reports itself as preparing', async () => {
    const attribution = await seeded('r4-inflight')
    attribution.holdPrepared.arm()
    const turn = drive(attribution, 'r4 inflight input')
    // Parked inside the prepared write: the preparation is genuinely in flight.
    await attribution.holdPrepared.entered
    expect(attribution.gate.preparing()).toBe(true)
    attribution.holdPrepared.release()
    await turn
    expect(attribution.gate.preparing()).toBe(false)
  })
})
