/**
 * #460 — the sentence a user reads under the swap: "会话被替换 ⇒ 这一轮内容不回来".
 *
 * The swap is driven through the public entry (`abandonMemberSession`), never by calling
 * `releaseExact` here: what is measured is WHICH exit the swap picks, not the Module's own
 * exit semantics (`notification-execution-address.spec.ts` — "a retired generation leaves
 * no record for either Agent" — holds those, and its own comment says so).
 *
 * Two cells, because the claim has two observable halves and only one of them can redden
 * the release line (`retireMemberGeneration`, `notifications.releaseExact(key, active.agent)`):
 *
 * - once the successor INSTALLS its own record, the replaced generation reads nothing
 *   whether or not that line runs — `install` replaces the record under the key. That
 *   cell therefore guards the promise's ordinary outcome and the successor's fresh start
 *   (no attempt, no coverage), not the release;
 * - in the window where the successor is bound but never activates, nothing replaces the
 *   record: the release line is the only thing that withdraws the replaced turn's attempt
 *   count. That cell is the one with teeth for it.
 *
 * Both keep the control in-cell (the outgoing generation really holds a record and has
 * spent an attempt, asserted before the swap), so "reads nothing" cannot mean "there was
 * never anything to lose".
 *
 * Knife, measured: deleting the release line leaves the ordinary cell green and reddens
 * the failed-activation cell alone on "the replaced generation reads nothing".
 */
import { afterEach, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { splitInboxLanes } from '../src/notification-lanes.ts'
import { bootMemberHarness, requestId, ScriptedAdapter } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

const boots: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

interface SwappedAddress {
  readonly harness: MemberBootResult
  readonly origin: ReturnType<typeof originExecutionFixture>
  readonly outgoing: { session: { id: string } }
  readonly notifications: any
  readonly swapped: Awaited<ReturnType<MemberBootResult['ctx']['agentTeam']['abandonMemberSession']>>
}

/** One address with a live outgoing generation that holds a record and has spent an attempt. */
async function swappedAddress(suffix: string, failActivation: boolean): Promise<SwappedAddress> {
  const harness = await bootMemberHarness(new ScriptedAdapter(), 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const added = await team.addMember({
    requestId: requestId(`swap-record-member-${suffix}`), workspaceId: harness.workspaceId,
    handle: `swap-record-${suffix}`, description: '', presetId: 'team-member', projectRefs: [],
  })
  const memberId = added.status.member.memberId
  const origin = originExecutionFixture(team, memberId)
  const outgoing = origin.read()?.agent
  if (outgoing === undefined) throw new Error('the swap-record cells need a live outgoing generation')
  const notifications = team['notifications']
  const owner = team['notificationOwnerFor'](origin.key, outgoing)
  if (owner === undefined) throw new Error('the address owes a notification owner')

  // The control: a record for the outgoing Agent, with one timely attempt spent.
  const lanes = splitInboxLanes(team['notificationMaterialFor'](origin.key))!
  const plans = notifications.plan(owner, lanes)
  if (plans === undefined) throw new Error('the outgoing generation has no record to spend an attempt on')
  notifications.beginDelivery(owner, 'timely', plans.timely, [])
  expect(notifications.read(origin.key, outgoing), 'the outgoing generation holds a record').toBeDefined()
  expect(notifications.read(origin.key, outgoing)?.attempts.timely, 'with the attempt it spent').toBe(1)

  // A paused address, then the public abandonment that rebinds it.
  const ledger = (team as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
  const binding = ledger.executionBindingOf(memberId, harness.workspaceId)!
  const attemptId = `attempt:swap-record-${suffix}`
  await ledger.recordRouteAdmissionPrepared({
    actor: agentTeamHostActor(),
    attempt: {
      attemptId, memberId, sessionId: binding.currentSessionId,
      targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
    },
    workspaceId: harness.workspaceId, phase: 'first',
    sessionCutoffSeq: 1, turn: 1, step: 1, pendingMessageIds: [],
  })
  await ledger.recordRouteAdmissionPaused({
    actor: agentTeamHostActor(), attemptId, stage: 'commit-unknown', detail: 'prepared and never closed',
  })
  harness.presets.failingMount = failActivation
  const swapped = await team.abandonMemberSession({
    requestId: requestId(`swap-record-abandon-${suffix}`), memberId, workspaceId: harness.workspaceId,
  })
  harness.presets.failingMount = false
  return { harness, origin, outgoing, notifications, swapped }
}

it('a swapped generation leaves no record behind for the generation it replaced', async () => {
  const { origin, outgoing, notifications, swapped } = await swappedAddress('restarted', false)
  expect(swapped.kind).toBe('restarted')

  const successor = origin.read()?.agent
  expect(successor, 'the address runs its successor').toBeDefined()
  expect(successor, 'a different generation than the one it replaced').not.toBe(outgoing)
  expect(notifications.read(origin.key, outgoing), 'the replaced generation reads nothing').toBeUndefined()
  if (successor === undefined) throw new Error('unreachable: asserted above')
  expect(notifications.read(origin.key, successor)?.attempts.timely, 'and the successor starts with no attempt').toBeUndefined()
  expect(notifications.read(origin.key, successor)?.delivery, 'nor any coverage').toBeUndefined()
})

it('a swap whose successor never activates still withdraws the replaced generation record', async () => {
  const { origin, outgoing, notifications, swapped } = await swappedAddress('unresolved', true)
  expect(swapped.kind, 'the successor is bound but its activation failed').toBe('unresolved')
  expect(origin.read(), 'so the address has no live generation').toBeUndefined()
  // Nothing replaces the record in this window: the release is the only thing that takes the
  // replaced turn\'s attempt count out of reach.
  expect(notifications.read(origin.key, outgoing), 'the replaced generation reads nothing').toBeUndefined()
})
