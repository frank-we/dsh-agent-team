/**
 * The test-side view of one address's notification record.
 *
 * §3.3 allows a typed helper for exactly this: the old instruments read ten
 * Member-keyed maps that the migration deleted, and they now read the same facts
 * through the Module's `read(key, exactAgent)`. The helper resolves the address
 * and the exact Agent together, because the record answers for that pair and for
 * nothing else — a helper that guessed either half would silently measure its own
 * guess.
 *
 * It is navigation, never authority: it does not install, qualify, or write.
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type AgentTeam from '../../src/index.ts'
import type { AgentTeamMemberId } from '../../src/types.ts'
import type { WorkspaceExecutionKey } from '../../src/workspace-execution-owners.ts'
import type { NotificationActual, NotificationStateView } from '../../src/execution-notifications.ts'

/** The address a Member's row names, paired with the exact Agent live there. */
export function liveAddress(team: AgentTeam, memberId: AgentTeamMemberId, workspaceId?: string):
{ readonly key: WorkspaceExecutionKey; readonly agent: Agent } | undefined {
  const member = team['ledger']?.getMember(memberId)
  if (member === undefined) return undefined
  const key: WorkspaceExecutionKey = { memberId, workspaceId: (workspaceId ?? member.workspaceId) as never }
  const handle = team['executionOwners'].lookup(key)?.handle
  return handle === undefined ? undefined : { key, agent: handle.agent }
}

/**
 * One address's notification record, or nothing.
 *
 * `undefined` means "this address holds no record for that exact Agent" — which
 * is a different answer from "the record exists and its stop is empty". Callers
 * that only need the stop should say `.stop` on the result of this call and let
 * the difference stay visible.
 */
export function actualOf(team: AgentTeam, memberId: AgentTeamMemberId, workspaceId?: string): NotificationActual | undefined {
  const address = liveAddress(team, memberId, workspaceId)
  if (address === undefined) return undefined
  return team['notifications'].read(address.key, address.agent)
}

/** The same record's delivery half: per-lane coverage, attempt and undelivered debt. */
export function deliveryOf(team: AgentTeam, memberId: AgentTeamMemberId, workspaceId?: string) {
  return actualOf(team, memberId, workspaceId)?.delivery
}

/** The same record's attempt counters, which never roll back. */
export function attemptsOf(team: AgentTeam, memberId: AgentTeamMemberId, workspaceId?: string) {
  return actualOf(team, memberId, workspaceId)?.attempts
}

/**
 * The whole record as a read-only view: delivery, attempts, stop, epoch, staged
 * batches/sources, standing failure units, in-flight verifications and spent
 * verifications. The four last groups have no `read()` projection by design —
 * `read` is the contract's narrow face — so instruments that ask about staging,
 * units or in-flight tickets use this one instead of reaching into the record.
 *
 * It qualifies exactly like `read`: key value AND exact Agent, or nothing.
 */
export function snapshotOf(team: AgentTeam, memberId: AgentTeamMemberId, workspaceId?: string): NotificationStateView | undefined {
  const address = liveAddress(team, memberId, workspaceId)
  if (address === undefined) return undefined
  return team['notifications'].snapshot(address.key, address.agent)
}

/** The same record's aggregate stop, rederived from its isolated failure units. */
export function stopOf(team: AgentTeam, memberId: AgentTeamMemberId, workspaceId?: string) {
  return actualOf(team, memberId, workspaceId)?.stop
}

/**
 * Write a specific standing through the door the product itself uses.
 *
 * §3.1 invariant 4: coverage is recorded by `beginDelivery`, never assigned. A
 * cell that needs "this lane's last attempt answered exactly these facts" can
 * therefore deliver a plan whose `delivered` IS that standing — the write then
 * goes through the same path a real notice takes, and no test-only setter is
 * needed. `attempts` rises by one, which is what a real delivery does.
 */
export function seedCoverage(
  team: AgentTeam, memberId: AgentTeamMemberId, workspaceId: string, agent: Agent,
  lane: 'timely' | 'ordinary', covered: string,
): number | undefined {
  const key: WorkspaceExecutionKey = { memberId, workspaceId: workspaceId as never }
  const owner = (team as unknown as { notificationOwnerFor: (k: WorkspaceExecutionKey, a?: Agent) => unknown })
    .notificationOwnerFor(key, agent)
  if (owner === undefined) return undefined
  const plan = { trigger: 'immediate' as const, signature: covered, delivered: covered, threads: [] as never[] }
  return (team['notifications'].beginDelivery(owner as never, lane, plan as never, []))?.attempt
}

/**
 * Leave no standing for one lane while KEEPING the attempt count.
 *
 * Invariant 4: `invalidate` drops the coverage (writes `''`, not "deletes the
 * field") and keeps the attempt and the omission debt. That is exactly the
 * "no standing, attempt preserved" state the old `delete(memberId)` manufactured
 * — and unlike the deletion it is a state the contract actually defines.
 */
export function leaveNoCoverage(
  team: AgentTeam, memberId: AgentTeamMemberId, workspaceId: string, agent: Agent,
  lane: 'timely' | 'ordinary',
): boolean {
  const key: WorkspaceExecutionKey = { memberId, workspaceId: workspaceId as never }
  const owner = (team as unknown as { notificationOwnerFor: (k: WorkspaceExecutionKey, a?: Agent) => unknown })
    .notificationOwnerFor(key, agent)
  if (owner === undefined) return false
  return team['notifications'].invalidate(owner as never, lane)
}

/**
 * Re-record a whole captured standing through real deliveries, lane by lane.
 *
 * The old instruments assigned the record wholesale (`set(memberId, standing)`).
 * The contract has no such write: coverage is recorded by `beginDelivery`, one
 * lane at a time (§3.1 invariant 4). So a captured standing is replayed as the
 * deliveries that would have produced it — same values, same path.
 *
 * Returns the lanes it re-recorded, so a cell can assert the seed really landed
 * instead of assuming it.
 */
export function seedStanding(
  team: AgentTeam, memberId: AgentTeamMemberId, workspaceId: string, agent: Agent,
  standing: { readonly timely?: { readonly covered: string }; readonly ordinary?: { readonly covered: string } } | undefined,
): readonly ('timely' | 'ordinary')[] {
  if (standing === undefined) return []
  const seeded: ('timely' | 'ordinary')[] = []
  for (const lane of ['timely', 'ordinary'] as const) {
    const covered = standing[lane]?.covered
    if (covered === undefined) continue
    if (seedCoverage(team, memberId, workspaceId, agent, lane, covered) !== undefined) seeded.push(lane)
  }
  return seeded
}
