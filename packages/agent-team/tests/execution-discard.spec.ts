/**
 * #208 — "discard and remove" ends ONE address's execution.
 *
 * A discarded execution is a fact about the pair (Member, Workspace), not about the
 * Member: archive and leave are the larger intents the prototype separates from it.
 * The cells below measure the shipped entry, `discardExecution`, on four separate
 * faces — the projection, the ledger, the activation gate, and the live handle —
 * plus the refusal the Host owes a Human who clicks while the address still runs.
 */
import { afterEach, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import { agentTeamHostActor, agentTeamHumanActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'
import type { AgentTeamOperation } from '../src/types.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

const boots: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

const SECOND_SESSION = SessionId('session:discard-B')

/** One Member, a live origin address A and a real second address B in its own Workspace. */
async function world(tag: string) {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 16; index += 1) adapter.enqueue(textResponse('noted'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId,
    name: `discard ${tag}`, description: 'discard ends one address execution',
  })
  const added = await team.addMember({
    requestId: requestId(`${tag}-member`), workspaceId: harness.workspaceId,
    handle: 'discarder', description: '', presetId: 'team-member',
    projectRefs: [project.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const ledger = team['ledger'] as AgentTeamLedger
  const origin = originExecutionFixture(team, memberId).read()!
  await origin.agent.whenIdle()

  const beta = WorkspaceId(`workspace:discard-${tag}-B`)
  harness.workspaces.set(beta, { id: beta, path: harness.checkout, attachSession: async () => {} })
  // The joined address is bound but NOT activated here: the discard under test must
  // work on the durable row alone, so this world never installs a live handle at B
  // unless the cell itself asks for one.
  await team.joinWorkspace({ requestId: requestId(`${tag}-join`), workspaceId: beta, memberId })
  if (origin.agent.status !== 'idle') await origin.agent.whenIdle()
  const created = await harness.ctx.agents.create({ sessionId: SECOND_SESSION })
  installModelSelection(created.agent.ctx, { current: { provider: 'mock', model: 'mock' }, assembled: undefined })
  await harness.ctx.agentPresets.mount(created.agent.ctx, 'team-member')
  await ledger.createExecutionBinding({
    requestId: requestId(`${tag}-bind`), actor: agentTeamHostActor(), memberId,
    workspaceId: beta, sessionId: created.agent.session.id,
  })

  const keyA: WorkspaceExecutionKey = { memberId, workspaceId: harness.workspaceId }
  const keyB: WorkspaceExecutionKey = { memberId, workspaceId: beta }
  const operations = (): readonly AgentTeamOperation[] =>
    (ledger as unknown as { state: { ordered: readonly AgentTeamOperation[] } }).state.ordered
  /** The roster row one address draws: the projection a Human re-reads after the action. */
  const rowAt = (workspaceId: WorkspaceId) => team.membersForClient({ workspaceId }).find(entry => entry.member.memberId === memberId)!

  return {
    harness, team, ledger, adapter, memberId, beta, origin, agentB: created.agent, keyA, keyB,
    operations, rowAt,
    /** Install the second Agent as that address's live execution, the way activation does. */
    occupy: (): void => { team['executionOwners'].install(keyB, created) },
  }
}

const discard = (w: Awaited<ReturnType<typeof world>>, tag: string) => w.team.discardExecution({
  requestId: requestId(`discard-${tag}`), memberId: w.memberId, workspaceId: w.beta,
})

// ── 判据 ⒜: the projection stops listing the execution ────────────────────

it('⒜ a discarded address is no longer an execution to recover, and its neighbour is untouched', async () => {
  const w = await world('projection')
  w.occupy()
  const before = w.rowAt(w.beta)
  expect(before.execution?.availability, 'the premise: B is a started execution').toBe('active')

  const inboxBefore = w.team.inbox({ workspaceId: w.beta })
  const outcome = await discard(w, 'projection')
  expect(outcome.kind, 'the discard committed').toBe('discarded')

  const after = w.rowAt(w.beta)
  expect(after.execution?.availability, 'and reads back as ended rather than active').toBe('discarded')
  // The recovery block's own condition: an `error` presence or an `unavailable`
  // address that still offers a restart. Neither holds, so the row leaves the list.
  expect(after.execution?.presence, 'with no failure presence to recover from').toBe('unavailable')
  expect(after.member.state, 'the Member itself is still an enabled Member').toBe('enabled')

  // The Human's page 13 rule: an execution's end is not an Inbox event, so the set
  // does not move at all — stated as equality, because "nothing came back" is not
  // the same claim as "nothing was ever added".
  expect(w.team.inbox({ workspaceId: w.beta }), 'the address Inbox is the same set before and after').toEqual(inboxBefore)
  const originRow = w.rowAt(w.harness.workspaceId)
  expect(originRow.execution?.availability, 'the origin address still runs').toBe('active')
  expect(w.ledger.executionBindingOf(w.memberId, w.harness.workspaceId)?.state,
    'and its own Binding is untouched').toBe('active')
})

// ── 判据 ⒝: exactly one new fact, and the activation gate reads it ────────

it('⒝ the ledger gains one discard fact and nothing larger, and activation refuses that address', async () => {
  const w = await world('ledger')
  const before = w.team.status().sequence
  const kindsBefore = w.operations().filter(operation => operation.data !== undefined && 'binding' in operation.data
    && operation.data.binding.workspaceId === w.beta).length

  const outcome = await discard(w, 'ledger')
  expect(outcome.kind).toBe('discarded')

  const written = w.operations().slice(before)
  expect(written.map(operation => operation.kind), 'exactly one new operation, of the discard kind alone')
    .toEqual(['team/member-execution-discarded'])
  expect(w.operations().filter(operation => operation.kind === 'team/member-archived'
    || operation.kind === 'team/member-workspace-left' || operation.kind === 'team/member-removed').length,
  'no Member-level action came with it').toBe(0)
  expect(w.operations().filter(operation => operation.data !== undefined && 'binding' in operation.data
    && operation.data.binding.workspaceId === w.beta).length, 'and the discard is a new fact, not a rewrite')
    .toBe(kindsBefore + 1)

  // The gate that keeps the row from coming back: the same resolver the activation
  // path uses refuses this address, and it says why in the discarded row's own terms.
  const resolved = (w.team as unknown as {
    resolveActivationSource: (memberId: string, key: WorkspaceExecutionKey) => { kind: string; detail?: string }
  }).resolveActivationSource(w.memberId, w.keyB)
  expect(resolved.kind, 'activation refuses the discarded address').toBe('unavailable')
  expect(resolved.detail, 'and names the state that ended it').toContain('discarded')

  // A recovery addressed there cannot write around the gate: it appends nothing.
  const sequence = w.team.status().sequence
  await w.team.recoverMember({ requestId: requestId('ledger-recover'), memberId: w.memberId, workspaceId: w.beta })
  expect(w.team.status().sequence, 'a recovery at a discarded address commits nothing').toBe(sequence)
  expect(w.ledger.executionBindingOf(w.memberId, w.beta)?.state, 'and leaves the fact as it was').toBe('discarded')
  expect((w.team as unknown as { executionOwners: { lookup: (key: WorkspaceExecutionKey) => unknown } })
    .executionOwners.lookup(w.keyB), 'with no live entry rebuilt there').toBeUndefined()

  // Replaying the same request is the stored answer, not a second fact.
  const replay = await discard(w, 'ledger')
  expect(replay.kind, 'the replay answers the stored receipt').toBe('discarded')
  expect(w.team.status().sequence, 'and appends nothing').toBe(sequence)
})

// ── 判据 ⒞: a running address is refused, judged by its own live owner ────

it('⒞ an address whose Agent still runs is refused, and the same call succeeds once it stops', async () => {
  const w = await world('running')
  w.occupy()
  // The Host's own subscription is what fills the running set, so this feeds the
  // product path rather than poking the set directly.
  w.harness.ctx.emit('agent/status', { agent: w.agentB, status: 'running' })
  const sequence = w.team.status().sequence

  const refused = await discard(w, 'running-blocked')
  expect(refused, 'a running execution is refused with its own reason').toEqual({ kind: 'rejected', reason: 'running' })
  expect(w.team.status().sequence, 'and nothing is written').toBe(sequence)
  expect(w.ledger.executionBindingOf(w.memberId, w.beta)?.state, 'the Binding stays active').toBe('active')

  // The control: the same request once the Agent is idle is accepted, so the
  // refusal above is the running state and not a dead instrument.
  w.harness.ctx.emit('agent/status', { agent: w.agentB, status: 'idle' })
  expect((await discard(w, 'running-allowed')).kind, 'and an idle address can be discarded').toBe('discarded')
})

// ── 判据 ⒟ + handle: the live Agent is released, the other address keeps its own ──

it('⒟ the discarded address keeps no live handle, and the origin keeps the very same Agent', async () => {
  const w = await world('handle')
  w.occupy()
  const originAgent = w.team['executionOwners'].lookup(w.keyA)?.handle
  expect(w.team['executionOwners'].lookup(w.keyB)?.handle, 'the premise: B holds a live Agent').toBeDefined()

  const outcome = await discard(w, 'handle')
  expect(outcome.kind).toBe('discarded')
  expect(w.team['executionOwners'].lookup(w.keyB), 'the discarded address holds no entry').toBeUndefined()
  expect(w.team['executionOwners'].lookup(w.keyA)?.handle === originAgent,
    'the origin address keeps the very same Agent').toBe(true)
  // The Session log stays: it is the record of what was discarded, not state that runs.
  expect(w.ledger.executionBindingOf(w.memberId, w.beta)?.currentSessionId,
    'the discarded Session id is still readable on the row').toBe(String(w.agentB.session.id))
})

// ── the three refusals that name a different fact each ────────────────────

it('names three separate refusals: nothing bound, already discarded, Member not enabled', async () => {
  const w = await world('refusals')
  const third = WorkspaceId('workspace:discard-never-bound')
  w.harness.workspaces.set(third, { id: third, path: w.harness.checkout, attachSession: async () => {} })
  await w.team.joinWorkspace({ requestId: requestId('refusals-join-third'), workspaceId: third, memberId: w.memberId })
  expect(await w.team.discardExecution({
    requestId: requestId('refusals-no-binding'), memberId: w.memberId, workspaceId: third,
  }), 'an address that never ran has nothing to discard').toEqual({ kind: 'rejected', reason: 'no-binding' })

  expect((await discard(w, 'refusals-first')).kind).toBe('discarded')
  expect(await discard(w, 'refusals-again'),
    'a second discard of the same address is not a new fact').toEqual({ kind: 'rejected', reason: 'not-in-recovery' })

  // A suspended Member keeps its rows but cannot lose one execution on its own.
  const suspended = await w.ledger.suspendMember({
    requestId: requestId('refusals-suspend'), actor: agentTeamHumanActor(), memberId: w.memberId,
  })
  expect(suspended.committed, 'the premise: the Member is suspended').toBe(true)
  expect(await w.team.discardExecution({
    requestId: requestId('refusals-disabled'), memberId: w.memberId, workspaceId: w.harness.workspaceId,
  }), 'a suspended Member is told to archive instead').toEqual({ kind: 'rejected', reason: 'member-not-enabled' })
})
