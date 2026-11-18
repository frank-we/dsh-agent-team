import { afterEach, describe, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { bootMemberHarness, EmptyAdapter, requestId, type MemberBootResult } from './helpers/member-boot.ts'
import type { AgentTeamMemberId } from '../src/types.ts'

const harnesses: MemberBootResult[] = []
afterEach(async () => { for (const harness of harnesses.splice(0)) await harness.dispose() })

async function boot() {
  const harness = await bootMemberHarness(new EmptyAdapter())
  harnesses.push(harness)
  return harness
}

async function addMember(harness: MemberBootResult, handle: string) {
  const added = await harness.ctx.agentTeam.addMember({
    requestId: requestId(`e2-add-${handle}`), workspaceId: harness.workspaceId, handle, description: '',
    presetId: 'team-member', projectRefs: [],
  })
  expect(added.status.availability).toBe('active')
  return added.status.member
}

describe('single-workspace equivalence through real activation', () => {
  it('wired binding matches projector output from the old Member fields', async () => {
    const harness = await boot()
    const first = await addMember(harness, 'e2-a')
    const second = await addMember(harness, 'e2-b')
    const team = harness.ctx.agentTeam

    const readA = team.executionBinding(first.memberId, first.workspaceId)
    const readB = team.executionBinding(second.memberId, second.workspaceId)
    expect(readA).toBeDefined()
    expect(readB).toBeDefined()
    const { AgentTeamLegacyProjector } = await import('../src/binding/binding-ledger.ts')
    const projectedA = new AgentTeamLegacyProjector(first.workspaceId)
      .project({ memberId: first.memberId, workspaceId: first.workspaceId, sessionId: first.sessionId })
    const projectedB = new AgentTeamLegacyProjector(second.workspaceId)
      .project({ memberId: second.memberId, workspaceId: second.workspaceId, sessionId: second.sessionId })
    expect(readA).toEqual(projectedA)
    expect(readB).toEqual(projectedB)
    expect(readA!.currentSessionId).toBe(first.sessionId)
    expect(readB!.currentSessionId).toBe(second.sessionId)
    expect(readA!.currentSessionId).not.toBe(readB!.currentSessionId)
  })

  it('re-activation does not fail because the binding already exists', async () => {
    const harness = await boot()
    const member = await addMember(harness, 'e2-idem')
    const team = harness.ctx.agentTeam
    const before = team.executionBinding(member.memberId, member.workspaceId)
    await harness.ctx.agentTeam.suspendMember({ requestId: requestId('e2-idem-suspend'), memberId: member.memberId })
    await harness.ctx.agentTeam.resumeMember({ requestId: requestId('e2-idem-resume'), memberId: member.memberId })
    const after = team.executionBinding(member.memberId, member.workspaceId)
    expect(after).toBeDefined()
    expect(after!.generation).toBeGreaterThanOrEqual(before!.generation)
    expect(after!.state).toBe('active')
    // The user-visible half: a failed re-wire abandons activation, so the row
    // must stay active rather than degrade into an unavailable Member.
    const row = harness.ctx.agentTeam.membersForClient({ workspaceId: harness.workspaceId })
      .find(candidate => candidate.member.memberId === member.memberId)!
    expect(row.availability).toBe('active')
  })

  it('activation path produces a ProfileRevision carrying the input preset', async () => {
    const harness = await boot()
    const member = await addMember(harness, 'e2-profile')
    const revision = harness.ctx.agentTeam.profileRevisionOf(member.memberId)
    expect(revision).toBeDefined()
    expect(revision!.config.preset).toBe(member.presetId)
    expect(revision!.version).toBe(1)
    expect(revision!.createdBy).toBe('human')
  })

  it('does not modify old Member fields during wiring', async () => {
    const harness = await boot()
    const member = await addMember(harness, 'e2-fields')
    const before = structuredClone(member)
    const binding = harness.ctx.agentTeam.executionBinding(member.memberId, member.workspaceId)
    expect(binding).toBeDefined()
    const reread = harness.ctx.agentTeam.membersForClient({ workspaceId: harness.workspaceId })
      .find(row => row.member.memberId === member.memberId)!.member
    expect(reread.sessionId).toBe(before.sessionId)
    expect(reread.workspaceId).toBe(before.workspaceId)
    expect(reread.presetId).toBe(before.presetId)
  })

  it('keeps separate bindings across Workspaces', async () => {
    const harness = await boot()
    const member = await addMember(harness, 'e2-ws')
    const other = WorkspaceId('workspace:e2-other')
    const ledger = new (await import('../src/binding/binding-ledger.ts')).AgentTeamBindingLedger()
    const otherSession = SessionId('session:e2-other')
    await ledger.ensure({ memberId: member.memberId, workspaceId: member.workspaceId, sessionId: member.sessionId })
    await ledger.ensure({ memberId: member.memberId, workspaceId: other, sessionId: otherSession })
    expect(ledger.read(member.memberId, member.workspaceId)?.currentSessionId).toBe(member.sessionId)
    expect(ledger.read(member.memberId, other)?.currentSessionId).toBe(otherSession)
  })

  it('does not project a non-origin Workspace as a binding', async () => {
    const { AgentTeamLegacyProjector } = await import('../src/binding/binding-ledger.ts')
    const projector = new AgentTeamLegacyProjector(WorkspaceId('workspace:origin'))
    expect(() => projector.project({
      memberId: 'member:x' as AgentTeamMemberId, workspaceId: WorkspaceId('workspace:other'),
      sessionId: SessionId('session:x'),
    })).toThrow(/not origin/)
  })
})
