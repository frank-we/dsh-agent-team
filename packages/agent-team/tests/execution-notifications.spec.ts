/**
 * #73 — the ExecutionNotifications delivery half: plan, attempt, coverage, invalidation.
 *
 * The read/verification/exit half is measured in
 * notification-execution-address.spec.ts. These cells cover §3.1 invariants 3
 * and 4 — the ones that decide whether a failed wake spends an attempt, whether
 * a lane's coverage survives a withdraw, and whether an ordinary lane replans
 * against its own post-delivery state.
 *
 * Fixed input: the Module does not exist yet, so every cell here is "待入口" —
 * it reports that the contract has no implementation to measure, and never a
 * behaviour red (§6.1).
 *
 * NOT covered here, stated rather than implied: `restore` (§3.1 invariants 7-8).
 * Its input is an `OwnedNotificationRead` that only a real recovery-read ticket
 * may produce, so the cell needs the real reader seam wired through the Module
 * first; building an authorizable DTO by hand is exactly what invariant 8
 * forbids.
 */

import { afterEach, expect, it } from 'vitest'
import { agentTeamHumanActor } from '../src/ledger.ts'
import { splitInboxLanes } from '../src/notification-lanes.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import type { AgentTeamProjectRef } from '../src/types.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'

const boots: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

interface LaneState {
  readonly covered: string
  readonly attempt: number
  readonly undelivered: readonly unknown[]
}

interface StageDetail {
  readonly detail: string
  readonly lane?: 'timely' | 'ordinary'
  readonly occurredAt: string
}

interface Actual {
  readonly delivery?: { readonly timely?: LaneState; readonly ordinary?: LaneState }
  readonly attempts: { readonly timely?: number; readonly ordinary?: number }
  readonly stop?: { readonly stages: { readonly delivery?: StageDetail; readonly flush?: StageDetail; readonly 'recovery-read'?: StageDetail } }
}

interface LanePlan {
  readonly trigger?: unknown
  readonly delivered: string
  readonly signature: string
}

interface Attempt {
  readonly attempt: number
  fail(detail: StageDetail): boolean
}

interface Owner {
  readonly key: WorkspaceExecutionKey
  readonly agent: unknown
  readonly binding: unknown
  current(): boolean
}

interface Module {
  plan(owner: Owner, lanes: unknown): { readonly timely: LanePlan; readonly ordinary: LanePlan } | undefined
  beginDelivery(owner: Owner, lane: 'timely' | 'ordinary', plan: LanePlan, undelivered: readonly unknown[]): Attempt | undefined
  invalidate(owner: Owner, lane?: 'timely' | 'ordinary'): boolean
  read(key: WorkspaceExecutionKey, agent: unknown): Actual | undefined
}

/**
 * The one entry this file needs. A missing Module is "待入口" — the contract has
 * no implementation to measure yet — and must never be mistaken for a behaviour
 * red (§6.1). Named here so the failure says what it is.
 */
function moduleOf(team: unknown): Module {
  const module = (team as Record<string, unknown>)['notifications']
  if (module === undefined) {
    throw new Error('待入口: the Host does not own an ExecutionNotifications module yet (73 §3.1 plan/beginDelivery/invalidate/read)')
  }
  return module as Module
}

/** The Host's own notification-owner capture (§3.2): qualification is its judgment, not ours. */
function ownerFor(team: unknown, key: WorkspaceExecutionKey, agent: unknown): Owner {
  const capture = (team as Record<string, unknown>)['notificationOwnerFor']
  if (capture === undefined) {
    throw new Error('待入口: the Host does not expose notificationOwnerFor yet (73 §3.2)')
  }
  return (capture as (k: WorkspaceExecutionKey, a?: unknown) => Owner).call(team, key, agent)
}

/** One Member with one real origin address and one real unread direct fact. */
async function oneAddress() {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 8; index += 1) adapter.enqueue(textResponse('Noted.'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const alpha = await team.createProject({
    requestId: requestId('alpha'), workspaceId: harness.workspaceId, name: 'Alpha', description: '',
  })
  const added = await team.addMember({
    requestId: requestId('reader'), workspaceId: harness.workspaceId,
    handle: 'reader', description: '', presetId: 'team-member', projectRefs: [alpha.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const key = originExecutionFixture(team, memberId).key
  const agent = originExecutionFixture(team, memberId).read()!.agent
  // A real durable direct fact, written straight into the ledger: nothing wakes
  // on it, so the material below is the Host's own and not a delivery leftover.
  await team['ledger']!.startThread({
    requestId: requestId('seed'), workspaceId: harness.workspaceId, projectRef: alpha.project.projectRef,
    kind: 'discussion', body: '@reader keep this', actor: agentTeamHumanActor(),
  })
  const lanes = splitInboxLanes(team['notificationMaterialFor'](key))
  return {
    harness, team, ledger: team['ledger']!, memberId, key, agent, lanes,
    alphaRef: alpha.project.projectRef as AgentTeamProjectRef,
    owner: ownerFor(team, key, agent),
  }
}

it('a delivery attempt is spent before the queue runs, and never rolls back', async () => {
  const w = await oneAddress()
  const notifications = moduleOf(w.team)
  // §3.1 plan / beginDelivery
  const plan = notifications.plan(w.owner, w.lanes)!
  expect(plan.timely.trigger, 'the direct fact is the timely lane').toBeDefined()
  const first = notifications.beginDelivery(w.owner, 'timely', plan.timely, [])!
  expect(first.attempt, 'the first attempt is 1').toBe(1)
  expect(notifications.read(w.key, w.agent)?.attempts.timely,
    'and the record already carries it, before any queue effect').toBe(1)
  expect(notifications.read(w.key, w.agent)?.delivery?.timely?.covered,
    'the coverage names the facts this attempt answers').toBe(plan.timely.delivered)

  const second = notifications.beginDelivery(w.owner, 'timely', plan.timely, [])!
  expect(second.attempt, 'a retry spends the next attempt').toBe(2)
  expect(second.fail({ detail: 'the wake threw', lane: 'timely', occurredAt: new Date().toISOString() }),
    'the failed queue effect records its own stage').toBe(true)
  const after = notifications.read(w.key, w.agent)
  expect(after?.attempts.timely, 'the attempt does not roll back on failure').toBe(2)
  expect(after?.delivery?.timely?.covered, 'the coverage is dropped: the facts stay owed').toBe('')
  expect(after?.stop?.stages.delivery?.detail, 'and the failure is recorded where a stop reads it')
    .toBe('the wake threw')
})

it('invalidation drops coverage but keeps the attempt and the omission debt', async () => {
  const w = await oneAddress()
  const notifications = moduleOf(w.team)
  const plan = notifications.plan(w.owner, w.lanes)!
  notifications.beginDelivery(w.owner, 'timely', plan.timely, [])
  const owed = notifications.read(w.key, w.agent)?.delivery?.timely
  expect(owed?.covered, 'the attempt covered something').toBe(plan.timely.delivered)

  // §3.1 invalidate: the notice was withdrawn before the model could see it.
  expect(notifications.invalidate(w.owner, 'timely'), 'the lane is invalidated').toBe(true)
  const after = notifications.read(w.key, w.agent)?.delivery?.timely
  expect(after?.covered, 'the facts it answered are no longer presented').toBe('')
  expect(after?.attempt, 'the attempt it spent stands').toBe(1)
  expect(after?.undelivered, 'and the omission debt is kept, not washed').toStrictEqual(owed?.undelivered)
})

it('an invalidated lane replans against its own post-delivery state, not the shared snapshot', async () => {
  const w = await oneAddress()
  const notifications = moduleOf(w.team)
  // §3.1 invariant 3, second half: after a timely delivery withdrew the stale
  // ordinary notice, the ordinary lane must be planned over its OWN material and
  // its OWN post-delivery coverage — never the both-lane snapshot taken earlier.
  const plan = notifications.plan(w.owner, w.lanes)!
  notifications.beginDelivery(w.owner, 'timely', plan.timely, [])
  const ordinaryAfter = splitInboxLanes(w.team['notificationMaterialFor'](w.key)).ordinary
  const replanned = notifications.plan(w.owner, { timely: w.lanes.timely, ordinary: ordinaryAfter })!
  expect(replanned.timely.signature, 'the timely lane stands down on the facts it already answered')
    .toBe(plan.timely.signature)
  expect(replanned.ordinary.signature, 'and the ordinary lane is planned over its own record')
    .toBe(plan.ordinary.signature)
})

it('a lane never answers for the other lane', async () => {
  const w = await oneAddress()
  const notifications = moduleOf(w.team)
  const plan = notifications.plan(w.owner, w.lanes)!
  // Only the timely lane is spent; the ordinary lane's record stays empty.
  notifications.beginDelivery(w.owner, 'timely', plan.timely, [])
  const state = notifications.read(w.key, w.agent)
  expect(state?.attempts.ordinary, 'the ordinary lane spent nothing').toBeUndefined()
  expect(state?.delivery?.ordinary, 'and carries no coverage').toBeUndefined()
})

it('an unqualified owner cannot start a delivery', async () => {
  const w = await oneAddress()
  const notifications = moduleOf(w.team)
  const plan = notifications.plan(w.owner, w.lanes)!
  // §3.1 invariant 1: a record in place is not an authorization. The Host's
  // closure is what answers, and a closure that says "no" must stop the attempt
  // before any count moves.
  const stale: Owner = { key: w.key, agent: w.agent, binding: w.owner.binding, current: () => false }
  expect(notifications.beginDelivery(stale, 'timely', plan.timely, []),
    'a stale owner starts no attempt').toBeUndefined()
  expect(notifications.read(w.key, w.agent)?.attempts.timely,
    'and the record is untouched').toBeUndefined()
})

// The ledger stays the only authority on unread: a delivery attempt here is a
// delivery-period fact and must never move the durable debt.
it('delivery bookkeeping is never ledger state', async () => {
  const w = await oneAddress()
  const notifications = moduleOf(w.team)
  const before = w.ledger.status().operationCount
  const plan = notifications.plan(w.owner, w.lanes)!
  notifications.beginDelivery(w.owner, 'timely', plan.timely, [])
  notifications.invalidate(w.owner, 'timely')
  expect(w.ledger.status().operationCount, 'no operation was appended').toBe(before)
  // The durable debt lives in the ledger, so it is read there: the seeded Thread
  // fact is still unread for this address after two delivery-period writes.
  expect(w.ledger.notificationSnapshot(w.memberId, { workspaceId: w.key.workspaceId }).threads,
    'the durable debt is untouched').toHaveLength(1)
})
