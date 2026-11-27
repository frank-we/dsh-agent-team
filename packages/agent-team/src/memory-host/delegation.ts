import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import { HostMemoryQualification } from './qualification.ts'
import type { TeamMemoryQualificationPort } from '../memory/plugin/interface.ts'
import type {
  TeamMemoryCaller,
  TeamMemoryRequest,
  TeamMemoryResult,
  TeamMemoryRuntime,
} from '../memory/plugin/interface.ts'

export const TEAM_MEMORY_SERVICE = 'agentTeamMemory'

export interface HostMemoryDelegationOptions {
  readonly serviceName?: string
}

export function createHostMemoryQualification(ctx: Context, submissionTool: string): TeamMemoryQualificationPort {
  return new HostMemoryQualification(ctx, { submissionTool })
}

export class HostMemoryDelegation {
  readonly #ctx: Context
  readonly #serviceName: string

  constructor(ctx: Context, options: HostMemoryDelegationOptions = {}) {
    this.#ctx = ctx
    this.#serviceName = options.serviceName ?? TEAM_MEMORY_SERVICE
  }

  runtime(): TeamMemoryRuntime | undefined {
    return this.#ctx.get(this.#serviceName) as TeamMemoryRuntime | undefined
  }

  async install(agent: Agent): Promise<void> {
    const runtime = this.runtime()
    if (runtime === undefined) return
    await runtime.install(agent)
  }

  async release(agent: Agent): Promise<void> {
    const runtime = this.runtime()
    if (runtime === undefined) return
    await runtime.release(agent)
  }

  async execute(agent: Agent, request: TeamMemoryRequest, signal: AbortSignal): Promise<TeamMemoryResult> {
    const runtime = this.runtime()
    if (runtime === undefined) {
      return { kind: 'rejected', reason: 'the private memory sub-plugin is not mounted on this Host' }
    }
    const caller: TeamMemoryCaller = { agent, signal }
    return runtime.execute(caller, request)
  }

  async close(): Promise<void> {
    const runtime = this.runtime()
    if (runtime === undefined) return
    await runtime.close()
  }
}
