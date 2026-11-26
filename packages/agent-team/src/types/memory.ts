import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamMemberId } from './entities.ts'

export type AgentTeamMemoryFileRevision =
  | { readonly kind: 'present'; readonly version: string }
  | { readonly kind: 'absent' }

export interface AgentTeamMemoryCommitRequest {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly filePath: string
  readonly baseRevision: AgentTeamMemoryFileRevision
  readonly content: string
}

export type AgentTeamMemoryCommitResult =
  | { readonly kind: 'committed'; readonly newRevision: string }
  | { readonly kind: 'conflict'; readonly code: 'FS_STALE_VERSION' | 'FS_NOT_OBSERVED' }
  | { readonly kind: 'rejected'; readonly reason: string }
  | { readonly kind: 'failed'; readonly code: string; readonly effect: 'unknown'; readonly reason: string }
