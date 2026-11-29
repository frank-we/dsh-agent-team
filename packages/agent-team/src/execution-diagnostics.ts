import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamMemberDiagnostic, AgentTeamMemberId } from './types.ts'
import type { WorkspaceExecutionKey } from './workspace-execution-owners.ts'

export type ExecutionDiagnosticSlot = 'activation' | 'runtime' | 'preTurnCancellation' | 'capabilityApply' | 'routePause' | 'compactionBudget'

export interface ExecutionDiagnosticSlots {
  readonly activation?: AgentTeamMemberDiagnostic
  readonly runtime?: string
  readonly preTurnCancellation?: AgentTeamMemberDiagnostic
  readonly capabilityApply?: AgentTeamMemberDiagnostic
  readonly routePause?: AgentTeamMemberDiagnostic
  readonly compactionBudget?: AgentTeamMemberDiagnostic
}

type MutableSlots = { -readonly [K in keyof ExecutionDiagnosticSlots]: ExecutionDiagnosticSlots[K] }

/** One Member's five execution diagnostics under the execution key its producer observed; it grants no execution and holds no Agent. */
export class ExecutionDiagnostics {
  private readonly byMember = new Map<AgentTeamMemberId, Map<WorkspaceId, MutableSlots>>()

  read(key: WorkspaceExecutionKey): ExecutionDiagnosticSlots | undefined {
    const slots = this.byMember.get(key.memberId)?.get(key.workspaceId)
    return slots === undefined ? undefined : Object.freeze({ ...slots })
  }

  set(key: WorkspaceExecutionKey, slot: 'runtime', value: string): void
  set(key: WorkspaceExecutionKey, slot: Exclude<ExecutionDiagnosticSlot, 'runtime'>, value: AgentTeamMemberDiagnostic): void
  set(key: WorkspaceExecutionKey, slot: ExecutionDiagnosticSlot, value: string | AgentTeamMemberDiagnostic): void {
    const slots = this.byMember.get(key.memberId)?.get(key.workspaceId) ?? {}
    // The stored value is this Module's own frozen copy, so a caller mutating what it handed over changes nothing here.
    if (slot === 'runtime') slots.runtime = value as string
    else slots[slot] = copyDiagnostic(value as AgentTeamMemberDiagnostic)
    const bucket = this.byMember.get(key.memberId)
    if (bucket === undefined) this.byMember.set(key.memberId, new Map([[key.workspaceId, slots]]))
    else bucket.set(key.workspaceId, slots)
  }

  /** Drop one slot, reporting whether this address held it; the last one releases the address. */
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

  clearAddress(key: WorkspaceExecutionKey): void {
    const bucket = this.byMember.get(key.memberId)
    if (bucket === undefined || !bucket.delete(key.workspaceId)) return
    if (bucket.size === 0) this.byMember.delete(key.memberId)
  }

  clearMember(memberId: AgentTeamMemberId): void {
    this.byMember.delete(memberId)
  }

  clearAll(): void {
    this.byMember.clear()
  }
}

const copyDiagnostic = (diagnostic: AgentTeamMemberDiagnostic): AgentTeamMemberDiagnostic => Object.freeze({
  ...diagnostic,
  ...(diagnostic.location === undefined ? {} : { location: Object.freeze({ ...diagnostic.location }) }),
})
