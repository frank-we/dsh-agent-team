/**
 * Card 92: one Workspace's execution stops without the Member's other Workspace stopping.
 *
 * The second address is the sanctioned construction from card 89 — `joinWorkspace`, a Host-authority
 * Binding, and a real Agent filed under it — because no production second address is opened by this
 * slice. What these cells measure is the shape the Host now has: a per-address stop and return, with
 * the Member-level convergence left untouched.
 */
import { afterEach, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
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

const BETA_SESSION = SessionId('session:lifecycle-beta-1')

interface World {
  readonly adapter: ScriptedAdapter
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
    name: `lifecycle ${tag}`, description: 'address lifecycle',
  })
  const added = await team.addMember({
    requestId: requestId(`${tag}-add`), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const ledger = team['ledger'] as AgentTeamLedger
  const originHandle = originExecutionFixture(team, memberId).read()!
  await originHandle.agent.whenIdle()

  const beta = WorkspaceId(`workspace:lifecycle-beta-${tag}`)
  harness.workspaces.set(beta, { id: beta, path: `${harness.root}/beta-checkout`, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId(`${tag}-join`), workspaceId: beta, memberId })
  // The participation change wakes the origin generation; drain it so the address
  // states below belong to a quiet pair rather than to a turn in flight.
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
    adapter, harness, team, ledger, memberId, owners, originHandle, betaHandle,
    originKey: { memberId, workspaceId: harness.workspaceId }, betaKey,
  }
}

/** The suspend request the Host exposes, with the expectation the address currently holds. */
const suspendAt = (w: World, key: WorkspaceExecutionKey, tag: string) => w.team.suspendMemberAt({
  requestId: requestId(`${tag}-suspend`), memberId: key.memberId, workspaceId: key.workspaceId,
  expectedSessionId: w.ledger.executionBindingOf(key.memberId, key.workspaceId)!.currentSessionId,
  expectedGeneration: w.ledger.executionBindingOf(key.memberId, key.workspaceId)!.generation,
})

const resumeAt = (w: World, key: WorkspaceExecutionKey, tag: string) => w.team.resumeMemberAt({
  requestId: requestId(`${tag}-resume`), memberId: key.memberId, workspaceId: key.workspaceId,
  expectedSessionId: w.ledger.executionBindingOf(key.memberId, key.workspaceId)!.currentSessionId,
  expectedGeneration: w.ledger.executionBindingOf(key.memberId, key.workspaceId)!.generation,
})

it('stops one address and leaves the other address of the same Member running', async () => {
  const w = await world('stop-one')
  const before = w.ledger.executionBindingOf(w.memberId, w.originKey.workspaceId)!

  await suspendAt(w, w.betaKey, 'stop-one')

  // B stopped: its Binding says so and its Agent is no longer in the one live store.
  expect(w.ledger.executionBindingOf(w.memberId, w.betaKey.workspaceId)!.state, 'the stopped address is suspended').toBe('suspended')
  expect(w.owners.lookup(w.betaKey)?.handle, 'the stopped address holds no live Agent').toBeUndefined()
  // A did not move: same Binding object content and the same Agent identity.
  expect(w.ledger.executionBindingOf(w.memberId, w.originKey.workspaceId), 'the other address keeps its Binding').toEqual(before)
  expect(w.owners.lookup(w.originKey)?.handle, 'the other address keeps its own Agent').toBe(w.originHandle)
  // And it still runs a whole turn: stopping B must not have parked A's input path.
  w.adapter.enqueue(textResponse('A kept working while B was stopped.'))
  w.originHandle.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'keep going' }], source: { kind: 'user' } }))
  await w.originHandle.agent.whenIdle()
  expect(w.adapter.requests.length, 'the other address really executed a turn').toBeGreaterThan(0)
  expect(w.owners.lookup(w.originKey)?.handle, 'and did so on the very same Agent').toBe(w.originHandle)
  // And the stop did not rebuild anything: the address kept its Session and generation.
  const stopped = w.ledger.executionBindingOf(w.memberId, w.betaKey.workspaceId)!
  expect(stopped.currentSessionId, 'a stop is not a generation swap').toBe(BETA_SESSION)
  expect(stopped.generation, 'a stop is not a generation swap').toBe(1)
})

it('leaves no half state behind: the stopped address owns no entry in the live store', async () => {
  const w = await world('half-state')
  await suspendAt(w, w.betaKey, 'half-state')

  // The criterion is the store, not the Binding: a record saying "suspended" while the Agent still
  // runs is exactly the half state this slice exists to rule out.
  const live = w.owners.entries(w.memberId).map(entry => String(entry.key.workspaceId))
  expect(live, 'the stopped address is gone from the live store').toEqual([String(w.originKey.workspaceId)])
})

it('reports each address its own availability', async () => {
  const w = await world('read-face')
  await suspendAt(w, w.betaKey, 'read-face')

  const at = (workspaceId: WorkspaceId) => w.team.membersForClient({ workspaceId })
    .find(entry => entry.member.memberId === w.memberId)!.execution
  expect(at(w.betaKey.workspaceId)?.availability, 'the stopped address reads suspended').toBe('suspended')
  expect(at(w.originKey.workspaceId)?.availability, 'the running address still reads active').toBe('active')
})

it('returns one address to active without restarting the other', async () => {
  const w = await world('return-one')
  const before = w.ledger.executionBindingOf(w.memberId, w.originKey.workspaceId)!
  await suspendAt(w, w.betaKey, 'return-one')
  await resumeAt(w, w.betaKey, 'return-one')

  expect(w.ledger.executionBindingOf(w.memberId, w.betaKey.workspaceId)!.state, 'the returned address is active again').toBe('active')
  expect(w.ledger.executionBindingOf(w.memberId, w.betaKey.workspaceId)!.currentSessionId, 'and keeps the Session it held').toBe(BETA_SESSION)
  // Resume returns the generation it suspended rather than rebuilding one: this half lives here, not
  // in the stop cell, so the criterion has evidence of its own instead of sharing one assertion.
  expect(w.ledger.executionBindingOf(w.memberId, w.betaKey.workspaceId)!.generation, 'a return is not a new generation').toBe(1)
  expect(w.ledger.executionBindingOf(w.memberId, w.originKey.workspaceId), 'the other address never moved').toEqual(before)
  expect(w.owners.lookup(w.originKey)?.handle, 'and kept the very same Agent').toBe(w.originHandle)
})

it('refuses an expectation the address no longer holds', async () => {
  const w = await world('stale-expected')
  const binding = w.ledger.executionBindingOf(w.memberId, w.betaKey.workspaceId)!
  const refusal = await w.team.suspendMemberAt({
    requestId: requestId('stale-expected-suspend'), memberId: w.memberId, workspaceId: w.betaKey.workspaceId,
    expectedSessionId: binding.currentSessionId, expectedGeneration: binding.generation + 1,
  }).then(() => undefined, (error: unknown) => error as Error)

  expect(String(refusal), 'a stale generation is refused by name').toContain('than the one this request expects')
  expect(w.ledger.executionBindingOf(w.memberId, w.betaKey.workspaceId)!.state, 'and nothing was stopped').toBe('active')
  expect(w.owners.lookup(w.betaKey)?.handle, 'nor disposed').toBe(w.betaHandle)
})

it('leaves every address Binding untouched when the Member is globally withdrawn', async () => {
  const w = await world('global-state')
  const before = [w.originKey, w.betaKey].map(key => w.ledger.executionBindingOf(key.memberId, key.workspaceId))

  await w.team.suspendMember({ requestId: requestId('global-state-member-suspend'), memberId: w.memberId })

  // The address-level guard that refuses a resume during a global stop holds only because a global
  // stop never writes the address layer. Asserted, not assumed: an implementation that folded the
  // global state into every Binding would make that guard unreachable and the stop unreadable.
  const after = [w.originKey, w.betaKey].map(key => w.ledger.executionBindingOf(key.memberId, key.workspaceId))
  expect(after, 'a global stop does not rewrite any address Binding').toEqual(before)
  expect(after.map(binding => binding!.state), 'both addresses are still active at their own layer').toEqual(['active', 'active'])
})

it('keeps a resumed address unreadable as available while the Member is globally stopped', async () => {
  const w = await world('global-unavailable')
  await suspendAt(w, w.betaKey, 'global-unavailable')
  await w.team.suspendMember({ requestId: requestId('global-unavailable-member-suspend'), memberId: w.memberId })
  await resumeAt(w, w.betaKey, 'global-unavailable')

  // The address write succeeds; the read face still answers the Member's own stop first, so the
  // pair cannot be read as "available again".
  expect(w.ledger.executionBindingOf(w.memberId, w.betaKey.workspaceId)!.state, 'the address write landed').toBe('active')
  const availability = w.team.membersForClient({ workspaceId: w.betaKey.workspaceId })
    .find(entry => entry.member.memberId === w.memberId)!.execution?.availability
  expect(availability, 'the Member-level stop outranks the address layer').toBe('suspended')
})

it('keeps the stopped address stopped across a cold restart', async () => {
  const w = await world('durable')
  await suspendAt(w, w.betaKey, 'durable')
  const root = w.harness.root
  // This harness is closed here, not in `afterEach`: the point is a process that ends and a new one
  // that boots over the same durable tree.
  // Close the Host but keep the durable tree: `dispose()` would delete the root this cell exists to reopen.
  boots.splice(boots.indexOf(w.harness), 1)
  await w.harness.ctx.fiber.dispose().catch(() => {})
  await w.harness.storageDomain.closeAll()

  const reopened = await bootMemberHarness(new ScriptedAdapter(), 'jsonl', { root }, false, 'sqlite')
  boots.push(reopened)
  const ledger = reopened.ctx.agentTeam['ledger'] as AgentTeamLedger
  const owners = reopened.ctx.agentTeam['executionOwners'] as WorkspaceExecutionOwners

  // The stop is durable, so the new process must not treat that address as runnable. An
  // implementation that only disposed the Agent would answer `active` here and the address would
  // quietly come back to life on every restart.
  expect(ledger.executionBindingOf(w.memberId, w.betaKey.workspaceId)?.state, 'the stop survived the restart').toBe('suspended')
  expect(owners.lookup(w.betaKey)?.handle, 'and the stopped address was not re-activated').toBeUndefined()
  expect(ledger.executionBindingOf(w.memberId, w.originKey.workspaceId)?.state, 'the other address stays active').toBe('active')
  expect(owners.lookup(w.originKey)?.handle, 'and boots with its own Agent').toBeDefined()
})

it('leaves no executable entry anywhere once the Member is archived', async () => {
  const w = await world('global-exit')
  await w.team.archiveMember({ requestId: requestId('global-exit-archive'), memberId: w.memberId })

  // The Member-level exit is untouched by this slice, and this is its control: both addresses leave.
  expect(w.owners.entries(w.memberId), 'no address keeps a live Agent').toEqual([])
})
