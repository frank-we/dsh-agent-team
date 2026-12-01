/**
 * The addressed capability read: `capabilityState` must come from the address the read names, not the origin.
 *
 * The world is one Member on its origin (activated, applied) that also participates in a second Workspace it was
 * never activated on (so no applied record exists there), plus a second Member so the aggregate row order is
 * observable. Every cell reads the same world: the two addresses deliberately disagree, which is what makes the
 * default-versus-explicit equalities below falsifiable instead of vacuous.
 *
 * Two faces, two jobs. `①priv`/`①mid`/`①pub` compare `capabilityState` at the three transmission points
 * (the key itself, the intermediate `members()`, and the public entry). `②a` is the absolute aggregate baseline
 * — a regression equality that stays green while both branches move together, which is exactly why the relative
 * equality alone cannot carry it. `②b` is that relative equality: the default read must equal an explicit
 * origin read, per Member.
 */
import { afterEach, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamAgentMember, AgentTeamAgentMemberStatus } from '../src/types.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

/** The one private surface these cells read: the key source sits behind it. */
interface StatusReadings {
  memberStatus(member: AgentTeamAgentMember, addressWorkspaceId?: WorkspaceId): AgentTeamAgentMemberStatus
}

interface Row {
  readonly handle: string
  readonly availability: string
  readonly presence: string
  readonly capabilityState: string
}

interface ProjectableRow {
  readonly member: { readonly handle: string }
  readonly availability: string
  readonly presence: string
  readonly capabilityState: string
}

/**
 * The canonical projection of an aggregate read. `memberId`/`sessionId` are minted from `randomUUID()` on the
 * production create path and `privateMemoryPath` is stripped by the client projection, so none of them can appear
 * in a literal that has to match across runs. Row order is the ledger's insertion order.
 */
const project = (rows: readonly ProjectableRow[]): readonly Row[] => rows.map(row => ({
  handle: row.member.handle,
  availability: row.availability,
  presence: row.presence,
  capabilityState: row.capabilityState,
}))

/** Captured on the delivery parent (`f497ea64`), probe deleted before the delivery spec replaced it. */
const AGGREGATE_BASELINE: readonly Row[] = Object.freeze([
  Object.freeze({ handle: 'probe-origin', availability: 'active', presence: 'available', capabilityState: 'applied' }),
  Object.freeze({ handle: 'probe-second', availability: 'active', presence: 'available', capabilityState: 'applied' }),
])

async function world() {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 16; index += 1) adapter.enqueue(textResponse('noted'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const workspaceId = harness.workspaceId

  const created = await team.createProject({
    requestId: requestId('addressed-project'), workspaceId, name: 'addressed capability state', description: 'two addresses',
  })
  const added = await team.addMember({
    requestId: requestId('addressed-add'), workspaceId, handle: 'probe-origin', description: '',
    presetId: 'team-member', projectRefs: [created.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const origin = originExecutionFixture(team, memberId).read()!
  await origin.agent.whenIdle()

  // Second address: this Member participates, but it was never activated, so no applied record exists there.
  const beta = WorkspaceId('workspace:addressed-capability-beta')
  harness.workspaces.set(beta, { id: beta, path: `${harness.root}/beta`, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId('addressed-join'), workspaceId: beta, memberId })

  // A second Member keeps the aggregate row order observable: an order-only mutation is otherwise a no-op.
  const second = await team.addMember({
    requestId: requestId('addressed-add-second'), workspaceId, handle: 'probe-second', description: '',
    presetId: 'team-member', projectRefs: [created.project.projectRef],
  })
  const secondId = second.status.member.memberId
  await originExecutionFixture(team, secondId).read()!.agent.whenIdle()
  if (origin.agent.status !== 'idle') await origin.agent.whenIdle()

  const ledger = team['ledger'] as { getMember(memberId: string): AgentTeamAgentMember | undefined }
  return {
    team, memberId, secondId, beta, workspaceId,
    member: ledger.getMember(memberId)!,
    second: ledger.getMember(secondId)!,
    readings: team as unknown as StatusReadings,
  }
}

it('①priv: the key source follows the asked address', async () => {
  const scene = await world()
  // Positive control for the whole file: in this world the two addresses disagree.
  expect(scene.readings.memberStatus(scene.member, scene.beta).capabilityState).toBe('pending')
  expect(scene.readings.memberStatus(scene.member).capabilityState).toBe('applied')
})

it('①mid: the intermediate members() forwards the address', async () => {
  const scene = await world()
  const addressed = scene.team.members(scene.beta).find(row => row.member.memberId === scene.memberId)!
  expect(addressed.capabilityState).toBe('pending')
  // Control: the same call without an address keeps the origin answer.
  const aggregate = scene.team.members().find(row => row.member.memberId === scene.memberId)!
  expect(aggregate.capabilityState).toBe('applied')
})

it('①pub: the public entry forwards the address', async () => {
  const scene = await world()
  const addressed = (await scene.team.membersForClient({ workspaceId: scene.beta }))
    .find(row => row.member.memberId === scene.memberId)!
  expect(addressed.capabilityState).toBe('pending')
  const origin = (await scene.team.membersForClient({ workspaceId: scene.workspaceId }))
    .find(row => row.member.memberId === scene.memberId)!
  expect(origin.capabilityState).toBe('applied')
})

it('②a(i): the members() aggregate read matches the delivery-parent baseline', async () => {
  const scene = await world()
  expect(project(scene.team.members())).toEqual(AGGREGATE_BASELINE)
})

it('②a(ii): the public aggregate read matches the delivery-parent baseline', async () => {
  const scene = await world()
  expect(project(await scene.team.membersForClient({}))).toEqual(AGGREGATE_BASELINE)
})

it('②b: the default key equals an explicit origin key, per Member', async () => {
  const scene = await world()
  for (const member of [scene.member, scene.second]) {
    // Both sides are the private read: routing the default arm through `members()` would fold the
    // intermediate layer into this cell, and then a knife on that layer would red here as well.
    const implicit = scene.readings.memberStatus(member)
    const explicit = scene.readings.memberStatus(member, member.workspaceId)
    expect(implicit.capabilityState).toBe(explicit.capabilityState)
  }
})
