import { homedir } from 'node:os'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { memberMemoryDirectoryName, memberMemoryDirectoryPath } from '../member-runtime.ts'
import type { AgentTeamMemberId } from '../types/entities.ts'
import type { AgentTeamAgentMember } from '../types/entities.ts'
import type { AgentTeamWorkspaceExecutionBinding } from '../types/binding.ts'
import type { TeamMemoryQualificationPort, TeamMemoryTarget } from '../memory/plugin/interface.ts'

export interface HostMemoryQualificationOptions {
  readonly submissionTool: string
  readonly shellHome?: () => string
}

interface Captured {
  readonly member: AgentTeamAgentMember
  readonly binding: AgentTeamWorkspaceExecutionBinding
}

export class HostMemoryQualification implements TeamMemoryQualificationPort {
  readonly #ctx: Context
  readonly #submissionTool: string
  readonly #shellHome: () => string
  readonly #revocations = new Map<Agent, AbortController>()

  constructor(ctx: Context, options: HostMemoryQualificationOptions) {
    this.#ctx = ctx
    this.#submissionTool = options.submissionTool
    this.#shellHome = options.shellHome ?? homedir
  }

  qualify(agent: Agent): TeamMemoryTarget | undefined {
    const captured = this.#capture(agent)
    if (captured === undefined) return undefined
    const { member, binding } = captured
    return {
      memberId: member.memberId,
      binding,
      canonicalRoot: memberMemoryDirectoryPath(member),
      copiesRoot: dshHomePath('agent-team', 'memory-copies', memberMemoryDirectoryName(member.memberId)),
      currentDirectory: () => this.#workspaceDirectory(member.workspaceId) ?? this.#shellHome(),
      shellHome: this.#shellHome(),
      submissionTool: this.#submissionTool,
      assertCurrent: () => this.#assertCurrent(agent, member.memberId, binding),
      revoked: this.#revocationFor(agent).signal,
    }
  }

  revoke(agent: Agent): void {
    const controller = this.#revocations.get(agent)
    if (controller === undefined) return
    this.#revocations.delete(agent)
    controller.abort()
  }

  #capture(agent: Agent): Captured | undefined {
    const host = this.#ctx.get('agentTeam')
    if (host === undefined) return undefined
    const member = host.memberForAgent(agent)
    if (member === undefined) return undefined
    if (member.state !== 'enabled' && member.state !== 'suspended') return undefined
    const binding = host.executionBinding(member.memberId, member.workspaceId)
    if (binding === undefined || binding.state !== 'active') return undefined
    return { member, binding }
  }

  #assertCurrent(agent: Agent, memberId: AgentTeamMemberId, captured: AgentTeamWorkspaceExecutionBinding): void {
    const latest = this.#capture(agent)
    if (latest === undefined) throw new Error('this Agent is no longer qualified for private memory')
    if (latest.member.memberId !== memberId
      || latest.binding.workspaceId !== captured.workspaceId
      || latest.binding.currentSessionId !== captured.currentSessionId
      || latest.binding.generation !== captured.generation) {
      throw new Error('the captured origin of this installation is no longer current')
    }
  }

  #workspaceDirectory(workspaceId: WorkspaceId): string | undefined {
    return this.#ctx.workspaceRegistry.get(workspaceId)?.path
  }

  #revocationFor(agent: Agent): AbortController {
    const existing = this.#revocations.get(agent)
    if (existing !== undefined) return existing
    const created = new AbortController()
    this.#revocations.set(agent, created)
    return created
  }
}
