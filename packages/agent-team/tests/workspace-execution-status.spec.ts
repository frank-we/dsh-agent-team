/**
 * The roster's execution projection answers for one address, never for the Member in general.
 *
 * Every cell here is read from the public `members` Remote with a Workspace named, over a real boot, a real Binding and
 * a real Agent; the private stores below only *install* inputs, never decide a colour. The two facts that make this
 * measurable at all: A's live Agent is the same Member row as B's, and B's address has no Agent of its own until one is
 * installed. So a cell that passes while A's state leaks into B is a cell that would have passed before the change.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { agentTeamHostActor } from '../src/ledger.ts'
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

  it('reports a Member that is suspended globally as suspended in every address', async () => {
    const w = await world()
    await w.boot.ctx.agentTeam.suspendMember({ requestId: requestId('execution-suspend'), memberId: w.memberId })
    expect(w.readIn(w.origin)!.execution).toMatchObject({ availability: 'suspended', presence: 'unavailable' })
    expect(w.readIn(w.beta)!.execution).toMatchObject({ availability: 'suspended', presence: 'unavailable' })
  })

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

/** Kept for the type import above; the harness result is only ever read through the public Remote. */
export type ExecutionWorld = MemberBootResult
