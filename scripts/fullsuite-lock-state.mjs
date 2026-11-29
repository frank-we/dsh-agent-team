// Shared state for the full-suite window lock. The wrapper and the per-worker
// setup file both write through these helpers, so one heartbeat can never
// disagree with the other about the owner file's shape or freshness.
import { chmodSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

// A literal `/tmp`, not `tmpdir()`: macOS gives a per-user `/var/folders/...`, so two callers never contend.
/** Lock directory; the override exists so a spec never touches a real window. */
export const lockDir = () => process.env.DSH_FULLSUITE_LOCK_DIR ?? '/tmp/dsh-fullsuite.lock'

/** Last record per scope, outside the lock (`release` deletes it): a filtered run must not erase the full one. */
export const recordPath = scope => `${process.env.DSH_FULLSUITE_LOCK_RECORD ?? '/tmp/dsh-fullsuite.last-run'}.${scope}.json`

/**
 * Silence longer than this means no writer is alive. The wrapper refreshes every
 * 20s and each worker every 15s, so the two cover each other's blind spots: a
 * wrapper that died leaves a silent file, and a worker stuck in a long
 * synchronous body leaves one only because the wrapper is gone too.
 */
export const SILENCE_MS = 5 * 60_000

/** Reclaim leftovers are swept by age: a reused pid would keep a dead one forever. */
export const RECLAIM_AGE_MS = 5 * 60_000

const ownerFile = dir => join(dir, 'owner')

const parseFields = text => {
  const parsed = {}
  for (const line of text.split('\n')) {
    const at = line.indexOf('=')
    if (at > 0) parsed[line.slice(0, at)] = line.slice(at + 1)
  }
  return parsed
}

const serialize = owner => `${Object.entries(owner).map(([key, value]) => `${key}=${value ?? ''}`).join('\n')}\n`

/** The owner file, or null when the lock is absent or was caught half-written. */
export const readOwner = dir => {
  try {
    const owner = parseFields(readFileSync(ownerFile(dir), 'utf8'))
    return owner.token ? owner : null
  } catch {
    return null
  }
}

// Same-directory rename is atomic, so a reader sees either the old file or the
// new one and never a partial line.
const writeAtomic = (path, text) => {
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, text)
  renameSync(temp, path)
}

export const writeOwner = (dir, owner) => writeAtomic(ownerFile(dir), serialize(owner))

/**
 * Refresh `heartbeat_at` only for the holder named by `token`: a plain `vitest
 * run` inherits the launcher's environment, so without this check a single-file
 * run would keep someone else's lock alive.
 */
export const heartbeat = (dir, token, now = Date.now()) => {
  const owner = readOwner(dir)
  if (!owner || owner.token !== token) return false
  try {
    writeAtomic(ownerFile(dir), serialize({ ...owner, heartbeat_at: String(now) }))
    return true
  } catch {
    return false
  }
}

/** Milliseconds since the last sign of life; `started_at` covers the first beat. */
export const silentFor = (owner, now = Date.now()) => {
  const stamp = Number(owner.heartbeat_at || owner.started_at)
  return Number.isFinite(stamp) ? now - stamp : Number.POSITIVE_INFINITY
}

/** Whether a lock on disk is still held by a live run, judged only by freshness. */
export const holderAlive = (dir, now = Date.now()) => {
  const owner = readOwner(dir)
  if (owner) return silentFor(owner, now) <= SILENCE_MS
  // No owner file means the instant between `mkdir` and its first write, or a window taken by
  // hand (`mkdir` + `who`) that never beats: a live run, so it gets the full silence window.
  try {
    return now - statSync(dir).mtimeMs < SILENCE_MS
  } catch {
    return false
  }
}

const sweepReclaimLeftovers = (dir, now, log) => {
  const prefix = `${basename(dir)}.reclaiming.`
  let entries = []
  try {
    entries = readdirSync(dirname(dir))
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.startsWith(prefix)) continue
    const leftover = join(dirname(dir), entry)
    try {
      if (now - statSync(leftover).mtimeMs <= RECLAIM_AGE_MS) continue
    } catch {
      continue
    }
    rmSync(leftover, { recursive: true, force: true })
    log(`swept a stale reclaim directory: ${leftover}`)
  }
}

/**
 * Move a silent lock aside with one atomic rename: whoever renames first wins, so two waiters can
 * never both start a full suite. The loser never deletes the winner's directory; deletes tolerate ENOENT.
 */
export const reclaim = (dir, now = Date.now(), log = () => {}) => {
  const target = `${dir}.reclaiming.${process.pid}`
  try {
    renameSync(dir, target)
  } catch {
    return false
  }
  log(`reclaimed a silent window lock: ${target}`)
  rmSync(target, { recursive: true, force: true })
  sweepReclaimLeftovers(dir, now, log)
  return true
}

export const take = (dir, owner) => {
  try {
    mkdirSync(dir, { mode: 0o700 })
  } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  }
  // The token's strength is this mode, not its wording: 0700 makes "could read the lock" mean "same OS user".
  chmodSync(dir, 0o700)
  writeOwner(dir, owner)
  return true
}

/** Drop the window, but only for the token that took it. */
export const release = (dir, token) => {
  const owner = readOwner(dir)
  if (owner && owner.token !== token) return false
  rmSync(dir, { recursive: true, force: true })
  return true
}

/** The lines a rejected caller needs to decide what to do next. */
export const holderReport = (dir, now = Date.now()) => {
  const owner = readOwner(dir)
  if (!owner) return [`window: ${dir}`, 'holder: none readable']
  const startedAt = Number(owner.started_at)
  const elapsed = Number.isFinite(startedAt) ? Math.round((now - startedAt) / 1000) : null
  const silent = Math.round(silentFor(owner, now) / 1000)
  return [
    `holder: who=${owner.who || 'unknown'} pid=${owner.pid || 'unknown'} child_pid=${owner.child_pid || 'none'}`,
    `started: ${Number.isFinite(startedAt) ? new Date(startedAt).toISOString() : 'unknown'} (${elapsed ?? 'unknown'}s ago)`,
    `last heartbeat: ${Number.isFinite(silent) ? `${silent}s ago` : 'unknown'}`,
    `window: ${dir}`,
    'inspect: node scripts/fullsuite-lock.mjs status',
  ]
}
