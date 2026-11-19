import type { SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamHostActor, AgentTeamMemberId, AgentTeamRequestId } from './entities.ts'
import type { AgentTeamOperationReceipt } from './requests-results.ts'

export interface AgentTeamWorkspaceExecutionBinding {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly currentSessionId: SessionId
  readonly generation: number
  readonly state: 'active' | 'suspended' | 'retired'
}

export interface AgentTeamBindingCreate {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly sessionId: SessionId
}

export interface AgentTeamAuthorizedCreateExecutionBindingRequest {
  readonly requestId: AgentTeamRequestId
  readonly actor: AgentTeamHostActor
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly sessionId: SessionId
}

export interface AgentTeamCreateExecutionBindingResult {
  readonly receipt: AgentTeamOperationReceipt
  readonly binding: AgentTeamWorkspaceExecutionBinding
}

export interface AgentTeamAuthorizedReplaceExecutionBindingRequest {
  readonly requestId: AgentTeamRequestId
  readonly actor: AgentTeamHostActor
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly expectedSessionId: SessionId
  readonly expectedGeneration: number
  readonly sessionId: SessionId
}

export interface AgentTeamAuthorizedRetireExecutionBindingRequest {
  readonly requestId: AgentTeamRequestId
  readonly actor: AgentTeamHostActor
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly expectedSessionId: SessionId
  readonly expectedGeneration: number
}

export interface AgentTeamBindingTransitionResult {
  readonly receipt: AgentTeamOperationReceipt
  readonly binding: AgentTeamWorkspaceExecutionBinding
}

export interface AgentTeamAuthorizedRecycleExecutionBindingRequest {
  readonly requestId: AgentTeamRequestId
  readonly actor: AgentTeamHostActor
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly expectedSessionId: SessionId
  readonly expectedGeneration: number
  readonly sessionId: SessionId
  readonly inputFromSeq?: SessionLogOffset | undefined
}

export interface AgentTeamExecutionTransition {
  readonly previousSessionId: SessionId
  readonly targetSessionId: SessionId
  readonly inputFromSeq?: SessionLogOffset | undefined
}
