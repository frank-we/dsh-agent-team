/**
 * The ordinary lane's delivery clock: when armed ordinary facts may become one
 * notice. Running Members are never interrupted by ordinary work — a commit
 * only arms the batch — and an idle Member's batch releases through one owned
 * deadline timer or one actual completed turn, never by polling.
 *
 * The schedule is delivery-period state like `covered`: it is never written
 * into an operation, and a restart re-derives conservatively (an unknown last
 * wake cools down from the first arm) instead of trusting a wall clock as
 * event order. `planInboxDelivery` stays the only coverage authority: arming
 * records an intent to present, never an answered batch.
 * @module @contexera/dsh-agent-team/ordinary-schedule
 */

import type { AgentTeamMemberId } from './types/entities.ts'

export interface OrdinaryDeliveryConfig {
  /** Fixed window from an armed batch's first fact to its earliest release; later facts never extend it. */
  readonly windowMs: number
  /** Minimum spacing between two of one Member's ordinary automatic wakes. */
  readonly cooldownMs: number
}

/** Shipped defaults: a 5-second first-fact window and a 60-second per-Member cooldown. */
export const DEFAULT_ORDINARY_DELIVERY: OrdinaryDeliveryConfig = Object.freeze({ windowMs: 5_000, cooldownMs: 60_000 })

/** One Member's ordinary scheduling state. Process memory, never ledger state. */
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
  /** Whether the Member's Agent still has a turn in flight. */
  readonly isRunning: (memberId: AgentTeamMemberId) => boolean
  /** Whether the Member's automatic notification retry is stopped (the N07 flush-failure stop). */
  readonly isStopped: (memberId: AgentTeamMemberId) => boolean
  /**
   * Attempt one ordinary release. Always invoked from a fresh stack, never
   * re-entrantly inside an arm; the caller re-verifies identity, queues and
   * boundaries before anything is delivered, and consumes the armed batch.
   */
  readonly release: (memberId: AgentTeamMemberId, via: OrdinaryReleaseVia) => void
  readonly debug: (message: string) => void
}

/**
 * Per-Member ordinary scheduling state and the one owned deadline timer per
 * armed batch. Timer discipline: a re-arm clears the old timer before it
 * schedules a new one, a batch has at most one deadline recheck, and every
 * timer is released when the Member's generation is dropped or the Host
 * disposes. The state itself carries no delivery authority — the release
 * callback rederives from the ledger through `planInboxDelivery`.
 */
export class OrdinaryScheduler {
  private readonly states = new Map<AgentTeamMemberId, OrdinaryScheduleState>()
  private readonly timers = new Map<AgentTeamMemberId, ReturnType<typeof setTimeout>>()

  constructor(private readonly options: OrdinarySchedulerOptions) {}

  /** Whether the Member holds an armed batch. */
  isArmed(memberId: AgentTeamMemberId): boolean {
    return this.states.get(memberId)?.armedSinceMs !== undefined
  }

  /** The Member's schedule state, for diagnostics and tests; do not mutate through it. */
  stateOf(memberId: AgentTeamMemberId): OrdinaryScheduleState {
    return this.states.get(memberId) ?? {}
  }

  /**
   * Merge newly committed un-presented external ordinary facts into the armed
   * batch. The first fact starts the window; later arrivals only join it and
   * never extend the deadline. A stopped Member keeps the state but gets no
   * deadline: its automatic retry is stopped until explicit recovery.
   */
  arm(memberId: AgentTeamMemberId): void {
    const now = this.options.now()
    const state = this.states.get(memberId)
    if (state?.armedSinceMs !== undefined) {
      this.debugState(memberId, state, 'already armed; the first-fact window and deadline stand')
      return
    }
    const armed: OrdinaryScheduleState = { ...state, armedSinceMs: now, rechecked: false }
    this.states.set(memberId, armed)
    if (this.options.isStopped(memberId)) {
      this.debugState(memberId, armed, 'armed while the automatic notification retry is stopped; no deadline is scheduled until explicit recovery')
      return
    }
    // Even a window that already elapsed releases from a fresh stack, never
    // re-entrantly inside the commit wake that armed the batch; the attempt
    // re-decides from the current state, so a stale tick stays harmless.
    const handle = setTimeout(() => this.evaluate(memberId, 'arm'), 0)
    void handle.unref?.()
  }

  /**
   * One actual completed turn: the release candidate. The attempt runs from a
   * fresh stack so the observer never blocks the loop; a batch that is still
   * inside its window or cooldown keeps one deadline, and one that finds the
   * Agent running again waits for the next completion without re-checking.
   */
  onCompletedTurn(memberId: AgentTeamMemberId): void {
    if (!this.isArmed(memberId) || this.options.isStopped(memberId)) return
    const handle = setTimeout(() => this.evaluate(memberId, 'completion'), 0)
    void handle.unref?.()
  }

  /** Record an ordinary automatic wake: the 60-second cooldown restarts from it. */
  noteWake(memberId: AgentTeamMemberId, nowMs: number): void {
    const state = this.states.get(memberId) ?? {}
    this.states.set(memberId, { ...state, lastWakeMs: nowMs })
  }

  /**
   * Consume the armed batch after a qualified release attempt, whatever the
   * attempt delivered: the facts are either presented or blocked by the stop,
   * and both leave the batch answered from the schedule's point of view.
   */
  consume(memberId: AgentTeamMemberId): void {
    const state = this.states.get(memberId)
    if (state === undefined) return
    this.states.set(memberId, { lastWakeMs: state.lastWakeMs })
    this.clearTimer(memberId)
  }

  /**
   * Drop one Member's schedule and timer: a generation swap, an emptied unread
   * set, or an explicit read that answered the whole batch. The successor
   * rederives from durable facts; nothing armed is inherited.
   */
  forget(memberId: AgentTeamMemberId): void {
    this.states.delete(memberId)
    this.clearTimer(memberId)
  }

  /** Drop every timer and state; the Host dispose path owns this call. */
  disposeAll(): void {
    for (const memberId of [...this.timers.keys()]) this.clearTimer(memberId)
    this.states.clear()
  }

  private evaluate(memberId: AgentTeamMemberId, via: 'arm' | 'completion' | 'deadline'): void {
    const state = this.states.get(memberId)
    if (state?.armedSinceMs === undefined) return
    const decision = decideOrdinaryRelease({
      state, config: this.options.config(), nowMs: this.options.now(),
      running: this.options.isRunning(memberId),
    })
    if (decision.action === 'idle') {
      this.forget(memberId)
      return
    }
    if (decision.action === 'release') {
      this.debugState(memberId, state, `armed batch is due (${via}); the release attempt re-verifies identity, queues and boundaries`)
      this.options.release(memberId, via === 'arm' ? 'window' : via)
      return
    }
    if (decision.action === 'wait-boundary') {
      if (via === 'deadline') {
        // The one deadline recheck is spent: no further timer, the batch waits
        // for the next actual completion instead of polling.
        this.states.set(memberId, { ...state, rechecked: true })
        this.clearTimer(memberId)
      }
      this.debugState(memberId, this.states.get(memberId)!, `deadline found the boundary unqualified (${via}); the batch waits for the next actual completion`)
      return
    }
    if (via === 'deadline' || this.states.get(memberId)?.rechecked === true) {
      // A drifted deadline reschedules once; a rechecked batch never polls.
      if (this.states.get(memberId)?.rechecked === true) return
    }
    this.scheduleTimer(memberId, decision.delayMs)
  }

  private scheduleTimer(memberId: AgentTeamMemberId, delayMs: number): void {
    this.clearTimer(memberId)
    const timer = setTimeout(() => {
      this.timers.delete(memberId)
      this.evaluate(memberId, 'deadline')
    }, delayMs)
    void timer.unref?.()
    this.timers.set(memberId, timer)
  }

  private clearTimer(memberId: AgentTeamMemberId): void {
    const timer = this.timers.get(memberId)
    if (timer === undefined) return
    clearTimeout(timer)
    this.timers.delete(memberId)
  }

  private debugState(memberId: AgentTeamMemberId, state: OrdinaryScheduleState, message: string): void {
    const armed = state.armedSinceMs === undefined ? 'unarmed' : `armed since ${new Date(state.armedSinceMs).toISOString()}`
    const wake = state.lastWakeMs === undefined ? 'no ordinary wake observed' : `last ordinary wake ${new Date(state.lastWakeMs).toISOString()}`
    this.options.debug(`agent-team: ordinary schedule for '${memberId}' (${armed}, ${wake}${state.rechecked === true ? ', deadline recheck spent' : ''}): ${message}`)
  }
}
