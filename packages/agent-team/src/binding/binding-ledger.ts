import type { SessionId } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamLedger } from '../ledger.ts'
import type { AgentTeamHostActor, AgentTeamMemberId, AgentTeamRequestId } from '../types/entities.ts'
import type { AgentTeamWorkspaceExecutionBinding } from '../types/binding.ts'
import type { AgentTeamOperationReceipt } from '../types/requests-results.ts'

export interface AgentTeamLegacyMemberFacts {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly sessionId: SessionId
}

export type AgentTeamOriginAdoptionResult = {
  readonly binding: AgentTeamWorkspaceExecutionBinding
  readonly committed: boolean
  readonly receipt?: AgentTeamOperationReceipt
}

const ADOPTION_HOST_ACTOR: AgentTeamHostActor = Object.freeze({ kind: 'host', handle: 'agent-team' })

const adoptionRequestId = (memberId: AgentTeamMemberId, workspaceId: WorkspaceId): AgentTeamRequestId =>
  `agent-team:binding-adoption:v1:${JSON.stringify([memberId, workspaceId])}` as AgentTeamRequestId

export class AgentTeamLegacyProjector {
  constructor(private readonly originWorkspaceId: WorkspaceId) {}

  async adopt(
    ledger: Pick<AgentTeamLedger, 'storedSessionOf' | 'originMemberSnapshotOf' | 'executionBindingOf' | 'createExecutionBinding'>,
    memberId: AgentTeamMemberId,
  ): Promise<AgentTeamOriginAdoptionResult> {
    // A pre-binding Member's Session exists only in the stored snapshots this projector reads.
    const member = ledger.originMemberSnapshotOf(memberId)
    if (member === undefined) throw new Error(`unknown Agent Member '${memberId}' has no origin Binding to adopt`)
    const projected = this.project(member)
    const held = ledger.executionBindingOf(member.memberId, this.originWorkspaceId)
    if (held !== undefined) return { binding: held, committed: false }
    const created = await ledger.createExecutionBinding({
      requestId: adoptionRequestId(member.memberId, this.originWorkspaceId),
      actor: ADOPTION_HOST_ACTOR,
      memberId: member.memberId,
      workspaceId: this.originWorkspaceId,
      sessionId: projected.currentSessionId,
    })
    return created.committed
      ? { binding: created.value.binding, committed: true, receipt: created.value.receipt }
      : { binding: created.value.binding, committed: false }
  }

  project(member: AgentTeamLegacyMemberFacts): AgentTeamWorkspaceExecutionBinding {
    if (member.workspaceId !== this.originWorkspaceId) {
      throw new Error(`legacy Member ${member.memberId} is not origin: ${member.workspaceId} is not ${this.originWorkspaceId}`)
    }
    return Object.freeze({
      memberId: member.memberId, workspaceId: member.workspaceId,
      currentSessionId: member.sessionId, generation: 1, state: 'active' as const,
    })
  }
}
