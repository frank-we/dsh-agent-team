/**
 * Member Session reads for specs, kept out of the product surface on purpose.
 *
 * `#113` removes `sessionId` from the runtime Member shape: a Member's identity is
 * `(MemberId, WorkspaceId, SessionId generation)`, so "the Member's Session" is only
 * meaningful once an address is named. Specs that used to read `member.sessionId`
 * ask one of these instead:
 *
 *   - `addressSessionOf` — the Session one Workspace's execution runs on (a Binding read).
 *   - `originSessionOf`  — the Session of the Member's creation Workspace, i.e. the one the
 *                          stored record carries. Falls back to the stored snapshot for
 *                          Members written before per-address Bindings existed.
 *
 * A helper rather than a service method: an accessor on `AgentTeam` would rebuild the
 * single-argument "one Member, one Session" shape the deletion exists to remove.
 */
import type { AgentTeamLedger } from '../../src/ledger.ts'
import type { AgentTeamAgentMember, AgentTeamMemberId } from '../../src/types/entities.ts'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'

/** One stored member snapshot as a durable record carries it; the Session lives here, not on the projection. */
interface StoredMemberSnapshot {
  readonly member: { readonly memberId: string; readonly sessionId?: string }
}

interface LedgerDurableTable {
  readonly table: { entries(): IterableIterator<[string, { readonly sequence: number; readonly data: unknown }]> }
}

/**
 * The Session this Member's execution at `workspaceId` runs on, or undefined when the
 * address has no Binding yet (a Member created before per-address execution existed).
 */
export function addressSessionOf(
  ledger: AgentTeamLedger,
  memberId: AgentTeamMemberId,
  workspaceId: WorkspaceId,
): SessionId | undefined {
  return ledger.executionBindingOf(memberId, workspaceId)?.currentSessionId
}

/**
 * The Session of the Member's creation Workspace: the origin Binding when one exists,
 * else the Session named by the newest stored snapshot that describes this Member.
 *
 * The stored fallback is what keeps legacy rows (written before Bindings) answerable —
 * the runtime projection does not carry the field any more.
 */
export function originSessionOf(ledger: AgentTeamLedger, memberId: AgentTeamMemberId): SessionId | undefined {
  const member = ledger.getMember(memberId)
  if (member !== undefined) {
    const byAddress = ledger.executionBindingOf(memberId, member.workspaceId)?.currentSessionId
    if (byAddress !== undefined) return byAddress
  }
  const stored = latestStoredSnapshotOf(ledger, memberId)
  return stored?.member.sessionId as SessionId | undefined
}

/** The newest durable snapshot of one Member, in sequence order; the storage shape still carries `sessionId`. */
export function latestStoredSnapshotOf(ledger: AgentTeamLedger, memberId: AgentTeamMemberId): StoredMemberSnapshot | undefined {
  // The durable table, not the projection: a spec may hold a ledger instance built
  // before a write landed, and that instance's projection would not see it.
  const operations = (ledger as unknown as LedgerDurableTable).table.entries()
  let newest: { sequence: number; data: StoredMemberSnapshot } | undefined
  for (const [, operation] of operations) {
    const data = operation.data as StoredMemberSnapshot | undefined
    const record = data?.member as { memberId?: unknown; sessionId?: unknown } | undefined
    if (record === undefined || record.memberId !== memberId) continue
    if (record.sessionId === undefined) continue
    if (newest === undefined || operation.sequence > newest.sequence) newest = { sequence: operation.sequence, data: data as StoredMemberSnapshot }
  }
  return newest?.data
}

/** Every address the Member participates in, so a spec can walk origin and joined without guessing. */
export function addressesOf(ledger: AgentTeamLedger, memberId: AgentTeamMemberId): readonly WorkspaceId[] {
  return ledger.workspacesOf(memberId)
}

/** Narrowing guard a spec can assert on: the runtime shape must not carry the field the deletion removed. */
export function carriesRuntimeSession(member: AgentTeamAgentMember): boolean {
  return Object.hasOwn(member, 'sessionId')
}

/** Test-side convenience over `originSessionOf`: the Team service's ledger answers for one Member row. */
export function originSessionFor(
  team: object,
  member: { readonly memberId: AgentTeamMemberId; readonly sessionId?: SessionId },
): SessionId {
  // Either the Team service (which carries its ledger) or a ledger a spec opened itself.
  const holder = team as { readonly ledger?: AgentTeamLedger }
  const ledger = holder.ledger ?? (team as AgentTeamLedger)
  if (ledger === undefined) throw new Error('no ledger to read a Member Session from')
  // The Member's own record value first (what every lifecycle write preserves), then a fabricated row's own field.
  // `originSessionOf` stays for the divergence cell: it reads the binding, so the two sources can be compared.
  let session: SessionId | undefined
  try { session = ledger.durableMemberSessionOf(member) } catch { session = undefined }
  session ??= member.sessionId
  if (session === undefined) throw new Error(`Member '${member.memberId}' has no durable Session to read`)
  return session
}
