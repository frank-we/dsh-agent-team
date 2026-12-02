import { originSessionFor } from './helpers/member-session.ts'
/**
 * #247 / issue 72 — the model selection, route admission and actual projection
 * belong to the execution address, not to the Member.
 *
 * Issue 71 measured the borrow: after A's real ordinary request, B — a real
 * Workspace the same Member really participates in, holding no Binding and no
 * execution entry — read back A's `confirmed／applied／lastActual`. This spec
 * fixes that counter-example as a target and adds the two controls issue 72
 * names: a `target=null` Workspace (where an early return used to answer for
 * every address), and route history that must stay on the Workspace its
 * prepared operation recorded.
 *
 * The shared `target`/`targetVersion` staying Member-wide is correct and is
 * asserted as such — only the actuals are address-scoped.
 */
import { afterEach, expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse, type MemberBootResult } from './helpers/member-boot.ts'
import { AgentTeamLedger, agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamMemberId, AgentTeamModelSelection, AgentTeamReceiptRef } from '../src/types.ts'
import type { MemberRouteAttemptView } from '../src/member-route-admission.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'

const boots: MemberBootResult[] = []
afterEach(async () => { for (const h of boots.splice(0).reverse()) await h.dispose() })

/** The Host internals this spec reads. None is stubbed; the ports only locate a live object. */
type Key = { readonly memberId: AgentTeamMemberId; readonly workspaceId: WorkspaceId }
type HostInternals = {
  drainRouteWriters(): Promise<void>
  requireLedger(): AgentTeamLedger
  ledger: AgentTeamLedger
  executionOwners: {
    entries(): readonly { key: Key }[]
    lookup(key: Key): unknown
  }
}
/**
 * Locator for the *test-owned* live selection of one address.
 *
 * This is an input adapter, never a read face: no assertion in this file reads
 * it, every measured value goes through the public `memberModelTarget`. It
 * exists only because the "the echo never reached the live session" fault has
 * to be poked into the live reference, and that reference now lives in the
 * address-owned registry. Module-only: the base Member-keyed slot is gone, and
 * keeping a second read path here would be the compatibility door the card
 * forbids.
 */
type SelectionRef = { current: AgentTeamModelSelection | undefined; assembled: AgentTeamModelSelection | undefined }
const selectionOf = (team: MemberBootResult['ctx']['agentTeam'], key: Key, agent: unknown): SelectionRef | undefined =>
  (team as unknown as {
    executionModels: { read(k: Key, a: unknown): { readonly selection?: SelectionRef } | undefined }
  }).executionModels.read(key, agent)?.selection

interface Scene {
  readonly h: MemberBootResult
  readonly adapter: ScriptedAdapter
  readonly team: MemberBootResult['ctx']['agentTeam']
  readonly host: HostInternals
  readonly ledger: AgentTeamLedger
  readonly agent: NonNullable<ReturnType<MemberBootResult['ctx']['agents']['get']>>
  readonly a: Key
  readonly b: Key
  readonly wanted: AgentTeamModelSelection
}

/**
 * The scene issue 71 measured, reproduced exactly: A owns a real ordinary
 * request under a durable target; B is a second real Workspace the same Member
 * joins, with no Binding and no execution entry. `withTarget=false` drops the
 * durable target so the address-blind early returns have to answer for B too.
 */
async function scene(withTarget: boolean, withSecondRequest = false): Promise<Scene> {
  const adapter = new ScriptedAdapter()
  for (let n = 0; n < 8; n += 1) adapter.enqueue(textResponse('done'))
  const h = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
  boots.push(h)
  const team = h.ctx.agentTeam
  const host = team as unknown as HostInternals
  const added = await team.addMember({
    requestId: requestId('model-address-member'), workspaceId: h.workspaceId,
    handle: 'reader', description: '', presetId: 'team-member', projectRefs: [],
  })
  const memberId = added.status.member.memberId
  const a: Key = { memberId, workspaceId: h.workspaceId }
  const agent = h.ctx.agents.get(originSessionFor(h.ctx.agentTeam, added.status.member))!
  await agent.whenIdle()
  const wanted: AgentTeamModelSelection = { provider: 'mock', model: 'workspace-A-model' }
  if (withTarget) {
    const saved = await team.submitMemberModelTarget({
      requestId: requestId('model-address-target'), memberId, model: wanted,
      expectedTargetVersion: team.memberModelTarget(a).targetVersion,
    })
    expect(saved.kind).toBe('accepted')
  }
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'A ordinary model control' }] }))
  await agent.whenIdle()
  await host.drainRouteWriters()

  // The positive control has to hold first, or B's reading proves nothing.
  const own = team.memberModelTarget(a)
  expect(own.echo.kind, 'A real request reached the live selection').toBe('confirmed')
  expect(own.application.kind, 'A real ordinary request applied, or idled with no target').toBe(withTarget ? 'applied' : 'idle')
  if (withTarget) expect(own.lastActual).toEqual(wanted)
  expect(adapter.requests.some(r => r.sessionId === agent.session.id), 'the control request really ran').toBe(true)

  const beta = WorkspaceId('workspace:model-actual-B')
  h.workspaces.set(beta, { id: beta, path: h.checkout, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId('model-address-join'), memberId, workspaceId: beta })
  await agent.whenIdle()
  await host.drainRouteWriters()
  const b: Key = { memberId, workspaceId: beta }

  // Input validity: B is a real participation holding no execution at all.
  const ledger = host.requireLedger()
  expect(ledger.participatesIn(memberId, beta), 'B is a real participation').toBe(true)
  expect(ledger.executionBindingOf(memberId, beta), 'B holds no execution Binding').toBeUndefined()
  expect(host.executionOwners.lookup(b), 'B holds no execution entry').toBeUndefined()

  if (withSecondRequest) {
    adapter.enqueue(textResponse('done'))
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'A second real request' }] }))
    await agent.whenIdle()
    await host.drainRouteWriters()
  }
  return { h, adapter, team, host, ledger, agent, a, b, wanted }
}

for (const withTarget of [true, false]) {
  it(`a Workspace without execution cannot borrow origin actual (target=${withTarget})`, async () => {
    const w = await scene(withTarget)
    const before = {
      operations: w.ledger.status().operationCount,
      requests: w.adapter.requests.length,
      owners: w.host.executionOwners.entries().length,
    }
    const a = w.team.memberModelTarget(w.a)
    const b = w.team.memberModelTarget(w.b)
    // Raw values before any assertion, so one red cannot hide another field.
    // eslint-disable-next-line no-console
    console.log(JSON.stringify({ withTarget, a, b, before }, null, 2))

    // The durable intent is Member-shared: B seeing the same target is correct.
    expect(b.target).toEqual(a.target)
    expect(b.targetVersion).toBe(a.targetVersion)
    // The actuals, however, belong to the Workspace that ran them.
    expect.soft(b.echo.kind, 'no local selection confirms, even a null target').toBe('pending')
    expect.soft(b.application.kind, 'no local execution proves applied or idle').toBe('pending')
    expect.soft(b.lastActual, 'only a local request proves lastActual').toBeNull()

    // The read interval created no Agent, request, Binding or operation.
    expect(w.team.memberModelTarget(w.a)).toEqual(a)
    expect({
      operations: w.ledger.status().operationCount,
      requests: w.adapter.requests.length,
      owners: w.host.executionOwners.entries().length,
    }).toEqual(before)
    expect(w.ledger.executionBindingOf(w.b.memberId, w.b.workspaceId)).toBeUndefined()
    expect(w.host.executionOwners.lookup(w.b)).toBeUndefined()
  })
}

it('origin edits keep their live effect, a missed echo stays readable, and retry restores it', async () => {
  const w = await scene(true)
  // Test-owned input: the live selection of A's address is poked off the accepted
  // target. This is the fault window issue 72 keeps for the origin consumer.
  const current = selectionOf(w.team, w.a, w.agent)
  expect(current, 'A has a live selection ref at its own address').toBeDefined()
  current!.current = { provider: 'mock', model: 'test-owned-missed-echo' }
  expect(w.team.memberModelTarget(w.a).echo.kind, 'the origin reports its own failed echo').toBe('failed')
  expect.soft(w.team.memberModelTarget(w.b).echo.kind, 'B never borrows the origin failure either').toBe('pending')

  // Re-saving the same intent is a no-op that heals the echo, never a new version.
  const versionBefore = w.team.memberModelTarget(w.a).targetVersion
  const saved = await w.team.submitMemberModelTarget({
    requestId: requestId('model-address-retry'), memberId: w.a.memberId,
    expectedTargetVersion: versionBefore, model: w.wanted,
  })
  expect(saved.kind, 'the same intent is unchanged, not a new acceptance').toBe('unchanged')
  expect(w.team.memberModelTarget(w.a).targetVersion).toBe(versionBefore)
  expect(w.team.memberModelTarget(w.a).echo.kind, 'the edit re-applied the live selection').toBe('confirmed')

  // The healed route is really usable: the next ordinary request goes out on it.
  const start = w.adapter.requests.length
  w.adapter.enqueue(textResponse('done'))
  w.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'A after healed echo' }] }))
  await w.agent.whenIdle()
  await w.host.drainRouteWriters()
  expect(w.adapter.requests.slice(start).some(r => r.model === w.wanted.model && r.sessionId === w.agent.session.id),
    'the healed target really reached a request').toBe(true)
  expect(w.team.memberModelTarget(w.a).application.kind).toBe('applied')
  expect(w.team.memberModelTarget(w.b).lastActual, 'B still proves nothing').toBeNull()
})

it('stops reporting the retired Agent actual once the Binding moves to another Session', async () => {
  const w = await scene(true)
  // A's request really ran and applied: this is the state the projection proves.
  expect(w.team.memberModelTarget(w.a).application.kind).toBe('applied')
  const binding = w.ledger.executionBindingOf(w.a.memberId, w.a.workspaceId)!
  await w.ledger.replaceExecutionBinding({
    requestId: requestId('model-address-rebound'), actor: agentTeamHostActor(),
    memberId: w.a.memberId, workspaceId: w.a.workspaceId,
    expectedSessionId: binding.currentSessionId, expectedGeneration: binding.generation,
    sessionId: SessionId('session:model-address-rebound'),
  })
  // The precondition that makes this a real input: the old exact Agent is still
  // indexed at the address, so a projection that only asks "is there a record at
  // this key" would happily answer with it.
  expect(w.host.executionOwners.lookup(w.a), 'the retired Agent is still in the index').toBeDefined()
  const after = w.team.memberModelTarget(w.a)
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ afterRebind: after, binding: w.ledger.executionBindingOf(w.a.memberId, w.a.workspaceId) }, null, 2))

  // The durable intent is Member-wide and survives the generation change.
  expect(after.target, 'the shared target stays').toEqual(w.wanted)
  // The actuals belong to the Session that ran them, not to whatever holds the key.
  expect.soft(after.echo.kind, 'the retired Agent echo is not this address actual').toBe('pending')
  expect.soft(after.application.kind, 'the retired Agent application is not this address actual').toBe('pending')
  expect.soft(after.lastActual, 'the retired request is not this address lastActual').toBeNull()
  // And B, which never executed at all, is still told nothing.
  expect(w.team.memberModelTarget(w.b).application.kind).toBe('pending')
})

it('route history stays on the Workspace its prepared operation recorded, through cold replay', async () => {
  const w = await scene(true)
  const accepted = w.ledger.modelTargetOf(w.a.memberId) as {
    readonly targetVersion: number
    readonly receipt?: AgentTeamReceiptRef
  }
  if (accepted.receipt === undefined) throw new Error('the real accepted target has no receipt')
  // Test-owned but legal history: a prepared+paused attempt per Workspace, written
  // through the real Host-authority writer with its own Workspace field.
  const seed = async (key: Key, label: string): Promise<string> => {
    const attempt = {
      attemptId: `history-${label}`, memberId: key.memberId,
      sessionId: SessionId(`session:history-${label}`), targetVersion: accepted.targetVersion,
      receiptRef: accepted.receipt, intent: w.wanted, route: w.wanted,
    }
    await w.ledger.recordRouteAdmissionPrepared({
      actor: agentTeamHostActor(), attempt, workspaceId: key.workspaceId,
      phase: 'same', sessionCutoffSeq: 0, turn: 1, step: 1, pendingMessageIds: [],
    })
    await w.ledger.recordRouteAdmissionPaused({
      actor: agentTeamHostActor(), attemptId: attempt.attemptId,
      stage: 'capacity-unknown', detail: `history ${label} pause`, dispatched: false,
    })
    return attempt.attemptId
  }
  const aid = await seed(w.a, 'A')

  // A's own history is visible at A — and must not answer for B, which has none.
  const onlyA = { a: w.team.memberModelTarget(w.a).application, b: w.team.memberModelTarget(w.b).application }
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ onlyA }, null, 2))
  expect.soft(onlyA.a, 'A reports its own recorded pause').toMatchObject({ kind: 'paused', detail: 'history A pause' })
  expect.soft(onlyA.b.kind, 'B has no history of its own, so it cannot be paused by A').toBe('pending')

  const bid = await seed(w.b, 'B')
  const both = { a: w.team.memberModelTarget(w.a).application, b: w.team.memberModelTarget(w.b).application }
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ both }, null, 2))
  // Both directions: each address reports its own detail, never the other's.
  expect.soft(both.a, 'A keeps its own pause after B records one').toMatchObject({ kind: 'paused', detail: 'history A pause' })
  expect.soft(both.b, 'B reports its own pause and never A').toMatchObject({ kind: 'paused', detail: 'history B pause' })
  expect.soft(w.team.memberModelTarget(w.b).lastActual, 'a paused history still proves no actual').toBeNull()

  // The fold keeps the recorded Workspace, and a cold reader keeps it too.
  type Row = { readonly attempt: { readonly attemptId: string }; readonly workspaceId?: WorkspaceId }
  const rows = w.ledger.routeAttemptStates() as unknown as ReadonlyMap<string, Row>
  expect.soft(rows.get(aid)?.workspaceId, 'A row keeps the prepared operation Workspace').toBe(w.a.workspaceId)
  expect.soft(rows.get(bid)?.workspaceId, 'B row keeps the prepared operation Workspace').toBe(w.b.workspaceId)

  const table = w.h.storageDomain.get('agent_team')!.table('operations') as unknown as ConstructorParameters<typeof AgentTeamLedger>[0]
  const replay = new AgentTeamLedger(table)
  replay.validate()
  const cold = replay.routeAttemptStates() as unknown as ReadonlyMap<string, Row>
  expect.soft(cold.get(aid)?.workspaceId, 'the cold reader retains A source Workspace').toBe(w.a.workspaceId)
  expect.soft(cold.get(bid)?.workspaceId, 'the cold reader retains B source Workspace').toBe(w.b.workspaceId)

  // The Host hands each address only its own attempts — never a Member-wide fold.
  const views = (key: Key): readonly MemberRouteAttemptView[] =>
    (w.team as unknown as { routeAttemptViews(k: WorkspaceExecutionKey): readonly MemberRouteAttemptView[] }).routeAttemptViews(key)
  const seen = { a: views(w.a).map(v => v.attempt.attemptId), b: views(w.b).map(v => v.attempt.attemptId) }
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ seen }, null, 2))
  expect(seen.a, 'A consumes its own attempt').toContain(aid)
  expect(seen.a, 'A does not consume B attempt').not.toContain(bid)
  expect(seen.b, 'B consumes exactly its own attempt').toEqual([bid])
})