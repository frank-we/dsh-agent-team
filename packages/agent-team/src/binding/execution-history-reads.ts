import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamAgentMember } from '../types/entities.ts'
import type {
  AgentTeamExecutionTransition,
  AgentTeamMemberBindingRecycledOperation,
  AgentTeamOperation,
  AgentTeamOriginBootstrapIntent,
  AgentTeamWorkspaceExecutionBinding,
} from '../types.ts'

export interface AgentTeamExecutionTransitionReadFacts {
  readonly workspaceId: WorkspaceId
  readonly binding: AgentTeamWorkspaceExecutionBinding | undefined
  readonly recycle: AgentTeamMemberBindingRecycledOperation | undefined
  readonly member: AgentTeamAgentMember | undefined
  readonly legacy: AgentTeamExecutionTransition | undefined
}

export function executionTransitionFrom(facts: AgentTeamExecutionTransitionReadFacts): AgentTeamExecutionTransition | undefined {
  const { binding: bound, recycle: record } = facts
  if (bound === undefined || bound.state !== 'active') return undefined
  if (record !== undefined) {
    if (bound.generation !== record.data.binding.generation || bound.currentSessionId !== record.data.binding.currentSessionId) return undefined
    return Object.freeze({
      previousSessionId: record.data.previousSessionId,
      targetSessionId: record.data.binding.currentSessionId,
      ...(record.data.inputFromSeq === undefined ? {} : { inputFromSeq: record.data.inputFromSeq }),
    })
  }
  const { member, legacy } = facts
  if (member === undefined || member.workspaceId !== facts.workspaceId || legacy === undefined) return undefined
  if (bound.generation !== 1 || legacy.targetSessionId !== bound.currentSessionId) return undefined
  return Object.freeze({
    previousSessionId: legacy.previousSessionId,
    targetSessionId: legacy.targetSessionId,
    ...(legacy.inputFromSeq === undefined ? {} : { inputFromSeq: legacy.inputFromSeq }),
  })
}

export function originBootstrapIntentFrom(
  member: AgentTeamAgentMember | undefined,
  originBinding: AgentTeamWorkspaceExecutionBinding | undefined,
  operations: readonly AgentTeamOperation[],
): AgentTeamOriginBootstrapIntent | undefined {
  if (member === undefined || member.state !== 'enabled') return undefined
  if (originBinding !== undefined) return undefined
  for (let index = operations.length - 1; index >= 0; index -= 1) {
    const operation = operations[index]!
    if (operation.kind === 'team/member-session-renewed'
      || operation.kind === 'team/member-session-recycled'
      || operation.kind === 'team/member-session-rolled-over') {
      if (operation.data.member.memberId !== member.memberId) continue
      return Object.freeze({
        kind: 'legacy-transition' as const,
        memberId: member.memberId, workspaceId: member.workspaceId,
        sourceOperationId: operation.operationId,
        sessionId: operation.data.member.sessionId,
        previousSessionId: operation.data.previousSessionId,
        ...('inputFromSeq' in operation.data && operation.data.inputFromSeq !== undefined
          ? { inputFromSeq: operation.data.inputFromSeq } : {}),
      })
    }
    if (operation.kind === 'team/member-added' && operation.data.member.memberId === member.memberId) {
      return Object.freeze({
        kind: 'initial-member' as const,
        memberId: member.memberId, workspaceId: member.workspaceId,
        sourceOperationId: operation.operationId,
        sessionId: operation.data.member.sessionId,
      })
    }
  }
  return undefined
}