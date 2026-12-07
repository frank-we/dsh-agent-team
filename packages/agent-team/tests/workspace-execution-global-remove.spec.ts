/**
 * Card 158: a global remove covers both real addresses — neither keeps an executable owner, the
 * durable Member row reads inactive, and both Workspaces project the Member unavailable. The
 * construction is the sanctioned real dual-address shape (joinWorkspace, a Host-authority Binding,
 * and a real Agent filed under it), rebuilt here rather than reaching into the accepted suspend
 * observation file, whose write domain this card must not extend.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamMemberId } from '../src/types.ts'
import type { WorkspaceExecutionKey, WorkspaceExecutionOwners } from '../src/workspace-execution-owners.ts'
import { bootMemberHarness, requestId, ScriptedAdapter } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

const BETA_SESSION = SessionId('session:global-remove-beta-1')

interface World {
  readonly harness: MemberBootResult
  readonly team: MemberBootResult['ctx']['agentTeam']
  readonly ledger: AgentTeamLedger
  readonly memberId: AgentTeamMemberId
  readonly owners: WorkspaceExecutionOwners
  readonly originKey: WorkspaceExecutionKey
  readonly originHandle: AgentHandle
  readonly betaKey: WorkspaceExecutionKey
  readonly betaHandle: AgentHandle
}

async function world(tag: string): Promise<World> {
  const adapter = new ScriptedAdapter()
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId,
    name: `global remove ${tag}`, description: 'dual-address remove',
  })
  const added = await team.addMember({
    requestId: requestId(`${tag}-add`), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const ledger = team['ledger'] as AgentTeamLedger
  const originHandle = originExecutionFixture(team, memberId).read()!
  await originHandle.agent.whenIdle()

  const beta = WorkspaceId(`workspace:global-remove-beta-${tag}`)
  harness.workspaces.set(beta, { id: beta, path: `${harness.root}/beta-checkout`, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId(`${tag}-join`), workspaceId: beta, memberId })
  if (originHandle.agent.status !== 'idle') await originHandle.agent.whenIdle()
  const created = await ledger.createExecutionBinding({
    requestId: requestId(`${tag}-bind`), actor: agentTeamHostActor(), memberId,
    workspaceId: beta, sessionId: BETA_SESSION,
  })
  if (!created.committed) throw new Error('the second address holds no committed Binding')
  const betaHandle: AgentHandle = await harness.ctx.agents.create({ sessionId: BETA_SESSION })
  const owners = team['executionOwners'] as WorkspaceExecutionOwners
  const betaKey: WorkspaceExecutionKey = { memberId, workspaceId: beta }
  owners.install(betaKey, betaHandle)

  return {
    harness, team, ledger, memberId, owners, originHandle, betaHandle,
    originKey: { memberId, workspaceId: harness.workspaceId }, betaKey,
  }
}

/** The durable operations table: the committed record behind every receipt. */
const removeOperations = (w: World): readonly Record<string, unknown>[] =>
  [...w.harness.storageDomain.get('agent_team')!.table('operations').entries()]
    .map(([, operation]) => operation as Record<string, unknown>)

const assertRealDualAddress = (w: World, label: string): void => {
  const bindings = [w.originKey, w.betaKey].map(key => w.ledger.executionBindingOf(key.memberId, key.workspaceId))
  expect({
    ownerCount: w.owners.entries(w.memberId).length,
    originOwner: w.owners.lookup(w.originKey)?.handle === w.originHandle,
    betaOwner: w.owners.lookup(w.betaKey)?.handle === w.betaHandle,
    originBinding: bindings[0]?.state,
    betaBinding: bindings[1]?.state,
    betaSession: bindings[1]?.currentSessionId,
    sessionsDistinct: w.originHandle.agent.session.id !== w.betaHandle.agent.session.id,
  }, `${label}: real A/B Binding and exact owner pre-state`).toEqual({
    ownerCount: 2,
    originOwner: true,
    betaOwner: true,
    originBinding: 'active',
    betaBinding: 'active',
    betaSession: BETA_SESSION,
    sessionsDistinct: true,
  })
}

it('builds real dual addresses before any remove: active Bindings, distinct Sessions, exact owners', async () => {
  const w = await world('global-remove-precondition')
  // The precondition is the whole first read: if B were synthetic, origin-only, or unbound, no
  // later cell could claim to measure a global remove at all. Asserted here on its own, with no
  // operation in between, so a fixture regression cannot hide behind the remove assertions.
  assertRealDualAddress(w, 'global-remove-precondition')
})

it('records the global removal receipt and the durable inactive Member state together', async () => {
  const w = await world('global-remove-receipt')
  assertRealDualAddress(w, 'global-remove-receipt')
  const request = requestId('global-remove-receipt-member-remove')

  const result = await w.team.removeMember({ requestId: request, memberId: w.memberId })
  const operation = removeOperations(w).find(candidate => candidate.operationId === result.receipt.operationId)
  const data = operation?.data as Record<string, unknown> | undefined
  const member = data?.member as Record<string, unknown> | undefined
  const observed = {
    receiptPresent: result.receipt.operationId !== undefined,
    receiptMatchesOperation: operation?.operationId === result.receipt.operationId,
    sequenceMatchesReceipt: operation?.sequence === result.receipt.sequence,
    requestId: String(result.receipt.requestId),
    operationKind: operation?.kind ?? 'missing',
    operationMemberId: member?.memberId ?? 'missing',
    removedMemberState: member?.state ?? 'missing',
    ledgerMemberState: w.ledger.getMember(w.memberId)?.state ?? 'missing',
  }

  expect(observed, 'the receipt, the cold operation record and the live ledger state agree on removal').toEqual({
    receiptPresent: true,
    receiptMatchesOperation: true,
    sequenceMatchesReceipt: true,
    requestId: String(request),
    operationKind: 'team/member-removed',
    operationMemberId: w.memberId,
    removedMemberState: 'inactive',
    ledgerMemberState: 'inactive',
  })
})

it('releases both real address owners and clears both captured Agents', async () => {
  const w = await world('global-remove-owners')
  assertRealDualAddress(w, 'global-remove-owners')
  const disposeA = vi.spyOn(w.originHandle, 'dispose')
  const disposeB = vi.spyOn(w.betaHandle, 'dispose')
  const before = {
    origin: w.owners.lookup(w.originKey)?.handle === w.originHandle,
    beta: w.owners.lookup(w.betaKey)?.handle === w.betaHandle,
    originForAgent: w.owners.forAgent(w.originHandle.agent) !== undefined,
    betaForAgent: w.owners.forAgent(w.betaHandle.agent) !== undefined,
  }
  expect(before, 'both exact addresses hold their own captured Agent before the operation').toEqual({
    origin: true, beta: true, originForAgent: true, betaForAgent: true,
  })

  await w.team.removeMember({ requestId: requestId('global-remove-owners-member-remove'), memberId: w.memberId })

  const observed = {
    entries: w.owners.entries(w.memberId).map(entry => String(entry.key.workspaceId)),
    originLookup: w.owners.lookup(w.originKey)?.handle === w.originHandle,
    betaLookup: w.owners.lookup(w.betaKey)?.handle === w.betaHandle,
    originForAgent: w.owners.forAgent(w.originHandle.agent) !== undefined,
    betaForAgent: w.owners.forAgent(w.betaHandle.agent) !== undefined,
    originDisposed: disposeA.mock.calls.length,
    betaDisposed: disposeB.mock.calls.length,
    originRegistry: w.harness.ctx.agents.get(w.originHandle.agent.session.id) !== undefined,
    betaRegistry: w.harness.ctx.agents.get(w.betaHandle.agent.session.id) !== undefined,
  }
  expect(observed, 'both exact owner entries and their captured Agents are gone after the remove').toEqual({
    entries: [], originLookup: false, betaLookup: false,
    originForAgent: false, betaForAgent: false,
    originDisposed: 1, betaDisposed: 1, originRegistry: false, betaRegistry: false,
  })
})

it('projects the removed Member as unavailable in both real Workspaces', async () => {
  const w = await world('global-remove-projection')
  assertRealDualAddress(w, 'global-remove-projection')
  const before = [w.originKey, w.betaKey].map(key => w.team.membersForClient({ workspaceId: key.workspaceId })
    .find(entry => entry.member.memberId === w.memberId)?.execution)
  expect(before.map(execution => execution?.availability), 'both address projections are active before the remove')
    .toEqual(['active', 'active'])

  await w.team.removeMember({ requestId: requestId('global-remove-projection-member-remove'), memberId: w.memberId })

  const observed = [w.originKey, w.betaKey].map(key => {
    const execution = w.team.membersForClient({ workspaceId: key.workspaceId })
      .find(entry => entry.member.memberId === w.memberId)?.execution
    return {
      availability: execution?.availability ?? 'missing',
      presence: execution?.presence ?? 'missing',
    }
  })
  expect(observed, 'each real Workspace reads the removed Member globally unavailable').toEqual([
    { availability: 'unavailable', presence: 'unavailable' },
    { availability: 'unavailable', presence: 'unavailable' },
  ])
})
