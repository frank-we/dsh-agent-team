import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamMemberId } from './entities.ts'

export interface AgentTeamMemoryCommitRequest {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly filePath: string
  readonly baseRevision: string
  readonly content: string
}

export type AgentTeamMemoryCommitResult =
  | { readonly kind: 'committed'; readonly newRevision: string }
  | { readonly kind: 'conflict'; readonly currentRevision: string }
  | { readonly kind: 'rejected'; readonly reason: string }
