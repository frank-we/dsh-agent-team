/**
 * A controllable public `session/flush` listener for the M04–M07 durability
 * windows. It participates in `ctx.sessions.flush` like any real listener, so
 * the real request checkpoint (`session-checkpoint-policy`) — which awaits a
 * full flush before constructing the downstream Adapter — observes it:
 *   - `pass`  → an ordinary settled listener (default);
 *   - `stall` → returns a pending promise, so the whole flush (and therefore
 *               the downstream Adapter) stays blocked until `release()`;
 *   - `fail`  → throws a caller-owned value, so the whole flush rejects with
 *               that exact value and the Adapter is never constructed.
 *
 * Runner-neutral (no Vitest import); only the public `ctx.on('session/flush')`
 * surface and no private writer/loop fields.
 */

import type { Context } from '@deepseek-ai/cordis'

export type FlushGateMode = 'pass' | 'stall' | 'fail'

export class FlushGate {
  mode: FlushGateMode = 'pass'
  /** The exact value a `fail` mode throws (a rejection is not trusted coverage). */
  armedFail: unknown = undefined
  private readonly stalls: Array<() => void> = []

  install(ctx: Context): void {
    ctx.on('session/flush', () => {
      if (this.mode === 'fail') {
        // Preserve the EXACT caller-owned value (Error or non-Error): the store
        // flush contract rejects with the first registered listener's original
        // value, so wrapping it in an Error would hide the real behavior.
        // oxlint-disable-next-line typescript/only-throw-error
        throw this.armedFail
      }
      if (this.mode === 'stall') return new Promise<void>(resolve => { this.stalls.push(resolve) })
      return undefined
    })
  }

  get stalledCount(): number { return this.stalls.length }

  /** Release every currently stalled flush and return to `pass`. */
  release(): void {
    this.mode = 'pass'
    for (const resolve of this.stalls.splice(0)) resolve()
  }
}
