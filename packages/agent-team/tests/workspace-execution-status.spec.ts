/**
 * The roster's execution projection answers for one address, never for the Member in general.
 *
 * Every cell here is read from the public `members` Remote with a Workspace named, over a real boot, a real Binding and
 * a real Agent; the private stores below only *install* inputs, never decide a colour. The two facts that make this
 * measurable at all: A's live Agent is the same Member row as B's, and B's address has no Agent of its own until one is
 * installed. So a cell that passes while A's state leaks into B is a cell that would have passed before the change.
 *
 * The projection's own rules live in docs/architecture/client-and-remote.md ("Client data and presentation
 * boundary"); `workspace-execution-status.ts` is their implementation, and this file is what pins them.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { agentTeamHostActor } from '../src/ledger.ts'
import { projectWorkspaceExecution } from '../src/workspace-execution-status.ts'
import type { AgentTeamMemberId } from '../src/types.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'
import { EmptyAdapter, bootMemberHarness, requestId, type MemberBootResult } from './helpers/member-boot.ts'

/** The Host seams this file holds open: they install a real Agent and file it, and read nothing for a verdict. */
interface HostPort {
  executionOwners: { install(key: WorkspaceExecutionKey, handle: unknown): void }
  requireLedger(): {
    createExecutionBinding(request: {
      requestId: string; actor: unknown; memberId: AgentTeamMemberId
      workspaceId: WorkspaceId; sessionId: SessionId
    }): Promise<{ readonly committed: boolean }>
  }
  diagnostics: { set(key: WorkspaceExecutionKey, slot: 'runtime', value: string): void }
}

describe('the roster reports each Workspace its own execution', () => {
  const boots: Array<() => Promise<void>> = []
  afterEach(async () => {
    for (const dispose of boots.splice(0).reverse()) await dispose()
  })

  /** A real Member in A, a real participation in B with no Binding, and the public reads for each address. */
  async function world() {
    const boot = await bootMemberHarness(new EmptyAdapter())
    boots.push(() => boot.dispose())
    const origin = boot.workspaceId
    const beta = WorkspaceId('workspace:execution-beta')
    boot.workspaces.set(beta, { id: beta, path: join(boot.root, 'beta-checkout'), attachSession: async () => {} })
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('execution-add'), workspaceId: origin,
      handle: 'addressable', description: 'Runs in one Workspace first', presetId: 'team-member', projectRefs: [],
    })
    const memberId = added.status.member.memberId
    await boot.ctx.agentTeam.joinWorkspace({ requestId: requestId('execution-join'), workspaceId: beta, memberId })
    const host = boot.ctx.agentTeam as unknown as HostPort
    const readIn = (workspaceId: WorkspaceId) =>
      boot.ctx.agentTeam.membersForClient({ workspaceId }).find(status => status.member.memberId === memberId)
    return { boot, origin, beta, memberId, host, readIn }
  }

  it('keeps A running while B has not started, and never lends B its Session', async () => {
    const w = await world()
    const inA = w.readIn(w.origin)!
    const inB = w.readIn(w.beta)!
    // A is the address that really runs: the cell below only means something because this one is active.
    expect(inA.execution).toMatchObject({ workspaceId: w.origin, started: true, availability: 'active' })
    // B joined, so it is on the roster, and its own address says not started rather than "started, somehow".
    expect(inB.execution).toEqual({ workspaceId: w.beta, started: false, availability: 'not-started', presence: 'unavailable' })
    expect(inB.sessions.some(session => session.workspaceId === w.beta), 'no Session is invented for a participation').toBe(false)
    // The A positive control the card demands: B's emptiness must not be produced by A having lost its Session.
    expect(inB.sessions.map(session => session.workspaceId)).toEqual([w.origin])
    expect(inA.sessions.some(session => session.workspaceId === w.origin)).toBe(true)
    // The global catalog read keeps the origin aggregate and omits the address field, so absence stays unambiguous.
    const global = w.boot.ctx.agentTeam.membersForClient({}).find(status => status.member.memberId === w.memberId)!
    expect(global.execution, 'a global roster read has no address to speak from').toBeUndefined()
  })

  it('shows a failure only where it happened', async () => {
    const w = await world()
    const realB = await installSecondAddress(w)
    w.host.diagnostics.set({ memberId: w.memberId, workspaceId: w.beta }, 'runtime', 'B_RUNTIME_TOKEN')
    expect(w.readIn(w.beta)!.execution?.diagnostic).toMatchObject({ class: 'runtime', detail: 'B_RUNTIME_TOKEN' })
    // The other address is untouched: the same read in A must not carry B's token.
    expect(w.readIn(w.origin)!.execution?.diagnostic).toBeUndefined()
    expect(w.readIn(w.origin)!.execution?.availability).toBe('active')
    await realB.dispose()
  })

  it('reads red where the failure is, not merely unavailable', async () => {
    const w = await world()
    w.host.diagnostics.set({ memberId: w.memberId, workspaceId: w.origin }, 'runtime', 'A_RUNTIME_TOKEN')
    // The row's dot and menu are driven by presence, so a local failure has to raise it: reporting "available" with a
    // diagnostic beside it would hide the recovery entry the error rows offer.
    expect(w.readIn(w.origin)!.execution).toMatchObject({ presence: 'error', availability: 'active' })
    expect(w.readIn(w.beta)!.execution).toMatchObject({ presence: 'unavailable', availability: 'not-started' })
  })

  it('lets a stopped notice path ride a healthy row instead of turning it red', async () => {
    const w = await world()
    // Only the notice path is stopped: the Member itself runs, so the row must not read as a failure. The stop is
    // written through the product's own confirmation door — a durability flush that answers "not confirmed" — because
    // the Member-keyed map this cell used to file no longer exists; a cell that kept poking it would be asserting a
    // store the Host does not have.
    const source = w.host as unknown as {
      executionOwners: { lookup(key: WorkspaceExecutionKey): { readonly handle: { readonly agent: Agent } } | undefined }
      requireLedger(): { getMember(memberId: AgentTeamMemberId): unknown }
      verifyRecoveryDurability(member: unknown, agent: Agent, context: { readonly scope: string; readonly causeText: string }):
      Promise<'confirmed' | 'stopped' | 'superseded'>
    }
    const key: WorkspaceExecutionKey = { memberId: w.memberId, workspaceId: w.origin }
    const agent = source.executionOwners.lookup(key)!.handle.agent
    ;(w.boot.ctx.get('sessions') as { flush: (session: unknown) => Promise<boolean> }).flush = async () => false
    expect(await source.verifyRecoveryDurability(source.requireLedger().getMember(w.memberId), agent,
      { scope: 'the stopped notice path', causeText: 'the row keeps its healthy colour' })).toBe('stopped')
    const stopped = w.readIn(w.origin)!.execution!
    expect(stopped.diagnostic).toMatchObject({ class: 'notification-stopped' })
    expect(['available', 'working'], 'a stopped notice path is not a failing Member').toContain(stopped.presence)
    expect(stopped.availability).toBe('active')
    // The other direction: B has no stop of its own, so a stop filed at A must not colour B's row.
    expect(w.readIn(w.beta)!.execution?.diagnostic, "A's stop is not B's diagnosis").toBeUndefined()
    // The positive control: the same address with a real runtime failure does read red, so the cell above is not
    // "presence is always healthy" — it is the stop branch being the one that keeps it healthy.
    w.host.diagnostics.set({ memberId: w.memberId, workspaceId: w.origin }, 'runtime', 'A_RUNTIME_TOKEN')
    expect(w.readIn(w.origin)!.execution).toMatchObject({ presence: 'error', diagnostic: { class: 'runtime' } })
  })

  it('reads the stop at the address that owns it, and never lends it to another', async () => {
    const w = await world()
    const realB = await installSecondAddress(w)
    // The Host files a stop under the exact Agent's own address, so a stop at B belongs to B alone. This is the cell
    // the origin-only branch could not pass: while the read was gated on the Member's origin, B's own stopped notice
    // path was invisible on B's own row — the projection answered a question nobody asked and skipped the one asked.
    await stopNoticePath(w, realB.agent)
    const inB = w.readIn(w.beta)!.execution!
    expect(inB.diagnostic, 'B reads the stop it owns').toMatchObject({ class: 'notification-stopped' })
    expect(['available', 'working'], 'a stopped notice path is not a failing Member').toContain(inB.presence)
    // A ran the whole time and was never stopped: lending would surface here as A inheriting B's diagnosis.
    const inA = w.readIn(w.origin)!.execution!
    expect(inA.diagnostic, "B's stop is not A's diagnosis").toBeUndefined()
    expect(inA.availability).toBe('active')
    await realB.dispose()
  })

  it('reports a Member that is suspended globally as suspended in every address', async () => {
    const w = await world()
    await w.boot.ctx.agentTeam.suspendMember({ requestId: requestId('execution-suspend'), memberId: w.memberId })
    expect(w.readIn(w.origin)!.execution).toMatchObject({ availability: 'suspended', presence: 'unavailable' })
    expect(w.readIn(w.beta)!.execution).toMatchObject({ availability: 'suspended', presence: 'unavailable' })
  })

  /**
   * Files a stop at the exact Agent's own address through the owner the Host derives for that address, and no store is
   * poked directly. The filing is the store's own write for a failed delivery: an owner that answers for this address
   * and this Agent only, a verification opened on it, and its failure recorded. The whole-stage review the origin cell
   * uses is NOT reusable here — `executionHandleFor` answers only for a Member's origin address, so a review asked on
   * any other address returns `superseded` before it ever files. That is a fact about the Host, not about the
   * projection: a stop at B is still filed at B, and this cell asks whether the row reads it.
   */
  async function stopNoticePath(w: Awaited<ReturnType<typeof world>>, agent: Agent): Promise<void> {
    const source = w.host as unknown as {
      executionOwners: { forAgent(agent: Agent): { readonly key: WorkspaceExecutionKey } | undefined }
      notifications: {
        install(key: WorkspaceExecutionKey, agent: Agent): void
        beginVerification(owner: unknown, stage: 'flush'): { fail(detail: { readonly detail: string; readonly occurredAt: string }): boolean } | undefined
      }
      notificationOwnerFor(key: WorkspaceExecutionKey, agent: Agent): unknown
    }
    // The record is the one the Host files when this address activates: a stop answers for a generation that exists,
    // so a cell that skipped it would be filing against a notice path nobody had ever raised.
    const key = source.executionOwners.forAgent(agent)?.key
    if (key === undefined) throw new Error('the address under test has no installed handle')
    source.notifications.install(key, agent)
    const owner = source.notificationOwnerFor(key, agent)
    if (owner === undefined) throw new Error('the address under test is not a qualified notification owner')
    const verification = source.notifications.beginVerification(owner, 'flush')
    if (verification === undefined) throw new Error('the store refused to open a verification for this address')
    expect(verification.fail({ detail: 'the address keeps its own colour', occurredAt: new Date().toISOString() }),
      'the stop lands on the address it was filed for').toBe(true)
  }

  /** A real Agent of B's own, its own active Binding, and its own entry in the one live handle store. */
  async function installSecondAddress(w: Awaited<ReturnType<typeof world>>) {
    const second = await w.boot.ctx.agents.create({ sessionId: SessionId('session:execution-beta') })
    await w.boot.ctx.agentPresets.mount(second.agent.ctx, 'team-member')
    const bound = await w.host.requireLedger().createExecutionBinding({
      requestId: requestId('execution-beta-bind'), actor: agentTeamHostActor(),
      memberId: w.memberId, workspaceId: w.beta, sessionId: second.agent.session.id,
    })
    expect(bound.committed, 'B carries a real active Binding').toBe(true)
    w.host.executionOwners.install({ memberId: w.memberId, workspaceId: w.beta }, second)
    return second
  }
})

/** Literal facts, kept apart from the Host reads above: these four branches have no real input this boot can produce. */
describe('the projection states what a Binding alone decides', () => {
  const binding = (state: 'active' | 'suspended' | 'retired') => ({
    memberId: 'member:literal' as AgentTeamMemberId, workspaceId: 'workspace:literal' as WorkspaceId,
    currentSessionId: SessionId('session:literal'), generation: 1, state,
  })
  const project = (facts: Parameters<typeof projectWorkspaceExecution>[0]) => projectWorkspaceExecution(facts)

  it('reports a retired Binding as retired, not as a Member that never started', () => {
    expect(project({ memberId: 'member:literal' as AgentTeamMemberId, workspaceId: 'workspace:literal' as WorkspaceId, memberState: 'enabled', binding: binding('retired'), actualStatus: undefined, rollover: false, diagnostics: undefined, noticeStop: undefined }))
      .toMatchObject({ started: true, availability: 'retired', presence: 'unavailable' })
  })

  it('reports a suspended Binding as suspended', () => {
    expect(project({ memberId: 'member:literal' as AgentTeamMemberId, workspaceId: 'workspace:literal' as WorkspaceId, memberState: 'enabled', binding: binding('suspended'), actualStatus: undefined, rollover: false, diagnostics: undefined, noticeStop: undefined }))
      .toMatchObject({ started: true, availability: 'suspended', presence: 'unavailable' })
  })

  it('names the swap in progress instead of an unqualified unavailable', () => {
    const rolled = project({ memberId: 'member:literal' as AgentTeamMemberId, workspaceId: 'workspace:literal' as WorkspaceId, memberState: 'enabled', binding: binding('active'), actualStatus: undefined, rollover: true, diagnostics: undefined, noticeStop: undefined })
    expect(rolled).toMatchObject({ started: true, availability: 'unavailable', presence: 'unavailable' })
    expect(rolled.diagnostic).toMatchObject({ class: 'rollover' })
  })

  it('says nothing it cannot prove when a Binding has no live Agent and no swap', () => {
    const bare = project({ memberId: 'member:literal' as AgentTeamMemberId, workspaceId: 'workspace:literal' as WorkspaceId, memberState: 'enabled', binding: binding('active'), actualStatus: undefined, rollover: false, diagnostics: undefined, noticeStop: undefined })
    expect(bare).toMatchObject({ started: true, availability: 'unavailable', presence: 'unavailable' })
    expect(bare.diagnostic, 'an absent actual Agent is not a diagnosis').toBeUndefined()
  })
})

/** Kept for the type import above; the harness result is only ever read through the public Remote. */
export type ExecutionWorld = MemberBootResult
