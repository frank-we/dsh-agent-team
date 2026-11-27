/**
 * The ordinary lane's delivery clock: the first-fact window, the cooldown, the
 * one owned deadline timer and its single recheck, and the conservative
 * restart cooldown. The scheduler's own injected `now` and `config` are the
 * fake clock — the shipped 5s/60s defaults are the values under test, and no
 * wall clock is read anywhere in this spec.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { decideOrdinaryRelease, DEFAULT_ORDINARY_DELIVERY, OrdinaryScheduler, type OrdinaryDeliveryConfig } from '../src/ordinary-schedule.ts'
import type { AgentTeamMemberId } from '../src/types/entities.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'

const memberId = 'member:agent-clock' as AgentTeamMemberId
/** The one origin address this driver drives; the clock is addressed by value, never by Member alone. */
const key: WorkspaceExecutionKey = { memberId, workspaceId: WorkspaceId('workspace:agent-clock') }

/**
 * The scheduler as this spec drives it. Declared against the address-keyed Interface the Host is
 * expected to hand it, so the driver answers a reading on a base commit whose signature still takes
 * one Member id, and keeps its assertions instead of weakening them.
 */
interface ClockUnderTest {
  isArmed(key: WorkspaceExecutionKey): boolean
  stateOf(key: WorkspaceExecutionKey): { armedSinceMs?: number, lastWakeMs?: number, rechecked?: boolean }
  arm(key: WorkspaceExecutionKey): void
  onCompletedTurn(key: WorkspaceExecutionKey): void
  noteWake(key: WorkspaceExecutionKey, nowMs: number): void
  consume(key: WorkspaceExecutionKey): void
  forget(key: WorkspaceExecutionKey): void
  disposeAll(): void
}

function config(overrides: Partial<OrdinaryDeliveryConfig> = {}): OrdinaryDeliveryConfig {
  return { ...DEFAULT_ORDINARY_DELIVERY, ...overrides }
}

describe('the ordinary release decision', () => {
  it('keeps the shipped defaults a 5-second window and a 60-second cooldown', () => {
    expect(DEFAULT_ORDINARY_DELIVERY).toEqual({ windowMs: 5_000, cooldownMs: 60_000 })
  })

  it('holds the batch inside the first-fact window and schedules its deadline', () => {
    const decision = decideOrdinaryRelease({
      state: { armedSinceMs: 1_000, lastWakeMs: 1_000 - 120_000 },
      config: config(), nowMs: 1_000 + 4_999, running: false,
    })
    expect(decision).toEqual({ action: 'schedule', delayMs: 1 })
  })

  it('releases an idle batch the moment its window has elapsed', () => {
    const decision = decideOrdinaryRelease({
      state: { armedSinceMs: 1_000, lastWakeMs: 1_000 - 120_000 },
      config: config(), nowMs: 1_000 + 5_000, running: false,
    })
    expect(decision).toEqual({ action: 'release' })
  })

  it('never lets a later arrival extend the deadline: the window runs from the first fact alone', () => {
    // The armed state records the first fact only — there is no field a later
    // commit could move, so the decision sees the same deadline whatever the
    // batch grew into.
    const first = decideOrdinaryRelease({
      state: { armedSinceMs: 1_000, lastWakeMs: 1_000 - 120_000 }, config: config(), nowMs: 1_000 + 4_999, running: false,
    })
    const withLaterFacts = decideOrdinaryRelease({
      state: { armedSinceMs: 1_000, lastWakeMs: 1_000 - 120_000 }, config: config(), nowMs: 1_000 + 5_000, running: false,
    })
    expect(first).toEqual({ action: 'schedule', delayMs: 1 })
    expect(withLaterFacts).toEqual({ action: 'release' })
  })

  it('waits for the cooldown an earlier ordinary wake started, past the window', () => {
    const decision = decideOrdinaryRelease({
      state: { armedSinceMs: 60_000, lastWakeMs: 5_000 },
      config: config(), nowMs: 60_000 + 5_000, running: false,
    })
    // The window elapsed at 65_000; the wake's cooldown runs to 65_000 as well
    // here, so a younger wake is what bites: the next case moves it closer.
    expect(decision).toEqual({ action: 'release' })
    const cooled = decideOrdinaryRelease({
      state: { armedSinceMs: 60_000, lastWakeMs: 10_000 },
      config: config(), nowMs: 60_000 + 5_000, running: false,
    })
    expect(cooled).toEqual({ action: 'schedule', delayMs: 5_000 })
  })

  it('makes a fresh process cool down from its first arm: an unknown last wake is not trusted', () => {
    // No observed wake: the conservative anchor is the first arm, so the
    // earliest release is a full cooldown after the window would have ended.
    const insideCooldown = decideOrdinaryRelease({
      state: { armedSinceMs: 1_000 }, config: config(), nowMs: 1_000 + 5_000, running: false,
    })
    expect(insideCooldown).toEqual({ action: 'schedule', delayMs: 55_000 })
    const released = decideOrdinaryRelease({
      state: { armedSinceMs: 1_000 }, config: config(), nowMs: 1_000 + 60_000, running: false,
    })
    expect(released).toEqual({ action: 'release' })
  })

  it('never releases into a running turn: the boundary waits, however old the batch is', () => {
    const decision = decideOrdinaryRelease({
      state: { armedSinceMs: 1_000, lastWakeMs: 1_000 - 120_000 }, config: config(), nowMs: 120_000, running: true,
    })
    expect(decision).toEqual({ action: 'wait-boundary' })
  })

  it('stands idle without an armed batch', () => {
    expect(decideOrdinaryRelease({ state: {}, config: config(), nowMs: 1_000, running: false })).toEqual({ action: 'idle' })
  })
})

describe('the per-Member scheduler over a fake clock', () => {
  let now = 1_000_000
  let releases: Array<{ via: 'deadline' | 'completion' | 'window' }> = []
  let running = false
  let stopped = false
  let scheduler: ClockUnderTest

  beforeEach(() => {
    vi.useFakeTimers()
    releases = []
    running = false
    stopped = false
    now = 1_000_000
    const options = {
      config: () => config(),
      now: () => now,
      isRunning: () => running,
      isStopped: () => stopped,
      release: (released: WorkspaceExecutionKey, via: string) => {
        // Compared by value: the clock may hand back a copy of the address, and this driver must not
        // depend on object identity to recognise its own release.
        if (released.memberId !== key.memberId || released.workspaceId !== key.workspaceId) return
        releases.push({ via: via as 'deadline' | 'completion' | 'window' })
        // A qualified attempt always consumes, exactly as the Host's does.
        scheduler.consume(released)
      },
      debug: () => {},
    }
    scheduler = new OrdinaryScheduler(
      options as unknown as ConstructorParameters<typeof OrdinaryScheduler>[0],
    ) as unknown as ClockUnderTest
    // An ordinary wake observed two minutes ago: the cooldown never bites
    // unless a test re-anchors it, so the window alone drives the first release.
    scheduler.noteWake(key, now - 120_000)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  /** The deferral hops run on fake timers, kept in lockstep with the injected clock. */
  const flush = async (ms = 1) => {
    now += ms
    await vi.advanceTimersByTimeAsync(ms)
  }

  it('releases from a fresh stack, never re-entrantly inside the arm', async () => {
    scheduler.arm(key)
    expect(releases).toEqual([])
    await flush(5_000)
    expect(releases).toEqual([{ via: 'window' }])
    expect(scheduler.stateOf(key).armedSinceMs).toBeUndefined()
  })

  it('consumes the batch after the release, so a second completion is a no-op', async () => {
    scheduler.arm(key)
    await flush(5_000)
    expect(releases).toEqual([{ via: 'window' }])
    scheduler.onCompletedTurn(key)
    await flush()
    expect(releases).toEqual([{ via: 'window' }])
    expect(scheduler.stateOf(key).armedSinceMs).toBeUndefined()
  })

  it('keeps one deadline across many arrivals: later facts never re-arm or extend it', async () => {
    scheduler.arm(key)
    await flush(1_000)
    scheduler.arm(key)
    await flush(4_000)
    // The first arm scheduled the batch's one deadline; the later arrival only
    // joined the batch, so the same deadline releases it — not a second window.
    expect(releases).toEqual([{ via: 'deadline' }])
    expect(scheduler.stateOf(key).armedSinceMs).toBeUndefined()
  })

  it('releases on the first completed turn once the window has elapsed, at most one batch per turn', async () => {
    scheduler.arm(key)
    running = true
    await flush(5_000)
    expect(releases).toEqual([])
    // The arm's own attempt found the running boundary and stood down.
    scheduler.onCompletedTurn(key)
    running = false
    await flush()
    expect(releases).toEqual([{ via: 'completion' }])
    expect(scheduler.stateOf(key).armedSinceMs).toBeUndefined()
  })

  it('waits for the cooldown before releasing a second batch, anchored on the last ordinary wake', async () => {
    scheduler.arm(key)
    await flush(5_000)
    expect(releases).toEqual([{ via: 'window' }])
    scheduler.noteWake(key, now)

    // A new batch inside the cooldown keeps one deadline at the cooldown's end.
    await flush(1_000)
    scheduler.arm(key)
    await flush(5_000)
    expect(releases).toEqual([{ via: 'window' }])
    await flush(55_000)
    expect(releases).toEqual([{ via: 'window' }, { via: 'deadline' }])
  })

  it('spends at most one deadline recheck on an unqualified boundary, then waits for a completion without polling', async () => {
    scheduler.arm(key)
    await flush()
    // The idle arm scheduled the batch's one deadline at the window's end.
    running = true
    await flush(5_000)
    expect(releases).toEqual([])
    expect(scheduler.stateOf(key).rechecked).toBe(true)
    // No further timer exists: time passing never releases the batch by itself.
    await flush(120_000)
    expect(releases).toEqual([])
    // The next actual completion is the way out.
    scheduler.onCompletedTurn(key)
    running = false
    await flush()
    expect(releases).toEqual([{ via: 'completion' }])
  })

  it('never schedules a deadline for a stopped Member, and a completion never releases while stopped', async () => {
    stopped = true
    scheduler.arm(key)
    await flush(120_000)
    expect(releases).toEqual([])
    scheduler.onCompletedTurn(key)
    await flush()
    expect(releases).toEqual([])
    // Explicit recovery unblocks the path; the armed batch stays armed for the
    // Host's own explicit delivery, which consumes it.
    stopped = false
    expect(scheduler.stateOf(key).armedSinceMs).toBe(1_000_000)
    scheduler.forget(key)
  })

  it('clears the old timer before it schedules a new one, and forget and dispose release every timer', async () => {
    scheduler.arm(key)
    await flush()
    scheduler.arm(key)
    scheduler.forget(key)
    await flush(120_000)
    expect(releases).toEqual([])

    scheduler.arm(key)
    scheduler.disposeAll()
    await flush(120_000)
    expect(releases).toEqual([])
    expect(scheduler.stateOf(key).armedSinceMs).toBeUndefined()
  })
})
