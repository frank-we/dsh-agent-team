import { originSessionFor } from './helpers/member-session.ts'
/**
 * #247 / issue 72 — the address-owned record behind the model selection and the
 * route admission, exercised through its own Interface.
 *
 * These cells are structural: they prove that one address's resources are owned
 * by a record keyed by *both* address values and by the *exact* Agent, that a
 * partial install can clean up only its own capture, that a successor on the
 * same key does not inherit its predecessor, and that the two exits (one Member,
 * the whole Host) stop at their own boundary. No real route runs through these
 * stub admissions; the real behaviour is measured in execution-model-address.
 *
 * At the base head this Module does not exist yet, so this file is not a
 * behavioural red — it is "no entry yet" and is reported as such.
 */
import { afterEach, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { ExecutionModels } from '../src/execution-models.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse, type MemberBootResult } from './helpers/member-boot.ts'
import type { MemberRouteAdmissionState } from '../src/member-route-admission.ts'
import type { AgentTeamMemberId, AgentTeamModelSelection } from '../src/types.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'

const boots: MemberBootResult[] = []
afterEach(async () => { for (const h of boots.splice(0).reverse()) await h.dispose() })

type Key = { memberId: AgentTeamMemberId; workspaceId: WorkspaceId }
const selection = (model: string): { current: AgentTeamModelSelection | undefined; assembled: AgentTeamModelSelection | undefined } =>
  ({ current: { provider: 'mock', model }, assembled: undefined })

/** A structural admission stub: it only proves that the *reference* is owned per address. */
const admission = (label: string): MemberRouteAdmissionState => ({
  preparing: () => false,
  paused: () => undefined,
  lastActual: () => ({ provider: 'mock', model: label }),
  appliedVersion: () => undefined,
  reconcile: async () => {},
  refreshPause: async () => {},
}) as MemberRouteAdmissionState

async function scene(): Promise<{
  readonly h: MemberBootResult
  readonly a: Key
  readonly b: Key
  readonly c: Key
  readonly first: Awaited<ReturnType<MemberBootResult['ctx']['agents']['create']>>
  readonly second: Awaited<ReturnType<MemberBootResult['ctx']['agents']['create']>>
  readonly peerAgent: NonNullable<ReturnType<MemberBootResult['ctx']['agents']['get']>>
}> {
  const adapter = new ScriptedAdapter()
  adapter.enqueue(textResponse('done'))
  const h = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
  boots.push(h)
  const team = h.ctx.agentTeam
  const added = await team.addMember({
    requestId: requestId('model-owner-member'), workspaceId: h.workspaceId,
    handle: 'owner', description: '', presetId: 'team-member', projectRefs: [],
  })
  const memberId = added.status.member.memberId
  const a: Key = { memberId, workspaceId: h.workspaceId }
  const b: Key = { memberId, workspaceId: WorkspaceId('workspace:model-owner-B') }
  // Two detached Agents on the same address value: a predecessor and a successor.
  const first = await h.ctx.agents.create({ sessionId: SessionId('session:model-owner-first') })
  const second = await h.ctx.agents.create({ sessionId: SessionId('session:model-owner-second') })
  // Another Member on A's workspace value, to prove the Member half of the key.
  const peer = await team.addMember({
    requestId: requestId('model-owner-peer'), workspaceId: h.workspaceId,
    handle: 'peer', description: '', presetId: 'team-member', projectRefs: [],
  })
  const c: Key = { memberId: peer.status.member.memberId, workspaceId: h.workspaceId }
  const peerAgent = h.ctx.agents.get(originSessionFor(h.ctx.agentTeam, peer.status.member))!
  return { h, a, b, c, first, second, peerAgent }
}

it('owns model refs by address and exact Agent across partial install and exit', async () => {
  const w = await scene()
  const models = new ExecutionModels()
  const { a, b } = w
  const selectionA = selection('A')
  const selectionB = selection('B')
  const successor = selection('successor')
  const admissionA = admission('A')
  const admissionB = admission('B')
  try {
    // Two addresses of one Member never collide.
    models.install(a, w.first.agent, { selection: selectionA })
    models.install(b, w.second.agent, { selection: selectionB })
    expect.soft(models.read({ ...a }, w.first.agent)?.selection, 'the same two values hit the same record').toBe(selectionA)
    expect.soft(models.read(b, w.second.agent)?.selection, 'the other address keeps its own').toBe(selectionB)

    // The exact Agent is part of the selection: a raw record is not a licence.
    expect.soft(models.read(a, undefined), 'no executable Agent, no raw record').toBeUndefined()
    expect.soft(models.read(a, w.second.agent), 'another Agent on the same key reads nothing').toBeUndefined()

    // The two install moments stay separate: admission first, selection after.
    models.install(a, w.first.agent, { admission: admissionA })
    expect.soft(models.read(a, w.first.agent)?.selection, 'installing the admission keeps the selection').toBe(selectionA)
    expect.soft(models.read(a, w.first.agent)?.admission, 'the admission is the installed reference').toBe(admissionA)

    // A partial install forgets its own capture, then re-installs only what it had.
    models.forgetExact(a, w.first.agent)
    expect.soft(models.read(a, w.first.agent), 'the whole record exited').toBeUndefined()
    models.install(a, w.first.agent, { admission: admissionA })
    expect.soft(models.read(a, w.first.agent)?.selection, 'the selection was not captured again').toBeUndefined()
    expect.soft(models.read(a, w.first.agent)?.admission, 'the admission came back alone').toBe(admissionA)

    // A successor on the same key starts clean and does not inherit.
    models.install(a, w.first.agent, { selection: selectionA })
    models.install(a, w.second.agent, { selection: successor })
    models.forgetExact(a, w.first.agent)
    expect.soft(models.read(a, w.second.agent)?.selection, 'the retired generation cannot remove its successor').toBe(successor)
    expect.soft(models.read(a, w.second.agent)?.admission, 'nor lend it the predecessor admission').toBeUndefined()
    models.forgetExact(a, w.second.agent)
    expect.soft(models.read(a, w.second.agent), 'the successor exits on its own address').toBeUndefined()
    expect.soft(models.read(b, w.second.agent)?.selection, 'the peer address is untouched').toBe(selectionB)

    // The key is copied on the way in: mutating the caller's object cannot move a record.
    const supplied: Key = { ...a }
    models.install(supplied, w.first.agent, { selection: selectionA })
    supplied.workspaceId = b.workspaceId
    expect.soft(models.read(a, w.first.agent)?.selection, 'the recorded address is the one at install time').toBe(selectionA)
    expect.soft(models.read(b, w.first.agent), 'the mutated object opened no second record').toBeUndefined()

    // The Member exit clears every address of that Member and no other Member's.
    models.install(w.c, w.peerAgent, { selection: selectionA })
    models.forgetMember(a.memberId)
    expect.soft(models.read(a, w.first.agent), 'the Member exit cleared address A').toBeUndefined()
    expect.soft(models.read(b, w.second.agent), 'and address B of the same Member').toBeUndefined()
    expect.soft(models.read(w.c, w.peerAgent)?.selection, 'the peer Member is untouched').toBe(selectionA)

    // The Host exit clears what is left.
    models.disposeAll()
    expect.soft(models.read(w.c, w.peerAgent), 'disposeAll clears the remaining Member').toBeUndefined()
  } finally {
    models.disposeAll()
    await w.first.dispose()
    await w.second.dispose()
  }
})

it('hands out the real selection reference, not a clone', async () => {
  const w = await scene()
  const models = new ExecutionModels()
  try {
    const selectionA = selection('as-installed')
    models.install(w.a, w.first.agent, { selection: selectionA })
    // The reference is the Agent's own: an edit through the snapshot is the edit.
    const read = models.read(w.a, w.first.agent)!
    expect.soft(read.selection, 'the same reference went in and came out').toBe(selectionA)
    read.selection!.current = { provider: 'mock', model: 'edited-through-snapshot' }
    expect.soft(models.read(w.a, w.first.agent)?.selection?.current, 'the edit reached the owned reference')
      .toEqual({ provider: 'mock', model: 'edited-through-snapshot' })
    expect.soft(models.read(w.b, w.first.agent), 'the edit created no record at the other address').toBeUndefined()
  } finally {
    models.disposeAll()
    await w.first.dispose()
    await w.second.dispose()
  }
})
