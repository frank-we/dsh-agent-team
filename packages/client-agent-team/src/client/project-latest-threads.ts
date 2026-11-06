/**
 * The Latest Threads navigation list's state: one mount's read coordination for
 * the Project's third tab. It owns only revocable display state and request
 * epochs — the Host's fixed-order snapshot stays the single ordering authority,
 * and nothing here re-sorts, filters, or derives visibility the Host did not state.
 *
 * The tab's mount lifecycle is the state's lifecycle: entering the tab issues a
 * fresh first page (a new Host snapshot), and leaving it releases the reads and
 * invalidates their answers, so a list is never carried across visits.
 */
import { useEffect, useRef, useState } from 'react'
import type {
  AgentTeamLatestCursor,
  AgentTeamLatestSnapshot,
  AgentTeamLatestThreadItem,
  AgentTeamProjectRef,
} from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { TeamConversationProps } from './slots.ts'

export interface TeamLatestThreadsOptions {
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  readonly projectLatestThreads: TeamConversationProps['projectLatestThreads']
  readonly projectLatestThreadsState: TeamConversationProps['projectLatestThreadsState']
}

export interface TeamLatestThreadsState {
  readonly items: readonly AgentTeamLatestThreadItem[]
  /** A first page has landed: only then may the empty state render. */
  readonly loaded: boolean
  readonly loading: boolean
  readonly error: string | undefined
  /** The snapshot the shown page belongs to; C2's update counting and re-checks read it. */
  readonly snapshot: AgentTeamLatestSnapshot | undefined
  readonly cursor: AgentTeamLatestCursor | null
  readonly hasMore: boolean
  readonly retry: () => void
}

/**
 * One first-page read per mount, guarded by a monotonic epoch: a retry, a
 * remount, or a disposed tab invalidates every answer issued before it, so a
 * late response can never fill a list its reader has already left.
 */
export function useTeamLatestThreads(options: TeamLatestThreadsOptions): TeamLatestThreadsState {
  const { workspaceId, projectRef, projectLatestThreads } = options
  const [items, setItems] = useState<readonly AgentTeamLatestThreadItem[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [page, setPage] = useState<{ snapshot: AgentTeamLatestSnapshot; cursor: AgentTeamLatestCursor | null; hasMore: boolean }>()
  const mountedRef = useRef(false)
  const epochRef = useRef(0)

  const issue = async (epoch: number): Promise<void> => {
    try {
      const result = await projectLatestThreads({ workspaceId, projectRef })
      if (!mountedRef.current || epochRef.current !== epoch) return
      if (!result.ok) { setError(result.error.message); return }
      setItems(result.value.items)
      setPage({ snapshot: result.value.snapshot, cursor: result.value.nextCursor, hasMore: result.value.hasMore })
      setLoaded(true)
      setError(undefined)
    } catch (cause) {
      if (mountedRef.current && epochRef.current === epoch) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (mountedRef.current && epochRef.current === epoch) setLoading(false)
    }
  }

  useEffect(() => {
    mountedRef.current = true
    const epoch = epochRef.current + 1
    epochRef.current = epoch
    setLoading(true)
    void issue(epoch)
    return () => {
      mountedRef.current = false
      epochRef.current += 1
    }
    // The read closures are stable in behaviour; the mount identity is the
    // workspace and Project, as on every other page controller here.
  }, [workspaceId, projectRef])

  const retry = (): void => {
    if (!mountedRef.current) return
    const epoch = epochRef.current + 1
    epochRef.current = epoch
    setLoading(true)
    setError(undefined)
    void issue(epoch)
  }

  return { items, loaded, loading, error, snapshot: page?.snapshot, cursor: page?.cursor ?? null, hasMore: page?.hasMore ?? false, retry }
}
