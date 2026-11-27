import { existsSync, lutimesSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { sweepStaleWorktreeFixtures } from './helpers/worktree-fixture-sweep.ts'

// Above every platform's pid ceiling, so `kill(0)` answers ESRCH on any machine.
const DEAD_PID = 999999
const HOUR = 60 * 60 * 1000

const parent = mkdtempSync(join(tmpdir(), 'worktree-fixture-sweep-'))
afterAll(() => rmSync(parent, { recursive: true, force: true }))

/** A fixture tree named exactly as the clone spec names its own, aged by its directory mtime. */
const fixture = (name: string, ageMs: number): string => {
  const path = join(parent, name)
  mkdirSync(join(path, 'node_modules'), { recursive: true })
  const seconds = (Date.now() - ageMs) / 1000
  utimesSync(path, seconds, seconds)
  return path
}

describe('a killed clone run leaves its fixture trees behind', () => {
  it('sweeps a tree whose owning run is gone and whose clone is old', () => {
    const abandoned = fixture(`.setup-worktree-spec-${DEAD_PID}-0-clone`, 2 * HOUR)
    const removed = sweepStaleWorktreeFixtures(parent)
    expect(removed, 'the abandoned tree is what the sweep reports').toContain(abandoned)
    expect(existsSync(abandoned), 'and it is really gone').toBe(false)
  })

  it('keeps a live run its own tree, and leaves entries it never wrote', () => {
    const live = fixture(`.setup-worktree-spec-${process.pid}-9-clone`, 2 * HOUR)
    const foreign = join(parent, 'a-checkout-that-is-not-a-fixture')
    mkdirSync(foreign, { recursive: true })
    const removed = sweepStaleWorktreeFixtures(parent)
    expect(removed, 'a concurrent run owns its tree, however old it looks').not.toContain(live)
    expect(existsSync(live), 'so the sweep leaves it standing').toBe(true)
    expect(existsSync(foreign), 'and only names this spec owns are candidates at all').toBe(true)
  })

  it('keeps a fresh tree whose pid number was reused by a later run', () => {
    const reused = fixture(`.setup-worktree-spec-${DEAD_PID}-1-clone`, 60 * 1000)
    const removed = sweepStaleWorktreeFixtures(parent)
    expect(removed, 'liveness alone would collect a tree the new owner just made').not.toContain(reused)
    expect(existsSync(reused), 'the age guard is what saves it').toBe(true)
  })

  it('sweeps an entry whose target is already gone instead of failing the run', () => {
    // Two runs sweep one parent, so either may remove an entry the other just listed. A dangling link
    // is that moment without needing real concurrency: the name resolves, the thing behind it does
    // not. Throwing here would redden the whole file for a state the sweep itself produced.
    const vanished = join(parent, `.setup-worktree-spec-${DEAD_PID}-2-clone`)
    symlinkSync(join(parent, 'a-target-no-run-created'), vanished)
    const old = (Date.now() - 2 * HOUR) / 1000
    lutimesSync(vanished, old, old)
    const removed = sweepStaleWorktreeFixtures(parent)
    expect(removed, 'it is collected, not left behind').toContain(vanished)
    expect(existsSync(vanished), 'and nothing about it remains').toBe(false)
  })
})
