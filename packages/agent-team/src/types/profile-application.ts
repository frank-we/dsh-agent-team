import type { Agent } from '@deepseek-ai/dsh-agent'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamMemberId } from './entities.ts'
import type { AgentTeamProfileRevisionId } from './profile.ts'
import type { AgentTeamWorkspaceExecutionBinding } from './binding.ts'
import type { AgentTeamEffectiveProfile } from './effective-profile.ts'
import type { WorkspaceExecutionKey } from '../workspace-execution-owners.ts'

export type AgentTeamProfileFieldName =
  | 'model' | 'skills' | 'tools' | 'preset'
  | 'persona' | 'permissions' | 'concurrency' | 'budget' | 'memoryPolicy' | 'delegation'

export type AgentTeamProfileFieldState = 'applied' | 'pending' | 'failed' | 'not-enforced' | 'unconfigured'

export interface AgentTeamProfileFieldActual {
  readonly field: AgentTeamProfileFieldName
  readonly state: AgentTeamProfileFieldState
  readonly detail?: string
}

export type AgentTeamProfilePendingReason =
  | 'no-live-execution' | 'awaiting-turn-boundary' | 'awaiting-retry'
  | 'requires-generation-replacement'

export type AgentTeamProfileApplyFailureCode =
  | 'turn-boundary-timeout' | 'capability-apply-failed' | 'model-selection-refused'
  | 'field-not-enforced' | 'revocation-unenforceable'

export interface AgentTeamProfileActualKey {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
}

export type AgentTeamProfileApplicationState =
  | { readonly kind: 'applied'; readonly revisionId: AgentTeamProfileRevisionId }
  | {
    readonly kind: 'pending'
    readonly revisionId: AgentTeamProfileRevisionId
    readonly reason: AgentTeamProfilePendingReason
  }
  | {
    readonly kind: 'failed'
    readonly revisionId: AgentTeamProfileRevisionId
    readonly code: AgentTeamProfileApplyFailureCode
    readonly detail: string
  }

export interface AgentTeamProfileActual {
  readonly key: AgentTeamProfileActualKey
  readonly desired: {
    readonly revisionId: AgentTeamProfileRevisionId
    readonly source: 'durable' | 'legacy-synthesis'
  }
  readonly application: AgentTeamProfileApplicationState
  readonly fields: readonly AgentTeamProfileFieldActual[]
}

export interface AgentTeamProfileExecutionCapture {
  readonly key: WorkspaceExecutionKey
  readonly agent: Agent
  readonly binding: AgentTeamWorkspaceExecutionBinding
  readonly accepting: boolean
  readonly participation: boolean
  current(): boolean
}

export interface AgentTeamProfileApplications {
  apply(
    capture: AgentTeamProfileExecutionCapture,
    effective: AgentTeamEffectiveProfile,
  ): Promise<AgentTeamProfileActual>
  read(key: WorkspaceExecutionKey, actualAgent: Agent | undefined): AgentTeamProfileActual
  releaseExact(capture: AgentTeamProfileExecutionCapture): void
}
