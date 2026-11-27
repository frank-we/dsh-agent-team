/**
 * The ordinary lane's delivery clock: when armed ordinary facts may become one
 * notice. Running Members are never interrupted by ordinary work — a commit
 * only arms the batch — and an idle Member's batch releases through one owned
 * deadline timer or one actual completed turn, never by polling.
 *
 * One clock per execution address (Member × Workspace): a second Workspace's
 * batch cannot overwrite, consume or release the first one's, and a queued
 * callback keeps the address it was armed under instead of re-deriving an origin
 * when it fires. Delivery-period state like `covered`, never written into an
 * operation, and a restart re-derives conservatively rather than trusting a wall
 * clock as event order. `planInboxDelivery` stays the only coverage authority.
 * @module @contexera/dsh-agent-team/ordinary-schedule
 */

import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamMemberId } from './types/entities.ts'
import type { WorkspaceExecutionKey } from './workspace-execution-owners.ts'

export interface OrdinaryDeliveryConfig {
  /** Fixed window from an armed batch's first fact to its earliest release; later facts never extend it. */
  readonly windowMs: number
  /** Minimum spacing between two of one Member's ordinary automatic wakes. */
  readonly cooldownMs: number
}

/** Shipped defaults: a 5-second first-fact window and a 60-second per-Member cooldown. */
export const DEFAULT_ORDINARY_DELIVERY: OrdinaryDeliveryConfig = Object.freeze({ windowMs: 5_000, cooldownMs: 60_000 })

/** One address's ordinary scheduling state. Process memory, never ledger state. */
export interface OrdinaryScheduleState {
  /** Epoch ms of the first not-yet-presented new external ordinary fact; `undefined` while unarmed. */
  readonly armedSinceMs?: number | undefined
  /** Epoch ms of the last ordinary automatic wake; `undefined` until one is observed, which a fresh process resolves conservatively. */
  readonly lastWakeMs?: number | undefined
  /** Whether this armed batch's deadline already fired and found the boundary unqualified; no further deadline is scheduled. */
  readonly rechecked?: boolean | undefined
}

/** Why one release attempt ran: the armed window's deadline, an actual completed turn, or an already-elapsed window at arm time. */
export type OrdinaryReleaseVia = 'deadline' | 'completion' | 'window'

export type OrdinaryReleaseDecision =
  | { readonly action: 'release' }
  | { readonly action: 'schedule'; readonly delayMs: number }
  /** The batch is old enough but the boundary is not qualified: wait for the next actual completion, no further deadline. */
  | { readonly action: 'wait-boundary' }
  | { readonly action: 'idle' }

export function decideOrdinaryRelease(input: {
  readonly state: OrdinaryScheduleState
  readonly config: OrdinaryDeliveryConfig
  readonly nowMs: number
  /** Whether the Member's Agent still has a turn in flight right now. */
  readonly running: boolean
}): OrdinaryReleaseDecision {
  const { state, config, nowMs, running } = input
  if (state.armedSinceMs === undefined) return { action: 'idle' }
  // A last wake this process never observed cools down from the first arm: the
  // restart cannot recover the real one, so it assumes the worst instead of
  // reading event order off a wall clock.
  const lastWake = state.lastWakeMs ?? state.armedSinceMs
  const earliest = Math.max(state.armedSinceMs + config.windowMs, lastWake + config.cooldownMs)
  if (nowMs < earliest) return { action: 'schedule', delayMs: earliest - nowMs }
  if (running) return { action: 'wait-boundary' }
  return { action: 'release' }
}

export interface OrdinarySchedulerOptions {
  /** Live Config values; re-read on every decision so an edit applies without a restart. */
  readonly config: () => OrdinaryDeliveryConfig
  readonly now: () => number
  /** Whether the address's Agent still has a turn in flight. */
  readonly isRunning: (key: WorkspaceExecutionKey) => boolean
  /** Whether the Member's automatic notification retry is stopped (the N07 flush-failure stop). */
  readonly isStopped: (key: WorkspaceExecutionKey) => boolean
  /**
   * Attempt one ordinary release for this address. Always invoked from a fresh
   * stack, never re-entrantly inside an arm; the caller re-verifies identity,
   * queues and boundaries before anything is delivered, and consumes the armed
   * batch.
   */
  readonly release: (key: WorkspaceExecutionKey, via: OrdinaryReleaseVia) => void
  readonly debug: (message: string) => void
}

interface AddressClock {
  state: OrdinaryScheduleState
  timer?: ReturnType<typeof setTimeout> | undefined
}

const UNARMED: OrdinaryScheduleState = Object.freeze({})

/**
 * Per-address state and the one owned deadline timer per armed batch, addressed
 * by Member × Workspace values rather than identity: a copied key hits the same
 * clock, and a caller mutating its own key object cannot redirect a callback that
 * is already queued. A re-arm clears the old timer first, a batch has at most one
 * deadline recheck, and every timer is released when its address is forgotten or
 * the Host disposes. The state carries no delivery authority of its own.
 */
export class OrdinaryScheduler {
  private readonly clocks = new Map<AgentTeamMemberId, Map<WorkspaceId, AddressClock>>()

  constructor(private readonly options: OrdinarySchedulerOptions) {}

  /** Whether the address holds an armed batch. */
  isArmed(key: WorkspaceExecutionKey): boolean {
    return this.clockFor(key)?.state.armedSinceMs !== undefined
  }

  /** The address's state as an owned frozen snapshot; reading never creates a clock. */
  stateOf(key: WorkspaceExecutionKey): OrdinaryScheduleState {
    const state = this.clockFor(key)?.state
    return state === undefined ? UNARMED : Object.freeze({ ...state })
  }

  /**
   * Merge newly committed un-presented external ordinary facts into this
   * address's armed batch. The first fact starts the window; later arrivals only
   * join it and never extend the deadline. A stopped Member keeps the state but
   * gets no deadline until explicit recovery.
   */
  arm(key: WorkspaceExecutionKey): void {
    const clock = this.ownClock(key)
    if (clock.state.armedSinceMs !== undefined) {
      this.debugState(key, clock.state, 'already armed; the first-fact window and deadline stand')
      return
    }
    clock.state = { ...clock.state, armedSinceMs: this.options.now(), rechecked: false }
    if (this.options.isStopped(key)) {
      this.debugState(key, clock.state, 'armed while the automatic notification retry is stopped; no deadline is scheduled until explicit recovery')
      return
    }
    // Even an already-elapsed window releases from a fresh stack, never re-entrantly
    // inside the commit wake; the attempt re-decides from state, so a stale tick is harmless.
    this.defer(key, clock, 'arm')
  }

  /**
   * One actual completed turn of this address: the release candidate. The attempt
   * runs from a fresh stack so the observer never blocks the loop; a batch still
   * inside its window or cooldown keeps one deadline, and one that finds the Agent
   * running again waits for the next completion without re-checking.
   */
  onCompletedTurn(key: WorkspaceExecutionKey): void {
    const clock = this.clockFor(key)
    if (clock?.state.armedSinceMs === undefined || this.options.isStopped(key)) return
    this.defer(key, clock, 'completion')
  }

  /** Record an ordinary automatic wake: the 60-second cooldown restarts from it. */
  noteWake(key: WorkspaceExecutionKey, nowMs: number): void {
    const clock = this.ownClock(key)
    clock.state = { ...clock.state, lastWakeMs: nowMs }
  }

  /**
   * Consume this address's armed batch after a qualified release attempt: the facts
   * are presented or blocked by the stop, and either way the batch is answered.
   */
  consume(key: WorkspaceExecutionKey): void {
    const clock = this.clockFor(key)
    if (clock === undefined) return
    clock.state = { lastWakeMs: clock.state.lastWakeMs }
    this.clearTimer(clock)
  }

  /** Drop one address's schedule and timer: a generation swap, an emptied unread set, or a full read. */

  forget(key: WorkspaceExecutionKey): void {
    const clocks = this.clocks.get(key.memberId)
    const clock = clocks?.get(key.workspaceId)
    if (clocks === undefined || clock === undefined) return
    this.clearTimer(clock)
    clocks.delete(key.workspaceId)
    if (clocks.size === 0) this.clocks.delete(key.memberId)
  }

  forgetMember(memberId: AgentTeamMemberId): void {
    const clocks = this.clocks.get(memberId)
    if (clocks === undefined) return
    for (const clock of clocks.values()) this.clearTimer(clock)
    this.clocks.delete(memberId)
  }

  /** Drop every timer and state; the Host dispose path owns this call. */
  disposeAll(): void {
    for (const clocks of this.clocks.values()) for (const clock of clocks.values()) this.clearTimer(clock)
    this.clocks.clear()
  }

  private clockFor(key: WorkspaceExecutionKey): AddressClock | undefined {
    return this.clocks.get(key.memberId)?.get(key.workspaceId)
  }

  private ownClock(key: WorkspaceExecutionKey): AddressClock {
    const known = this.clocks.get(key.memberId)
    const clocks = known ?? new Map<WorkspaceId, AddressClock>()
    if (known === undefined) this.clocks.set(key.memberId, clocks)
    const existing = clocks.get(key.workspaceId)
    if (existing !== undefined) return existing
    const clock: AddressClock = { state: {} }
    clocks.set(key.workspaceId, clock)
    return clock
  }

  /** Copied by value: mutating the caller's object later cannot move an armed callback. */
  private captured(key: WorkspaceExecutionKey): WorkspaceExecutionKey {
    return Object.freeze({ memberId: key.memberId, workspaceId: key.workspaceId })
  }

  /** Fresh stack, but only while this address still owns the clock lifetime it was armed under. */
  private defer(key: WorkspaceExecutionKey, clock: AddressClock, via: 'arm' | 'completion'): void {
    const address = this.captured(key)
    const handle = setTimeout(() => {
      if (this.clockFor(address) !== clock) return
      this.evaluate(address, via)
    }, 0)
    void handle.unref?.()
  }

  private evaluate(key: WorkspaceExecutionKey, via: 'arm' | 'completion' | 'deadline'): void {
    const clock = this.clockFor(key)
    if (clock === undefined || clock.state.armedSinceMs === undefined) return
    const decision = decideOrdinaryRelease({
      state: clock.state, config: this.options.config(), nowMs: this.options.now(),
      running: this.options.isRunning(key),
    })
    if (decision.action === 'idle') {
      this.forget(key)
      return
    }
    if (decision.action === 'release') {
      this.debugState(key, clock.state, `armed batch is due (${via}); the release attempt re-verifies identity, queues and boundaries`)
      this.options.release(key, via === 'arm' ? 'window' : via)
      return
    }
    if (decision.action === 'wait-boundary') {
      if (via === 'deadline') {
        // The one deadline recheck is spent: no further timer, the batch waits
        // for the next actual completion instead of polling.
        clock.state = { ...clock.state, rechecked: true }
        this.clearTimer(clock)
      }
      this.debugState(key, clock.state, `deadline found the boundary unqualified (${via}); the batch waits for the next actual completion`)
      return
    }
    // A drifted deadline reschedules once; a rechecked batch never polls.
    if (clock.state.rechecked === true) return
    this.scheduleTimer(key, clock, decision.delayMs)
  }

  private scheduleTimer(key: WorkspaceExecutionKey, clock: AddressClock, delayMs: number): void {
    this.clearTimer(clock)
    const address = this.captured(key)
    const timer = setTimeout(() => {
      clock.timer = undefined
      if (this.clockFor(address) !== clock) return
      this.evaluate(address, 'deadline')
    }, delayMs)
    void timer.unref?.()
    clock.timer = timer
  }

  private clearTimer(clock: AddressClock): void {
    if (clock.timer === undefined) return
    clearTimeout(clock.timer)
    clock.timer = undefined
  }

  private debugState(key: WorkspaceExecutionKey, state: OrdinaryScheduleState, message: string): void {
    const armed = state.armedSinceMs === undefined ? 'unarmed' : `armed since ${new Date(state.armedSinceMs).toISOString()}`
    const wake = state.lastWakeMs === undefined ? 'no ordinary wake observed' : `last ordinary wake ${new Date(state.lastWakeMs).toISOString()}`
    this.options.debug(`agent-team: ordinary schedule for '${key.memberId}' in workspace '${key.workspaceId}' (${armed}, ${wake}${state.rechecked === true ? ', deadline recheck spent' : ''}): ${message}`)
  }
}
