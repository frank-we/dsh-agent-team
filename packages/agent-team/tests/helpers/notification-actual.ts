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
