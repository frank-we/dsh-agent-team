import { originSessionFor } from './helpers/member-session.ts'
import { afterEach, describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { bootMemberHarness, EmptyAdapter, requestId, type MemberBootResult } from './helpers/member-boot.ts'
import { agentTeamHumanActor } from './helpers/host-harness.ts'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { AgentTeamLedger } from '../src/ledger.ts'
import { AgentTeamLegacyProjector } from '../src/binding/binding-ledger.ts'
import type { AgentTeamHostActor, AgentTeamMemberId, AgentTeamOperation, AgentTeamOperationId } from '../src/types.ts'

const host: AgentTeamHostActor = { kind: 'host', handle: 'agent-team' }
/** The durable ledger a cold reader builds over the table this harness already wrote. */
const ledgerAtBoot = (harness: MemberBootResult) =>
  new AgentTeamLedger(harness.storageDomain.get('agent_team')!.table('operations') as unknown as KvTable<AgentTeamOperationId, AgentTeamOperation>)
const harnesses: MemberBootResult[] = []
afterEach(async () => { for (const harness of harnesses.splice(0)) await harness.dispose() })

async function boot() {
  const harness = await bootMemberHarness(new EmptyAdapter())
  harnesses.push(harness)
  return harness
}

/**
 * A second registered preset, so a preset assertion cannot pass on a single
 * constant: the Hub ships exactly one value, `team-member`.
 */
async function registerCustomPreset(harness: MemberBootResult, id: string): Promise<void> {
  await harness.ctx.agentPresets.register({ id, plugins: [
    { id: 'member-context', name: '@contexera/dsh-agent-team/member-context' },
    { id: 'member-time-context', name: '@contexera/dsh-agent-team/member-time-context' },
    { id: 'team-tools', name: '@contexera/dsh-agent-team/tools' },
    { id: 'baseline-row', name: pathToFileURL(resolve('packages/agent-team/tests/helpers/optional-row-fixture.mjs')).href },
  ] })
}

async function addMember(harness: MemberBootResult, handle: string, presetId = 'team-member') {
  const added = await harness.ctx.agentTeam.addMember({
    requestId: requestId(`e2-add-${handle}`), workspaceId: harness.workspaceId, handle, description: '',
    presetId, projectRefs: [],
  })
  expect(added.status.availability).toBe('active')
  return added.status.member
}

function memberRow(harness: MemberBootResult, memberId: AgentTeamMemberId) {
  const row = harness.ctx.agentTeam.membersForClient({ workspaceId: harness.workspaceId })
    .find(candidate => candidate.member.memberId === memberId)
  expect(row).toBeDefined()
  return row!
}

describe('wired binding parity, same process only', () => {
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
      .project({ memberId: first.memberId, workspaceId: first.workspaceId, sessionId: originSessionFor(harness.ctx.agentTeam, first) })
    const projectedB = new AgentTeamLegacyProjector(second.workspaceId)
      .project({ memberId: second.memberId, workspaceId: second.workspaceId, sessionId: originSessionFor(harness.ctx.agentTeam, second) })
    expect(readA).toEqual(projectedA)
    expect(readB).toEqual(projectedB)
    expect(readA!.currentSessionId).toBe(originSessionFor(harness.ctx.agentTeam, first))
    expect(readB!.currentSessionId).toBe(originSessionFor(harness.ctx.agentTeam, second))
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
    expect(memberRow(harness, member.memberId).availability).toBe('active')
  })

  it('activation path carries the input preset into the ProfileRevision', async () => {
    const harness = await boot()
    await registerCustomPreset(harness, 'e2-profile-custom')
    const standard = await addMember(harness, 'e2-profile-standard')
    const custom = await addMember(harness, 'e2-profile-custom', 'e2-profile-custom')
    const standardRevision = harness.ctx.agentTeam.profileRevisionOf(standard.memberId)
    const customRevision = harness.ctx.agentTeam.profileRevisionOf(custom.memberId)
    expect(standardRevision).toBeDefined()
    expect(customRevision).toBeDefined()
    expect(standardRevision!.config.preset).toBe('team-member')
    // Two real activation paths, two different presets: hard-coding the preset
    // inside the wiring keeps the first green and turns this one red.
    expect(customRevision!.config.preset).toBe('e2-profile-custom')
    expect(customRevision!.version).toBe(1)
    expect(customRevision!.createdBy).toBe('human')
  })

  it('does not write back into the Member while wiring a re-activation', async () => {
    const harness = await boot()
    const member = await addMember(harness, 'e2-fields')
    await harness.ctx.agentTeam.suspendMember({ requestId: requestId('e2-fields-suspend'), memberId: member.memberId })
    // The snapshot is taken before the wiring pass, not after it: resumeMember
    // runs a full activation, which is where synthesizeProfile() and
    // ensure() execute. Taking it after addMember could only ever compare two
    // post-activation projections. The Member entity is frozen, so a write-back
    // inside the wiring throws and aborts activation instead of landing
    // silently: the mutation used to check this case reddens it that way.
    const before = structuredClone(memberRow(harness, member.memberId).member)
    await harness.ctx.agentTeam.resumeMember({ requestId: requestId('e2-fields-resume'), memberId: member.memberId })
    // Precondition: that wiring pass really ran, so the comparison is not vacuous.
    expect(harness.ctx.agentTeam.executionBinding(member.memberId, member.workspaceId)).toBeDefined()
    const after = memberRow(harness, member.memberId).member
    expect(originSessionFor(harness.ctx.agentTeam, after)).toBe(originSessionFor(harness.ctx.agentTeam, before))
    expect(after.workspaceId).toBe(before.workspaceId)
    expect(after.presetId).toBe(before.presetId)
    expect(after.handle).toBe(before.handle)
  })

  // C0-2 regression guard, NOT wiring evidence: this uses the durable ledger a
  // cold boot builds over the same table, so it stays green with the Host wiring
  // removed. The C0-2 obligation to cover the Workspace dimension on the
  // production path is still open.
  it('keeps separate bindings across Workspaces', async () => {
    const test = await boot()
    const member = await addMember(test, 'e2-ws')
    const ledger = ledgerAtBoot(test)
    const other = WorkspaceId('workspace:e2-other')
    const otherSession = SessionId('session:e2-other')
    await ledger.joinWorkspace({ requestId: requestId('e2-ws-join'), actor: agentTeamHumanActor(), memberId: member.memberId, workspaceId: other })
    await ledger.createExecutionBinding({ requestId: requestId('e2-ws-bind'), actor: host, memberId: member.memberId, workspaceId: other, sessionId: otherSession })
    expect(ledger.executionBindingOf(member.memberId, member.workspaceId)?.currentSessionId).toBe(ledger.durableMemberSessionOf(member))
    expect(ledger.executionBindingOf(member.memberId, other)?.currentSessionId).toBe(otherSession)
  })

  it('does not project a non-origin Workspace as a binding', async () => {
    const { AgentTeamLegacyProjector } = await import('../src/binding/binding-ledger.ts')
    const projector = new AgentTeamLegacyProjector(WorkspaceId('workspace:origin'))
    expect(() => projector.project({
      memberId: 'member:x' as AgentTeamMemberId, workspaceId: WorkspaceId('workspace:other'),
      sessionId: SessionId('session:x'),
    })).toThrow(/not origin/)
  })

  it('keeps a retired binding retired instead of reviving it', async () => {
    const test = await boot()
    const member = await addMember(test, 'e2-retired')
    const ledger = ledgerAtBoot(test)
    const bound = ledger.executionBindingOf(member.memberId, member.workspaceId)!
    await ledger.retireExecutionBinding({ requestId: requestId('e2-retired-retire'), actor: host, memberId: member.memberId,
      workspaceId: member.workspaceId, expectedSessionId: bound.currentSessionId, expectedGeneration: bound.generation })
    const head = ledger.status().operationCount
    const kept = await new AgentTeamLegacyProjector(member.workspaceId).adopt(ledger, member.memberId)
    expect(kept.committed).toBe(false)
    expect(kept.binding.state).toBe('retired')
    expect(kept.binding.generation).toBe(bound.generation)
    expect(ledger.status().operationCount).toBe(head)
  })

  it('advances the generation only when the durable binding moves to another Session', async () => {
    const test = await boot()
    const member = await addMember(test, 'e2-generation')
    const ledger = ledgerAtBoot(test)
    const bound = ledger.executionBindingOf(member.memberId, member.workspaceId)!
    expect(bound.generation).toBe(1)
    const head = ledger.status().operationCount
    // Same Session: adoption answers the stored binding and writes nothing.
    const same = await new AgentTeamLegacyProjector(member.workspaceId).adopt(ledger, member.memberId)
    expect(same.committed).toBe(false)
    expect(same.binding.generation).toBe(1)
    expect(ledger.status().operationCount).toBe(head)
    // Recycled Session: the durable replacement is the reachable production path
    // after a session recycle hands a new sessionId to the activation call.
    const swapped = await ledger.replaceExecutionBinding({ requestId: requestId('e2-generation-replace'), actor: host,
      memberId: member.memberId, workspaceId: member.workspaceId,
      expectedSessionId: bound.currentSessionId, expectedGeneration: bound.generation,
      sessionId: SessionId('session:e2-generation-next') })
    expect(swapped.committed).toBe(true)
    expect(swapped.value.binding.generation).toBe(2)
    expect(swapped.value.binding.currentSessionId).toBe(SessionId('session:e2-generation-next'))
  })
})

describe('profile revision refresh, same process only', () => {
  it('derives the revision from the stored row at activation', async () => {
    const harness = await boot()
    await registerCustomPreset(harness, 'f6-activation-preset')
    const added = await harness.ctx.agentTeam.addMember({
      requestId: requestId('f6-activation'), workspaceId: harness.workspaceId, handle: 'f6-activation', description: '',
      presetId: 'f6-activation-preset', projectRefs: [],
      model: { provider: 'mock', model: 'f6-pinned' },
      capabilities: { skills: { allow: ['alpha'] } },
    })
    expect(added.status.availability).toBe('active')
    const stored = memberRow(harness, added.status.member.memberId).member
    // Non-default input facts: comparing against an unset field would pass on a
    // revision that never refreshed at all.
    expect(stored.presetId).toBe('f6-activation-preset')
    expect(stored.model).toEqual({ provider: 'mock', model: 'f6-pinned' })
    const revision = harness.ctx.agentTeam.profileRevisionOf(stored.memberId)
    expect(revision).toBeDefined()
    expect(revision!.config.preset).toBe(stored.presetId)
    // The legacy projection pins the row's model and limits its allow-list; the old probe was
    // written against the pre-three-state shape, so it unwraps the same facts.
    expect(revision!.config.model).toEqual({ kind: 'pinned', ...stored.model })
    expect(revision!.config.skills).toEqual({ kind: 'limited', allow: stored.capabilities?.skills?.allow ?? [] })
  })

  it('refreshes the revision after a model edit through updateMember', async () => {
    const harness = await boot()
    const member = await addMember(harness, 'f6-model-edit')
    const team = harness.ctx.agentTeam
    await team.updateMember({
      requestId: requestId('f6-model-edit-call'), memberId: member.memberId,
      handle: member.handle, description: member.description,
      model: { provider: 'mock', model: 'f6-switched' },
    })
    expect(memberRow(harness, member.memberId).member.model).toEqual({ provider: 'mock', model: 'f6-switched' })
    expect(team.profileRevisionOf(member.memberId)!.config.model).toEqual({ kind: 'pinned', provider: 'mock', model: 'f6-switched' })
  })

  it('refreshes the revision when a submission outside updateMember moves the stored model', async () => {
    const harness = await boot()
    const member = await addMember(harness, 'f6-legacy-model')
    const team = harness.ctx.agentTeam
    // The legacy Host entry writes `member.model` through the ledger without
    // passing `updateMember`, so a refresh wired only into the edit entry would
    // leave this revision stale.
    const delegate = team as unknown as { delegateMemberModelSubmission(request: unknown, memberId: string): Promise<unknown> }
    await delegate.delegateMemberModelSubmission({ provider: 'mock', model: 'f6-legacy' }, member.memberId)
    expect(memberRow(harness, member.memberId).member.model).toEqual({ provider: 'mock', model: 'f6-legacy' })
    expect(team.profileRevisionOf(member.memberId)!.config.model).toEqual({ kind: 'pinned', provider: 'mock', model: 'f6-legacy' })
    // The edit-entry submission remote is the other writer of the same fact.
    const target = team.memberModelTarget({ memberId: member.memberId, workspaceId: member.workspaceId })
    await team.submitMemberModelTarget({
      requestId: requestId('f6-remote-model'), memberId: member.memberId,
      model: { provider: 'mock', model: 'f6-remote' }, expectedTargetVersion: target.targetVersion,
    })
    expect(memberRow(harness, member.memberId).member.model).toEqual({ provider: 'mock', model: 'f6-remote' })
    expect(team.profileRevisionOf(member.memberId)!.config.model).toEqual({ kind: 'pinned', provider: 'mock', model: 'f6-remote' })
  })

  it('refreshes the revision after a capability edit', async () => {
    const harness = await boot()
    const member = await addMember(harness, 'f6-capability')
    const team = harness.ctx.agentTeam
    // `capabilities.skills`, not `.tools`: every Member the Host creates starts
    // with a unified toolSelection, and a tools write is refused outright
    // (tool-selection-required) instead of reaching the refresh. The skills
    // field exercises the same branch of the refresh, which derives the whole
    // config from `current.capabilities`.
    expect(member.capabilities).toBeUndefined()
    await team.updateMember({
      requestId: requestId('f6-capability-call'), memberId: member.memberId,
      handle: member.handle, description: member.description,
      capabilities: { skills: { allow: ['alpha'] } },
    })
    expect(memberRow(harness, member.memberId).member.capabilities?.skills?.allow).toEqual(['alpha'])
    expect(team.profileRevisionOf(member.memberId)!.config.skills).toEqual({ kind: 'limited', allow: ['alpha'] })
  })

  it('refreshes the revision when a suspended Member is edited', async () => {
    const harness = await boot()
    const member = await addMember(harness, 'f6-suspended')
    const team = harness.ctx.agentTeam
    // A suspended Member has no live handle, so the edit never enters the
    // live-apply branch: a refresh wired inside it would leave this stale.
    await team.suspendMember({ requestId: requestId('f6-suspended-suspend'), memberId: member.memberId })
    expect(memberRow(harness, member.memberId).availability).toBe('suspended')
    await team.updateMember({
      requestId: requestId('f6-suspended-call'), memberId: member.memberId,
      handle: member.handle, description: member.description,
      model: { provider: 'mock', model: 'f6-suspended-model' },
    })
    expect(memberRow(harness, member.memberId).member.model).toEqual({ provider: 'mock', model: 'f6-suspended-model' })
    expect(team.profileRevisionOf(member.memberId)!.config.model).toEqual({ kind: 'pinned', provider: 'mock', model: 'f6-suspended-model' })
  })
})
