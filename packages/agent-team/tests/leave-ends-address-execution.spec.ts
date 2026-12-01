/**
 * #101 — leaving a Workspace ends that address's execution.
 *
 * Leaving is a durable ledger step that withdraws participation, and until now
 * it never touched the execution face: the ledger said the Member had left while
 * the address still held a live Agent, an `executionOwners` entry and an `active`
 * Binding. The three things this file pins are that the entry is gone, that the
 * Binding is retired on disk (so a restart cannot resurrect it), and that the
 * second entry — the sweep for a Workspace the registry no longer knows — ends it
 * too. The other address must come through untouched; that half is a companion
 * assertion, green at the baseline, and it is the target of the knife that
 * converges by disposing every address.
 */
import { afterEach, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import type { AgentTeamProjectRef } from '../src/types.ts'

const boots: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

const SECOND_SESSION = SessionId('session:leave-convergence-B')

/** One Member, a live origin address A and a real second address B in its own Workspace. */
async function world(tag: string) {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 16; index += 1) adapter.enqueue(textResponse('noted'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-alpha`), workspaceId: harness.workspaceId,
    name: `leave ${tag}`, description: 'leave ends the address execution',
  })
  const alphaRef = project.project.projectRef as AgentTeamProjectRef
  const added = await team.addMember({
    requestId: requestId(`${tag}-member`), workspaceId: harness.workspaceId,
    handle: 'leaver', description: '', presetId: 'team-member', projectRefs: [alphaRef],
  })
  const memberId = added.status.member.memberId
  const ledger = team['ledger'] as AgentTeamLedger
  const origin = originExecutionFixture(team, memberId).read()!
  await origin.agent.whenIdle()

  const beta = WorkspaceId(`workspace:leave-${tag}-B`)
  harness.workspaces.set(beta, { id: beta, path: harness.checkout, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId(`${tag}-join`), workspaceId: beta, memberId })
  if (origin.agent.status !== 'idle') await origin.agent.whenIdle()
  const created = await harness.ctx.agents.create({ sessionId: SECOND_SESSION })
  installModelSelection(created.agent.ctx, { current: { provider: 'mock', model: 'mock' }, assembled: undefined })
  await harness.ctx.agentPresets.mount(created.agent.ctx, 'team-member')
  await ledger.createExecutionBinding({
    requestId: requestId(`${tag}-bind`), actor: teamHumanActor(), memberId,
    workspaceId: beta, sessionId: created.agent.session.id,
  })
  const keyA: WorkspaceExecutionKey = { memberId, workspaceId: harness.workspaceId }
  const keyB: WorkspaceExecutionKey = { memberId, workspaceId: beta }
  team['executionOwners'].install(keyB, created)
  const boot = await team.createProject({
    requestId: requestId(`${tag}-beta`), workspaceId: beta, name: `leave beta ${tag}`,
    description: '', memberIds: [memberId],
  })
  const betaRef = boot.project.projectRef as AgentTeamProjectRef
  await origin.agent.whenIdle()
  await created.agent.whenIdle()

  /** The execution face of one address, as three separate answers. */
  const faceOf = (key: WorkspaceExecutionKey) => ({
    entry: team['executionOwners'].lookup(key)?.handle === undefined ? 'absent' : 'present',
    binding: ledger.executionBindingOf(key.memberId, key.workspaceId)?.state ?? 'none',
  })

  return { harness, team, ledger, adapter, memberId, beta, betaRef, alphaRef, origin, agentB: created.agent, keyA, keyB, faceOf }
}

/** The Host's own actor for a durable binding write (the same one the Host passes). */
const teamHumanActor = () => agentTeamHostActor()

// ── 判据 1: the left address holds no execution and no active Binding ──────

it('leaving a Workspace removes that address execution entry and retires its Binding', async () => {
  const w = await world('ends')
  // The premise: before the leave, this address really is an execution.
  expect(w.faceOf(w.keyB).entry, 'B holds an execution entry before the leave').toBe('present')
  expect(w.faceOf(w.keyB).binding, 'and an active Binding').toBe('active')

  const left = await w.team.leaveWorkspace({
    requestId: requestId('ends-leave'), workspaceId: w.beta, memberId: w.memberId,
  })
  expect(left.receipt.operationId, 'the leave committed an operation').toBeDefined()
  expect(w.ledger.participatesIn(w.memberId, w.beta), 'the Member no longer participates there').toBe(false)

  // Load-bearing: the execution face went with it.
  expect(w.faceOf(w.keyB).entry, 'the left address holds no execution entry').toBe('absent')
  expect(w.faceOf(w.keyB).binding, 'and its Binding is no longer active').not.toBe('active')
})

// ── 判据 2: durable — one leave, two ledger operations, retired on disk ────

it('the leave writes the retirement to the ledger, so a restart cannot revive it', async () => {
  const w = await world('durable')
  const before = w.team.status().sequence
  await w.team.leaveWorkspace({
    requestId: requestId('durable-leave'), workspaceId: w.beta, memberId: w.memberId,
  })
  // Two operations: the leave's own, and the retirement it must also write.
  // A memory-only convergence stops at +1 and a doubled retirement reaches +3.
  expect(w.team.status().sequence, 'the leave and the retirement are both ledger operations')
    .toBe(before + 2)
  expect(w.ledger.executionBindingOf(w.memberId, w.beta)?.state,
    'and the retired state is what the ledger holds').toBe('retired')

  // Cold read, over a fresh boot of the same root: a memory-only retirement
  // would come back alive here, which is the whole point of the second half.
  // The first Host must be down first — a second boot over a live sqlite file
  // reads whatever the first one has not flushed yet, which is a race, not a
  // cold read.
  const root = w.harness.root
  boots.splice(boots.indexOf(w.harness), 1)
  await w.harness.ctx.fiber.dispose().catch(() => {})
  await w.harness.storageDomain.closeAll()
  const reopened = await bootMemberHarness(new ScriptedAdapter(), 'jsonl', { root }, false, 'sqlite')
  boots.push(reopened)
  const coldLedger = reopened.ctx.agentTeam['ledger'] as AgentTeamLedger
  expect(coldLedger.executionBindingOf(w.memberId, w.beta)?.state,
    'and a restart reads the same retired row').toBe('retired')
  expect(coldLedger.participatesIn(w.memberId, w.beta), 'with participation still withdrawn').toBe(false)
})

// ── 判据 3: the sweep entry converges too ─────────────────────────────────

it('the sweep for a Workspace the registry no longer knows ends that address too', async () => {
  const w = await world('sweep')
  // The sweep runs at boot for every address whose Workspace the registry does
  // not know. Forgetting B from the registry is what makes this boot take that
  // entry — the leave itself is never called here.
  w.harness.workspaces.delete(w.beta)
  // Same reason as criterion 2: this boot is the cold one, so the first Host
  // has to be gone and its sqlite file closed before it starts.
  const root = w.harness.root
  boots.splice(boots.indexOf(w.harness), 1)
  await w.harness.ctx.fiber.dispose().catch(() => {})
  await w.harness.storageDomain.closeAll()

  const reopened = await bootMemberHarness(new ScriptedAdapter(), 'jsonl', { root }, false, 'sqlite')
  boots.push(reopened)
  const swept = reopened.ctx.agentTeam
  const sweptLedger = swept['ledger'] as AgentTeamLedger

  expect(sweptLedger.participatesIn(w.memberId, w.beta), 'the sweep withdrew the participation').toBe(false)
  // Load-bearing: the sweep converged the execution face as well, not just the
  // ledger row — this is the entry that a fix touching only `@Remote` misses.
  expect(sweptLedger.executionBindingOf(w.memberId, w.beta)?.state,
    'and the sweep retired that address Binding').not.toBe('active')
})

// ── 判据 4: replaying the same leave adds no second retirement ────────────

it('replaying the same leave adds no second retirement and raises no mixed error', async () => {
  const w = await world('replay')
  const request = { requestId: requestId('replay-leave'), workspaceId: w.beta, memberId: w.memberId }
  await w.team.leaveWorkspace(request)
  const after = w.team.status().sequence
  const again = await w.team.leaveWorkspace(request)
  expect(again.receipt.operationId, 'the replay answers the stored receipt').toBeDefined()
  expect(w.team.status().sequence, 'and appends nothing').toBe(after)
  expect(w.ledger.executionBindingOf(w.memberId, w.beta)?.state,
    'with the Binding still retired rather than re-retired').toBe('retired')
})

// ── companion: the other address comes through untouched (K2's target) ────

it('the other address keeps its own execution and Binding through the leave', async () => {
  const w = await world('other')
  const before = {
    entry: w.team['executionOwners'].lookup(w.keyA)?.handle,
    binding: w.ledger.executionBindingOf(w.memberId, w.harness.workspaceId),
  }
  await w.team.leaveWorkspace({
    requestId: requestId('other-leave'), workspaceId: w.beta, memberId: w.memberId,
  })
  expect(w.team['executionOwners'].lookup(w.keyA)?.handle === before.entry,
    'the origin address keeps the very same Agent').toBe(true)
  expect(w.ledger.executionBindingOf(w.memberId, w.harness.workspaceId),
    'and its Binding row is unchanged').toEqual(before.binding)
})
