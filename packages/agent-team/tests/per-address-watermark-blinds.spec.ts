/**
 * #104 cell ⑤ — the delivery watermark is per ADDRESS, not per Member.
 *
 * The card's counter-example is exact: "水位按 Member 存 ⇒ 一处消费全址前进（本格红）".
 * So the cell drives one real consumption on address A and then asks address B what it
 * covered. B must not have gained any lane state at all — a store keyed by the Member
 * would show A's consumption on B, which is precisely the failure this cell exists for.
 *
 * The two addresses are real: A is the Member's origin execution, B is a second Workspace
 * the same Member really joined, with its own Agent, preset mount and ledger Binding
 * (the shape `notification-execution-address.spec.ts` established for #73). The positive
 * control lives on A: a cell that only proved "B did not move" would be vacuously green if
 * the consumption never happened either.
 */

import { afterEach, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { splitInboxLanes } from '../src/notification-lanes.ts'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { ExecutionNotifications, NotificationExecutionOwner } from '../src/execution-notifications.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import type { AgentTeamProjectRef } from '../src/types.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'

const boots: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

/** The Module entry this cell needs; a missing Module is "待入口", never a behaviour red. */
function moduleOf(team: unknown): ExecutionNotifications {
  const module = (team as Record<string, unknown>)['notifications']
  if (module === undefined) {
    throw new Error('待入口: the Host does not own an ExecutionNotifications module (73 §3.1)')
  }
  return module as ExecutionNotifications
}

function ownerFor(team: unknown, key: WorkspaceExecutionKey, agent: Agent): NotificationExecutionOwner {
  const capture = (team as Record<string, unknown>)['notificationOwnerFor']
  if (capture === undefined) throw new Error('待入口: the Host does not expose notificationOwnerFor yet (73 §3.2)')
  return (capture as (k: WorkspaceExecutionKey, a?: Agent) => NotificationExecutionOwner).call(team, key, agent)
}

/** One Member with two execution addresses: A the origin, B a real second Workspace. */
async function twoAddresses() {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 16; index += 1) adapter.enqueue(textResponse('Noted.'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const alpha = await team.createProject({
    requestId: requestId('watermark-alpha'), workspaceId: harness.workspaceId, name: 'Alpha', description: '',
  })
  const added = await team.addMember({
    requestId: requestId('watermark-reader'), workspaceId: harness.workspaceId,
    handle: 'reader', description: '', presetId: 'team-member', projectRefs: [alpha.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const origin = originExecutionFixture(team, memberId)
  const agentA = origin.read()!.agent
  const keyA = origin.key

  const beta = WorkspaceId('workspace:watermark-test-B')
  harness.workspaces.set(beta, { id: beta, path: harness.checkout, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId('watermark-join-B'), workspaceId: beta, memberId })
  await team.createProject({
    requestId: requestId('watermark-beta'), workspaceId: beta, name: 'Beta', description: '', memberIds: [memberId],
  })
  const created = await harness.ctx.agents.create({ sessionId: SessionId('session:watermark-test-B') })
  installModelSelection(created.agent.ctx, { current: { provider: 'mock', model: 'mock' }, assembled: undefined })
  await harness.ctx.agentPresets.mount(created.agent.ctx, 'team-member')
  const ledger = team['ledger']!
  await ledger.createExecutionBinding({
    requestId: requestId('watermark-bind-B'), actor: agentTeamHostActor(),
    memberId, workspaceId: beta, sessionId: created.agent.session.id,
  })
  const keyB: WorkspaceExecutionKey = { memberId, workspaceId: beta }
  team['executionOwners'].install(keyB, created)
  // The record is published WITH the execution, or every read answers "not this address"
  // and the world measures its own omission instead of the product.
  moduleOf(team).install(keyB, created.agent)
  return {
    team, memberId, keyA, keyB, agentA, agentB: created.agent,
    alphaRef: alpha.project.projectRef as AgentTeamProjectRef,
  }
}

it('cell ⑤: a consumption on A leaves B with no lane state at all', async () => {
  const w = await twoAddresses()
  const notifications = moduleOf(w.team)
  notifications.install(w.keyA, w.agentA)

  // Positive-control baseline on A and the negative subject's baseline on B, both taken
  // BEFORE anything consumes: "did not move" needs a before, not an assumption.
  expect(notifications.read(w.keyB, w.agentB)?.delivery,
    'B starts with no delivery state of its own').toBeUndefined()
  expect(notifications.read(w.keyB, w.agentB)?.attempts,
    'and no attempts of its own').toEqual({})

  const ownerA = ownerFor(w.team, w.keyA, w.agentA)
  const lanes = splitInboxLanes(w.team['notificationMaterialFor'](w.keyA))
  const plan = notifications.plan(ownerA, lanes)
  expect(plan, 'the Host plans A from A material').toBeDefined()
  if (plan === undefined) throw new Error('the Host planned no lanes for A')
  const first = notifications.beginDelivery(ownerA, 'timely', plan.timely, [])
  expect(first, 'A really consumes its timely lane').toBeDefined()
  if (first === undefined) throw new Error('A consumed no timely lane')
  expect(first.attempt, 'and this is a real attempt, not a no-op').toBe(1)

  // The consumption landed on A: the positive control. Without this the next assertion
  // would be green even if nothing had happened at all.
  const afterA = notifications.read(w.keyA, w.agentA)
  expect(afterA?.delivery?.timely, 'A now carries its own timely coverage').toBeDefined()
  expect(afterA?.delivery?.timely?.covered, 'covering exactly what the plan delivered')
    .toBe(plan.timely.delivered)
  expect(afterA?.attempts.timely, 'with the attempt it spent').toBe(1)

  // The claim: A's consumption wrote nothing into B. A watermark stored per Member would
  // show A's value here — that is the card's counter-example, and it must red this cell.
  const afterB = notifications.read(w.keyB, w.agentB)
  expect(afterB?.delivery, 'B gained no delivery state from A consuming').toBeUndefined()
  expect(afterB?.attempts, 'and no attempt count').toEqual({})
  // RESTATEMENT of the line above, kept on purpose and NOT counted as a second discriminator
  // (@re 12:06): once `afterB.delivery` is undefined this comparison is true by construction
  // (`undefined !== string`). It stays because it names the card's counter-example where a
  // reviewer reads it; deleting it would lose that sentence, counting it would inflate the cell.
  expect(afterB?.delivery?.timely?.covered, 'and certainly not A covered value (restatement)')
    .not.toBe(afterA?.delivery?.timely?.covered)

  // A second consumption keeps the two lanes apart the same way: A moves on, B still nothing.
  const second = notifications.beginDelivery(ownerA, 'ordinary', plan.ordinary, [])
  expect(second?.attempt, 'A spends its own ordinary attempt').toBe(1)
  expect(notifications.read(w.keyA, w.agentA)?.attempts.ordinary, 'A carries it').toBe(1)
  expect(notifications.read(w.keyB, w.agentB)?.attempts, 'B still carries no lane at all').toEqual({})
})