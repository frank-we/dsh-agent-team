import { originSessionFor } from './helpers/member-session.ts'
/**
 * S17 — the M04 matrix (issues 05–07／16／17, rows R1–R4) re-run on the M05
 * fixed version, where the route admission is live in the same journeys.
 *
 * `member-model-target.spec.ts` proves each row on its own. What it cannot
 * prove is the M04↔M05 interaction, which is what this spec pins down: a
 * submission that lands while a migration is in flight must still be accepted
 * by the ledger (M04's submission surface is unchanged and never blocked by an
 * admission), the in-flight admission must stop conservatively instead of
 * fighting the newer version, and the pause diagnostics must consume the same
 * application-state vocabulary M04's echo tri-state uses. Route evidence is the
 * adapter's captured requests; fault windows are real throws at real sites.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { LlmAdapter, createUserMessage, type GenerateOptions, type ReasoningEffortId, type StreamChunk } from '@deepseek-ai/dsh-llm'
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

/** The observable adapter this regression drives: per-model windows, scriptable responses, one held lookup. */
class RegressionAdapter extends LlmAdapter {
  reasoningEfforts: readonly string[] | undefined = undefined
  readonly requests: GenerateOptions[] = []
  readonly windows = new Map<string, number>()
  /** When set, the next `prepareCall` awaits until `release()` — the in-flight seam. */
  holdResolve: ((release: () => void) => void) | undefined = undefined
  private releaseResolve: (() => void) | undefined = undefined
  private readonly responses: StreamChunk[][] = []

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
    const response = this.responses.shift()
    // A turn this journey did not script — a delivered model-change notice, for
    // instance — answers plainly instead of running the queue dry: a dry queue
    // is a real provider failure, and §17.3 stops the Session over one.
    if (response === undefined) {
      yield* textResponse('Fed answer for a turn this journey did not script.')
      return
    }
    yield* response
  }
}

interface Boot {
  readonly harness: MemberBootResult
  readonly adapter: RegressionAdapter
  readonly team: MemberBootResult['ctx']['agentTeam']
  /** The Member this boot's seeded journeys drive. */
  memberId?: AgentTeamMemberId
}

const boot = async (backend: 'memory' | 'sqlite' = 'memory'): Promise<Boot> => {
  const adapter = new RegressionAdapter()
  adapter.windows.set('mock', 320_000).set('pinned', 320_000).set('other', 320_000)
    .set('legacy-a', 320_000).set('legacy-b', 320_000).set('config-route', 320_000)
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, true, backend, { realMeter: true })
  harnesses.push(harness)
  return { harness, adapter, team: harness.ctx.agentTeam }
}

const addMember = async (boot: Boot, handle: string): Promise<AgentTeamMemberId> => {
  const added = await boot.team.addMember({
    requestId: requestId(`s17-add-${handle}`), workspaceId: boot.harness.workspaceId,
    handle, description: '', presetId: 'team-member', projectRefs: [],
  })
  expect(added.status.availability).toBe('active')
  return added.status.member.memberId
}

const liveAgent = (boot: Boot, memberId: AgentTeamMemberId) => {
  const status = boot.team.members().find(item => item.member.memberId === memberId)!
  const agent = boot.harness.ctx.agents.get(originSessionFor(boot.harness.ctx.agentTeam, status.member))
  expect(agent).toBeDefined()
  return agent!
}

/** Four moderate seeded turns: durable history past the retained tail with a tool-paired range to migrate. */
const seedTurns = async (boot: Boot, count: number): Promise<void> => {
  const memberId = boot.memberId
  if (memberId === undefined) throw new Error('seedTurns runs after a Member is added')
  const agent = liveAgent(boot, memberId)
  for (let index = 1; index <= count; index += 1) {
    boot.adapter.enqueue(textResponse(`acknowledged seed ${index}`))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: `seed ${index} ${'e'.repeat(24_000)}` }], source: { kind: 'user' } }))
    await waitForIdle(boot.harness.ctx, agent)
  }
}

const projection = (boot: Boot, memberId: AgentTeamMemberId) =>
  boot.team.memberModelTarget({ memberId, workspaceId: boot.harness.workspaceId })

/** Await the Host's in-flight route-writer chains (settle → flush → ledger association). */
const drainRouteWriters = async (team: Boot['team']): Promise<void> => {
  await (team as unknown as { drainRouteWriters(): Promise<void> }).drainRouteWriters()
}

const save = async (boot: Boot, memberId: AgentTeamMemberId, tag: string, model: AgentTeamModelSelection, expectedTargetVersion: number) =>
  boot.team.submitMemberModelTarget({
    requestId: requestId(`s17-${tag}`), memberId, model, expectedTargetVersion: expectedTargetVersion as never,
  })

const delegate = (team: Boot['team']) => team as unknown as {
  delegateMemberModelSubmission(request: unknown, memberId: string): Promise<unknown>
}

describe('S17 — the M04 rows R1–R4 hold with the route admission live', () => {
  it('R1: the three entries still share one submission logic mid-flight, and none writes the Host default', { timeout: 60_000 }, async () => {
    const boot0 = await boot()
    const memberId = await addMember(boot0, 'r1-entries')
    const agent = liveAgent(boot0, memberId)
    // Attach the member id for `seedTurns`' own lookup.
    boot0.memberId = memberId
    await seedTurns(boot0, 4)
    const hostDefault = { ...boot0.harness.hostDefaultState.current }
    const requestsBefore = boot0.adapter.requests.length

    // A real route change opens the migration; its summary request is the window
    // the three entries land in.
    expect(await save(boot0, memberId, 'r1-first', { provider: 'mock', model: 'pinned' }, 0)).toMatchObject({ kind: 'accepted' })
    const held = Promise.withResolvers<void>()
    boot0.adapter.holdResolve = release => { held.resolve(); void release }
    const turn = (async () => {
      boot0.adapter.enqueue(textResponse('held migration summary'))
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
      await waitForIdle(boot0.harness.ctx, agent)
    })()
    await held.promise

    // Entry 1 — the edit entry.
    const edited = await save(boot0, memberId, 'r1-edit', { provider: 'mock', model: 'other' }, 1)
    expect(edited.kind).toBe('accepted')
    if (edited.kind === 'accepted') expect(edited.targetVersion).toBe(2)
    // Entry 2 — the legacy session control's delegate.
    const legacy = await delegate(boot0.team).delegateMemberModelSubmission({ provider: 'mock', model: 'legacy-a' }, memberId)
    expect(legacy).toEqual({ memberId, accepted: { provider: 'mock', model: 'legacy-a' }, applied: false })
    // Entry 3 — the config path on the same Member edit surface.
    await boot0.team.updateMember({ requestId: requestId('s17-r1-config'), memberId, handle: 'r1-entries', description: '', model: { provider: 'mock', model: 'config-route' } })

    // All three advanced one version authority and none touched the Host default.
    const after = projection(boot0, memberId)
    expect(after.targetVersion).toBe(4)
    expect(after.target).toEqual({ provider: 'mock', model: 'config-route' })
    expect(boot0.harness.hostDefaultState.current).toEqual(hostDefault)
    // Saving never sends a model request, mid-flight or not.
    expect(boot0.adapter.requests.length).toBe(requestsBefore)

    // Releasing the held summary lets the gate see the newer version: the
    // in-flight admission stops conservatively instead of fighting it, and the
    // input it claimed stays pending for the next preparation.
    boot0.adapter.release()
    await turn
    await drainRouteWriters(boot0.team)
    const stopped = projection(boot0, memberId)
    expect(stopped.application.kind).not.toBe('applied')
    // The stopped migration's summary reached the adapter before the version
    // check, so its attempt stays prepared: a commit-uncertain stop, never a
    // fabricated application of the superseded route.
    expect(stopped.application).toMatchObject({ code: 'commit-uncertain' })
    const attempts = [...(boot0.team as unknown as { requireLedger(): { routeAttemptStates(): Map<string, { status: string; phase: string; stage?: string }> } }).requireLedger().routeAttemptStates().values()]
    expect(attempts.filter(view => view.status === 'committed')).toHaveLength(0)
    expect(attempts.filter(view => view.status === 'stopped')).toHaveLength(0)
    // The stop is a version change, not a failure record: the migration attempt
    // it interrupted stays prepared and unclosed, which is what makes the
    // projection a commit-uncertain stop rather than an application.
    expect(attempts.filter(view => view.phase === 'migration' && view.status === 'prepared')).toHaveLength(1)
    expect(attempts.filter(view => view.status === 'paused')).toHaveLength(0)
  })

  it('R2: requestId identity still precedes the version fence across a real route admission', { timeout: 60_000 }, async () => {
    const boot0 = await boot()
    const memberId = await addMember(boot0, 'r2-identity')
    boot0.memberId = memberId
    await seedTurns(boot0, 4)

    // A first acceptance, then a real route change whose normal proves applied.
    const first = await save(boot0, memberId, 'r2-first', { provider: 'mock', model: 'pinned' }, 0)
    expect(first.kind).toBe('accepted')
    if (first.kind !== 'accepted') return
    boot0.adapter.enqueue(textResponse('migration summary'))
    let agent = liveAgent(boot0, memberId)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'migrate' }], source: { kind: 'user' } }))
    await waitForIdle(boot0.harness.ctx, agent)
    // The migration turn commits and stops: no normal ran on the superseded
    // route, so nothing is applied yet — the durable commit alone proves nothing.
    expect(projection(boot0, memberId).application.kind).toBe('pending')
    boot0.adapter.enqueue(textResponse('first answer'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'resume on the new route' }], source: { kind: 'user' } }))
    await waitForIdle(boot0.harness.ctx, agent)
    await drainRouteWriters(boot0.team)
    expect(projection(boot0, memberId).application.kind).toBe('applied')
    expect(projection(boot0, memberId).lastActual).toEqual({ provider: 'mock', model: 'pinned' })

    // Same requestId, same intent, a deliberately stale fence: the durable
    // identity answers the original acceptance before the fence is consulted.
    const replay = await boot0.team.submitMemberModelTarget({
      requestId: requestId('s17-r2-first'), memberId,
      model: { provider: 'mock', model: 'pinned' }, expectedTargetVersion: 0 as never,
    })
    expect(replay).toEqual(first)

    // Same requestId, different intent: a conflict answering the live target.
    const conflicting = await boot0.team.submitMemberModelTarget({
      requestId: requestId('s17-r2-first'), memberId,
      model: { provider: 'mock', model: 'other' }, expectedTargetVersion: 99 as never,
    })
    expect(conflicting.kind).toBe('conflict')
    if (conflicting.kind === 'conflict') expect(conflicting.currentTarget).toEqual({ provider: 'mock', model: 'pinned' })

    // A newer target lands through a real route change, and the identity check
    // still precedes everything: the original receipt replays unchanged.
    expect(await save(boot0, memberId, 'r2-second', { provider: 'mock', model: 'other' }, 1)).toMatchObject({ kind: 'accepted' })
    const replayAfterChange = await boot0.team.submitMemberModelTarget({
      requestId: requestId('s17-r2-first'), memberId,
      model: { provider: 'mock', model: 'pinned' }, expectedTargetVersion: 0 as never,
    })
    expect(replayAfterChange).toEqual(first)

    // Same-value suppression and the stale fence behave exactly as in M04.
    expect((await save(boot0, memberId, 'r2-same', { provider: 'mock', model: 'other' }, 2)).kind).toBe('unchanged')
    expect((await save(boot0, memberId, 'r2-stale', { provider: 'mock', model: 'other' }, 1)).kind).toBe('conflict')
    agent = liveAgent(boot0, memberId)
  })

  it('R3: the legacy sequence still accepts in order with same-value suppression, and the route decision reads the ledger target', { timeout: 60_000 }, async () => {
    const boot0 = await boot()
    const memberId = await addMember(boot0, 'r3-legacy')
    boot0.memberId = memberId
    await seedTurns(boot0, 4)

    // The legacy entry carries no requestId and no version: it submits the same
    // durable target through the same logic, in acceptance order.
    expect(await delegate(boot0.team).delegateMemberModelSubmission({ provider: 'mock', model: 'legacy-a' }, memberId))
      .toEqual({ memberId, accepted: { provider: 'mock', model: 'legacy-a' }, applied: false })
    // A repeat suppresses: no second version, and no fake migration.
    await delegate(boot0.team).delegateMemberModelSubmission({ provider: 'mock', model: 'legacy-a' }, memberId)
    expect(projection(boot0, memberId).targetVersion).toBe(1)

    // The first legacy target is a real route change: its migration commits, and
    // the ordinary request that proves it rides the turn after.
    const agent = liveAgent(boot0, memberId)
    boot0.adapter.enqueue(textResponse('migration summary for legacy-a'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'switch to legacy-a' }], source: { kind: 'user' } }))
    await waitForIdle(boot0.harness.ctx, agent)
    expect(boot0.adapter.requests.filter(request => request.purpose === 'compaction').at(-1)).toMatchObject({ model: 'legacy-a' })
    boot0.adapter.enqueue(textResponse('legacy-a answer'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'work' }], source: { kind: 'user' } }))
    await waitForIdle(boot0.harness.ctx, agent)
    await drainRouteWriters(boot0.team)
    expect(projection(boot0, memberId).lastActual).toEqual({ provider: 'mock', model: 'legacy-a' })
    expect(projection(boot0, memberId).application.kind).toBe('applied')

    // A different legacy value lands on top, and the route change it names is
    // decided from the ledger target — never from the old request's shape. Two
    // more seeded turns give the second migration a fresh range to summarize:
    // the first migration already consumed the one it had.
    await seedTurns(boot0, 2)
    await delegate(boot0.team).delegateMemberModelSubmission({ provider: 'mock', model: 'legacy-b' }, memberId)
    expect(projection(boot0, memberId).targetVersion).toBe(2)
    boot0.adapter.enqueue(textResponse('migration summary for legacy-b'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'switch to legacy-b' }], source: { kind: 'user' } }))
    await waitForIdle(boot0.harness.ctx, agent)
    expect(boot0.adapter.requests.filter(request => request.purpose === 'compaction').at(-1)).toMatchObject({ model: 'legacy-b' })
    boot0.adapter.enqueue(textResponse('legacy-b answer'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'resume on b' }], source: { kind: 'user' } }))
    await waitForIdle(boot0.harness.ctx, agent)
    await drainRouteWriters(boot0.team)
    expect(projection(boot0, memberId).lastActual).toEqual({ provider: 'mock', model: 'legacy-b' })
    expect(projection(boot0, memberId).application.kind).toBe('applied')
  })

  it('R4: the echo fault windows stay separated and the pause consumes the same vocabulary, across a restart', { timeout: 120_000 }, async () => {
    const boot0 = await boot('sqlite')
    const memberId = await addMember(boot0, 'r4-windows')
    boot0.memberId = memberId
    await seedTurns(boot0, 4)

    // Window 1 — the committed echo never reached the live session: the read
    // reports the failure, and the saved target is not rolled back.
    expect(await save(boot0, memberId, 'r4-echo', { provider: 'mock', model: 'pinned' }, 0)).toMatchObject({ kind: 'accepted' })
    const models = (boot0.team as unknown as {
      executionModels: {
        read(key: { memberId: AgentTeamMemberId; workspaceId: Boot['harness']['workspaceId'] }, agent: unknown): {
          readonly selection?: { current: AgentTeamModelSelection | undefined; assembled: AgentTeamModelSelection | undefined }
          readonly admission?: unknown
        } | undefined
        forgetExact(key: { memberId: AgentTeamMemberId; workspaceId: Boot['harness']['workspaceId'] }, agent: unknown): void
        install(key: { memberId: AgentTeamMemberId; workspaceId: Boot['harness']['workspaceId'] }, agent: unknown, value: { admission: unknown }): unknown
      }
    }).executionModels
    const key = { memberId, workspaceId: boot0.harness.workspaceId }
    const live = liveAgent(boot0, memberId)
    models.read(key, live)!.selection!.current = { provider: 'mock', model: 'stale-selection' }
    const failed = projection(boot0, memberId)
    expect(failed.echo).toMatchObject({ kind: 'failed', code: 'selection-echo-refused' })
    expect(failed.target).toEqual({ provider: 'mock', model: 'pinned' })
    expect(failed.targetVersion).toBe(1)
    models.read(key, live)!.selection!.current = { provider: 'mock', model: 'pinned' }

    // Window 2 — an unknowable echo (no live binding) stays pending.
    // Drop the selection alone; the address's admission keeps operating.
    const held = models.read(key, live)
    models.forgetExact(key, live)
    if (held?.admission !== undefined) models.install(key, live, { admission: held.admission })
    expect(projection(boot0, memberId).echo.kind).toBe('pending')

    // Window 3 — the migration's durability barrier fails for real: the Session
    // pauses with a diagnostic in the same application vocabulary, the input is
    // kept, and nothing is rolled back or retried.
    const boom = new Error('s17 r4 flush barrier failed')
    const off = boot0.harness.ctx.on('session/flush', () => { throw boom })
    const agent = liveAgent(boot0, memberId)
    boot0.adapter.enqueue(textResponse('never reached'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'migrate with a failing barrier' }], source: { kind: 'user' } }))
    await waitForIdle(boot0.harness.ctx, agent)
    off()
    await drainRouteWriters(boot0.team)
    const paused = projection(boot0, memberId)
    expect(paused.application.kind).toBe('paused')
    expect(paused.application).toMatchObject({ code: 'preparation-failed', detail: expect.stringContaining('s17 r4 flush barrier failed') })
    // The target and its version survive the pause; the input stays pending.
    expect(paused.target).toEqual({ provider: 'mock', model: 'pinned' })
    expect(paused.targetVersion).toBe(1)
    const pending = [...agent.inbox.nextStep.map(message => message.id), ...agent.inbox.nextTurn.map(message => message.id)]
    expect(pending.length).toBeGreaterThanOrEqual(1)

    // A restart replays the same target and re-derives the same pause from the
    // ledger fold — the vocabulary is durable, not a process-local flag.
    const root = boot0.harness.root
    await boot0.harness.ctx.fiber.dispose().catch(() => {})
    await boot0.harness.storageDomain.closeAll()
    harnesses.splice(harnesses.indexOf(boot0.harness), 1)

    const reopenedAdapter = new RegressionAdapter()
    reopenedAdapter.windows.set('mock', 320_000).set('pinned', 320_000)
    const reopened = await bootMemberHarness(reopenedAdapter, 'jsonl', { root }, true, 'sqlite', { realMeter: true })
    harnesses.push(reopened)
    const reloaded = reopened.ctx.agentTeam.memberModelTarget({ memberId, workspaceId: reopened.workspaceId })
    expect(reloaded.target).toEqual({ provider: 'mock', model: 'pinned' })
    expect(reloaded.targetVersion).toBe(1)
    expect(reloaded.application.kind).toBe('paused')
    expect(reloaded.application).toMatchObject({ code: 'preparation-failed', detail: expect.stringContaining('s17 r4 flush barrier failed') })
    // The idempotent replay of the same requestId still answers its receipt
    // after the restart and the pause.
    const receipt = await reopened.ctx.agentTeam.submitMemberModelTarget({
      requestId: requestId('s17-r4-echo'), memberId,
      model: { provider: 'mock', model: 'pinned' }, expectedTargetVersion: 1 as never,
    })
    expect(receipt.kind).toBe('accepted')
    if (receipt.kind === 'accepted') expect(receipt.receipt).toMatch(/^receipt:/)
  })
})
