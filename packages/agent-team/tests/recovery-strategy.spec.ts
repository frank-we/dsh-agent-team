/**
 * #450 — one judgement names the recovery an address owes. The row's entry, the calm "nothing to save"
 * answer and the dispatcher read this field, so no two of them can disagree on one screen.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import { AgentTeamLedger, agentTeamHostActor } from '../src/ledger.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, type MemberBootResult } from './helpers/member-boot.ts'
import type { AgentTeamMemberId, AgentTeamRouteAttempt } from '../src/types.ts'

const boots: MemberBootResult[] = []

afterEach(async () => { await Promise.all(boots.splice(0).map(boot => boot.dispose?.())) })

type Host = MemberBootResult['ctx']['agentTeam']

async function member(handle: string): Promise<{ boot: MemberBootResult; host: Host; ledger: AgentTeamLedger; memberId: AgentTeamMemberId }> {
  const boot = await bootMemberHarness(new ScriptedAdapter(), 'jsonl', undefined, false, 'sqlite')
  boots.push(boot)
  const added = await boot.ctx.agentTeam.addMember({
    requestId: requestId(handle), workspaceId: boot.workspaceId,
    handle, description: handle, presetId: 'team-member', projectRefs: [],
  })
  const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
  return { boot, host: boot.ctx.agentTeam, ledger, memberId: added.status.member.memberId }
}

const strategyOf = (host: Host, memberId: AgentTeamMemberId, workspaceId: unknown) =>
  (host as unknown as {
    executionStatusFor: (memberId: unknown, workspaceId: unknown) => { readonly strategy?: string }
  }).executionStatusFor(memberId, workspaceId).strategy

const seedPause = async (ledger: AgentTeamLedger, memberId: AgentTeamMemberId, workspaceId: unknown, attemptId: string,
  pending: readonly string[] = []): Promise<void> => {
  const binding = ledger.executionBindingOf(memberId, workspaceId as never)!
  const attempt: AgentTeamRouteAttempt = {
    attemptId, memberId, sessionId: binding.currentSessionId,
    targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
  }
  await ledger.recordRouteAdmissionPrepared({
    actor: agentTeamHostActor(), attempt, workspaceId: workspaceId as never,
    phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1, pendingMessageIds: pending,
  })
  await ledger.recordRouteAdmissionPaused({ actor: agentTeamHostActor(), attemptId, stage: 'commit-unknown', detail: 'prepared and never closed' })
}

describe('the recovery one address owes', () => {
  it('names nothing for an address that owes no recovery', async () => {
    const { host, boot, memberId } = await member('strategy-healthy')
    expect(strategyOf(host, memberId, boot.workspaceId)).toBeUndefined()
  })

  it('resumes a failure a retry heals in place, and replaces a Session one it cannot', async () => {
    const { host, boot, memberId } = await member('strategy-classes')
    const diagnostics = (host as unknown as {
      diagnostics: { set: (key: unknown, slot: string, value: unknown) => void; clear: (key: unknown, slot: string) => boolean }
    }).diagnostics
    const key = { memberId, workspaceId: boot.workspaceId }
    for (const [slot, failure, expected] of [
      ['runtime', 'runtime', 'resume'],
      ['capabilityApply', 'capability-apply', 'new-session'],
      ['preTurnCancellation', 'session-refused', 'new-session'],
      ['routePause', 'notification-stopped', 'resume'],
    ] as const) {
      diagnostics.set(key, slot, failure === 'runtime' ? 'model failed' : { class: failure, detail: failure })
      expect(strategyOf(host, memberId, boot.workspaceId), `${failure} decides this address's one entry`).toBe(expected)
      diagnostics.clear(key, slot)
    }
    // A pause outlives the attempt that raised it. Judged after the whitelist it would read as a failure a retry
    // heals, drawing 【重试这次执行】 on a row whose retry provably answers "still paused"; judged before it, the
    // row offers the one entry that acts. Strategy A is what will turn that retry into a real resume in place.
    diagnostics.set(key, 'routePause', { class: 'route-admission-paused', detail: 'latched with no attempt left' })
    expect(strategyOf(host, memberId, boot.workspaceId), 'a pause is judged before the whitelist, not through it').toBe('new-session')
    diagnostics.clear(key, 'routePause')
  })

  it('resumes a pause only while this exact Session is the one holding it', async () => {
    const { host, boot, ledger, memberId } = await member('strategy-paused')
    await seedPause(ledger, memberId, boot.workspaceId, 'attempt:strategy-live')
    // Resuming the same Session is strategy A, which is not implemented: the only entry that acts today is a fresh
    // Session, and naming 'resume' here would offer a retry that provably answers "still paused".
    expect(strategyOf(host, memberId, boot.workspaceId)).toBe('new-session')
    // A Host that holds no generation for the address cannot resume it: the honest entry is a fresh Session.
    const cold = await bootMemberHarness(new ScriptedAdapter(), 'jsonl', { root: boot.root }, false, 'sqlite')
    boots.push(cold)
    const reopened = (cold.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    expect(reopened.executionBindingOf(memberId, cold.workspaceId)).toBeDefined()
    expect((cold.ctx.agentTeam as unknown as {
      executionStatusFor: (memberId: unknown, workspaceId: unknown) => { readonly strategy?: string }
    }).executionStatusFor(memberId, cold.workspaceId).strategy).toBe('new-session')
  })

  it('replaces a discarded binding, and leaves a suspended one to its own action', async () => {
    const discardedRow = await member('strategy-discarded')
    const discarded = await discardedRow.host.discardExecution({
      requestId: requestId('strategy-discard'), memberId: discardedRow.memberId, workspaceId: discardedRow.boot.workspaceId,
    })
    expect(discarded.kind).toBe('discarded')
    expect(strategyOf(discardedRow.host, discardedRow.memberId, discardedRow.boot.workspaceId)).toBe('new-session')

    const suspendedRow = await member('strategy-suspended')
    const held = suspendedRow.ledger.executionBindingOf(suspendedRow.memberId, suspendedRow.boot.workspaceId)!
    const suspended = await suspendedRow.ledger.suspendExecutionBinding({
      requestId: requestId('strategy-suspend') as never, actor: agentTeamHostActor(), memberId: suspendedRow.memberId,
      workspaceId: suspendedRow.boot.workspaceId, expectedSessionId: held.currentSessionId, expectedGeneration: held.generation,
    })
    expect('refused' in suspended).toBe(false)
    expect(strategyOf(suspendedRow.host, suspendedRow.memberId, suspendedRow.boot.workspaceId),
      'a suspended address owes no switch: its own action resumes it').toBeUndefined()
  })

  it('names the retry a committed resume still owes while no agent answers it', async () => {
    const { host, boot, ledger, memberId } = await member('strategy-stranded')
    const addressOf = () => (host as unknown as {
      executionStatusFor: (memberId: unknown, workspaceId: unknown) => {
        readonly strategy?: string
        readonly presence: string
        readonly diagnostic?: { readonly class: string }
      }
    }).executionStatusFor(memberId, boot.workspaceId)
    const held = ledger.executionBindingOf(memberId, boot.workspaceId)!
    await host.suspendMemberAt({
      requestId: requestId('strategy-stranded-suspend'), memberId, workspaceId: boot.workspaceId,
      expectedSessionId: held.currentSessionId, expectedGeneration: held.generation,
    })
    const suspended = ledger.executionBindingOf(memberId, boot.workspaceId)!
    // A resume whose activation never ran: the ledger holds an active Binding, nothing answers it, and no failure
    // has a name — the whole state is that nothing runs.
    await ledger.resumeExecutionBinding({
      requestId: requestId('strategy-stranded-resume') as never, actor: agentTeamHostActor(), memberId,
      workspaceId: boot.workspaceId, expectedSessionId: suspended.currentSessionId, expectedGeneration: suspended.generation,
    })
    expect(addressOf()).toMatchObject({ presence: 'unavailable', strategy: 'resume' })
    expect(addressOf().diagnostic).toBeUndefined()
    // That entry is the state's, not the address's: once a live generation answers, the retry it names is gone.
    await host.recoverMember({ requestId: requestId('strategy-stranded-recover'), memberId, workspaceId: boot.workspaceId })
    expect(addressOf().strategy).toBeUndefined()
  })

  it('keeps no entry for an address that bound nothing and has no failure to name', async () => {
    const { host, boot, ledger, memberId } = await member('strategy-unbound')
    const beta = WorkspaceId('workspace:strategy-unbound-beta')
    boot.workspaces.set(beta, { id: beta, path: `${boot.root}/beta`, attachSession: async () => {} })
    await host.joinWorkspace({ requestId: requestId('strategy-unbound-join'), workspaceId: beta, memberId })
    const betaStatus = () => (host as unknown as {
      executionStatusFor: (memberId: unknown, workspaceId: unknown) => {
        readonly strategy?: string
        readonly presence: string
        readonly diagnostic?: { readonly class: string }
      }
    }).executionStatusFor(memberId, beta)
    expect(ledger.executionBindingOf(memberId, beta)).toBeUndefined()
    // Participating with nothing bound and nothing failed is not a state a retry answers: it must stay without an entry,
    // which is the guard on the minted leaves — a Bindingless address alone buys no action.
    expect(betaStatus()).toMatchObject({ presence: 'unavailable' })
    expect(betaStatus().diagnostic).toBeUndefined()
    expect(betaStatus().strategy).toBeUndefined()
  })
})
