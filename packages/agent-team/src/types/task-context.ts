import type { SessionSeq } from '@deepseek-ai/dsh-session'
import type {
  AgentTeamHostActor,
  AgentTeamMemberId,
  AgentTeamMessageRef,
  AgentTeamOperationId,
  AgentTeamRequestId,
  AgentTeamTaskRef,
  AgentTeamThreadRef,
} from './entities.ts'

export type AgentTeamCheckpointSource =
  | { readonly kind: 'operation'; readonly operationId: AgentTeamOperationId }
  | { readonly kind: 'message'; readonly messageRef: AgentTeamMessageRef }
  | { readonly kind: 'thread'; readonly threadRef: AgentTeamThreadRef }
  | { readonly kind: 'file'; readonly path: string }

export interface AgentTeamCheckpointFact {
  readonly statement: string
  readonly source: AgentTeamCheckpointSource
}

export interface AgentTeamResearchCheckpoint {
  readonly checkpointId: string
  readonly revision: number
  readonly goal: string
  readonly acceptanceContract: string
  readonly facts: readonly AgentTeamCheckpointFact[]
}

export interface AgentTeamInheritedPrefix {
  readonly fromSeq: SessionSeq
  readonly throughSeq: SessionSeq
}

export type AgentTeamAttemptKind = 'implementation' | 'repair' | 'verification'

export type AgentTeamAttemptStatus = 'running' | 'completed' | 'failed' | 'invalidated'

export interface AgentTeamAttempt {
  readonly attemptId: string
  readonly checkpointId: string
  readonly profileRevisionId: string
  readonly memberId: AgentTeamMemberId
  readonly kind: AgentTeamAttemptKind
  readonly candidateRevision: number
  readonly inheritedPrefix: AgentTeamInheritedPrefix
  readonly status: AgentTeamAttemptStatus
}

export interface AgentTeamArtifact {
  readonly artifactId: string
  readonly attemptId: string
  readonly candidateRevision: number
  readonly kind: 'code' | 'report' | 'data' | 'diff'
  readonly ref: string
}

export interface AgentTeamRejectionFinding {
  readonly findingId: string
  readonly judgement: string
  readonly observation: string
}

export interface AgentTeamRejection {
  readonly candidateRevision: number
  readonly verifierAttemptId: string
  readonly findings: readonly AgentTeamRejectionFinding[]
}

export interface AgentTeamTaskContext {
  readonly taskRef: AgentTeamTaskRef
  readonly checkpoints: readonly AgentTeamResearchCheckpoint[]
  readonly attempts: readonly AgentTeamAttempt[]
  readonly artifacts: readonly AgentTeamArtifact[]
  readonly rejections: readonly AgentTeamRejection[]
}

export interface AgentTeamAuthorizedRecordTaskCheckpointRequest {
  readonly requestId: AgentTeamRequestId
  readonly taskRef: AgentTeamTaskRef
  readonly actor: AgentTeamHostActor
  readonly checkpoint: AgentTeamResearchCheckpoint
}

export interface AgentTeamAuthorizedRecordTaskAttemptRequest {
  readonly requestId: AgentTeamRequestId
  readonly taskRef: AgentTeamTaskRef
  readonly actor: AgentTeamHostActor
  readonly attempt: AgentTeamAttempt
}

export interface AgentTeamAuthorizedRecordTaskArtifactRequest {
  readonly requestId: AgentTeamRequestId
  readonly taskRef: AgentTeamTaskRef
  readonly actor: AgentTeamHostActor
  readonly artifact: AgentTeamArtifact
}

export interface AgentTeamAuthorizedRecordTaskRejectionRequest {
  readonly requestId: AgentTeamRequestId
  readonly taskRef: AgentTeamTaskRef
  readonly actor: AgentTeamHostActor
  readonly rejection: AgentTeamRejection
}

export interface AgentTeamTaskContextResult {
  readonly context: AgentTeamTaskContext
}
