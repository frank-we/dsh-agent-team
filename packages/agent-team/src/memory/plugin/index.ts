import type { Context } from '@deepseek-ai/cordis'
import { TeamMemoryRuntimeImplementation } from './runtime.ts'
import type { TeamMemoryPluginConfig } from './interface.ts'

export const name = 'agent-team-memory'

export const TEAM_MEMORY_SERVICE = 'agentTeamMemory'

export function apply(ctx: Context, config: TeamMemoryPluginConfig = {}): void {
  const runtime = new TeamMemoryRuntimeImplementation(ctx, config.port)
  ctx.provide(TEAM_MEMORY_SERVICE, runtime)
}

export default { name, apply }
