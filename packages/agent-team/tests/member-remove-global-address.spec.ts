import { afterEach, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamMemberId } from '../src/types.ts'
import type { WorkspaceExecutionKey, WorkspaceExecutionOwners } from '../src/workspace-execution-owners.ts'
import { access } from 'node:fs/promises'
import { bootMemberHarness, requestId, ScriptedAdapter } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

const BETA_SESSION = SessionId('session:remove-global-address-beta')

interface RemoveWorld {
  readonly harness: MemberBootResult
  readonly team: MemberBootResult['ctx']['agentTeam']
  readonly ledger: AgentTeamLedger
  readonly memberId: AgentTeamMemberId
  readonly privateMemoryPath: string
  readonly owners: WorkspaceExecutionOwners
  readonly originKey: WorkspaceExecutionKey
  readonly originHandle: AgentHandle
  readonly betaKey: WorkspaceExecutionKey
  readonly betaHandle: AgentHandle
}

async function removeWorld(): Promise<RemoveWorld> {
  const harness = await bootMemberHarness(new ScriptedAdapter(), 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId('remove-global-address-project'), workspaceId: harness.workspaceId,
    name: 'remove global address', description: 'remove all Workspace addresses',
  })
  const added = await team.addMember({
    requestId: requestId('remove-global-address-add'), workspaceId: harness.workspaceId,
    handle: 'remove-global-address', description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const privateMemoryPath = added.status.member.privateMemoryPath
  const originHandle = originExecutionFixture(team, memberId).read()!
  await originHandle.agent.whenIdle()

  const beta = WorkspaceId('workspace:remove-global-address-beta')
  harness.workspaces.set(beta, { id: beta, path: `${harness.root}/beta-checkout`, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId('remove-global-address-join'), workspaceId: beta, memberId })
  if (originHandle.agent.status !== 'idle') await originHandle.agent.whenIdle()

  const ledger = team['ledger'] as AgentTeamLedger
  const binding = await ledger.createExecutionBinding({
    requestId: requestId('remove-global-address-binding'), actor: agentTeamHostActor(),
    memberId, workspaceId: beta, sessionId: BETA_SESSION,
  })
  if (!binding.committed) throw new Error('the second address did not commit an active Binding')
  const betaHandle: AgentHandle = await harness.ctx.agents.create({ sessionId: BETA_SESSION })
  const owners = team['executionOwners'] as WorkspaceExecutionOwners
  const originKey: WorkspaceExecutionKey = { memberId, workspaceId: harness.workspaceId }
  const betaKey: WorkspaceExecutionKey = { memberId, workspaceId: beta }
  owners.install(betaKey, betaHandle)

  return { harness, team, ledger, memberId, privateMemoryPath, owners, originKey, originHandle, betaKey, betaHandle }
}

it('removes every real Workspace address, not only the Member origin address', async () => {
  const world = await removeWorld()
  const before = {
    ownerCount: world.owners.entries(world.memberId).length,
    originBinding: world.ledger.executionBindingOf(world.memberId, world.originKey.workspaceId)?.state,
    betaBinding: world.ledger.executionBindingOf(world.memberId, world.betaKey.workspaceId)?.state,
    distinctSessions: world.originHandle.agent.session.id !== world.betaHandle.agent.session.id,
  }
  expect(before, 'remove must start with one Member holding two active real addresses').toEqual({
    ownerCount: 2, originBinding: 'active', betaBinding: 'active', distinctSessions: true,
  })

  await world.team.removeMember({ requestId: requestId('remove-global-address-remove'), memberId: world.memberId })
  const memoryExists = await access(world.privateMemoryPath).then(() => true, () => false)
  const after = {
    memberState: world.ledger.getMember(world.memberId)?.state,
    ownerEntries: world.owners.entries(world.memberId).map(entry => String(entry.key.workspaceId)),
    originOwner: world.owners.lookup(world.originKey)?.handle === world.originHandle,
    betaOwner: world.owners.lookup(world.betaKey)?.handle === world.betaHandle,
    originAgent: world.harness.ctx.agents.get(world.originHandle.agent.session.id) !== undefined,
    betaAgent: world.harness.ctx.agents.get(world.betaHandle.agent.session.id) !== undefined,
    memoryExists,
  }
  expect(after, 'remove releases every executable address and deletes the removed Member memory').toEqual({
    memberState: 'inactive', ownerEntries: [], originOwner: false, betaOwner: false,
    originAgent: false, betaAgent: false, memoryExists: false,
  })
})
