import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamMemberDiagnostic, AgentTeamMemberId } from './types.ts'
import type { WorkspaceExecutionKey } from './workspace-execution-owners.ts'

export type ExecutionDiagnosticSlot = 'activation' | 'runtime' | 'preTurnCancellation' | 'capabilityApply' | 'routePause'

export interface ExecutionDiagnosticSlots {
  readonly activation?: AgentTeamMemberDiagnostic
  readonly runtime?: string
  readonly preTurnCancellation?: AgentTeamMemberDiagnostic
  readonly capabilityApply?: AgentTeamMemberDiagnostic
  readonly routePause?: AgentTeamMemberDiagnostic
}

type MutableSlots = { -readonly [K in keyof ExecutionDiagnosticSlots]: ExecutionDiagnosticSlots[K] }

/**
 * The one store of a Member's five execution diagnostics, addressed by the
 * execution key its producer observed.
 *
 * It is not an authority on anything else: it grants no execution, checks no
 * enabled state or Binding, holds no Agent or Context, and an entry existing
 * never means the Member is runnable. Two Members, or one Member in two
 * Workspaces, never overwrite each other, and each slot clears on its own so a
 * recovered runtime error re-reveals an outstanding cancellation.
 */
export class ExecutionDiagnostics {
  private readonly byMember = new Map<AgentTeamMemberId, Map<WorkspaceId, MutableSlots>>()

  /** The slots filed under this exact address, or nothing: a read never creates an entry. */
  read(key: WorkspaceExecutionKey): ExecutionDiagnosticSlots | undefined {
    const slots = this.byMember.get(key.memberId)?.get(key.workspaceId)
    return slots === undefined ? undefined : Object.freeze({ ...slots })
  }

  set(key: WorkspaceExecutionKey, slot: 'runtime', value: string): void
  set(key: WorkspaceExecutionKey, slot: Exclude<ExecutionDiagnosticSlot, 'runtime'>, value: AgentTeamMemberDiagnostic): void
  set(key: WorkspaceExecutionKey, slot: ExecutionDiagnosticSlot, value: string | AgentTeamMemberDiagnostic): void {
    const slots = this.byMember.get(key.memberId)?.get(key.workspaceId) ?? {}
    // The stored value is this Module's own frozen copy: a caller that mutates
    // the object it handed over cannot change what a later read reports.
    if (slot === 'runtime') slots.runtime = value as string
    else slots[slot] = copyDiagnostic(value as AgentTeamMemberDiagnostic)
    const bucket = this.byMember.get(key.memberId)
    if (bucket === undefined) this.byMember.set(key.memberId, new Map([[key.workspaceId, slots]]))
    else bucket.set(key.workspaceId, slots)
  }

  /** Drop one slot, reporting whether this address still held it; the last one releases the address. */
  clear(key: WorkspaceExecutionKey, slot: ExecutionDiagnosticSlot): boolean {
    const bucket = this.byMember.get(key.memberId)
    const slots = bucket?.get(key.workspaceId)
    if (bucket === undefined || slots === undefined || slots[slot] === undefined) return false
    delete slots[slot]
    if (Object.keys(slots).length === 0) {
      bucket.delete(key.workspaceId)
      if (bucket.size === 0) this.byMember.delete(key.memberId)
    }
    return true
  }

  /** Drop every slot of one address. Idempotent. */
  clearAddress(key: WorkspaceExecutionKey): void {
    const bucket = this.byMember.get(key.memberId)
    if (bucket === undefined || !bucket.delete(key.workspaceId)) return
    if (bucket.size === 0) this.byMember.delete(key.memberId)
  }

  /** Drop every address of one Member: a Member-global exit owes no per-slot decision. Idempotent. */
  clearMember(memberId: AgentTeamMemberId): void {
    this.byMember.delete(memberId)
  }

  /** Drop every Member's state. Idempotent. */
  clearAll(): void {
    this.byMember.clear()
  }
}

const copyDiagnostic = (diagnostic: AgentTeamMemberDiagnostic): AgentTeamMemberDiagnostic => Object.freeze({
  ...diagnostic,
  ...(diagnostic.location === undefined ? {} : { location: Object.freeze({ ...diagnostic.location }) }),
})
