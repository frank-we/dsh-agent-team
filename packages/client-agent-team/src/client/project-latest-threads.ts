/**
 * The Latest Threads navigation list's state: one mount's read coordination for
 * the Project's third tab. It owns only revocable display state and request
 * epochs — the Host's fixed-order snapshot stays the single ordering authority,
 * and nothing here re-sorts, filters, or derives visibility the Host did not state.
 *
 * Epochs come in three layers. A generation names one snapshot: a new first page
 * (the mount's own read or an explicit refresh) opens one, and every request from
 * a previous generation is discarded on arrival. Inside a generation the page and
 * state requests each carry their own sequence, so a late answer never overwrites
 * a newer one. Changes only ever invalidate: a project change wakes a coalesced
 * state check (one in flight plus one trailing), which re-counts the update hint
 * and re-verifies what is still visible — it never guesses a message or a count
 * from a stream version.
 *
 * The tab's mount lifecycle is the state's lifecycle: leaving the tab releases
 * the subscription and invalidates every in-flight answer, so a list is never
 * carried across visits.
 */
import { useEffect, useRef, useState } from 'react'
import type {
  AgentTeamLatestCursor,
  AgentTeamLatestSnapshot,
  AgentTeamLatestThreadItem,
  AgentTeamProjectRef,
  AgentTeamThreadRef,
} from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { TeamConversationProps } from './slots.ts'

/** Rows per state re-check call; the Host caps a single call at this many refs, so a longer list travels in batches. */
const STATE_BATCH = 100

export type TeamLatestErrorKind = 'transport' | 'snapshot-invalid' | 'access-denied' | 'project-unavailable'

export interface TeamLatestError {
  readonly kind: TeamLatestErrorKind
  readonly message: string
}

export interface TeamLatestThreadsOptions {
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  readonly projectLatestThreads: TeamConversationProps['projectLatestThreads']
  readonly projectLatestThreadsState: TeamConversationProps['projectLatestThreadsState']
  readonly subscribeChanges: TeamConversationProps['subscribeChanges']
}

export interface TeamLatestThreadsState {
  readonly items: readonly AgentTeamLatestThreadItem[]
  /** A first page has landed in this snapshot: only then may the empty state render. */
  readonly loaded: boolean
  /** Distinct currently visible Threads that gained Messages since the shown snapshot; the hint's number. */
  readonly newThreadCount: number
  readonly snapshot: AgentTeamLatestSnapshot | undefined
  readonly hasMore: boolean
  readonly busy: boolean
  readonly loadingMore: boolean
  readonly refreshing: boolean
  readonly error: TeamLatestError | undefined
  readonly refresh: () => void
  readonly loadMore: () => void
  readonly retry: () => void
}

/** The one action `retry` repeats: the read that last failed, never a silent fallback to a different one. */
type FailedAction = 'first' | 'page' | 'refresh' | 'state'

const LATEST_ERROR_CODES = {
  'team/latest-snapshot-invalid': 'snapshot-invalid',
  'team/latest-access-denied': 'access-denied',
  'team/latest-project-unavailable': 'project-unavailable',
} as const satisfies Record<string, TeamLatestErrorKind>

/** The Host's closed Latest vocabulary decides the face; every other failure is a transport failure this Client cannot judge. */
function errorOf(failure: { readonly code?: unknown; readonly message?: unknown }): TeamLatestError {
  const code = typeof failure.code === 'string' ? failure.code : undefined
  const kind = code === undefined ? 'transport' : LATEST_ERROR_CODES[code as keyof typeof LATEST_ERROR_CODES] ?? 'transport'
  return { kind, message: typeof failure.message === 'string' && failure.message !== '' ? failure.message : kind }
}

export function useTeamLatestThreads(options: TeamLatestThreadsOptions): TeamLatestThreadsState {
  const { workspaceId, projectRef, projectLatestThreads, projectLatestThreadsState, subscribeChanges } = options
  const [items, setItems] = useState<readonly AgentTeamLatestThreadItem[]>([])
  const [loaded, setLoaded] = useState(false)
  const [snapshot, setSnapshot] = useState<AgentTeamLatestSnapshot>()
  const [hasMore, setHasMore] = useState(false)
  const [newThreadCount, setNewThreadCount] = useState(0)
  const [error, setError] = useState<TeamLatestError>()
  /** The same error outside the render closures: the change callback and a state
   * check run under the mount's registration, not under a fresh render, so the
   * state they read must live in refs. */
  const errorRef = useRef<TeamLatestError>()
  const [busy, setBusy] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const mountedRef = useRef(false)
  const generationRef = useRef(0)
  const pageSeqRef = useRef(0)
  const stateSeqRef = useRef(0)
  const cursorRef = useRef<AgentTeamLatestCursor | null>(null)
  const snapshotRef = useRef<AgentTeamLatestSnapshot>()
  const itemsRef = useRef<readonly AgentTeamLatestThreadItem[]>([])
  const pageInFlightRef = useRef(false)
  const stateInFlightRef = useRef(false)
  const trailingStateRef = useRef(false)
  const failedActionRef = useRef<FailedAction>()

  const isCurrent = (generation: number, seq: number, scope: 'page' | 'state'): boolean =>
    mountedRef.current && generationRef.current === generation
    && (scope === 'page' ? pageSeqRef.current === seq : stateSeqRef.current === seq)

  const syncBusy = (): void => { setBusy(pageInFlightRef.current || stateInFlightRef.current) }

  /** Clears every shown row and its snapshot: only a Host refusal isolates this much. */
  const clearIsolated = (): void => {
    itemsRef.current = []
    setItems([])
    setLoaded(false)
    cursorRef.current = null
    setHasMore(false)
    snapshotRef.current = undefined
    setSnapshot(undefined)
    setNewThreadCount(0)
  }

  const fail = (failure: { readonly code?: unknown; readonly message?: unknown }, action: FailedAction): void => {
    // A closed refusal (revoked, archived, unusable snapshot) isolates what was
    // shown; a transport failure proves neither access nor its loss, so the last
    // answer stays under a notice instead of being silently kept or dropped.
    if (errorOf(failure).kind !== 'transport') clearIsolated()
    failedActionRef.current = action
    errorRef.current = errorOf(failure)
    setError(errorOf(failure))
  }

  /** Clears the notice once a fresh answer has replaced the failed one. */
  const clearError = (): void => {
    errorRef.current = undefined
    failedActionRef.current = undefined
    setError(undefined)
  }

  /** Replaces the shown list wholesale: the only way a page ever lands, first page or continuation. */
  const landPage = (result: { readonly items: readonly AgentTeamLatestThreadItem[]; readonly snapshot: AgentTeamLatestSnapshot; readonly nextCursor: AgentTeamLatestCursor | null; readonly hasMore: boolean }, append: boolean): void => {
    const next = append ? [...itemsRef.current, ...result.items] : result.items
    itemsRef.current = next
    setItems(next)
    setLoaded(true)
    snapshotRef.current = result.snapshot
    setSnapshot(result.snapshot)
    cursorRef.current = result.nextCursor
    setHasMore(result.hasMore)
    if (!append) setNewThreadCount(0)
  }

  const issueFirstPage = (generation: number, seq: number, replacing: boolean): void => {
    pageInFlightRef.current = true
    setBusy(true)
    if (replacing) setRefreshing(true)
    void (async () => {
      try {
        const result = await projectLatestThreads({ workspaceId, projectRef })
        if (!isCurrent(generation, seq, 'page')) return
        if (!result.ok) {
          fail(result.error, replacing ? 'refresh' : 'first')
          return
        }
        landPage(result.value, false)
        clearError()
      } catch (cause) {
        if (!isCurrent(generation, seq, 'page')) return
        fail({ message: cause instanceof Error ? cause.message : String(cause) }, replacing ? 'refresh' : 'first')
      } finally {
        if (isCurrent(generation, seq, 'page')) {
          pageInFlightRef.current = false
          setRefreshing(false)
          setLoadingMore(false)
          syncBusy()
        }
      }
    })()
  }

  const loadMore = (): void => {
    const cursor = cursorRef.current
    if (!mountedRef.current || cursor === null || pageInFlightRef.current) return
    const generation = generationRef.current
    const seq = pageSeqRef.current + 1
    pageSeqRef.current = seq
    pageInFlightRef.current = true
    setLoadingMore(true)
    setBusy(true)
    void (async () => {
      try {
        const result = await projectLatestThreads({ workspaceId, projectRef, cursor })
        if (!isCurrent(generation, seq, 'page')) return
        if (!result.ok) {
          // A refused continuation is not "nothing more": the token already retired
          // with its snapshot, so the list cannot keep paging under it.
          fail(result.error, 'page')
          return
        }
        landPage(result.value, true)
        clearError()
      } catch (cause) {
        if (!isCurrent(generation, seq, 'page')) return
        fail({ message: cause instanceof Error ? cause.message : String(cause) }, 'page')
      } finally {
        if (isCurrent(generation, seq, 'page')) {
          pageInFlightRef.current = false
          setLoadingMore(false)
          syncBusy()
        }
      }
    })()
  }

  const refresh = (): void => {
    if (!mountedRef.current) return
    // A refresh during an in-flight page is the normative race: the new generation
    // retires that page's answer on arrival instead of blocking the reader.
    const generation = generationRef.current + 1
    generationRef.current = generation
    // The old snapshot stops answering re-checks the moment its replacement opens,
    // so its in-flight state check and any trailing one retire with it.
    stateInFlightRef.current = false
    trailingStateRef.current = false
    snapshotRef.current = undefined
    setSnapshot(undefined)
    const seq = pageSeqRef.current + 1
    pageSeqRef.current = seq
    issueFirstPage(generation, seq, true)
  }

  /** One coalesced re-check of the shown snapshot: the update count and what is still visible. */
  const runStateCheck = (): void => {
    if (!mountedRef.current || snapshotRef.current === undefined) return
    if (stateInFlightRef.current) { trailingStateRef.current = true; return }
    const generation = generationRef.current
    const seq = stateSeqRef.current + 1
    stateSeqRef.current = seq
    stateInFlightRef.current = true
    setBusy(true)
    void (async () => {
      try {
        const refs = itemsRef.current.map(item => item.card.threadRef)
        const retained: AgentTeamLatestThreadItem[] = []
        const removed: AgentTeamThreadRef[] = []
        let newestCount = 0
        for (let start = 0; start < refs.length; start += STATE_BATCH) {
          const result = await projectLatestThreadsState({ workspaceId, projectRef, snapshot: snapshotRef.current!, knownThreadRefs: refs.slice(start, start + STATE_BATCH) })
          if (!isCurrent(generation, seq, 'state')) return
          if (!result.ok) {
            fail(result.error, 'state')
            return
          }
          // Every batch answers the whole Project's count, so the maximum is the
          // count: summing batches would inflate it by the number of batches.
          newestCount = Math.max(newestCount, result.value.newThreadCount)
          retained.push(...result.value.retainedItems)
          removed.push(...result.value.removedThreadRefs)
        }
        const removedRefs = new Set(removed)
        const retainedByRef = new Map(retained.map(item => [item.card.threadRef, item]))
        // Rows keep their snapshot positions: only the Host's re-check decides
        // membership, and a revoked row leaves immediately — no empty-snapshot
        // guessing, no reordering for a plain new Message.
        const next = itemsRef.current
          .filter(item => !removedRefs.has(item.card.threadRef))
          .map(item => retainedByRef.get(item.card.threadRef) ?? item)
        itemsRef.current = next
        setItems(next)
        if (next.length === 0 && removedRefs.size > 0) clearIsolated()
        setNewThreadCount(newestCount)
        if (errorRef.current?.kind === 'transport') clearError()
      } catch (cause) {
        if (!isCurrent(generation, seq, 'state')) return
        // A transport failure proves neither access nor loss of it: the last answer
        // stays on screen under a notice that says the check could not confirm.
        fail({ message: cause instanceof Error ? cause.message : String(cause) }, 'state')
      } finally {
        // Only the check that still owns its epoch clears its flags: a superseded
        // one leaves them to its successor, and a trailing run starts here.
        if (isCurrent(generation, seq, 'state')) {
          stateInFlightRef.current = false
          if (trailingStateRef.current && mountedRef.current) {
            trailingStateRef.current = false
            runStateCheck()
          } else {
            syncBusy()
          }
        }
      }
    })()
  }

  useEffect(() => {
    mountedRef.current = true
    const generation = generationRef.current + 1
    generationRef.current = generation
    const seq = pageSeqRef.current + 1
    pageSeqRef.current = seq
    issueFirstPage(generation, seq, false)
    // A project change only ever invalidates: one coalesced re-check answers both
    // the update count and what is still visible, and an update arriving mid-check
    // gains a trailing run rather than a second competing request.
    const dispose = subscribeChanges({ kind: 'project', projectRef }, update => {
      if (!mountedRef.current) return
      if (update.type === 'failed') {
        const transport = { kind: 'transport' as const, message: update.message }
        errorRef.current = transport
        setError(transport)
        return
      }
      runStateCheck()
    })
    return () => {
      mountedRef.current = false
      dispose()
      generationRef.current += 1
      pageSeqRef.current += 1
      stateSeqRef.current += 1
      stateInFlightRef.current = false
      trailingStateRef.current = false
    }
    // The read closures are stable in behaviour; the mount identity is the
    // workspace and Project, as on every other page controller here.
  }, [workspaceId, projectRef])

  const retry = (): void => {
    if (!mountedRef.current) return
    if (failedActionRef.current === 'page') { loadMore(); return }
    if (failedActionRef.current === 'state') { runStateCheck(); return }
    refresh()
  }

  return {
    items, loaded, newThreadCount, snapshot, hasMore, busy, loadingMore, refreshing, error,
    refresh, loadMore, retry,
  }
}
