import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import config from '../../../vitest.config.ts'

// The window lock is the only reason a full-suite reading is citable, so these
// cells hold the two halves apart: the budget the suite project must carry (a
// text match would pass on the `shared-host` rows that already say 30_000), and
// the state machine a rejected caller reads instead of guessing.
const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)))
const cli = join(root, 'scripts', 'fullsuite-lock.mjs')
const heartbeatSetup = './scripts/fullsuite-lock-heartbeat.setup.ts'

type ProjectFace = { test?: { name?: string; testTimeout?: number } }
const projects = (config.test?.projects ?? []) as ProjectFace[]
const suiteProject = projects.find(project => project.test?.name === 'suite')

// `take` creates the window directory itself, so the case hands it a path that
// does not exist yet — a pre-made directory is what a stale lock looks like.
const freshWindow = () => join(mkdtempSync(join(tmpdir(), 'fullsuite-lock-spec-')), 'window')

/** The environment a caller would have: never the wrapper's own token, which a spec run may inherit. */
const callerEnv = (window: string, extra: Record<string, string> = {}) => {
  const env: Record<string, string | undefined> = {
    ...process.env,
    DSH_FULLSUITE_LOCK_DIR: window,
    DSH_MEMBER_HANDLE: 'lock-spec',
  }
  delete env.DSH_FULLSUITE_LOCK
  delete env.DSH_FULLSUITE_LOCK_TOKEN
  return { ...env, ...extra }
}

const runCli = (window: string, args: string[], extra: Record<string, string> = {}) => spawnSync(
  process.execPath,
  [cli, ...args],
  { cwd: root, encoding: 'utf8', env: callerEnv(window, extra) as NodeJS.ProcessEnv },
)

const writeOwner = (window: string, owner: Record<string, string>) => {
  mkdirSync(window, { recursive: true, mode: 0o700 })
  writeFileSync(join(window, 'owner'), `${Object.entries(owner).map(([key, value]) => `${key}=${value}`).join('\n')}\n`)
}

describe('the suite project budget and its second heartbeat writer', () => {
  it('gives the suite project a budget of its own instead of the 5s default', () => {
    expect(suiteProject, 'the suite project must be found by name').toBeDefined()
    expect(suiteProject?.test?.testTimeout ?? 0).toBeGreaterThanOrEqual(30_000)
  })

  it('installs the heartbeat setup on the root so every project extends it', () => {
    expect(config.test?.setupFiles ?? []).toContain(heartbeatSetup)
  })

  it('keeps the setup file the root list names on disk', () => {
    expect(existsSync(join(root, heartbeatSetup))).toBe(true)
  })
})

describe('the window state a rejected caller reads', () => {
  it('reports the holder instead of waiting when the default is no wait', () => {
    const window = freshWindow()
    const first = runCli(window, ['take'])
    expect(first.status, first.stderr).toBe(0)
    expect(first.stdout).toContain('token=')

    const second = runCli(window, ['take'])
    expect(second.status).toBe(3)
    expect(second.stderr).toContain('window not acquired after 0s')
    expect(second.stderr).toContain('holder: who=lock-spec')
    expect(second.stderr).toContain('inspect: node scripts/fullsuite-lock.mjs status')
    // The report must not suggest retrying: a caller that retries in a loop is
    // the unbounded wait this instrument exists to remove.
    expect(second.stderr).not.toMatch(/retry|再试/)
  })

  it('takes the window with a directory only this OS user can read', () => {
    const window = freshWindow()
    expect(runCli(window, ['take']).status).toBe(0)
    expect(statSync(window).mode & 0o777).toBe(0o700)
    expect(statSync(join(window, 'owner')).isFile()).toBe(true)
  })

  it('answers status without touching the lock', () => {
    const window = freshWindow()
    expect(runCli(window, ['take']).status).toBe(0)
    const before = readFileSync(join(window, 'owner'), 'utf8')
    const entriesBefore = readdirSync(window).sort()

    const status = runCli(window, ['status'])
    expect(status.status).toBe(0)
    expect(status.stdout).toContain('state=held')
    expect(status.stdout).toContain('who=lock-spec')
    expect(status.stdout).toContain('token=')

    expect(readFileSync(join(window, 'owner'), 'utf8')).toBe(before)
    expect(readdirSync(window).sort()).toEqual(entriesBefore)
  })

  it('releases only for the token that took the window', () => {
    const window = freshWindow()
    const taken = runCli(window, ['take'])
    expect(taken.status).toBe(0)
    const token = /token=(\S+)/.exec(taken.stdout)?.[1]
    expect(token).toBeTruthy()

    const foreign = runCli(window, ['release'], { DSH_FULLSUITE_LOCK_TOKEN: 'not-the-token' })
    expect(foreign.status).toBe(2)
    expect(foreign.stderr).toContain('another token holds the window')
    expect(foreign.stderr).toContain('未释放')
    expect(runCli(window, ['status']).stdout).toContain('state=held')

    const mine = runCli(window, ['release'], { DSH_FULLSUITE_LOCK_TOKEN: token as string })
    expect(mine.status).toBe(0)
    expect(runCli(window, ['status']).stdout).toContain('state=free')
  })

  it('reclaims a silent holder by age even while its pid is alive', () => {
    const window = freshWindow()
    const now = Date.now()
    writeOwner(window, {
      who: 'ghost',
      pid: String(process.pid),
      child_pid: '',
      started_at: String(now - 20 * 60_000),
      heartbeat_at: String(now - 6 * 60_000),
      token: 'ghost-token',
    })

    const taken = runCli(window, ['take'])
    expect(taken.status).toBe(0)
    expect(taken.stderr).toContain('reclaimed a silent window lock')
  })

  it('refuses a lock whose holder never beat, because a pid proves nothing', () => {
    const window = freshWindow()
    const now = Date.now()
    writeOwner(window, {
      who: 'ghost',
      pid: '1',
      child_pid: '',
      started_at: String(now - 1_000),
      heartbeat_at: String(now),
      token: 'ghost-token',
    })

    expect(runCli(window, ['take']).status).toBe(3)
  })

  it('tells an unbuilt root from a built one, on two otherwise identical roots', () => {
    // Both roots carry the wrapper, a link to the real dependencies and one trivial spec; they
    // differ only in whether `packages/*/lib` exists. Neither depends on the tree this spec runs
    // in, or the cell would turn red exactly when a full run (which must build first) is possible.
    const judge = (built: boolean) => {
      const tree = mkdtempSync(join(tmpdir(), 'fullsuite-lock-built-'))
      mkdirSync(join(tree, 'scripts'))
      cpSync(join(root, 'scripts', 'fullsuite-lock.mjs'), join(tree, 'scripts', 'fullsuite-lock.mjs'))
      cpSync(join(root, 'scripts', 'fullsuite-lock-state.mjs'), join(tree, 'scripts', 'fullsuite-lock-state.mjs'))
      // `vitest` from the real dependencies, but this package resolving to the tree itself: the
      // wrapper judges the `lib/` the suite actually loads, and a link to the real checkout would
      // hand it that checkout's build instead of this tree's.
      mkdirSync(join(tree, 'node_modules', '@contexera'), { recursive: true })
      symlinkSync(join(root, 'node_modules', 'vitest'), join(tree, 'node_modules', 'vitest'))
      symlinkSync(tree, join(tree, 'node_modules', '@contexera', 'dsh-agent-team'))
      mkdirSync(join(tree, 'packages', 'agent-team', 'tests'), { recursive: true })
      writeFileSync(join(tree, 'packages', 'agent-team', 'tests', 'probe.spec.ts'), "import { it } from 'vitest'\nit('passes', () => {})\n")
      if (built) {
        for (const name of ['agent-team', 'tool-agent-team', 'client-agent-team']) mkdirSync(join(tree, 'packages', name, 'lib'), { recursive: true })
      }
      const record = join(tree, 'record.filtered.json')
      const ran = spawnSync(process.execPath, [join(tree, 'scripts', 'fullsuite-lock.mjs'), 'run', '--', 'packages/agent-team/tests/probe.spec.ts'], {
        cwd: tree,
        encoding: 'utf8',
        env: { ...callerEnv(join(tree, 'window')), DSH_FULLSUITE_LOCK_RECORD: join(tree, 'record') } as NodeJS.ProcessEnv,
      })
      return { status: ran.status, stderr: ran.stderr, line: readFileSync(record, 'utf8').trim() }
    }

    const bare = judge(false)
    expect(bare.status, bare.stderr).toBe(5)
    expect(bare.line).toContain('result=unbuilt')
    // The record dates the build it ran against; a bare root has none to date.
    expect(bare.line).toContain('lib=missing')
    expect(bare.stderr).toContain('not a test result')

    // The same wrapper and spec on a built root: a test result, not an unbuilt one.
    const built = judge(true)
    expect(built.status, built.stderr).toBe(0)
    expect(built.line).toContain('result=pass')
    expect(built.line).not.toContain('unbuilt')
  })

  it('answers 4 when it cannot start the suite at all, never 1', () => {
    // A tree with the wrapper but no vitest: a missing binary must not be
    // reported with the red-run code, or "nothing ran" reads as "tests failed".
    const tree = mkdtempSync(join(tmpdir(), 'fullsuite-lock-nostart-'))
    mkdirSync(join(tree, 'scripts'))
    cpSync(join(root, 'scripts', 'fullsuite-lock.mjs'), join(tree, 'scripts', 'fullsuite-lock.mjs'))
    cpSync(join(root, 'scripts', 'fullsuite-lock-state.mjs'), join(tree, 'scripts', 'fullsuite-lock-state.mjs'))
    const window = join(tree, 'window')

    const started = spawnSync(process.execPath, [join(tree, 'scripts', 'fullsuite-lock.mjs'), 'run', '--', 'anything'], {
      cwd: tree,
      encoding: 'utf8',
      env: callerEnv(window) as NodeJS.ProcessEnv,
    })

    expect(started.status).toBe(4)
    expect(started.stderr).toContain('the suite never started')
    expect(started.stderr).not.toContain('did not finish')
    expect(existsSync(join(window, 'owner'))).toBe(false)
  })

  it('refuses a window taken by hand, which never beats at all', () => {
    // `mkdir` + `who` is the older manual convention: such a holder is a live
    // full suite with no heartbeat, so age alone must not hand its window over.
    const window = freshWindow()
    mkdirSync(window, { recursive: true, mode: 0o700 })
    writeFileSync(join(window, 'who'), 'who=manual-holder 0000000\n')
    const old = new Date(Date.now() - 90_000)
    utimesSync(window, old, old)

    const taken = runCli(window, ['take'])
    expect(taken.status).toBe(3)
    expect(existsSync(join(window, 'who'))).toBe(true)
  })
  it('names the runner from its session when no handle is set, never the OS user', () => {
    const window = freshWindow()
    const taken = runCli(window, ['take'], { DSH_MEMBER_HANDLE: '', DSH_SESSION_ID: 'abcdef0123456789' })
    expect(taken.status).toBe(0)
    expect(readFileSync(join(window, 'owner'), 'utf8')).toContain('who=session-abcdef01')
  })

  it('refuses a malformed wait argument instead of guessing a policy', () => {
    const window = freshWindow()
    const bad = runCli(window, ['take', '--wait', 'soon'])
    expect(bad.status).toBe(2)
    expect(bad.stderr).toContain('Exit codes')
  })
})
