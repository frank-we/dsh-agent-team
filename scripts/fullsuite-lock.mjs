#!/usr/bin/env node
// One window for the full suite. A full-suite reading is only citable when the
// run held this lock and left a record line, so the exit code and the record
// must never claim more than what happened: no record when the suite was
// killed, and a distinguishable code when the window was never acquired.
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { heartbeat, holderReport, holderAlive, lockDir, readOwner, reclaim, recordPath, release, take, writeOwner } from './fullsuite-lock-state.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const vitestBin = join(root, 'node_modules', 'vitest', 'vitest.mjs')

const USAGE = `Usage: node scripts/fullsuite-lock.mjs <command> [options] [-- <vitest args>]

Commands
  run [-- <vitest args>]  take the window, run \`vitest run\`, write the window record
  take                    take the window and hold it until \`release\`
  release                 drop the window this process took (token from the environment)
  status                  print the holder; never reclaims and never writes

Options
  --wait <sec>   wait up to <sec> for a live holder (default 0: report and exit 3)
  --no-wait      alias for --wait 0

Exit codes
  0  the run finished green
  1  the run finished red, or the suite was killed by a signal (no record written)
  2  invalid arguments, or a release refused because another token holds the window
  3  window not acquired: another holder is running
  4  the wrapper could not start the suite (no window taken, or the run never began)
  5  the tree was not built: the record says result=unbuilt, so this run is not a test result

The record line goes to stdout and is the only citable form of a full-suite
reading; contention, reclaim and signal notices go to stderr.`

const now = () => Date.now()
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const handle = () => process.env.DSH_MEMBER_HANDLE
  || (process.env.DSH_SESSION_ID === undefined ? userInfo().username : `session-${process.env.DSH_SESSION_ID.slice(0, 8)}`)
const token = () => randomBytes(8).toString('hex')
const stamp = (ms = now()) => new Date(ms).toISOString()

const git = (...args) => {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  } catch {
    return 'unknown'
  }
}

/** Every option that consumes a following value, so its value is not a path filter. */
const VALUE_OPTIONS = new Set([
  '--reporter', '--outputFile', '--project', '--exclude', '--dir', '--testNamePattern',
  '--shard', '--pool', '--maxWorkers', '--minWorkers', '--bail', '--retry', '--testTimeout',
  '--hookTimeout', '--sequence', '--changed', '--coverage.reporter', '--outputFile.json',
])

/** Every argv entry that shrinks the denominator without a positional path. */
const NARROWING = ['--project', '--changed', '--shard', '--dir', '--exclude', '--mergeReports', '--testNamePattern', '-t']

/**
 * `full` is a claim about the whole suite, so it is only made when nothing in
 * argv can shrink it. Guessing `filtered` wrongly costs a re-run; guessing
 * `full` wrongly produces a credential that looks complete and is not.
 */
const scopeOf = args => {
  for (const arg of args) {
    if (NARROWING.some(flag => arg === flag || arg.startsWith(`${flag}=`))) return 'filtered'
  }
  for (const [index, arg] of args.entries()) {
    if (arg.startsWith('-')) continue
    const previous = args[index - 1]
    if (previous && VALUE_OPTIONS.has(previous)) continue
    return 'filtered'
  }
  return 'full'
}

// The three packages `build` compiles. The suite resolves this package from the tree root, so this tree's `lib/` is
// what it loads — a stub there turns the suite red (measured); the main checkout's copy is not on that path.
const BUILT_PACKAGES = ['agent-team', 'tool-agent-team', 'client-agent-team']

const libStamp = () => {
  let newest = 0
  for (const name of BUILT_PACKAGES) {
    try {
      newest = Math.max(newest, statSync(join(root, 'packages', name, 'lib')).mtimeMs)
    } catch {
      return 'missing'
    }
  }
  return new Date(newest).toISOString()
}

const anyUnbuilt = () => BUILT_PACKAGES.some(name => !existsSync(join(root, 'packages', name, 'lib')))

/** `.only` shrinks the suite from inside the source, where argv cannot see it. */
const onlyCount = () => {
  let count = 0
  const walk = directory => {
    let entries = []
    try {
      entries = readdirSync(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        walk(path)
        continue
      }
      if (!/\.spec\.tsx?$/.test(entry.name)) continue
      try {
        count += (readFileSync(path, 'utf8').match(/\.only\(/g) ?? []).length
      } catch {
        count += 0
      }
    }
  }
  for (const entry of readdirSync(join(root, 'packages'), { withFileTypes: true })) {
    if (entry.isDirectory()) walk(join(root, 'packages', entry.name, 'tests'))
  }
  return count
}

const writeRecord = (path, line) => {
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, `${line}\n`)
  renameSync(temp, path)
}

const acquire = (dir, waitSeconds, log) => {
  const mine = { who: handle(), pid: String(process.pid), child_pid: '', started_at: String(now()), heartbeat_at: String(now()), token: token() }
  if (take(dir, mine)) return mine
  const waitedFrom = now()
  let lastPrint = 0
  for (;;) {
    // A silent holder never releases on its own, so waiting on it would spend the budget on a lock already free to take.
    if (!holderAlive(dir)) {
      if (reclaim(dir, now(), log)) {
        if (take(dir, mine)) return mine
      }
    }
    const owner = readOwner(dir)
    const startedAt = Number(owner?.started_at)
    // The budget covers the window's total age, not the caller's patience: a holder already past it is refused at once.
    const deadline = Number.isFinite(startedAt) ? startedAt + waitSeconds * 1000 : waitedFrom + waitSeconds * 1000
    if (now() >= deadline) {
      const waited = Math.round((now() - waitedFrom) / 1000)
      for (const line of holderReport(dir)) log(line)
      log(`window not acquired after ${waited}s: another holder is running (本次已等 ${waited} 秒，未取得窗口)`)
      return null
    }
    // t=0 once, then every 15s: 5s sampling with a 10-minute budget would be
    // 120 lines of noise around the one line the caller needs to paste.
    if (now() - lastPrint >= 15_000) {
      lastPrint = now()
      for (const line of holderReport(dir)) log(line)
    }
    sleep(5_000)
  }
}

const parse = argv => {
  const [command, ...rest] = argv
  const options = { command, wait: 0, vitestArgs: [] }
  const separator = rest.indexOf('--')
  const own = separator === -1 ? rest : rest.slice(0, separator)
  options.vitestArgs = separator === -1 ? [] : rest.slice(separator + 1)
  for (let index = 0; index < own.length; index += 1) {
    const arg = own[index]
    if (arg === '--no-wait') {
      options.wait = 0
      continue
    }
    if (arg === '--wait') {
      const value = Number(own[index + 1])
      if (!Number.isInteger(value) || value < 0) return null
      options.wait = value
      index += 1
      continue
    }
    if (arg.startsWith('--wait=')) {
      const value = Number(arg.slice('--wait='.length))
      if (!Number.isInteger(value) || value < 0) return null
      options.wait = value
      continue
    }
    return null
  }
  if (!['run', 'take', 'release', 'status'].includes(command)) return null
  if (separator !== -1 && command !== 'run') return null
  return options
}

const log = message => process.stderr.write(`${message}\n`)

const report = dir => {
  const owner = readOwner(dir)
  const unowned = owner === null && existsSync(dir)
  const fields = owner
    ? `state=held who=${owner.who || 'unknown'} pid=${owner.pid || 'unknown'} child_pid=${owner.child_pid || 'none'} started_at=${Number.isFinite(Number(owner.started_at)) ? stamp(Number(owner.started_at)) : 'unknown'} heartbeat_at=${Number.isFinite(Number(owner.heartbeat_at)) ? stamp(Number(owner.heartbeat_at)) : 'unknown'} token=${(owner.token || '').slice(0, 8)}`
    : unowned ? 'state=unowned' : 'state=free'
  process.stdout.write(`${fields} window=${dir}\n`)
}

const main = () => {
  const options = parse(process.argv.slice(2))
  if (!options) {
    log(USAGE)
    return 2
  }
  const dir = lockDir()
  if (options.command === 'status') {
    report(dir)
    return 0
  }
  if (options.command === 'release') {
    const mine = process.env.DSH_FULLSUITE_LOCK_TOKEN
    if (!mine) {
      log('release needs DSH_FULLSUITE_LOCK_TOKEN from the process that took the window')
      return 2
    }
    if (!release(dir, mine)) {
      log('release refused: another token holds the window (未释放)')
      return 2
    }
    return 0
  }
  const owner = acquire(dir, options.wait, log)
  if (!owner) return 3
  if (options.command === 'take') {
    process.stdout.write(`token=${owner.token} window=${dir}\n`)
    return 0
  }
  return runSuite(dir, owner, options.vitestArgs)
}

const runSuite = (dir, owner, vitestArgs) => {
  const startedAt = now()
  const startedIso = stamp(startedAt)
  const scope = scopeOf(vitestArgs)
  const record = recordPath(scope)
  const jsonPath = `${record}.report.${process.pid}.json`
  // The wrapper's own beat: a worker blocked inside one long synchronous body
  // cannot refresh anything, so this timer is what keeps a live window alive.
  const timer = setInterval(() => heartbeat(dir, owner.token), 20_000)
  timer.unref()
  if (!existsSync(vitestBin)) {
    clearInterval(timer)
    log(`the suite never started: no vitest binary at ${vitestBin}`)
    release(dir, owner.token)
    return 4
  }
  let child
  try {
    child = spawn(process.execPath, [vitestBin, 'run', ...vitestArgs, '--reporter=json', `--outputFile.json=${jsonPath}`], {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, DSH_FULLSUITE_LOCK: dir, DSH_FULLSUITE_LOCK_TOKEN: owner.token },
    })
  } catch (error) {
    clearInterval(timer)
    log(`the suite never started: ${error instanceof Error ? error.message : String(error)}`)
    release(dir, owner.token)
    return 4
  }
  let startFailure = null
  child.on('error', error => {
    startFailure = error
    log(`the suite never started: ${error.message}`)
  })
  if (child.pid) writeOwner(dir, { ...owner, child_pid: String(child.pid), heartbeat_at: String(now()) })
  // A child that traps SIGTERM exits with a numeric code, so `close` alone cannot tell an interrupted run from a red one.
  let interrupted = null
  const forward = signal => {
    interrupted = signal
    if (child.exitCode === null) child.kill(signal)
  }
  process.on('SIGINT', () => forward('SIGINT'))
  process.on('SIGTERM', () => forward('SIGTERM'))
  child.on('close', (code, signal) => {
    clearInterval(timer)
    const endedAt = now()
    if (startFailure !== null || (code !== null && code < 0)) {
      release(dir, owner.token)
      rmSync(jsonPath, { force: true })
      process.exit(4)
    }
    const counts = signal === null && interrupted === null ? readCounts(jsonPath) : null
    if (counts === null) {
      // A killed run proves someone pressed a key; a run with no report never
      // reached its own end. Neither window is citable — a credential that can lie is worse than none.
      log(signal !== null
        ? `killed by ${signal}`
        : interrupted !== null ? `killed by ${interrupted} (forwarded to the suite)` : 'no report written: the suite did not finish')
      release(dir, owner.token)
      rmSync(jsonPath, { force: true })
      process.exit(1)
    }
    const unbuilt = anyUnbuilt()
    const outcome = unbuilt ? 'unbuilt' : code === 0 ? 'pass' : 'fail'
    const line = `FULLSUITE-WINDOW who=${handle()} scope=${scope} only=${onlyCount()} lib=${libStamp()} head=${git('rev-parse', '--short', 'HEAD')} tree=${git('rev-parse', 'HEAD^{tree}')} start=${startedIso} end=${stamp(endedAt)} dur=${Math.round((endedAt - startedAt) / 1000)} result=${outcome} files=${counts.files} tests=${counts.tests} porcelain=${git('status', '--porcelain').split('\n').filter(Boolean).length} lock=${owner.token.slice(0, 8)}`
    // Before the release: if the release fails or another holder reclaims the
    // window, this run's record still exists and still describes this run.
    writeRecord(record, line)
    release(dir, owner.token)
    rmSync(jsonPath, { force: true })
    process.stdout.write(`${line}\n`)
    if (unbuilt) {
      log('this run measured an unbuilt tree; not a test result')
      process.exit(5)
    }
    process.exit(code === 0 ? 0 : 1)
  })
  return 0
}

/** The report is the only proof the suite reached its own end; null means it did not. */
const readCounts = path => {
  try {
    const report = JSON.parse(readFileSync(path, 'utf8'))
    const files = Array.isArray(report.testResults) ? report.testResults.length : 0
    const passed = Number(report.numPassedTests ?? 0)
    const pending = Number(report.numPendingTests ?? 0)
    return { files: String(files), tests: `${passed}/${pending}` }
  } catch {
    return null
  }
}

process.exitCode = main()
