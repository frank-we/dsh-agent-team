import { originSessionFor } from './helpers/member-session.ts'
import { describe, expect, it, vi } from 'vitest'
// Slow CI machines (windows lane) can stretch multi-generation rollover
// chains past the default per-test budget. Every test here boots a real
// Host harness and waits on asynchronous session transitions, so both this
// per-test budget and the waitFor deadline below (kept equal) need headroom.
vi.setConfig({ testTimeout: 60_000 })

import { pathToFileURL } from 'node:url'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

import { GatedAdapter, realHarness, requestId } from './helpers/member-harness.ts'
import { installOwnerToolGateway, selectable } from './helpers/owner-tool-gateway.ts'

/**
 * Race a settled marker against a sentinel. The sentinel is returned, never
 * thrown, so a red case reports its state instead of a dangling assertion
 * inside a callback that may never run.
 */
function timeout<T>(ms: number, sentinel: T): Promise<T> {
  return new Promise<T>(resolve => { setTimeout(() => resolve(sentinel), ms) })
}

/** The real Loader row carrying the `optional_probe` fixture for one test. */
async function loadOptionalRow(ctx: Parameters<typeof installOwnerToolGateway>[0], id: string): Promise<void> {
  await ctx.loader.create({ id, name: pathToFileURL(
    new URL('./helpers/optional-row-fixture.mjs', import.meta.url).pathname).href } as never)
  await ctx.loader.await()
}

describe('Agent Team member execution isolation (state-requests 02)', () => {
  it("suspends B while A's capability edit waits for A's turn boundary", async () => {
    const adapter = new GatedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const owner = await installOwnerToolGateway(ctx)
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('isolation-builder'), workspaceId,
      handle: 'builder', description: 'Builds changes', presetId: 'team-member', projectRefs: [] })
    const reviewer = await ctx.agentTeam.addMember({ requestId: requestId('isolation-reviewer'), workspaceId,
      handle: 'reviewer', description: 'Reviews changes', presetId: 'team-member', projectRefs: [] })
    const builderId = builder.status.member.memberId
    const reviewerId = reviewer.status.member.memberId
    const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, builder.status.member))!
    await loadOptionalRow(ctx, 'isolation-a')
    const read = await owner.read(builderId)
    const probe = selectable(read, 'optional_probe')
    const save = () => owner.submit({ requestId: requestId('isolation-save'), memberId: builderId,
      expectedSelectionVersion: read.saved.version,
      intent: { kind: 'replace', selected: [{ kind: 'grant', token: probe.token }] } })

    // A runs a held turn: model call 1 parks until the test releases it.
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Continue current checkout work.' }], source: { kind: 'user' } }))
    await adapter.started.promise

    // The unified submission stores its intent immediately: it never holds a
    // lifecycle chain waiting for the turn boundary the way a tools edit did.
    const requestsBefore = adapter.requests.length
    expect((await save()).kind).toBe('accepted')
    expect((await owner.read(builderId)).application.kind).toBe('pending')

    // B's suspension must complete while A still runs: one Member's waiting
    // execution may not block lifecycle management of another Member.
    const suspensionOutcome = await Promise.race([
      ctx.agentTeam.suspendMember({ requestId: requestId('isolation-suspend'), memberId: reviewerId }).then(() => 'settled' as const),
      timeout(1500, 'pending' as const),
    ])

    // Release before asserting so the held turn always ends, red or green.
    adapter.release.resolve()
    await agent.whenIdle()
    await vi.waitFor(async () => expect((await owner.read(builderId)).application.kind).toBe('applied'))

    expect(suspensionOutcome).toBe('settled')
    expect(adapter.requests.length).toBe(requestsBefore)
    expect(ctx.agents.get(originSessionFor(ctx.agentTeam, reviewer.status.member))).toBeUndefined()
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('keeps same-Member order: a stop queued behind a parked edit runs after the edit applies', async () => {
    const adapter = new GatedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const owner = await installOwnerToolGateway(ctx)
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('order-builder'), workspaceId,
      handle: 'builder', description: 'Builds changes', presetId: 'team-member', projectRefs: [] })
    const memberId = builder.status.member.memberId
    const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, builder.status.member))!
    await loadOptionalRow(ctx, 'isolation-order')
    const read = await owner.read(memberId)
    const probe = selectable(read, 'optional_probe')
    const save = () => owner.submit({ requestId: requestId('order-save'), memberId,
      expectedSelectionVersion: read.saved.version,
      intent: { kind: 'replace', selected: [{ kind: 'grant', token: probe.token }] } })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Continue current checkout work.' }], source: { kind: 'user' } }))
    await adapter.started.promise

    // The submission is durable at once; only its runtime convergence waits
    // for the turn boundary, and it holds no lifecycle chain while waiting.
    expect((await save()).kind).toBe('accepted')

    // The stop therefore commits beside it instead of queueing behind it.
    const suspended = await ctx.agentTeam.suspendMember({ requestId: requestId('order-suspend'), memberId })
    expect(suspended.status.availability).toBe('suspended')
    const stoppedRead = await owner.read(memberId)
    expect(stoppedRead.saved.version).toBe(2)
    expect(stoppedRead.effective).toEqual({ kind: 'no-live-session' })
    expect(stoppedRead.application).toEqual({ kind: 'pending' })

    // Resume applies the stored intent at the next activation.
    await ctx.agentTeam.resumeMember({ requestId: requestId('order-resume'), memberId })
    await vi.waitFor(async () => expect((await owner.read(memberId)).application.kind).toBe('applied'))
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('defers an edit whose stop committed first and applies the stored intent at the next activation', async () => {
    const adapter = new GatedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const owner = await installOwnerToolGateway(ctx)
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('deferred-builder'), workspaceId,
      handle: 'builder', description: 'Builds changes', presetId: 'team-member', projectRefs: [] })
    const memberId = builder.status.member.memberId
    const sessionId = originSessionFor(ctx.agentTeam, builder.status.member)
    const agent = ctx.agents.get(sessionId)!
    await loadOptionalRow(ctx, 'isolation-deferred')
    const read = await owner.read(memberId)
    const probe = selectable(read, 'optional_probe')

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Continue current checkout work.' }], source: { kind: 'user' } }))
    await adapter.started.promise

    // The stop commits first, releasing the Agent; a submission made after it
    // is still durable, applies no surface, and wakes no model.
    const suspended = await ctx.agentTeam.suspendMember({ requestId: requestId('deferred-suspend'), memberId })
    expect(suspended.status.availability).toBe('suspended')
    const beforeRequests = adapter.requests.length
    const acceptedWhileStopped = await owner.submit({ requestId: requestId('deferred-save'), memberId,
      expectedSelectionVersion: read.saved.version,
      intent: { kind: 'replace', selected: [{ kind: 'grant', token: probe.token }] } })
    expect(acceptedWhileStopped.kind).toBe('accepted')
    expect(ctx.agents.get(sessionId)).toBeUndefined()
    expect(adapter.requests.length).toBe(beforeRequests)
    expect(await owner.read(memberId)).toMatchObject({ saved: { version: 2 },
      effective: { kind: 'no-live-session' }, application: { kind: 'pending' } })

    await ctx.agentTeam.resumeMember({ requestId: requestId('deferred-resume'), memberId })
    await vi.waitFor(async () => expect((await owner.read(memberId)).application.kind).toBe('applied'))
    expect(ctx.agents.get(sessionId)).toBeDefined()
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('activates exactly once when the same add request arrives concurrently', async () => {
    const { ctx, workspaceId } = await realHarness()
    const request = { requestId: requestId('dup-add'), workspaceId, handle: 'duplicate',
      description: 'Concurrent duplicate', presetId: 'team-member', projectRefs: [] }
    const [first, second] = await Promise.all([ctx.agentTeam.addMember(request), ctx.agentTeam.addMember(request)])

    expect(second.status.member.memberId).toBe(first.status.member.memberId)
    expect(originSessionFor(ctx.agentTeam, second.status.member)).toBe(originSessionFor(ctx.agentTeam, first.status.member))
    // The hard idempotency evidence: the duplicate resolves to the same
    // committed operation, not a second row.
    expect(second.receipt).toEqual(first.receipt)
    expect(ctx.agentTeam.members().filter(item => item.member.memberId === first.status.member.memberId)).toHaveLength(1)
    const live = ctx.agents.get(originSessionFor(ctx.agentTeam, first.status.member))
    expect(live).toBeDefined()
    expect(ctx.agentTeam.memberForAgent(live!)).toEqual(first.status.member)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('runs distinct add requests concurrently with disjoint members', async () => {
    const { ctx, workspaceId } = await realHarness()
    const [left, right] = await Promise.all([
      ctx.agentTeam.addMember({ requestId: requestId('parallel-left'), workspaceId, handle: 'left',
        description: 'Left member', presetId: 'team-member', projectRefs: [] }),
      ctx.agentTeam.addMember({ requestId: requestId('parallel-right'), workspaceId, handle: 'right',
        description: 'Right member', presetId: 'team-member', projectRefs: [] }),
    ])

    expect(left.status.availability).toBe('active')
    expect(right.status.availability).toBe('active')
    expect(right.status.member.memberId).not.toBe(left.status.member.memberId)
    expect(originSessionFor(ctx.agentTeam, right.status.member)).not.toBe(originSessionFor(ctx.agentTeam, left.status.member))
    expect(ctx.agents.get(originSessionFor(ctx.agentTeam, left.status.member))).toBeDefined()
    expect(ctx.agents.get(originSessionFor(ctx.agentTeam, right.status.member))).toBeDefined()
    const handles = ctx.agentTeam.members().map(item => item.member.handle)
    expect(handles).toEqual(expect.arrayContaining(['left', 'right']))
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('drains a parked lifecycle chain on Host shutdown without waiting for the turn to end', async () => {
    const adapter = new GatedAdapter()
    const { ctx, workspaceId, teamFiber } = await realHarness(adapter)
    const owner = await installOwnerToolGateway(ctx)
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('shutdown-builder'), workspaceId,
      handle: 'builder', description: 'Builds changes', presetId: 'team-member', projectRefs: [] })
    const memberId = builder.status.member.memberId
    const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, builder.status.member))!
    await loadOptionalRow(ctx, 'isolation-shutdown')
    const read = await owner.read(memberId)
    const probe = selectable(read, 'optional_probe')

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Continue current checkout work.' }], source: { kind: 'user' } }))
    await adapter.started.promise

    // The intent is accepted and its convergence job parks on the idle
    // boundary; Host shutdown must release every waiter without opening
    // another model request.
    expect((await owner.submit({ requestId: requestId('shutdown-save'), memberId,
      expectedSelectionVersion: read.saved.version,
      intent: { kind: 'replace', selected: [{ kind: 'grant', token: probe.token }] } })).kind).toBe('accepted')
    expect((await owner.read(memberId)).application.kind).toBe('pending')

    // The gate is never released: Host shutdown must finish anyway instead of
    // waiting out a turn that may never end. The instance is held from before
    // disposal: the ctx service accessor is gone after it.
    const team = ctx.agentTeam as unknown as {
      toolSelectionWrites: Set<unknown>
      optionalTools: { jobs: Map<unknown, unknown> }
    }
    const requestsAtClose = adapter.requests.length
    const outcome = await Promise.race([teamFiber.dispose().then(() => 'disposed' as const), timeout(5000, 'stalled' as const)])
    // Unblock a stalled (red) shutdown so the suite's own cleanup cannot wedge.
    adapter.release.resolve()
    expect(outcome).toBe('disposed')
    expect(team.toolSelectionWrites.size).toBe(0)
    expect(team.optionalTools.jobs.size).toBe(0)
    expect(adapter.requests.length).toBe(requestsAtClose)
  })

  it('resolves a parked boundary wait when the turn is cancelled', async () => {
    const adapter = new GatedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const owner = await installOwnerToolGateway(ctx)
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('cancel-builder'), workspaceId,
      handle: 'builder', description: 'Builds changes', presetId: 'team-member', projectRefs: [] })
    const memberId = builder.status.member.memberId
    const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, builder.status.member))!
    await loadOptionalRow(ctx, 'isolation-cancel')
    const read = await owner.read(memberId)
    const probe = selectable(read, 'optional_probe')

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Continue current checkout work.' }], source: { kind: 'user' } }))
    await adapter.started.promise

    expect((await owner.submit({ requestId: requestId('cancel-save'), memberId,
      expectedSelectionVersion: read.saved.version,
      intent: { kind: 'replace', selected: [{ kind: 'grant', token: probe.token }] } })).kind).toBe('accepted')
    expect((await owner.read(memberId)).application.kind).toBe('pending')

    // The cancellation ends the turn without disposing the generation, so the
    // boundary applies the stored intent — and no model request follows.
    const requestsAtCancel = adapter.requests.length
    agent.cancel({ kind: 'user' })
    await vi.waitFor(async () => expect((await owner.read(memberId)).application.kind).toBe('applied'))
    expect(adapter.requests.length).toBe(requestsAtCancel)
    expect((await owner.read(memberId)).saved.version).toBe(2)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('logs each lifecycle wait class with the Member, Session, and duration', async () => {
    const adapter = new GatedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const owner = await installOwnerToolGateway(ctx)
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('waitlog-builder'), workspaceId,
      handle: 'builder', description: 'Builds changes', presetId: 'team-member', projectRefs: [] })
    const memberId = builder.status.member.memberId
    const sessionId = originSessionFor(ctx.agentTeam, builder.status.member)
    const agent = ctx.agents.get(sessionId)!
    const info = vi.spyOn(ctx.logger, 'info')
    await loadOptionalRow(ctx, 'isolation-waitlog')
    const read = await owner.read(memberId)
    const probe = selectable(read, 'optional_probe')

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Continue current checkout work.' }], source: { kind: 'user' } }))
    await adapter.started.promise
    expect((await owner.submit({ requestId: requestId('waitlog-save'), memberId,
      expectedSelectionVersion: read.saved.version,
      intent: { kind: 'replace', selected: [{ kind: 'grant', token: probe.token }] } })).kind).toBe('accepted')
    adapter.release.resolve()
    await agent.whenIdle()
    await vi.waitFor(async () => expect((await owner.read(memberId)).application.kind).toBe('applied'))

    // A stop's disposal is external execution — the Agent releasing its
    // Session write path — not the Member's own turn.
    await ctx.agentTeam.suspendMember({ requestId: requestId('waitlog-suspend'), memberId })

    const lines = info.mock.calls.map(args => String(args[0]))
    // Selection convergence is not a lifecycle wait: it never parks a turn
    // boundary, so no wait-turn line may be attributed to it.
    expect(lines.filter(line => line.includes("stage 'wait-turn'"))).toEqual([])
    const external = lines.find(line => line.includes("stage 'wait-external'"))
    expect(external).toBeDefined()
    expect(external).toContain(`session '${sessionId}'`)
    expect(external).toMatch(/waited \d+ms for the Agent to release its Session write path/)
    info.mockRestore()
  })
})
