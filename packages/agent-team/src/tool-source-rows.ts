import type { ToolSourceRow } from './tool-source-pool.ts'

export const TEAM_TOOL_SOURCE_ROWS = [{
  id: 'official-tool-todo', name: '@deepseek-ai/dsh-tool-todo',
  config: { allowParallelInProgress: false },
}] as const satisfies readonly ToolSourceRow[]
