import type { AgentTeamMemberId, AgentTeamTaskRef } from './entities.ts'

export interface AgentTeamTaskContext {
  readonly taskRef: AgentTeamTaskRef
  readonly checkpoints: readonly AgentTeamResearchCheckpoint[]
  readonly attempts: readonly AgentTeamAttempt[]
  readonly artifacts: readonly AgentTeamArtifact[]
}

export interface AgentTeamResearchCheckpoint {
  readonly checkpointId: string
  readonly revision: number
  readonly goal: string
  readonly acceptanceContract: string
  readonly facts: readonly string[]
  readonly sources: readonly string[]
}

export interface AgentTeamAttempt {
  readonly attemptId: string
  readonly checkpointId: string
  readonly profileRevisionId: string
  readonly memberId: AgentTeamMemberId
  readonly status: 'running' | 'completed' | 'failed' | 'invalidated'
}

export interface AgentTeamArtifact {
  readonly artifactId: string
  readonly attemptId: string
  readonly kind: 'code' | 'report' | 'data' | 'diff'
  readonly ref: string
}
