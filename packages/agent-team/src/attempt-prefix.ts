import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { AgentTeamInheritedPrefix } from './types/task-context.ts'

export function inheritedPrefixOf(seed: readonly SessionEvent[]): AgentTeamInheritedPrefix {
  const markers = seed.filter(event => event.type === 'session/end-seed' && (event.data as { inherited?: unknown }).inherited === true)
  if (markers.length !== 1) throw new Error(`a bounded genesis seed must carry exactly one inherited session/end-seed marker, found ${markers.length}`)
  const marker = markers[0]!
  if (marker.seq < 1) throw new Error(`a bounded genesis seed marker cannot sit at seq ${marker.seq}`)
  return Object.freeze({ fromSeq: SessionSeq(0), throughSeq: SessionSeq(marker.seq - 1) })
}
