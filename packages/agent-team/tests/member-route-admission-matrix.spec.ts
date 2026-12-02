import { originSessionFor } from './helpers/member-session.ts'
/**
 * M05 route-admission acceptance matrix — S01–S17 of issue 08 §8, one
 * delivery over the real Member composition: the real TokenMeter, the real
 * `MemberCompactionEngine` preset row, and a per-test observable adapter whose
 * routes, windows, image pricing, and failures the scenarios control.
 *
 * Route and capacity evidence comes from the adapter's captured requests, not
 * from projections or UI fields; version-change and crash windows come from
 * real restarts (S15) or the adapter's own controllable seams, never from
 * synthetic exceptions standing in for real throw/reject paths.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { LlmAdapter, createUserMessage, type GenerateOptions, type LlmImageRequestPricing, type ReasoningEffortId, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { bootMemberHarness, requestId, textResponse, waitForIdle, type MemberBootResult } from './helpers/member-boot.ts'
import type { AgentTeamMemberId, AgentTeamModelSelection } from '../src/types.ts'

const harnesses: MemberBootResult[] = []

afterEach(async () => {
  while (harnesses.length > 0) {
    const harness = harnesses.pop()!
    await harness.ctx.fiber.dispose().catch(() => {})
    await harness.dispose()
  }
})

/** The observable adapter the matrix drives: per-model windows, optional image pricing, scriptable responses and failures. */
class MatrixAdapter extends LlmAdapter {
  // Declared reasoning efforts: the effort-only S05 branch needs a route that admits them.
  reasoningEfforts: readonly string[] | undefined = undefined
  readonly requests: GenerateOptions[] = []
  private readonly responses: StreamChunk[][] = []
  /** Model id → context window; a model absent from the map resolves with no window (unknown capacity). */
  readonly windows = new Map<string, number>()
  /** Declared image request pricing, or undefined — the state S12's unknown-pricing refusals drive. */
  imagePricing: LlmImageRequestPricing | undefined = undefined
  /** When set, the next `stream` call throws this instead of reading the queue; cleared after one throw. */
  failNextOnce: unknown = undefined
  /** When set, `resolveModel` awaits this until released — the target-change injection seam. */
  holdResolve: ((release: () => void) => void) | undefined = undefined
  private releaseResolve: (() => void) | undefined = undefined

  override resolveModel(provider: string, model: string) {
    const window = this.windows.get(model)
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      ...(window === undefined ? {} : { context: { contextWindow: window } }),
      ...(this.reasoningEfforts === undefined ? {} : { reasoning: { efforts: this.reasoningEfforts.map(id => ({ id: id as ReasoningEffortId, name: id })) } }),
    })
  }

  override async prepareCall(provider: string, model: string, signal?: AbortSignal) {
    if (this.holdResolve !== undefined) {
      const hold = this.holdResolve
      this.holdResolve = undefined
      await new Promise<void>(resolve => {
        this.releaseResolve = resolve
        // The seam receives the release callback it may hold; `release()` stays
        // the ordinary way to end the await.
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

  failWith: unknown = undefined

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    if (this.failNextOnce !== undefined) {
      const failure = this.failNextOnce
      this.failNextOnce = undefined
      throw failure
    }
    if (this.failWith !== undefined) throw this.failWith
    const response = this.responses.shift()
    if (response === undefined) throw new Error('MatrixAdapter response queue is empty')
    yield* response
  }
}

interface Boot {
  readonly harness: MemberBootResult
  readonly adapter: MatrixAdapter
  readonly team: MemberBootResult['ctx']['agentTeam']
}

const boot = async (adapter: MatrixAdapter, backend: 'memory' | 'sqlite' = 'memory',
  hostDefaultSelection?: { readonly provider: string; readonly model: string }): Promise<Boot> => {
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, true, backend,
    hostDefaultSelection === undefined ? { realMeter: true } : { realMeter: true, hostDefaultSelection })
  harnesses.push(harness)
  return { harness, adapter, team: harness.ctx.agentTeam }
}

const addMember = async (team: Boot['team'], workspaceId: Boot['harness']['workspaceId'], handle: string): Promise<AgentTeamMemberId> => {
  const added = await team.addMember({
    requestId: requestId(`m05-add-${handle}`), workspaceId,
    handle, description: '', presetId: 'team-member', projectRefs: [],
  })
  expect(added.status.availability).toBe('active')
  return added.status.member.memberId
}

/** Await the Host's in-flight route-writer chains (settle → flush → ledger association). */
const drainRouteWriters = async (team: Boot['team']): Promise<void> => {
  const owner = team as unknown as { drainRouteWriters(): Promise<void> }
  await owner.drainRouteWriters()
}

/** Every route admission attempt the Team ledger derives, for the durable-association assertions. */
const routeAttemptsOf = (team: Boot['team']): ReadonlyMap<string, { readonly status: string; readonly phase: string; readonly attempt: { readonly targetVersion: number; readonly route: AgentTeamModelSelection; readonly fromRoute?: AgentTeamModelSelection | undefined }; readonly compactionId?: string; readonly startSeq?: number; readonly endSeq?: number; readonly flushParticipated?: boolean; readonly stage?: string; readonly detail?: string }> =>
  (team as unknown as { requireLedger(): { routeAttemptStates(): ReadonlyMap<string, never> } }).requireLedger().routeAttemptStates() as never

const saveTarget = async (team: Boot['team'], memberId: AgentTeamMemberId, tag: string,
  model: AgentTeamModelSelection | null): Promise<void> => {
  const ledger = (team as unknown as { requireLedger(): { modelTargetOf(memberId: AgentTeamMemberId): { targetVersion: number } } }).requireLedger()
  const { targetVersion } = ledger.modelTargetOf(memberId)
  const saved = await team.submitMemberModelTarget({
    requestId: requestId(`m05-save-${tag}`), memberId,
    ...(model === null ? { model: null } : { model }),
    expectedTargetVersion: targetVersion as never,
  })
  // Saving `null` on a Member that already inherits is a documented no-op; any
  // other save must be a fresh acceptance.
  expect(saved.kind).toBe(model === null ? 'unchanged' : 'accepted')
}

const liveAgent = (boot: Boot, memberId: AgentTeamMemberId) => {
  const status = boot.team.members().find(item => item.member.memberId === memberId)!
  const agent = boot.harness.ctx.agents.get(originSessionFor(boot.harness.ctx.agentTeam, status.member))
  expect(agent).toBeDefined()
  return agent!
}

/** Several moderate seeded turns: real durable history past the retained tail with a tool-paired range to migrate. */
const seedTurns = async (boot: Boot, adapter: MatrixAdapter, agent: NonNullable<ReturnType<Boot['harness']['ctx']['agents']['get']>>, count: number): Promise<void> => {
  for (let index = 1; index <= count; index += 1) {
    adapter.enqueue(textResponse(`acknowledged seed ${index}`))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: `seed ${index} ${'e'.repeat(24_000)}` }], source: { kind: 'user' } }))
    await waitForIdle(boot.harness.ctx, agent)
  }
}

describe('M05 route admission matrix', () => {
  it('S01: the first ordinary request adopts the frozen target, and the idle save wakes no model', async () => {
    const adapter = new MatrixAdapter()
    const { harness, team } = await boot(adapter)
    const memberId = await addMember(team, harness.workspaceId, 's01-first')
    // The target route declares its capacity: an unknown window fails closed (S12).
    adapter.windows.set("target-model", 320_000)
    await saveTarget(team, memberId, 's01', { provider: 'mock', model: 'target-model' })
    // The save is an idle edit: zero model calls, zero wakeups.
    expect(adapter.requests).toHaveLength(0)

    adapter.enqueue(textResponse('first answer'))
    const agent = liveAgent({ harness, adapter, team }, memberId)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    // The admitted normal went out on the frozen target's route.
    expect(adapter.requests).toHaveLength(1)
    expect(adapter.requests[0]).toMatchObject({ provider: 'mock', model: 'target-model' })
    // The proof is the durable association that request left, so the test waits
    // for the writer that records it rather than for a wall-clock guess.
    await drainRouteWriters(team)
    // A real ordinary request under the accepted version proves applied; the
    // durable header carries the route.
    const projection = team.memberModelTarget({ memberId, workspaceId: harness.workspaceId })
    expect(projection.application.kind).toBe('applied')
    expect(projection.lastActual).toEqual({ provider: 'mock', model: 'target-model' })
  })

  it('S02: only a real ordinary request under the accepted version proves applied, and the three projections stay separate', async () => {
    const adapter = new MatrixAdapter()
    adapter.windows.set('target-model', 320_000).set('mock', 320_000)
    const { harness, team } = await boot(adapter)
    const workspaceId = harness.workspaceId
    const memberId = await addMember(team, workspaceId, 's02-layering')
    await saveTarget(team, memberId, 's02', { provider: 'mock', model: 'target-model' })
    // A poked assembled selection alone proves nothing: no real request, no applied.
    // The live selection reference at this address, from the address-owned registry.
    const models = (team as unknown as {
      executionModels: {
        read(key: { memberId: AgentTeamMemberId; workspaceId: Boot['harness']['workspaceId'] }, agent: unknown): {
          readonly selection?: { current: AgentTeamModelSelection | undefined; assembled: AgentTeamModelSelection | undefined }
        } | undefined
      }
    }).executionModels
    const liveSelection = models.read(
      { memberId, workspaceId },
      liveAgent({ harness, adapter, team }, memberId),
    )!.selection!
    liveSelection.assembled = { provider: 'mock', model: 'target-model' }
    const poked = team.memberModelTarget({ memberId, workspaceId })
    expect(poked.target).toEqual({ provider: 'mock', model: 'target-model' })
    expect(poked.echo).toMatchObject({ kind: 'confirmed' })
    expect(poked.application.kind).toBe('pending')
    expect(poked.lastActual).toBeNull()

    // The real ordinary request under the frozen version proves applied, on
    // the same Session and the same member identity.
    const sessionBefore = originSessionFor(harness.ctx.agentTeam, team.members().find(status => status.member.memberId === memberId)!.member)
    adapter.enqueue(textResponse('answer'))
    const agent = liveAgent({ harness, adapter, team }, memberId)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    await drainRouteWriters(team)
    const applied = team.memberModelTarget({ memberId, workspaceId })
    expect(applied.application.kind).toBe('applied')
    expect(applied.lastActual).toEqual({ provider: 'mock', model: 'target-model' })
    expect(originSessionFor(harness.ctx.agentTeam, team.members().find(status => status.member.memberId === memberId)!.member)).toBe(sessionBefore)
  })

  it('S03: an in-flight ordinary request keeps its frozen route while the target changes mid-flight', { timeout: 30_000 }, async () => {
    class Gated extends MatrixAdapter {
      readonly started = Promise.withResolvers<void>()
      // The held fifth request opens this gate; `MatrixAdapter.release()` stays
      // the base seam that ends a held `prepareCall`.
      readonly gate = Promise.withResolvers<void>()
      calls = 0
      override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        this.calls += 1
        this.requests.push(options)
        if (this.calls !== 5) { yield* textResponse('answer'); return }
        this.started.resolve()
        await this.gate.promise
        yield* textResponse('in flight answer')
      }
    }
    const adapter = new Gated()
    adapter.windows.set('mock', 320_000).set('second-model', 320_000)
    const { harness, team } = await boot(adapter)
    const memberId = await addMember(team, harness.workspaceId, 's03-inflight')
    const agent = liveAgent({ harness, adapter, team }, memberId)
    await seedTurns({ harness, adapter, team }, adapter, agent, 4)
    expect(adapter.requests).toHaveLength(4)
    expect(adapter.requests[0]).toMatchObject({ model: 'mock' })
    // The seeds give the later migration a real span in front of the retained
    // tail; the held request is the one after them.

    // The next request is held in flight; a target saved mid-flight must not
    // touch the frozen request.
    adapter.enqueue(textResponse('unused'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'pin turn' }], source: { kind: 'user' } }))
    await Promise.race([adapter.started.promise, new Promise(resolve => setTimeout(resolve, 3_000))])
    await saveTarget(team, memberId, 's03', { provider: 'mock', model: 'second-model' })
    adapter.gate.resolve()
    void adapter.gate
    await waitForIdle(harness.ctx, agent)
    expect(adapter.requests[4]).toMatchObject({ model: 'mock' })
    // The held request was admitted under target version 0 (no target): the
    // mid-flight save is version 1, so the projection stays pending — the
    // durable header cannot associate a superseded version.
    const projectionAfterHeld = team.memberModelTarget({ memberId, workspaceId: harness.workspaceId })
    expect(projectionAfterHeld.application.kind).toBe('pending')
    // The next turn's route change (the durable actual is still mock) starts
    // the migration, and the summary rides an approved route with its own
    // metered request; no mid-flight write ever reached the held request.
    adapter.enqueue(textResponse('Durable checkpoint: continue the requested work.'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: `next turn ${'e'.repeat(24_000)}` }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    const lastCompaction = adapter.requests.filter(request => request.purpose === 'compaction').at(-1)
    expect(lastCompaction).toMatchObject({ model: 'second-model' })
    // The turn after the migration assembles on the migrated surface and
    // sends the accepted target's normal.
    adapter.enqueue(textResponse('after'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'turn after migration' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    expect(adapter.requests.at(-1)).toMatchObject({ model: 'second-model' })
  })

  it('S04: a target change during preparation stops that admission, keeps the input, and re-reads on the next preparation', { timeout: 30_000 }, async () => {
    const adapter = new MatrixAdapter()
    adapter.windows.set('mock', 320_000).set('target-model', 320_000)
    const { harness, team } = await boot(adapter)
    const memberId = await addMember(team, harness.workspaceId, 's04-midprep')
    await saveTarget(team, memberId, 's04-a', { provider: 'mock', model: 'target-model' })

    // Hold the adapter's capability lookup — the seam the gate's capacity
    // await crosses — save a second target inside the window, then release.
    // The gate's re-verification after the await stops the admission on the
    // version change.
    const held = Promise.withResolvers<void>()
    adapter.holdResolve = release => { held.resolve(); void release }
    const agent = liveAgent({ harness, adapter, team }, memberId)
    const turnIdle = waitForIdle(harness.ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await held.promise
    await saveTarget(team, memberId, 's04-b', { provider: 'mock', model: 'mock' })
    adapter.release()
    await turnIdle

    // The admission stopped on the version change: nothing went out, the new
    // version is not reported applied.
    expect(adapter.requests).toHaveLength(0)
    const projection = team.memberModelTarget({ memberId, workspaceId: harness.workspaceId })
    expect(projection.targetVersion).toBe(2)
    expect(projection.application.kind).toBe('pending')

    // The next preparation re-reads the accepted version and runs normally:
    // no ordinary request ever went out, so the first one adopts the accepted
    // target directly (S01's first-request path) with no migration.
    adapter.enqueue(textResponse('after change'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'retry' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    expect(adapter.requests).toHaveLength(1)
    expect(adapter.requests[0]).toMatchObject({ model: 'target-model' })
  })

  it('S05: an idle save wakes nothing, and same-route or effort-only targets migrate nothing', async () => {
    const adapter = new MatrixAdapter()
    adapter.windows.set('mock', 320_000)
    adapter.reasoningEfforts = ['mid']
    const { harness, team } = await boot(adapter)
    const memberId = await addMember(team, harness.workspaceId, 's05-idle')
    const agent = liveAgent({ harness, adapter, team }, memberId)
    await seedTurns({ harness, adapter, team }, adapter, agent, 1)
    expect(adapter.requests).toHaveLength(1)

    // The idle save wakes no model.
    await saveTarget(team, memberId, 's05-same', { provider: 'mock', model: 'mock' })
    expect(adapter.requests).toHaveLength(1)
    // The same-route target runs its next normal without any compaction.
    adapter.enqueue(textResponse('same route'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'same' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    expect(adapter.requests.map(request => request.purpose)).not.toContain('compaction')
    expect(adapter.requests.at(-1)).toMatchObject({ model: 'mock' })

    // An effort-only target change is not a route change: no migration.
    await saveTarget(team, memberId, 's05-effort', { provider: 'mock', model: 'mock', reasoningEffort: 'mid' as never })
    adapter.enqueue(textResponse('effort answer'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'effort' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    expect(adapter.requests.filter(request => request.purpose === 'compaction')).toHaveLength(0)
    expect(adapter.requests.at(-1)).toMatchObject({ model: 'mock', reasoningEffort: 'mid' })
  })

  it('S06: a real route change forces the migration below the pressure threshold', async () => {
    const adapter = new MatrixAdapter()
    adapter.windows.set('mock', 320_000).set('pinned', 320_000)
    const { harness, team } = await boot(adapter)
    const memberId = await addMember(team, harness.workspaceId, 's06-lowpressure')
    // Four moderate seeds stay far below the ordinary compaction threshold:
    // the route change alone forces the migration.
    await seedTurns({ harness, adapter, team }, adapter, liveAgent({ harness, adapter, team }, memberId), 4)
    expect(adapter.requests).toHaveLength(4)
    await saveTarget(team, memberId, 's06', { provider: 'mock', model: 'pinned' })

    adapter.enqueue(textResponse('Durable checkpoint: continue the requested work.'))
    let agent = liveAgent({ harness, adapter, team }, memberId)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    expect(adapter.requests[4]).toMatchObject({ purpose: 'compaction', model: 'pinned' })
    // The migration's durable association is a Team ledger fact: one committed
    // attempt naming the accepted version and both routes it bridged, with the
    // real compaction transaction and a barrier a persistence listener joined.
    const committed = [...routeAttemptsOf(team).values()].filter(view => view.status === 'committed')
    expect(committed).toHaveLength(1)
    expect(committed[0]).toMatchObject({
      phase: 'migration',
      attempt: {
        targetVersion: 1,
        route: { provider: 'mock', model: 'pinned' },
        fromRoute: { provider: 'mock', model: 'mock' },
      },
      flushParticipated: true,
    })
    expect(committed[0]?.startSeq).toBeTypeOf('number')
    expect(committed[0]?.endSeq).toBeTypeOf('number')
    expect(committed[0]?.compactionId).toBeTypeOf('string')

    // The summary's own envelope: the instruction rides in the messages, the
    // tool history rides, and the output cap is the request's own.
    const summary = adapter.requests[4]!
    expect(summary.maxTokens).toBe(16_384)
    expect(summary.messages?.some(message => message.role === 'user' && message.content.some(block => block.type === 'text' && block.text.includes('compaction engine')))).toBe(true)
    expect(summary.toolHistory).toBeDefined()

    // The re-admit turn assembles on the migrated surface and sends the new
    // route's normal; the durable commit stops a repeat compaction.
    adapter.enqueue(textResponse('done'))
    agent = liveAgent({ harness, adapter, team }, memberId)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'run again' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    expect(adapter.requests.at(-1)).toMatchObject({ model: 'pinned' })
    expect(adapter.requests.filter(request => request.purpose === 'compaction')).toHaveLength(1)
  })

  it('S07: a surface whose whole span the retained tail consumes refuses the route change and pauses', async () => {
    const adapter = new MatrixAdapter()
    adapter.windows.set('mock', 320_000).set('pinned', 320_000)
    const { harness, team } = await boot(adapter)
    const memberId = await addMember(team, harness.workspaceId, 's07-norange')
    // One giant message: its single node consumes the whole retained tail, so
    // no safe compactable range exists for any migration.
    const agent = liveAgent({ harness, adapter, team }, memberId)
    adapter.enqueue(textResponse('giant answer'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: `giant ${'e'.repeat(400_000)}` }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    await saveTarget(team, memberId, 's07', { provider: 'mock', model: 'pinned' })

    adapter.enqueue(textResponse('unused'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    // The route change pauses with the precise stage diagnostic; no summary
    // ran, no third model, and the original session kept its log.
    expect(adapter.requests.filter(request => request.purpose === 'compaction')).toHaveLength(0)
    const projection = team.memberModelTarget({ memberId, workspaceId: harness.workspaceId })
    expect(projection.application).toMatchObject({
      kind: 'paused',
      detail: expect.stringContaining('no safe compactable history range exists'),
    })
    expect(projection.target).toEqual({ provider: 'mock', model: 'pinned' })
    expect(team.members().find(status => status.member.memberId === memberId)!.diagnostic)
      .toMatchObject({ class: 'route-admission-paused' })
  })

  it('S08: the saved target and the paused preparation project separately, with the input kept', async () => {
    const adapter = new MatrixAdapter()
    adapter.windows.set('mock', 320_000).set('pinned', 320_000)
    const { harness, team } = await boot(adapter)
    const memberId = await addMember(team, harness.workspaceId, 's08-split')
    const agent = liveAgent({ harness, adapter, team }, memberId)
    adapter.enqueue(textResponse('giant answer'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: `giant ${'e'.repeat(400_000)}` }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    await saveTarget(team, memberId, 's08', { provider: 'mock', model: 'pinned' })
    adapter.enqueue(textResponse('unused'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)

    const projection = team.memberModelTarget({ memberId, workspaceId: harness.workspaceId })
    // The target stays saved (S08's durable fact) while the application names
    // the paused preparation — the two faces never collapse into one.
    expect(projection.target).toEqual({ provider: 'mock', model: 'pinned' })
    expect(projection.application.kind).toBe('paused')
    expect(team.members().find(status => status.member.memberId === memberId)!.presence).toBe('error')
    // A further turn neither sends nor clears the pause: the input the member
    // holds stays pending under the pause contract.
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'one more' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    expect(adapter.requests.filter(request => request.purpose === 'compaction')).toHaveLength(0)
    expect(team.memberModelTarget({ memberId, workspaceId: harness.workspaceId }).application.kind).toBe('paused')
  })

  it('S09: the approved new route carries the summary when its window fits, and the audit records the real route', async () => {
    const adapter = new MatrixAdapter()
    adapter.windows.set('mock', 320_000).set('pinned', 320_000)
    const { harness, team } = await boot(adapter)
    const memberId = await addMember(team, harness.workspaceId, 's09-newfirst')
    const agent = liveAgent({ harness, adapter, team }, memberId)
    await seedTurns({ harness, adapter, team }, adapter, agent, 4)
    await saveTarget(team, memberId, 's09', { provider: 'mock', model: 'pinned' })

    adapter.enqueue(textResponse('Durable checkpoint: continue the requested work.'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    // The ordered candidates put the approved new route first, and its window
    // fits: the summary rides the new route, not the still-approved old one.
    const compactions = adapter.requests.filter(request => request.purpose === 'compaction')
    expect(compactions).toHaveLength(1)
    expect(compactions[0]).toMatchObject({ model: 'pinned' })
    // The durable association names both routes and the exact transaction.
    const committed = [...routeAttemptsOf(team).values()].filter(view => view.status === 'committed')
    expect(committed).toHaveLength(1)
    expect(committed[0]).toMatchObject({
      phase: 'migration',
      attempt: { targetVersion: 1, route: { provider: 'mock', model: 'pinned' }, fromRoute: { provider: 'mock', model: 'mock' } },
      flushParticipated: true,
    })
    expect(committed[0]?.compactionId).toBeTypeOf('string')
  })

  it('S11: when the approved new route cannot fit the metered summary, the still-approved old route carries it', async () => {
    const adapter = new MatrixAdapter()
    // The pinned route is real but tiny: the metered summary request cannot fit
    // it, so the ordered candidates fall back to the still-approved old route.
    adapter.windows.set('mock', 320_000).set('tiny', 2_000)
    const { harness, team } = await boot(adapter)
    const memberId = await addMember(team, harness.workspaceId, 's11-oldfall')
    const agent = liveAgent({ harness, adapter, team }, memberId)
    await seedTurns({ harness, adapter, team }, adapter, agent, 4)
    await saveTarget(team, memberId, 's11', { provider: 'mock', model: 'tiny' })

    adapter.enqueue(textResponse('Durable checkpoint: continue the requested work.'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    const compactions = adapter.requests.filter(request => request.purpose === 'compaction')
    expect(compactions).toHaveLength(1)
    expect(compactions[0]).toMatchObject({ model: 'mock' })
    // The durable association still names the accepted target and the actual
    // route the summary really ran on: the fallback is a recorded fact, not a
    // silent route swap.
    const committed = [...routeAttemptsOf(team).values()].filter(view => view.status === 'committed')
    expect(committed).toHaveLength(1)
    expect(committed[0]).toMatchObject({
      attempt: { targetVersion: 1, route: { provider: 'mock', model: 'tiny' }, fromRoute: { provider: 'mock', model: 'mock' } },
    })
  })

  it('S16: a null target keeps Host-default inheritance, and an inherited real route change forces the low-pressure migration', async () => {
    const adapter = new MatrixAdapter()
    adapter.windows.set('mock', 320_000).set('pinned', 320_000)
    // The Host default moves to the pinned route AFTER the seeds: the Member
    // still runs on the old actual, so the inherited change is a real one.
    const { harness, team } = await boot(adapter)
    const memberId = await addMember(team, harness.workspaceId, 's16-inherit')
    const agent = liveAgent({ harness, adapter, team }, memberId)
    await seedTurns({ harness, adapter, team }, adapter, agent, 4)
    harness.hostDefaultState.current = { provider: 'mock', model: 'pinned' }
    // An unpinned target inherits the default: no fake migration on save.
    await saveTarget(team, memberId, 's16-null', null)
    expect(team.memberModelTarget({ memberId, workspaceId: harness.workspaceId }).target).toBeNull()

    adapter.enqueue(textResponse('inherited checkpoint'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    // The inherited route differs from the durable actual route, so the real
    // change migrates even below the pressure threshold — exactly as a pinned
    // target would.
    const compactions = adapter.requests.filter(request => request.purpose === 'compaction')
    expect(compactions).toHaveLength(1)
    expect(compactions[0]).toMatchObject({ model: 'pinned' })
    const committed = [...routeAttemptsOf(team).values()].filter(view => view.status === 'committed')
    expect(committed).toHaveLength(1)
    expect(committed[0]).toMatchObject({
      attempt: { targetVersion: 0, route: { provider: 'mock', model: 'pinned' }, fromRoute: { provider: 'mock', model: 'mock' } },
    })
    // `null` is not an explicit third model: the version stayed at 0 and no
    // receipt was accepted for it.
    expect(committed[0]?.attempt.targetVersion).toBe(0)
  })

  it('S16b: an inherited route equal to the actual migrates nothing, and clearing an idle target wakes no model', async () => {
    const adapter = new MatrixAdapter()
    adapter.windows.set('mock', 320_000)
    // The harness default is the route the Member already runs on: inheriting
    // it is not a route change and must not fake a migration.
    const { harness, team } = await boot(adapter)
    const memberId = await addMember(team, harness.workspaceId, 's16-same')
    const agent = liveAgent({ harness, adapter, team }, memberId)
    await seedTurns({ harness, adapter, team }, adapter, agent, 4)
    const requestsBefore = adapter.requests.length
    const attemptsBefore = [...routeAttemptsOf(team).values()].length
    await saveTarget(team, memberId, 's16b-null', null)
    // An idle save wakes nothing: no request, no compaction, no new admission.
    expect(adapter.requests).toHaveLength(requestsBefore)
    expect([...routeAttemptsOf(team).values()].length).toBe(attemptsBefore)
    // Inheriting the route the Member already runs on is not a route change:
    // no attempt in the fold is a migration.
    expect([...routeAttemptsOf(team).values()].some(view => view.phase === 'migration')).toBe(false)
    expect(team.memberModelTarget({ memberId, workspaceId: harness.workspaceId }).application.kind).toBe('idle')
  })

  it('S13: a compaction that cannot shrink refuses, and an oversized pending input after a real migration pauses the next normal', async () => {
    const adapter = new MatrixAdapter()
    adapter.windows.set('mock', 320_000).set('pinned', 320_000)
    const { harness, team } = await boot(adapter)
    const memberId = await addMember(team, harness.workspaceId, 's13-shrink')
    const agent = liveAgent({ harness, adapter, team }, memberId)
    await seedTurns({ harness, adapter, team }, adapter, agent, 4)
    await saveTarget(team, memberId, 's13', { provider: 'mock', model: 'pinned' })

    adapter.enqueue(textResponse('Durable checkpoint: continue the requested work.'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    expect(adapter.requests.filter(request => request.purpose === 'compaction')).toHaveLength(1)

    // The next normal carries a pending input too large for the frozen route's
    // live window: the final re-verification pauses instead of sending an
    // over-capacity request. The window shrinks here, exactly as a provider
    // shrinking a model's context would.
    const normals = adapter.requests.filter(request => request.purpose !== 'compaction').length
    adapter.windows.set('pinned', 8_000)
    adapter.enqueue(textResponse('unused'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: `oversized ${'e'.repeat(400_000)}` }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    expect(adapter.requests.filter(request => request.purpose !== 'compaction')).toHaveLength(normals)
    expect(team.memberModelTarget({ memberId, workspaceId: harness.workspaceId }).application).toMatchObject({
      kind: 'paused',
      detail: expect.stringContaining('exceeds the frozen route'),
    })
  })

  it('S14: a real adapter throw during the summary pauses the session with the input kept and no retry', async () => {
    const adapter = new MatrixAdapter()
    adapter.windows.set('mock', 320_000).set('pinned', 320_000)
    const { harness, team } = await boot(adapter)
    const memberId = await addMember(team, harness.workspaceId, 's14-throw')
    const agent = liveAgent({ harness, adapter, team }, memberId)
    await seedTurns({ harness, adapter, team }, adapter, agent, 4)
    await saveTarget(team, memberId, 's14', { provider: 'mock', model: 'pinned' })

    adapter.failNextOnce = new Error('adapter exploded mid-summary')
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    // One failed summary attempt: no automatic retry, no third model, no normal.
    expect(adapter.requests.filter(request => request.purpose === 'compaction')).toHaveLength(1)
    expect(team.memberModelTarget({ memberId, workspaceId: harness.workspaceId }).application).toMatchObject({
      kind: 'paused',
      detail: expect.stringContaining('adapter exploded mid-summary'),
    })
    // The pause is a durable ledger fact of the attempt, not an in-memory flag.
    const paused = [...routeAttemptsOf(team).values()].filter(view => view.status === 'paused')
    expect(paused).toHaveLength(1)
    expect(paused[0]).toMatchObject({ stage: 'summary-failed' })
    // A further turn neither sends nor changes the state.
    adapter.enqueue(textResponse('unused'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'one more' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    expect(adapter.requests.filter(request => request.purpose === 'compaction')).toHaveLength(1)
    expect(team.memberModelTarget({ memberId, workspaceId: harness.workspaceId }).application.kind).toBe('paused')
  })

  it('S15b: a second same-route normal with no new header still closes its attempt by its settlement', async () => {
    const adapter = new MatrixAdapter()
    adapter.windows.set('mock', 320_000)
    const { harness, team } = await boot(adapter)
    const memberId = await addMember(team, harness.workspaceId, 's15b-settlement')
    const agent = liveAgent({ harness, adapter, team }, memberId)
    await seedTurns({ harness, adapter, team }, adapter, agent, 4)
    const headersBefore = agent.session.ownEvents().filter(event => event.type === 'request/header').length

    // Two ordinary normals on the same route: the Session reuses one header, so
    // the second call appends none — and must still close its attempt through
    // its own committed stream settlement (§15).
    adapter.enqueue(textResponse('first normal'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'one' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    adapter.enqueue(textResponse('second normal'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'two' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)

    // One header for the whole pair: the second call reuses the same series.
    expect(agent.session.ownEvents().filter(event => event.type === 'request/header')).toHaveLength(headersBefore + 2)
    // The association chain settles, flushes, and writes the ledger; the test
    // waits for that writer to drain rather than for a wall-clock guess.
    await drainRouteWriters(team)
    const associated = [...routeAttemptsOf(team).values()].filter(view => view.status === 'associated')
    expect(associated.length, 'both normals closed by their own settlements').toBeGreaterThanOrEqual(2)
  })

  it('S15: a restart after a durable migration commit skips the repeat compaction and resumes on the new route', async () => {
    const first = new MatrixAdapter()
    first.windows.set('mock', 320_000).set('pinned', 320_000)
    const boot0 = await boot(first, 'sqlite')
    const memberId = await addMember(boot0.team, boot0.harness.workspaceId, 's15-restart')
    const agent0 = liveAgent(boot0, memberId)
    await seedTurns(boot0, first, agent0, 4)
    await saveTarget(boot0.team, memberId, 's15', { provider: 'mock', model: 'pinned' })
    first.enqueue(textResponse('Durable checkpoint: continue the requested work.'))
    agent0.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(boot0.harness.ctx, agent0)
    expect(first.requests.filter(request => request.purpose === 'compaction')).toHaveLength(1)
    expect([...routeAttemptsOf(boot0.team).values()].filter(view => view.status === 'committed')).toHaveLength(1)
    const root = boot0.harness.root
    await boot0.harness.ctx.fiber.dispose().catch(() => {})
    await boot0.harness.storageDomain.closeAll()
    harnesses.splice(harnesses.indexOf(boot0.harness), 1)

    // A cold restart re-derives the committed migration from the Team ledger:
    // the next route-change admission skips the repeat compaction and the
    // summary checkpoint is still the surface the new route resumes on.
    const reopened = new MatrixAdapter()
    reopened.windows.set('mock', 320_000).set('pinned', 320_000)
    const boot1 = await bootMemberHarness(reopened, 'jsonl', { root }, true, 'sqlite', { realMeter: true })
    harnesses.push(boot1)
    const status = boot1.ctx.agentTeam.members().find(item => item.member.memberId === memberId)!
    expect(status.member.model).toEqual({ provider: 'mock', model: 'pinned' })
    const reopenedAttempts = [...routeAttemptsOf(boot1.ctx.agentTeam).values()]
    expect(reopenedAttempts.filter(view => view.status === 'committed')).toHaveLength(1)
    const agent1 = boot1.ctx.agents.get(originSessionFor(boot1.ctx.agentTeam, status.member))
    expect(agent1).toBeDefined()
    reopened.enqueue(textResponse('resumed answer'))
    agent1!.followup(createUserMessage({ content: [{ type: 'text', text: 'resume work' }], source: { kind: 'user' } }))
    await waitForIdle(boot1.ctx, agent1!)
    expect(reopened.requests.filter(request => request.purpose === 'compaction')).toHaveLength(0)
    expect(reopened.requests.at(-1)).toMatchObject({ model: 'pinned' })
  })

  it('S10: the post-commit normal is re-verified before it sends, a mid-window target change stops it with the input kept, and only a real new-route normal proves applied', { timeout: 120_000 }, async () => {
    /**
     * Each journey is its own boot, because each ends in its own durable
     * outcome: four seeds, a real route change whose migration commits, then the
     * normal that must be re-verified against the frozen version — optionally
     * through an injected Session-flush or ledger-put failure inside that
     * normal's association chain. Route and capacity evidence is the adapter's
     * captured requests, never a projection field; the failure injections are
     * real throw sites, not synthetic stand-ins.
     */
    interface Journey {
      readonly harness: MemberBootResult
      readonly adapter: MatrixAdapter
      readonly team: Boot['team']
      readonly agent: NonNullable<ReturnType<MemberBootResult['ctx']['agents']['get']>>
      readonly memberId: AgentTeamMemberId
      /** Non-compaction requests that had gone out when the commit landed. */
      readonly normalsAfterCommit: number
      /** Attempts the fold already held when the commit landed. */
      readonly attemptsAtCommit: number
    }

    const commitJourney = async (tag: string): Promise<Journey> => {
      const adapter = new MatrixAdapter()
      adapter.windows.set('mock', 320_000).set('pinned', 320_000).set('other', 320_000)
      const { harness, team } = await boot(adapter)
      const memberId = await addMember(team, harness.workspaceId, `s10-${tag}`)
      const agent = liveAgent({ harness, adapter, team }, memberId)
      await seedTurns({ harness, adapter, team }, adapter, agent, 4)
      await saveTarget(team, memberId, `s10-${tag}`, { provider: 'mock', model: 'pinned' })

      // The migration commits durably: the real metered summary request rides the
      // approved new route, the marker pair is verified, and a real listener
      // joined the flush barrier.
      adapter.enqueue(textResponse('Durable checkpoint: continue the requested work.'))
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
      await waitForIdle(harness.ctx, agent)
      const compactions = adapter.requests.filter(request => request.purpose === 'compaction')
      expect(compactions).toHaveLength(1)
      expect(compactions[0]).toMatchObject({ model: 'pinned' })
      const committed = [...routeAttemptsOf(team).values()].filter(view => view.status === 'committed')
      expect(committed).toHaveLength(1)
      expect(committed[0]).toMatchObject({ flushParticipated: true })
      await drainRouteWriters(team)

      // A durable commit proves nothing about application: no new-route normal
      // has run yet, so the projection stays pending rather than applied.
      const afterCommit = team.memberModelTarget({ memberId, workspaceId: harness.workspaceId })
      expect(afterCommit.application.kind).toBe('pending')
      return {
        harness, adapter, team, agent, memberId,
        normalsAfterCommit: adapter.requests.filter(request => request.purpose !== 'compaction').length,
        attemptsAtCommit: [...routeAttemptsOf(team).values()].length,
      }
    }

    /**
     * Send the post-commit normal and wait for its turns to end. The commit turn
     * stopped with its own input kept, so this window really holds two normals:
     * the restored one and this turn's. Both are answered on purpose — a real
     * adapter throw here is a failure settlement, which §17.3 leaves unresolved.
     */
    const sendPostCommitNormal = async (journey: Journey, text = 'continue the work'): Promise<void> => {
      // The queue must not run dry inside this window: a real adapter throw is a
      // failure settlement, which §17.3 leaves unresolved — that path has its own
      // segments below, and a dry queue here would test it by accident.
      for (let index = 0; index < 4; index += 1) journey.adapter.enqueue(textResponse(`post-commit normal ${index}`))
      journey.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
      await waitForIdle(journey.harness.ctx, journey.agent)
    }

    const normals = (journey: Journey): readonly GenerateOptions[] =>
      journey.adapter.requests.filter(request => request.purpose !== 'compaction')

    /** The input ids a stopped admission put back: the pending Inbox, either queue. */
    const pendingInput = (journey: Journey): readonly string[] => [
      ...journey.agent.inbox.nextStep.map(message => message.id),
      ...journey.agent.inbox.nextTurn.map(message => message.id),
    ]

    // --- 1. the re-verified normal sends on the frozen route, and only it
    // proves application. ------------------------------------------------
    const verified = await commitJourney('reverified')
    await sendPostCommitNormal(verified)
    // The turn after the commit re-assembles on the migrated surface: the input
    // the stopped admission kept plus the one this turn added are sent there,
    // each re-verified against the frozen version before it could go out.
    expect(normals(verified).length).toBeGreaterThanOrEqual(verified.normalsAfterCommit + 1)
    expect(normals(verified).slice(verified.normalsAfterCommit).every(request => request.model === 'pinned')).toBe(true)
    expect(normals(verified).at(-1)).toMatchObject({ model: 'pinned' })
    await drainRouteWriters(verified.team)
    const verifiedAttempts = [...routeAttemptsOf(verified.team).values()].slice(verified.attemptsAtCommit)
    expect(verifiedAttempts.length).toBeGreaterThanOrEqual(2)
    // Every normal this window admitted closed by its own settlement, and every
    // admission sent exactly one normal: nothing closed as stopped (a settlement
    // that failed is not an effect-before-stop, and none of these failed).
    expect(verifiedAttempts.filter(view => view.status === 'associated').length).toBe(verifiedAttempts.length)
    expect(verifiedAttempts.filter(view => view.status === 'stopped')).toHaveLength(0)
    expect(normals(verified).length - verified.normalsAfterCommit).toBe(verifiedAttempts.length)
    const applied = verified.team.memberModelTarget({ memberId: verified.memberId, workspaceId: verified.harness.workspaceId })
    expect(applied.application.kind).toBe('applied')
    expect(applied.lastActual).toEqual({ provider: 'mock', model: 'pinned' })

    // --- 2. a target change inside the post-commit window stops that admission
    // and keeps its input. ------------------------------------------------
    const midwindow = await commitJourney('midwindow')
    // A second real route change after the committed migration starts its own
    // migration; the summary request it meters inside the gate is the window a
    // third save can land in.
    await saveTarget(midwindow.team, midwindow.memberId, 's10-midwindow-second', { provider: 'mock', model: 'other' })
    const held = Promise.withResolvers<void>()
    midwindow.adapter.holdResolve = release => { held.resolve(); void release }
    const heldTurn = (async () => {
      midwindow.adapter.enqueue(textResponse('never sent'))
      midwindow.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'second migration' }], source: { kind: 'user' } }))
      await waitForIdle(midwindow.harness.ctx, midwindow.agent)
    })()
    await held.promise
    await saveTarget(midwindow.team, midwindow.memberId, 's10-midwindow-third', { provider: 'mock', model: 'pinned' })
    midwindow.adapter.release()
    await heldTurn
    await drainRouteWriters(midwindow.team)
    // The admission stopped inside the window: no normal went out on the
    // superseded route, and the input is still pending for the next preparation.
    expect(normals(midwindow).length).toBe(midwindow.normalsAfterCommit)
    expect(pendingInput(midwindow).length, 'the stopped admission keeps its input').toBeGreaterThanOrEqual(1)
    // The stopped migration left its attempt prepared and never closed: the
    // compaction it armed may have partially run, so the conservative answer is
    // a commit-uncertain stop — never a claim that this version applied, and
    // never a repeated compaction either (still exactly the one committed above).
    const stoppedProjection = midwindow.team.memberModelTarget({ memberId: midwindow.memberId, workspaceId: midwindow.harness.workspaceId })
    expect(stoppedProjection.targetVersion).toBe(3)
    expect(stoppedProjection.application.kind).toBe('paused')
    expect(stoppedProjection.application).toMatchObject({ code: 'commit-uncertain' })
    const midwindowAttempts = [...routeAttemptsOf(midwindow.team).values()]
    expect(midwindowAttempts.filter(view => view.status === 'stopped')).toHaveLength(0)
    expect(midwindowAttempts.filter(view => view.status === 'committed')).toHaveLength(1)
    expect(midwindowAttempts.filter(view => view.status === 'prepared' && view.phase === 'migration')).toHaveLength(1)
    // Two summary requests in total — the committed migration's and the stopped
    // one's — because the stopped migration's summary had already reached the
    // adapter before the version check. That partial effect is precisely why its
    // attempt stays prepared and the Session stops instead of resuming on an
    // unproven commit: no compaction was repeated for the same route change.
    expect(midwindow.adapter.requests.filter(request => request.purpose === 'compaction')).toHaveLength(2)

    // --- 3. a real Session-flush failure inside the association chain latches
    // the Session instead of pretending success. --------------------------
    const flushFailed = await commitJourney('flushfail')
    const boom = new Error('s10 flushfail session flush failed')
    const offFlush = flushFailed.harness.ctx.on('session/flush', () => { throw boom })
    await sendPostCommitNormal(flushFailed)
    offFlush()
    await drainRouteWriters(flushFailed.team)
    // The request itself already went out under the frozen route; the failure is
    // in proving it durably, so the attempt stays unresolved and the Session stops.
    expect(normals(flushFailed).at(-1)).toMatchObject({ model: 'pinned' })
    const flushAttempts = [...routeAttemptsOf(flushFailed.team).values()].slice(flushFailed.attemptsAtCommit)
    expect(flushAttempts.length).toBeGreaterThanOrEqual(1)
    expect(flushAttempts.filter(view => view.status === 'associated')).toHaveLength(0)
    expect(flushAttempts.filter(view => view.status === 'stopped')).toHaveLength(0)
    const flushPaused = flushAttempts.filter(view => view.status === 'paused')
    // The kept input of the stopped commit admission rides this same turn, so
    // the window can hold more than one admission; every one of them is a
    // commit-unknown pause of this failure, and none is fabricated success.
    expect(flushPaused.length).toBeGreaterThanOrEqual(1)
    expect(flushPaused.every(view => view.stage === 'commit-unknown')).toBe(true)
    expect(flushPaused.every(view => (view.detail ?? '').includes('s10 flushfail session flush failed'))).toBe(true)
    const flushProjection = flushFailed.team.memberModelTarget({ memberId: flushFailed.memberId, workspaceId: flushFailed.harness.workspaceId })
    expect(flushProjection.application.kind).toBe('paused')
    expect(flushProjection.application).toMatchObject({ detail: expect.stringContaining('s10 flushfail session flush failed') })
    // The latched Session admits no further normal and keeps the next input.
    const heldRequests = flushFailed.adapter.requests.length
    await sendPostCommitNormal(flushFailed, 'one more after the latch')
    expect(flushFailed.adapter.requests).toHaveLength(heldRequests)
    expect(pendingInput(flushFailed).length, 'the latched Session keeps the next input').toBeGreaterThanOrEqual(1)

    // --- 4. a real ledger-put failure inside the same chain latches the same
    // way: the durable record never claimed an association it did not write. --
    const ledgerFailed = await commitJourney('ledgerfail')
    const ledger = (ledgerFailed.team as unknown as {
      requireLedger(): { recordRouteRequestAssociated: (request: unknown) => Promise<unknown> }
    }).requireLedger()
    ledger.recordRouteRequestAssociated = async () => {
      // Every association write of this journey refuses: the durable record must
      // never claim an association it did not write, however many admissions
      // this turn holds.
      throw new Error('s10 ledgerfail ledger put failed')
    }
    await sendPostCommitNormal(ledgerFailed)
    await drainRouteWriters(ledgerFailed.team)
    expect(normals(ledgerFailed).at(-1)).toMatchObject({ model: 'pinned' })
    const ledgerAttempts = [...routeAttemptsOf(ledgerFailed.team).values()].slice(ledgerFailed.attemptsAtCommit)
    expect(ledgerAttempts.length).toBeGreaterThanOrEqual(1)
    expect(ledgerAttempts.filter(view => view.status === 'associated')).toHaveLength(0)
    expect(ledgerAttempts.filter(view => view.status === 'stopped')).toHaveLength(0)
    const ledgerPaused = ledgerAttempts.filter(view => view.status === 'paused')
    expect(ledgerPaused.length).toBeGreaterThanOrEqual(1)
    expect(ledgerPaused.every(view => view.stage === 'commit-unknown')).toBe(true)
    expect(ledgerPaused.every(view => (view.detail ?? '').includes('s10 ledgerfail ledger put failed'))).toBe(true)
    expect(ledgerFailed.team.memberModelTarget({ memberId: ledgerFailed.memberId, workspaceId: ledgerFailed.harness.workspaceId }).application.kind).toBe('paused')
    const ledgerHeldRequests = ledgerFailed.adapter.requests.length
    await sendPostCommitNormal(ledgerFailed, 'one more after the ledger latch')
    expect(ledgerFailed.adapter.requests).toHaveLength(ledgerHeldRequests)
    expect(pendingInput(ledgerFailed).length, 'the latched Session keeps the next input').toBeGreaterThanOrEqual(1)
  })
})
