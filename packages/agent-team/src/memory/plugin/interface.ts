import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AgentTeamWorkspaceExecutionBinding } from '../../types.ts'
import type { AgentTeamMemberId } from '../../types/entities.ts'
import type {
  AgentTeamMemoryCommitResult as MemoryFileOutcome,
  AgentTeamMemoryFileRevision as MemoryFileRevision,
} from '../../types/memory.ts'

export interface TeamMemoryTarget {
  readonly memberId: AgentTeamMemberId
  readonly binding: AgentTeamWorkspaceExecutionBinding
  readonly canonicalRoot: string
  readonly copiesRoot: string
  readonly currentDirectory: () => string
  readonly shellHome: string
  readonly submissionTool: string
  assertCurrent(): void
  readonly revoked: AbortSignal
}

export interface TeamMemoryQualificationPort {
  qualify(agent: Agent): TeamMemoryTarget | undefined
}

export interface TeamMemoryInstallation {
  readonly memberId: AgentTeamMemberId
  readonly cancelled: AbortSignal
  release(): Promise<void>
}

export interface TeamMemoryCaller {
  readonly agent: Agent
  readonly signal: AbortSignal
}

export type TeamMemoryRequest =
  | { readonly action: 'read'; readonly filePath: string }
  | { readonly action: 'commit'; readonly filePath: string; readonly baseRevision: MemoryFileRevision; readonly content: string }
  | { readonly action: 'checkout'; readonly filePath: string }
  | { readonly action: 'publish'; readonly copyRef: string }

export type TeamMemoryResult =
  | { readonly kind: 'read'; readonly filePath: string; readonly revision: MemoryFileRevision; readonly content?: string }
  | { readonly kind: 'checked-out'; readonly filePath: string; readonly copyRef: string; readonly copyPath: string; readonly baseRevision: MemoryFileRevision }
  | MemoryFileOutcome

export interface TeamMemoryRuntime {
  install(agent: Agent): Promise<TeamMemoryInstallation>
  execute(caller: TeamMemoryCaller, request: TeamMemoryRequest): Promise<TeamMemoryResult>
  release(agent: Agent): Promise<void>
  close(): Promise<void>
}

export interface TeamMemoryPluginConfig {
  readonly port?: TeamMemoryQualificationPort
}
