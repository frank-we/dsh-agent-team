import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { AgentTeamInheritedPrefix } from './types/task-context.ts'

export function inheritedPrefixOfSession(inheritedEventCount: SessionLogOffset): AgentTeamInheritedPrefix {
  return Object.freeze({ fromSeq: SessionSeq(0), throughSeq: SessionSeq(inheritedEventCount - 1) })
}
