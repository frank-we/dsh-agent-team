/**
 * N-4c (ar card message:90c078fd, corrections message:9c76c84f /
 * message:060992cf, seam ruling message:f3e361ee): the suite-level release
 * latch for the B3.5 parent — the ONE authority deciding whether this test
 * file may still create resources.
 *
 * Scope (per the ruling): file-level release state and refusal reasons ONLY.
 * No top-level shared instance (the parent creates its own, every narrow test
 * creates its own), no IO, no timers, no spawn, no deletion sets, no generic
 * registry. The latch DECIDES and RECORDS; it never cleans, deletes, or
 * retries — the real exits/disposes/not-exists checks and every retained
 * resource stay the parent afterEach's sole responsibility, so this is not a
 * second cleanup authority.
 *
 * Contract:
 * - `beginRelease()` marks THIS cleanup attempt as in flight and returns its
 *   attempt token. The parent calls it as afterEach's FIRST statement (before
 *   its first await): from that moment no new resource may be created until
 *   the attempt is confirmed.
 * - `obstruct(stage, detail)` records one concrete unconfirmed-release fact.
 *   Obstructions are STICKY for the object's lifetime: never cleared, never
 *   retried away.
 * - `confirmRelease(attempt)` completes the attempt ONLY when the token is the
 *   CURRENT attempt and nothing was obstructed. A stale/late completion (an
 *   old token, e.g. a promise resolution surviving a watchdog kill) can never
 *   reopen the file and can never overwrite a recorded failure.
 * - `guard(stage)` throws — failing the calling test BEFORE it creates any
 *   world, staging root, or child — while a release is in flight/unconfirmed
 *   or any obstruction exists. Reasons are verbatim for the failure report.
 *   There is no reset/clear that could bypass a recorded failure.
 * - N-I6: a guard refusal while pending is ITSELF recorded as a persistent
 *   `release-unconfirmed` obstruction — the original attempt's late success
 *   can never reopen the file after an entry was already refused.
 * - N-I7 (ar card message:df41e8f2): the runner's OWN abort signal can be
 *   bound to the current attempt (`watchRunnerSignal`). When the runner
 *   aborts (a real 240000ms hook timeout, or the test being cancelled), the
 *   abort is recorded as a persistent `runner-abort` obstruction BEFORE any
 *   late confirmation can run — so the file stays fail-closed even when the
 *   user hook's cleanup promise completes afterwards. The exported
 *   `B35_CLEANUP_WATCHDOG_MS` is the parent's watchdog value (240000); the
 *   latch itself keeps no timer, does no IO, spawns nothing, and has no
 *   reset.
 */
/** The parent afterEach watchdog ceiling, verbatim (N-I7): a protection
 * ceiling, not a measured whole-hook bound. */
export const B35_CLEANUP_WATCHDOG_MS = 240_000
export type B35ReleaseStage = 'child-exit' | 'world-dispose' | 'staging-dispose' | 'root-check'

export class B35ReleaseLatch {
  /** Token of the current release attempt; bumped by every `beginRelease`. */
  private attempt = 0
  /** True from the start of a release attempt until it is fully confirmed. */
  private pending = false
  /** Sticky, never-cleared record of every unconfirmed release, with its cause. */
  private readonly obstructions: string[] = []

  /** Mark a release attempt in flight — must precede the hook's first await. */
  beginRelease(): number {
    this.attempt += 1
    this.pending = true
    return this.attempt
  }

  /** Record one concrete unconfirmed-release fact; sticky, never retried. */
  obstruct(stage: B35ReleaseStage, detail: string): void {
    this.obstructions.push(`${stage}: ${detail}`)
  }

  /**
   * Complete the CURRENT attempt as fully confirmed. A stale token is ignored:
   * a late completion can neither reopen the file nor wash a recorded failure.
   */
  confirmRelease(attempt: number): void {
    if (attempt !== this.attempt) return
    if (this.obstructions.length > 0) return // sticky: an unconfirmed release never becomes confirmed
    this.pending = false
  }

  /** Whether the file is currently barred from creating any new resource. */
  blocked(): boolean {
    return this.pending || this.obstructions.length > 0
  }

  /** The current blocking reasons, verbatim for the failure report. */
  reasons(): readonly string[] {
    const reasons: string[] = []
    if (this.pending) reasons.push('previous test\'s release is still unconfirmed (cleanup in flight or cut off)')
    reasons.push(...this.obstructions)
    return reasons
  }

  /**
   * N-I7: bind the RUNNER'S abort signal to the CURRENT attempt. When the
   * signal aborts, a persistent `runner-abort` obstruction naming the label
   * is recorded synchronously (no await, nothing thrown back at the runner)
   * — so a late cleanup completion can never reopen the file. Only the
   * CURRENT attempt may register; a stale attempt's signal is ignored and
   * cannot pollute a newer attempt. The returned disposer removes this one
   * listener (used by the parent's onTestFinished checkpoint AFTER re-reading
   * the aborted flag); aborting is never interpreted as "240s elapsed" — the
   * concrete category stays with the runner's own error and timing evidence.
   */
  watchRunnerSignal(attempt: number, signal: { readonly aborted: boolean; addEventListener(type: 'abort', listener: () => void): void; removeEventListener(type: 'abort', listener: () => void): void }, label: string): () => void {
    const record = (): void => {
      if (attempt !== this.attempt) return // stale context: never pollutes a newer attempt
      const detail = `attempt ${attempt} (${label}): the runner aborted while the release was unconfirmed`
      if (!this.obstructions.some(entry => entry.includes(detail))) {
        this.obstructions.push(`runner-abort: ${detail}`)
      }
      // Only the CURRENT attempt's abort ends its liftable state — and only
      // while it is genuinely still in flight. A runner abort arriving after
      // the attempt was already confirmed (the user hook succeeded, the
      // runner's post-hook checks abort later) must NOT flip the attempt back
      // to pending: the release WAS confirmed, the attempt is finished, and a
      // later abort is recorded as a cause without un-finishing it.
      if (attempt === this.attempt && this.pending) this.pending = true
    }
    if (signal.aborted) record()
    else signal.addEventListener('abort', record)
    return () => { signal.removeEventListener('abort', record) }
  }

  /**
   * The per-test guard: call BEFORE creating any resource. Throws with the
   * recorded causes while blocked.
   *
   * N-I6 (ar card message:94e60e94): observing the pending state while
   * REFUSING a real resource request makes that refusal itself a persistent
   * block — a `release-unconfirmed` obstruction naming the attempt and the
   * refused entry is recorded BEFORE throwing. From then on NO confirmation
   * (not even the original current token's late success) can reopen the file:
   * the fact that an entry was already refused is never washed. Repeated
   * guards keep the record bounded — the same refused entry is not appended
   * again — and all previously recorded causes are preserved verbatim.
   * Reading `blocked()`/`reasons()` alone never terminates a normal cleanup:
   * only a REAL refused resource request forms this new persistent block.
   */
  guard(stage: string): void {
    if (!this.blocked()) return
    if (this.pending) {
      const detail = `attempt ${this.attempt}: entry '${stage}' was refused while the previous release was still unconfirmed`
      if (!this.obstructions.some(entry => entry.includes(detail))) {
        this.obstructions.push(`release-unconfirmed: ${detail}`)
      }
    }
    throw new Error(
      `N-4c fail-closed: refusing to create a new resource (${stage}) — an earlier test's `
      + `child exit / world / staging release could not be confirmed. Recorded causes:\n- `
      + [...this.reasons()].join('\n- '),
    )
  }
}
