/** One Member-wide count on starting a new turn: the Member owns the budget, not the address. @module */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AgentTeamMemberId } from './types.ts'
import type { WorkspaceExecutionKey } from './workspace-execution-owners.ts'

export type MemberConcurrencyBudget =
  | { readonly kind: 'unlimited' }
  | { readonly kind: 'limited'; readonly maxParallelAttempts: number }

export type MemberConcurrencyRefusalReason = 'budget-unavailable' | 'budget-exceeded'

export interface MemberConcurrencyReservation {
  readonly reservationId: number
  readonly key: WorkspaceExecutionKey
  readonly agent: Agent
}

/** What one admission attempt did. */
export type MemberConcurrencyOutcome =
  | { readonly kind: 'started'; readonly reservation?: MemberConcurrencyReservation }
  | { readonly kind: 'bypassed' }
  | { readonly kind: 'refused'; readonly reason: MemberConcurrencyRefusalReason; readonly detail: string }

export interface MemberConcurrencyTurnStart {
  readonly key: WorkspaceExecutionKey
  readonly agent: Agent
  /** The effective budget, or undefined when the Host could not read the fact at all. */
  readonly budget: MemberConcurrencyBudget | undefined
  /** Runs only when the slot was taken. */
  readonly start: () => void
}

export class MemberConcurrencyAdmission {
  private readonly reservations = new Map<number, MemberConcurrencyReservation>()
  private nextReservationId = 1
  private disposed = false

  startNewTurn(turn: MemberConcurrencyTurnStart): MemberConcurrencyOutcome {
    if (this.disposed) {
      return refused('budget-unavailable', 'the Member admission was disposed; no new turn can be admitted')
    }
    const budget = turn.budget
    if (budget === undefined) {
      return refused('budget-unavailable', 'the effective Member concurrency budget could not be read')
    }
    if (budget.kind === 'unlimited') {
      turn.start()
      return { kind: 'bypassed' }
    }
    const max = budget.maxParallelAttempts
    if (!Number.isSafeInteger(max) || max <= 0) {
      return refused('budget-unavailable', `the effective Member concurrency budget '${String(max)}' is not a positive whole number of turns`)
    }
    const held = this.heldBy(turn.key.memberId)
    if (held >= max) {
      return refused('budget-exceeded', `the Member already runs ${held} of its ${max} admitted new turns; this turn starts no external effect and is not queued`)
    }
    const reservation = Object.freeze({
      reservationId: this.nextReservationId,
      key: turn.key,
      agent: turn.agent,
    })
    this.nextReservationId += 1
    this.reservations.set(reservation.reservationId, reservation)
    try {
      turn.start()
    } catch (error) {
      this.release(reservation)
      throw error
    }
    return { kind: 'started', reservation }
  }

  startExistingTurn(start: () => void): MemberConcurrencyOutcome {
    start()
    return { kind: 'started' }
  }

  release(reservation: MemberConcurrencyReservation): void {
    this.reservations.delete(reservation.reservationId)
  }

  releaseTurn(agent: Agent): void {
    for (const reservation of [...this.reservations.values()]) {
      if (reservation.agent === agent) this.reservations.delete(reservation.reservationId)
    }
  }

  releaseKey(key: WorkspaceExecutionKey): void {
    for (const reservation of [...this.reservations.values()]) {
      if (sameKey(reservation.key, key)) this.reservations.delete(reservation.reservationId)
    }
  }

  releaseMember(memberId: AgentTeamMemberId): void {
    for (const reservation of [...this.reservations.values()]) {
      if (reservation.key.memberId === memberId) this.reservations.delete(reservation.reservationId)
    }
  }

  dispose(): void {
    this.disposed = true
    this.reservations.clear()
  }

  private heldBy(memberId: AgentTeamMemberId): number {
    let held = 0
    for (const reservation of this.reservations.values()) {
      if (reservation.key.memberId === memberId) held += 1
    }
    return held
  }
}

function sameKey(left: WorkspaceExecutionKey, right: WorkspaceExecutionKey): boolean {
  return left.memberId === right.memberId && left.workspaceId === right.workspaceId
}

function refused(reason: MemberConcurrencyRefusalReason, detail: string): MemberConcurrencyOutcome {
  return { kind: 'refused', reason, detail }
}
