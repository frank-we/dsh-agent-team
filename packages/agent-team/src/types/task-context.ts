import type { SessionSeq } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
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
  readonly value?: string | undefined
  readonly explicitUnknowns?: readonly string[] | undefined
  readonly nonGoals?: readonly string[] | undefined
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

/** One received entry: material the spawned Member was handed, never an instruction to it. */
export type AgentTeamInclusionEntry =
  | { readonly kind: 'fact'; readonly checkpointId: string; readonly statement: string }
  | { readonly kind: 'artifact'; readonly artifactId: string; readonly ref: string }
  | { readonly kind: 'policy'; readonly statement: string }

/**
 * What a spawned Member actually received. Bounded by entry count and by serialized size, so a caller cannot pass a
 * transcript through it; the bound is enforced where the manifest is recorded, not at spawn time.
 */
export interface AgentTeamInclusionManifest {
  readonly manifestId: string
  readonly entries: readonly AgentTeamInclusionEntry[]
}

export interface AgentTeamTaskContext {
  readonly taskRef: AgentTeamTaskRef
  readonly checkpoints: readonly AgentTeamResearchCheckpoint[]
  readonly attempts: readonly AgentTeamAttempt[]
  readonly artifacts: readonly AgentTeamArtifact[]
  readonly rejections: readonly AgentTeamRejection[]
  readonly manifests: readonly AgentTeamInclusionManifest[]
}

export interface AgentTeamAuthorizedRecordTaskCheckpointRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly taskRef: AgentTeamTaskRef
  readonly actor: AgentTeamHostActor
  readonly checkpoint: AgentTeamResearchCheckpoint
}

export interface AgentTeamAuthorizedRecordTaskAttemptRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly taskRef: AgentTeamTaskRef
  readonly actor: AgentTeamHostActor
  readonly attempt: AgentTeamAttempt
}

export interface AgentTeamAuthorizedRecordTaskArtifactRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly taskRef: AgentTeamTaskRef
  readonly actor: AgentTeamHostActor
  readonly artifact: AgentTeamArtifact
}

export interface AgentTeamAuthorizedRecordTaskRejectionRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly taskRef: AgentTeamTaskRef
  readonly actor: AgentTeamHostActor
  readonly rejection: AgentTeamRejection
}

export interface AgentTeamAuthorizedRecordTaskManifestRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly taskRef: AgentTeamTaskRef
  readonly actor: AgentTeamHostActor
  readonly manifest: AgentTeamInclusionManifest
}

export interface AgentTeamTaskContextResult {
  readonly context: AgentTeamTaskContext
}
