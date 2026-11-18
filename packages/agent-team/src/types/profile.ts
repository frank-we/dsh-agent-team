import type { AgentTeamMemberId } from './entities.ts'

export interface AgentTeamProfileConfig {
  readonly persona: string
  readonly preset: string
  readonly model?: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }
  readonly skills: readonly string[]
  readonly tools: readonly string[]
  readonly permissions: {
    readonly shell: boolean
    readonly fileWrite: boolean
    readonly network: boolean
  }
  readonly concurrency: { readonly maxParallelAttempts: number }
  readonly budget: { readonly maxTokensPerAttempt: number; readonly maxAttemptsPerTask: number }
  readonly memoryPolicy: { readonly autoPublish: boolean; readonly requireConfirmation: boolean }
}

export interface AgentTeamProfileRevision {
  readonly revisionId: string
  readonly profileId: string
  readonly version: number
  readonly config: AgentTeamProfileConfig
  readonly createdAt: string
  readonly createdBy: 'human'
}

export interface AgentTeamDesiredProfileRevision {
  readonly memberId: AgentTeamMemberId
  readonly revisionId: string
}
