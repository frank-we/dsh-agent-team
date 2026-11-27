import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The clone fixture names every tree after the run that owns it. Two runs of the same spec share
 * one parent directory, so the name is the only thing that says which tree is still somebody's.
 */
const FIXTURE_NAME = /^\.setup-worktree-spec-(\d+)-(\d+)-(.+)$/

export interface SweepOptions {
  /**
   * How old a tree must be before a dead owner makes it collectable. A pid is reused, so liveness
   * alone would let a new run's tree be swept by whoever took the number next.
   */
  readonly minAgeMs?: number
  /** Injected clock, so a test can age a tree without touching the filesystem twice. */
  readonly now?: number
}

const ownerAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // Only ESRCH proves the owner is gone; EPERM means it exists under another user.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Remove fixture trees whose owning run is gone and whose tree is old enough to be abandoned.
 *
 * A run that is killed never reaches its own `afterAll`, so its trees stay behind: one interrupted
 * run leaves a full clone, node_modules included, beside the checkout. Sweeping here is what makes
 * the next run start clean; the two guards are what keep it from deleting a run in progress.
 */
export const sweepStaleWorktreeFixtures = (parent: string, options: SweepOptions = {}): string[] => {
  const minAgeMs = options.minAgeMs ?? 60 * 60 * 1000
  const now = options.now ?? Date.now()
  if (!existsSync(parent)) return []
  const removed: string[] = []
  for (const entry of readdirSync(parent)) {
    const match = FIXTURE_NAME.exec(entry)
    if (match === null) continue
    if (ownerAlive(Number(match[1]))) continue
    const path = join(parent, entry)
    // A second sweep may remove this entry between the listing and this call; the outcome it wanted is
    // the one we want, so a vanished entry is collected rather than turned into an error that reddens
    // the whole file. `force` covers the same race one line later.
    let mtimeMs: number
    try {
      mtimeMs = statSync(path).mtimeMs
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      rmSync(path, { force: true })
      removed.push(path)
      continue
    }
    if (now - mtimeMs < minAgeMs) continue
    rmSync(path, { recursive: true, force: true })
    removed.push(path)
  }
  return removed
}
