import { isDeepStrictEqual } from 'node:util'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamMemberId, AgentTeamWorkspaceExecutionBinding } from './types.ts'

export interface WorkspaceBindingQualificationFacts {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly actualSessionId: SessionId
  readonly enabled: boolean
  readonly binding: AgentTeamWorkspaceExecutionBinding | undefined
  readonly expectedBinding?: AgentTeamWorkspaceExecutionBinding
}

export function currentWorkspaceBindingFor(
  facts: WorkspaceBindingQualificationFacts,
): AgentTeamWorkspaceExecutionBinding | undefined {
  const held = facts.binding
  if (!facts.enabled || held === undefined || held.state !== 'active') return undefined
  if (held.memberId !== facts.memberId || held.workspaceId !== facts.workspaceId) return undefined
  if (held.currentSessionId !== facts.actualSessionId) return undefined
  if (facts.expectedBinding !== undefined && !isDeepStrictEqual(held, facts.expectedBinding)) return undefined
  return held
}
