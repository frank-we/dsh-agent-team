import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamMemberId } from './types.ts'
import type { WorkspaceExecutionKey } from './workspace-execution-owners.ts'

/** Error families automatic recovery may act on. Classification uses the Harness's structured data first (stable code, then HTTP status); only an error with no usable code falls back to conservative string signatures. Any other structured code without a 429/503 status (provider, credential, quota, context, or request state) stays manual, as does unstructured wording matching neither signature. */
export type RecoverableErrorKind = 'transient network' | 'rate limiting'

const TRANSIENT_NETWORK_PATTERNS = [/fetch failed/i, /econnreset/i, /etimedout/i, /socket hang up/i]
const RATE_LIMIT_PATTERNS = [/\b429\b/, /rate limit/i, /\b503\b/, /overloaded/i]

/** Reads the stable code/status off any Harness-shaped failure by own fields, since a cross-package copy of `dsh-llm` loses `instanceof`. */
function structuredFailure(error: unknown): { readonly code?: string; readonly status?: number } {
  if (typeof error !== 'object' || error === null) return {}
  const root = error as { code?: unknown; status?: unknown; failure?: unknown }
  const failure = typeof root.failure === 'object' && root.failure !== null
    ? root.failure as { code?: unknown; status?: unknown }
    : undefined
  const code = typeof failure?.code === 'string' && failure.code.length > 0 ? failure.code
    : typeof root.code === 'string' && root.code.length > 0 ? root.code : undefined
  if (code === undefined) return {}
  const status = typeof failure?.status === 'number' && Number.isInteger(failure.status) ? failure.status
    : typeof root.status === 'number' && Number.isInteger(root.status) ? root.status : undefined
  return { code, ...status === undefined ? {} : { status } }
}

/** The readable message of an arbitrary thrown value. */
function failureMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.length > 0) return message
  }
  return String(error)
}

/** One thrown value as a single-line diagnostic: error name, stable code if any, and message. Stacks and cause chains stay with the Harness exporter. */
export function failureDetail(error: unknown): string {
  const message = failureMessage(error)
  if (!(error instanceof Error)) return message
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' && code.length > 0 ? `${error.name} code '${code}': ${message}` : `${error.name}: ${message}`
}

/** Classify one `agent/error` occurrence into the family automatic recovery may act on, or `undefined` when a wake cannot help. */
export function classifyRecoverableError(error: unknown): RecoverableErrorKind | undefined {
  // Structured data outranks wording: a Harness code decides alone, and message signatures run only when no usable code exists (`UNKNOWN` is a folded foreign error whose taxonomy Team must not trust).
  const { code, status } = structuredFailure(error)
  if (code !== undefined && code !== 'UNKNOWN') return kindFromProvenance(code, status)
  const message = failureMessage(error)
  if (RATE_LIMIT_PATTERNS.some(pattern => pattern.test(message))) return 'rate limiting'
  if (TRANSIENT_NETWORK_PATTERNS.some(pattern => pattern.test(message))) return 'transient network'
  return undefined
}

/** Classifies one Harness failure code: recoverable families map directly, any other code stays manual unless a matching HTTP status shows rate limiting. */
function kindFromProvenance(code: string, status: number | undefined): RecoverableErrorKind | undefined {
  if (code === 'RATE_LIMIT') return 'rate limiting'
  if (code === 'TRANSPORT' || code === 'TIMEOUT') return 'transient network'
  if (status === 429 || status === 503) return 'rate limiting'
  return undefined
}

/** Why one Member's automatic recovery episode ended. */
export type RecoveryClearReason =
  | 'clean-turn'
  | 'non-recoverable'
  | 'wake-failed'
  | 'session-disposed'
  | 'manual'
  | 'host-disposed'

/** One observable step of one execution address's automatic recovery. Every decision is reported because none is reconstructible from `agent/error` events alone: terminal errors cancel pending wakeups, stood-down episodes suppress later ones, and a wake with a missing target ends tracking silently. */
export type RecoveryFact =
  | {
      readonly kind: 'scheduled'
      readonly key: WorkspaceExecutionKey
      readonly errorKind: RecoverableErrorKind
      readonly consecutiveFailures: number
      readonly maxConsecutiveErrors: number
      readonly delayMs: number
    }
  | {
      readonly kind: 'woke'
      readonly key: WorkspaceExecutionKey
      readonly consecutiveFailures: number
    }
  | {
      readonly kind: 'stood-down'
      readonly key: WorkspaceExecutionKey
      readonly errorKind: RecoverableErrorKind
      readonly consecutiveFailures: number
      readonly maxConsecutiveErrors: number
    }
  | {
      readonly kind: 'cleared'
      readonly key: WorkspaceExecutionKey
      readonly reason: RecoveryClearReason
      readonly consecutiveFailures: number
      /** Wakeups the clear cancelled; with `stoodDown` this is what a silent stop would have hidden. */
      readonly pendingWakes: number
      readonly stoodDown: boolean
      /** The wake failure that ended tracking, for `wake-failed`; never a stack. */
      readonly detail?: string
    }

export interface RecoveryCoordinatorOptions {
  /** Performs a delayed wakeup for the address the episode was opened for; throwing means that address cannot run and tracking stops. */
  readonly wake: (key: WorkspaceExecutionKey) => void
  /** Every recovery state change, once per change: the only way a decision here leaves the coordinator. */
  readonly report?: (fact: RecoveryFact) => void
  /** Delay between a recoverable error and its automatic recovery wakeup. */
  readonly delayMs?: number
  /** Consecutive recoverable errors allowed before automatic recovery stands down. */
  readonly maxConsecutiveErrors?: number
}

interface EpisodeState {
  /** The address this episode owns: a copy the coordinator froze at entry, so a caller that mutates its own object afterwards moves neither the episode nor its wake. */
  readonly key: WorkspaceExecutionKey
  consecutiveFailures: number
  timers: Set<ReturnType<typeof setTimeout>>
  stoodDown?: boolean | undefined
}

export const RECOVERY_DELAY_MS = 120_000
export const RECOVERY_MAX_CONSECUTIVE_ERRORS = 3

/** Per-address automatic recovery episodes. An episode is every recoverable `agent/error` from one execution address until a clean turn end, regardless of text or family; each of the first two occurrences schedules its own wakeup. */
export class RecoveryCoordinator {
  private readonly episodes = new Map<AgentTeamMemberId, Map<WorkspaceId, EpisodeState>>()
  private readonly wake: RecoveryCoordinatorOptions['wake']
  private readonly report: RecoveryCoordinatorOptions['report']
  private readonly delayMs: number
  private readonly maxConsecutiveErrors: number

  constructor(options: RecoveryCoordinatorOptions) {
    this.wake = options.wake
    this.report = options.report
    this.delayMs = options.delayMs ?? RECOVERY_DELAY_MS
    this.maxConsecutiveErrors = options.maxConsecutiveErrors ?? RECOVERY_MAX_CONSECUTIVE_ERRORS
  }

  /** Observe one `agent/error` occurrence for one execution address; `error` is the raw event payload. */
  onError(key: WorkspaceExecutionKey, error: unknown): void {
    const errorKind = classifyRecoverableError(error)
    if (errorKind === undefined) {
      // A non-recoverable failure cancels anything pending: retrying cannot help.
      this.stopTracking(key, 'non-recoverable')
      return
    }

    const owned: WorkspaceExecutionKey = Object.freeze({ memberId: key.memberId, workspaceId: key.workspaceId })
    const byWorkspace = this.episodes.get(owned.memberId) ?? new Map<WorkspaceId, EpisodeState>()
    let episode = byWorkspace.get(owned.workspaceId)
    if (episode === undefined) {
      episode = { key: owned, consecutiveFailures: 0, timers: new Set() }
      byWorkspace.set(owned.workspaceId, episode)
      this.episodes.set(owned.memberId, byWorkspace)
    }
    if (episode.stoodDown === true) return

    episode.consecutiveFailures += 1
    if (episode.consecutiveFailures >= this.maxConsecutiveErrors) {
      this.cancelTimers(episode)
      episode.stoodDown = true
      this.emit({
        kind: 'stood-down', key: episode.key, errorKind,
        consecutiveFailures: episode.consecutiveFailures, maxConsecutiveErrors: this.maxConsecutiveErrors,
      })
      return
    }

    const timer = setTimeout(() => {
      episode!.timers.delete(timer)
      this.emit({ kind: 'woke', key: episode!.key, consecutiveFailures: episode!.consecutiveFailures })
      try {
        this.wake(episode!.key)
      } catch (error) {
        // The target is gone: the operator gets the reason instead of a silent
        // end, and the message is the only part of the failure worth keeping.
        this.stopTracking(episode!.key, 'wake-failed', failureDetail(error))
      }
    }, this.delayMs)
    episode.timers.add(timer)
    this.emit({
      kind: 'scheduled', key: episode.key, errorKind,
      consecutiveFailures: episode.consecutiveFailures, maxConsecutiveErrors: this.maxConsecutiveErrors, delayMs: this.delayMs,
    })
  }

  /** A turn ended cleanly (running→idle without an error): the address's episode is over. */
  onCleanTurnEnd(key: WorkspaceExecutionKey): void {
    this.stopTracking(key, 'clean-turn')
  }

  /** End one address's episode; `reason` says who ended it, and only a live episode reports. */
  stopTracking(key: WorkspaceExecutionKey, reason: RecoveryClearReason, detail?: string): void {
    const byWorkspace = this.episodes.get(key.memberId)
    const episode = byWorkspace?.get(key.workspaceId)
    if (byWorkspace === undefined || episode === undefined) return
    const pendingWakes = episode.timers.size
    this.cancelTimers(episode)
    byWorkspace.delete(key.workspaceId)
    if (byWorkspace.size === 0) this.episodes.delete(key.memberId)
    this.emit({
      kind: 'cleared', key: episode.key, reason,
      consecutiveFailures: episode.consecutiveFailures,
      pendingWakes,
      stoodDown: episode.stoodDown === true,
      ...(detail === undefined ? {} : { detail }),
    })
  }

  /** End every address one Member owns; the Member-level stops (suspend, archive, remove) name the Member, not an address. */
  stopMember(memberId: AgentTeamMemberId, reason: RecoveryClearReason): void {
    const byWorkspace = this.episodes.get(memberId)
    if (byWorkspace === undefined) return
    // Snapshot the addresses first: `stopTracking` deletes the entry it clears, and
    // each address's clear must be reported before the next one is visited.
    for (const episode of Array.from(byWorkspace.values())) this.stopTracking(episode.key, reason)
  }

  dispose(): void {
    // Snapshot first, for the same reason `stopMember` does: every address is
    // reported before the map it lives in is emptied.
    for (const memberId of Array.from(this.episodes.keys())) this.stopMember(memberId, 'host-disposed')
  }

  private emit(fact: RecoveryFact): void {
    this.report?.(fact)
  }

  private cancelTimers(episode: EpisodeState): void {
    for (const timer of episode.timers) clearTimeout(timer)
    episode.timers.clear()
  }
}
