import type { SessionId } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamMemberId } from '../types/entities.ts'
import type { AgentTeamBindingCreate, AgentTeamWorkspaceExecutionBinding } from '../types/binding.ts'

export type AgentTeamBindingCommit = { readonly kind: 'committed'; readonly binding: AgentTeamWorkspaceExecutionBinding }

const key = (memberId: AgentTeamMemberId, workspaceId: WorkspaceId): string => `${memberId}\u0000${workspaceId}`

export class AgentTeamBindingLedger {
  private readonly bindings = new Map<string, AgentTeamWorkspaceExecutionBinding>()

  async create(request: AgentTeamBindingCreate): Promise<AgentTeamBindingCommit> {
    const id = key(request.memberId, request.workspaceId)
    if (this.bindings.has(id)) throw new Error(`binding already exists for ${request.memberId} in ${request.workspaceId}`)
    const binding: AgentTeamWorkspaceExecutionBinding = Object.freeze({
      memberId: request.memberId, workspaceId: request.workspaceId,
      currentSessionId: request.sessionId, generation: 1, state: 'active' as const,
    })
    this.bindings.set(id, binding)
    return { kind: 'committed', binding }
  }

  read(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): AgentTeamWorkspaceExecutionBinding | undefined {
    return this.bindings.get(key(memberId, workspaceId))
  }

  async replace(request: AgentTeamBindingCreate): Promise<AgentTeamBindingCommit> {
    const id = key(request.memberId, request.workspaceId)
    const current = this.bindings.get(id)
    if (current === undefined) throw new Error(`no binding to replace for ${request.memberId} in ${request.workspaceId}`)
    if (current.state === 'retired') throw new Error(`binding is retired for ${request.memberId} in ${request.workspaceId}`)
    const binding: AgentTeamWorkspaceExecutionBinding = Object.freeze({
      memberId: current.memberId, workspaceId: current.workspaceId,
      currentSessionId: request.sessionId, generation: current.generation + 1, state: 'active' as const,
    })
    this.bindings.set(id, binding)
    return { kind: 'committed', binding }
  }

  async ensure(request: AgentTeamBindingCreate): Promise<AgentTeamBindingCommit> {
    const id = key(request.memberId, request.workspaceId)
    const current = this.bindings.get(id)
    if (current === undefined) return this.create(request)
    if (current.state === 'retired') throw new Error(`binding is retired for ${request.memberId} in ${request.workspaceId}`)
    if (current.state === 'active' && current.currentSessionId === request.sessionId) return { kind: 'committed', binding: current }
    const binding: AgentTeamWorkspaceExecutionBinding = Object.freeze({
      memberId: current.memberId, workspaceId: current.workspaceId,
      currentSessionId: request.sessionId, generation: current.generation + 1, state: 'active' as const,
    })
    this.bindings.set(id, binding)
    return { kind: 'committed', binding }
  }

  async retire(request: { readonly memberId: AgentTeamMemberId; readonly workspaceId: WorkspaceId }): Promise<AgentTeamBindingCommit> {
    const id = key(request.memberId, request.workspaceId)
    const current = this.bindings.get(id)
    if (current === undefined) throw new Error(`no binding to retire for ${request.memberId} in ${request.workspaceId}`)
    if (current.state === 'retired') throw new Error(`binding is already retired for ${request.memberId} in ${request.workspaceId}`)
    const binding: AgentTeamWorkspaceExecutionBinding = Object.freeze({ ...current, state: 'retired' as const })
    this.bindings.set(id, binding)
    return { kind: 'committed', binding }
  }
}

export interface AgentTeamLegacyMemberFacts {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly sessionId: SessionId
}

export class AgentTeamLegacyProjector {
  constructor(private readonly originWorkspaceId: WorkspaceId) {}

  project(member: AgentTeamLegacyMemberFacts): AgentTeamWorkspaceExecutionBinding {
    if (member.workspaceId !== this.originWorkspaceId) {
      throw new Error(`legacy Member ${member.memberId} is not origin: ${member.workspaceId} is not ${this.originWorkspaceId}`)
    }
    return Object.freeze({
      memberId: member.memberId, workspaceId: member.workspaceId,
      currentSessionId: member.sessionId, generation: 1, state: 'active' as const,
    })
  }
}
