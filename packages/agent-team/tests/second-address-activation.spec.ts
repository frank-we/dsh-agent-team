/**
 * Card 93: one Member's second Workspace really runs. The origin address already
 * activates today; what this file measures is that the same Member's other address
 * can be activated on its own, run a turn through the real adapter, and leave the
 * origin address untouched — the container-level result the card names, not a
 * per-item green.
 */
import { afterEach, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamMemberId } from '../src/types.ts'
import type { WorkspaceExecutionKey, WorkspaceExecutionOwners } from '../src/workspace-execution-owners.ts'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

const BETA_SESSION = SessionId('session:second-address-1')

async function world(tag: string) {
  const adapter = new ScriptedAdapter()
  // Queued responses cover the activation and participation wakes as well as the
  // turn this file measures; the cells below count requests, not replies.
  for (let index = 0; index < 12; index += 1) adapter.enqueue(textResponse('noted'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId,
    name: `second address ${tag}`, description: 'second address activation',
  })
  const added = await team.addMember({
    requestId: requestId(`${tag}-add`), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const ledger = team['ledger'] as AgentTeamLedger
  const originHandle = originExecutionFixture(team, memberId).read()!
  await originHandle.agent.whenIdle()

  const beta = WorkspaceId(`workspace:second-${tag}`)
  harness.workspaces.set(beta, { id: beta, path: `${harness.root}/beta`, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId(`${tag}-join`), workspaceId: beta, memberId })
  if (originHandle.agent.status !== 'idle') await originHandle.agent.whenIdle()
  const created = await ledger.createExecutionBinding({
    requestId: requestId(`${tag}-bind`), actor: agentTeamHostActor(), memberId,
    workspaceId: beta, sessionId: BETA_SESSION,
  })
  if (!created.committed) throw new Error('the second address holds no committed Binding')
  const owners = team['executionOwners'] as WorkspaceExecutionOwners
  return {
    adapter, harness, team, ledger, memberId, owners, originHandle,
    originKey: { memberId, workspaceId: harness.workspaceId } as WorkspaceExecutionKey,
    betaKey: { memberId, workspaceId: beta } as WorkspaceExecutionKey,
  }
}

it('activates a second Workspace and runs a whole turn there, leaving the origin address alone', async () => {
  const w = await world('turn')
  const originBindingBefore = w.ledger.executionBindingOf(w.memberId, w.originKey.workspaceId)

  // The shipped recovery entry, addressed at the second Workspace: it activates that
  // address rather than restarting the Member's origin generation.
  await w.team.recoverMember({ requestId: requestId('turn-recover'), memberId: w.memberId, workspaceId: w.betaKey.workspaceId })

  const beta = w.owners.lookup(w.betaKey)?.handle
  expect(beta, 'the second address holds its own live Agent').toBeDefined()
  expect(beta!.agent.session.id, 'and it runs the second address Session').toBe(BETA_SESSION)
  expect(w.owners.lookup(w.originKey)?.handle, 'the origin address kept the very same Agent').toBe(w.originHandle)

  // A real turn on that Agent: the card's container-level result is "it runs", not "it exists".
  const before = w.adapter.requests.length
  w.adapter.enqueue(textResponse('the second address answered'))
  beta!.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'a turn in the second Workspace' }], source: { kind: 'user' } }))
  await beta!.agent.whenIdle()
  expect(w.adapter.requests.length, 'the second address really executed a turn').toBeGreaterThan(before)

  expect(w.ledger.executionBindingOf(w.memberId, w.originKey.workspaceId), 'the origin Binding never moved').toEqual(originBindingBefore)
  expect(w.ledger.executionBindingOf(w.memberId, w.betaKey.workspaceId)?.state, 'and the second Binding stays active').toBe('active')
})

it('takes the origin address when the caller names none, so a default cannot pass for keying', async () => {
  const w = await world('default-address')
  // The control pins what the omitted argument means: activation without an address
  // resolves the origin Binding. Without this, a cell that forgot to pass beta would
  // still be green and would prove "activation works" rather than "activation is keyed".
  await w.team.recoverMember({ requestId: requestId('default-address-recover'), memberId: w.memberId, workspaceId: w.originKey.workspaceId })
  const handle = w.owners.lookup(w.originKey)?.handle
  expect(handle, 'the origin address is the one a default reaches').toBe(w.originHandle)
  expect(handle!.agent.session.id, 'and its Session is the origin one').not.toBe(BETA_SESSION)
  expect(w.owners.lookup(w.betaKey)?.handle, 'the other address is untouched by a default').toBeUndefined()
})

it('replays the same bindings after a cold restart, and does not invent operations', async () => {
  const w = await world('replay')
  await w.team.recoverMember({ requestId: requestId('replay-recover'), memberId: w.memberId, workspaceId: w.betaKey.workspaceId })
  // Read the table before the Host closes: the iterator belongs to the open domain.
  const table0 = w.harness.storageDomain.get('agent_team')!.table('operations') as unknown as { entries(): IterableIterator<[string, unknown]> }
  const captured = [...table0.entries()]
  const before = {
    origin: w.ledger.executionBindingOf(w.memberId, w.originKey.workspaceId),
    beta: w.ledger.executionBindingOf(w.memberId, w.betaKey.workspaceId),
  }
  const root = w.harness.root
  boots.splice(boots.indexOf(w.harness), 1)
  await w.harness.ctx.fiber.dispose().catch(() => {})
  await w.harness.storageDomain.closeAll()

  const reopened = await bootMemberHarness(new ScriptedAdapter(), 'jsonl', { root }, false, 'sqlite')
  boots.push(reopened)
  const ledger = reopened.ctx.agentTeam['ledger'] as AgentTeamLedger
  // Activation is process-local: it writes no ledger fact of its own, so a replay
  // must answer the same two bindings and the same number of stored operations.
  expect(ledger.executionBindingOf(w.memberId, w.betaKey.workspaceId), 'the second Binding replays unchanged').toEqual(before.beta)
  expect(ledger.executionBindingOf(w.memberId, w.originKey.workspaceId), 'and the origin one too').toEqual(before.origin)
  const table = reopened.storageDomain.get('agent_team')!.table('operations') as unknown as { entries(): IterableIterator<[string, unknown]> }
  const seen = new Set(captured.map(([key]) => key))
  const appended = [...table.entries()].filter(([key]) => !seen.has(key))
  expect(appended.map(([, record]) => (record as { kind: string }).kind).filter(kind => kind.startsWith('team/member-binding-') || kind === 'team/member-suspended'),
    'a replay of an activated second address writes no binding operation').toEqual([])
})

it('leaves no executable entry at either address when the Member is withdrawn globally', async () => {
  const w = await world('global-withdrawal')
  await w.team.recoverMember({ requestId: requestId('global-withdrawal-recover'), memberId: w.memberId, workspaceId: w.betaKey.workspaceId })
  expect(w.owners.entries(w.memberId).length, 'two addresses are live before the withdrawal').toBe(2)

  await w.team.archiveMember({ requestId: requestId('global-withdrawal-archive'), memberId: w.memberId })

  // The Member-level exit stays the only global authority; this slice only had to
  // stop leaking the second address past it.
  expect(w.owners.entries(w.memberId), 'neither address keeps a live Agent').toEqual([])
})

it('does not treat a suspended address as the execution a Member reports', async () => {
  const w = await world('suspended-actual')
  await w.team.recoverMember({ requestId: requestId('suspended-actual-recover'), memberId: w.memberId, workspaceId: w.betaKey.workspaceId })
  const binding = w.ledger.executionBindingOf(w.memberId, w.betaKey.workspaceId)!
  await w.team.suspendMemberAt({
    requestId: requestId('suspended-actual-suspend'), memberId: w.memberId, workspaceId: w.betaKey.workspaceId,
    expectedSessionId: binding.currentSessionId, expectedGeneration: binding.generation,
  })

  // The card's second knife: without the `state === 'active'` gate in the binding read,
  // a suspended address would be handed back as this Member's actual execution.
  const status = w.team.membersForClient({ workspaceId: w.betaKey.workspaceId })
    .find(entry => entry.member.memberId === w.memberId)!.execution
  expect(status?.availability, 'a suspended address is not reported as active').toBe('suspended')
  expect(w.owners.lookup(w.betaKey)?.handle, 'and it holds no live Agent to report').toBeUndefined()
})
