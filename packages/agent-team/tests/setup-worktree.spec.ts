// The checkout preparation entry (`scripts/setup-worktree.sh`) is the only thing standing between a
// fresh clone and a runnable harness surface. Its exit code alone cannot say whether that happened:
// a script that prints "already the primary worktree, nothing to link" and returns 0 leaves every
// preset-booting spec failing with `never started`, while tsc and the structural gates stay green.
// These cells run the real script in trees this fixture owns and judge the products, not the code.
//
// E2a guards the normal shape and has no proven teeth of its own: with a complete shared source the
// producer would link nothing, so a write-through leaves no trace. The cell that can go red for that
// mistake is the last one (an incomplete shared source), proven with a knife that moves the shared/owned
// judgement ahead of the link.
// Fixture preconditions (declared, because they are not what the script is judged on):
//   - dependencies come from `corepack pnpm install --offline --frozen-lockfile` inside the clone, the
//     same form CI uses: it leaves the lockfile untouched, so the fixture never edits the tree it judges.
//   - `packages/*/lib` is copied from the checkout under test. Missing build outputs turn a preset
//     boot red for reasons unrelated to linking, and 53 §4 puts that failure in the fixture bucket.
import { execFile } from 'node:child_process'
import { cpSync, existsSync, lstatSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sweepStaleWorktreeFixtures } from './helpers/worktree-fixture-sweep.ts'

const run = promisify(execFile)

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const bootSpec = 'packages/agent-team/tests/member-memory-files-copy-read-abort.spec.ts'
const builtPackages = ['agent-team', 'tool-agent-team', 'client-agent-team']
const ownedRoots: string[] = []

interface Run { code: number, stdout: string, stderr: string }

const shell = async (cwd: string, file: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<Run> => {
  try {
    const { stdout, stderr } = await run(file, args, { cwd, env, maxBuffer: 32 * 1024 * 1024 })
    return { code: 0, stdout, stderr }
  } catch (error) {
    const failed = error as { code?: number, stdout?: string, stderr?: string }
    return { code: typeof failed.code === 'number' ? failed.code : 1, stdout: failed.stdout ?? '', stderr: failed.stderr ?? '' }
  }
}

/** Entries under a directory that a shared node_modules must never gain: the harness links. */
const runtimeLinkCount = (nodeModules: string): number => {
  const scope = join(nodeModules, '@deepseek-ai')
  return existsSync(scope) ? readdirSync(scope).length : 0
}

const fixtureParent = dirname(repoRoot)
let fixtureSeq = 0
/** Fixture trees live beside the checkout under test: harness resolution is `../<name>` by contract. */
const ownedPath = (suffix: string): string => {
  const path = join(fixtureParent, `.setup-worktree-spec-${process.pid}-${fixtureSeq++}-${suffix}`)
  ownedRoots.push(path)
  return path
}

/**
 * Fixture trees run the checkout's *current* script bytes, not the committed ones: a candidate under
 * iteration is uncommitted, and 53 §4 asks for the script at the root that owns the fixture. Worktrees
 * check out committed content, so every owned tree is seeded, not just the clone.
 */
const seedScript = (tree: string): void => {
  cpSync(join(repoRoot, 'scripts', 'setup-worktree.sh'), join(tree, 'scripts', 'setup-worktree.sh'))
}

const prepareClone = async (): Promise<string> => {
  const clone = ownedPath('clone')
  const cloned = await shell(fixtureParent, 'git', ['clone', '--local', '--no-hardlinks', '--quiet', repoRoot, clone])
  expect(cloned.code, `fixture: git clone failed\n${cloned.stderr}`).toBe(0)
  const installed = await shell(clone, 'corepack', ['pnpm', 'install', '--offline', '--frozen-lockfile'])
  expect(installed.code, `fixture: pnpm install failed (declared precondition)\n${installed.stdout}\n${installed.stderr}`).toBe(0)
  seedScript(clone)
  for (const name of builtPackages) {
    const from = join(repoRoot, 'packages', name, 'lib')
    // A checkout without build output makes the preset boot red with the same `never started` text a
    // missing link produces. 53 §4 buckets that under the fixture, so it has to fail here and say so.
    expect(existsSync(join(from, 'index.js')), `fixture: ${from}/index.js is missing — run npm run build in the checkout under test (declared precondition, not a script verdict)`).toBe(true)
    cpSync(from, join(clone, 'packages', name, 'lib'), { recursive: true, dereference: true })
  }
  return clone
}

// The generated set is exactly what scripts/sync-paths.mjs writes from its one outputs table: the marker
// and three tsconfig facades. Naming a file that producer never writes would leave null === null as the
// whole idempotence verdict, which is what an earlier revision of this cell did.
const generatedFiles = ['.generated-harness', 'tsconfig.json', 'tsconfig.types.json', 'tsconfig.build-deps.json']

const snapshot = (clone: string): Record<string, string> => Object.fromEntries(generatedFiles.map(name => {
  const path = join(clone, name)
  return [name, existsSync(path) ? readFileSync(path, 'utf8') : 'MISSING']
}))

const changedGenerated = (clone: string, before: Record<string, string>): string[] =>
  generatedFiles.filter(name => snapshot(clone)[name] !== before[name])

const setup = async (clone: string, env?: NodeJS.ProcessEnv): Promise<Run> =>
  shell(clone, 'bash', ['scripts/setup-worktree.sh'], env === undefined ? process.env : { ...process.env, ...env })

describe('checkout preparation completes a real clone', () => {
  // A run that is killed never reaches `afterAll`, so its clone stays beside the checkout. Sweeping
  // here is what keeps that from accumulating; the sweep's own guards keep it off a live run.
  beforeAll(() => {
    sweepStaleWorktreeFixtures(fixtureParent)
  })
  afterAll(() => {
    for (const root of ownedRoots) rmSync(root, { recursive: true, force: true })
  })

  it('prepares an independent clone: marker and facades from their producers, harness resolves, preset boots', async () => {
    const clone = await prepareClone()
    const modules = join(clone, 'node_modules')
    expect(lstatSync(modules).isSymbolicLink(), 'fixture: the clone owns a real node_modules, not a shared link').toBe(false)
    // The harness package set belongs to the certified checkout, so the judge is "the tree gained
    // links the install did not provide", never a count recorded once (53 §2).
    const installedLinks = runtimeLinkCount(modules)
    expect(installedLinks, 'fixture: a fresh install ships no harness links').toBeLessThan(10)

    const outcome = await setup(clone)
    expect(outcome.code, `setup failed\n${outcome.stdout}\n${outcome.stderr}`).toBe(0)

    expect(runtimeLinkCount(modules), 'the harness packages the preset names must resolve in this tree').toBeGreaterThan(installedLinks)
    expect(existsSync(join(clone, '.generated-harness')), 'sync-paths writes the marker into this checkout').toBe(true)
    expect((await shell(clone, 'node', ['scripts/sync-paths.mjs', '--check'])).code, 'facades must match what the producer would write').toBe(0)

    const resolved = await shell(clone, 'node', ['-e', "import('@deepseek-ai/dsh-fs').then(()=>process.exit(0),()=>process.exit(1))"])
    expect(resolved.code, 'the harness surface must be importable from this clone').toBe(0)

    const boot = await shell(clone, './node_modules/.bin/vitest', ['run', bootSpec])
    expect(boot.code, `preset boot must pass in the prepared clone\n${boot.stdout.slice(-2000)}\n${boot.stderr.slice(-2000)}`).toBe(0)
  }, 600_000)

  it('reruns idempotently: same products, no duplicate links, and it says what it did', async () => {
    const clone = await prepareClone()
    const first = await setup(clone)
    expect(first.code, `first run failed\n${first.stdout}\n${first.stderr}`).toBe(0)
    const before = snapshot(clone)
    // Every generated file has to exist first: a snapshot of files the producer never wrote compares
    // MISSING with MISSING and would call the rerun idempotent without observing anything.
    expect(generatedFiles.filter(name => before[name] === 'MISSING'),
      'the first run must write the marker and all three facades').toEqual([])
    // Self-maintaining: the checkout's generated tsconfig set has to be exactly the one this snapshot
    // enumerates. `tsconfig.scripts.json` is hand-maintained and tracked, so it is the only exclusion.
    // A facade the producer adds later fails here instead of quietly leaving the comparison.
    expect(readdirSync(clone).filter(name => /^tsconfig.*\.json$/.test(name) && name !== 'tsconfig.scripts.json').sort(),
      'the idempotence snapshot must enumerate every generated tsconfig facade').toEqual(
      generatedFiles.filter(name => name.startsWith('tsconfig')).sort())

    const again = await setup(clone)
    expect(again.code, `second run failed\n${again.stdout}\n${again.stderr}`).toBe(0)
    expect(changedGenerated(clone, before), 'a rerun must not change any generated file').toEqual([])
    expect(`${again.stdout}${again.stderr}`, 'a rerun must not surface EEXIST').not.toContain('EEXIST')
    expect(again.stdout.length, 'rc=0 alone is not readiness: the run has to report what it prepared').toBeGreaterThan(0)
  }, 600_000)

  it('notices a generated facade that no longer matches its producer', async () => {
    const clone = await prepareClone()
    const first = await setup(clone)
    expect(first.code, `first run failed\n${first.stdout}`).toBe(0)
    const before = snapshot(clone)

    // The negative control for the cell above: if this comparison cannot see a real facade change, it is
    // not observing the products it claims to compare.
    const facade = join(clone, 'tsconfig.types.json')
    writeFileSync(facade, `${readFileSync(facade, 'utf8')}\n// drifted\n`)
    expect(changedGenerated(clone, before), 'a changed facade must be visible to the idempotence comparison').toEqual(['tsconfig.types.json'])

    const repaired = await setup(clone)
    expect(repaired.code, `the real script must rewrite the drifted facade\n${repaired.stdout}`).toBe(0)
    expect(changedGenerated(clone, before), 'a legal rerun must bring the facades back to the generated bytes').toEqual([])
  }, 600_000)

  it('fails honestly when the harness checkout it would link is not there', async () => {
    const clone = await prepareClone()
    const missing = join(ownedPath('absent'), 'no-such-harness')
    const outcome = await setup(clone, { DSH_HARNESS_DIR: missing })

    expect(outcome.code, `a missing harness checkout must not be reported as ready\n${outcome.stdout}`).not.toBe(0)
    expect(`${outcome.stdout}${outcome.stderr}`, 'the failure has to name its own broken input').toContain('no-such-harness')
    const modules = join(clone, 'node_modules')
    expect(runtimeLinkCount(modules), 'a failed run must not add harness links').toBeLessThan(10)
  }, 600_000)

  it('never writes into the shared node_modules of a linked worktree', async () => {
    const clone = await prepareClone()
    const prepared = await setup(clone)
    expect(prepared.code, `source preparation failed\n${prepared.stdout}`).toBe(0)
    const sourceModules = join(clone, 'node_modules')
    const sourceLinks = runtimeLinkCount(sourceModules)
    const sourceStamp = readdirSync(sourceModules).sort().join(',')
    const scopeStamp = statSync(join(sourceModules, '@deepseek-ai')).mtimeMs

    // No post-checkout hook here: the worktree starts without node_modules, which is the only shape
    // where the script itself creates the shared link. Judging "shared or owned" before that link
    // exists would write the harness links into the source checkout's node_modules.
    const worktree = ownedPath('worktree')
    const added = await shell(clone, 'git', ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--detach', '--quiet', worktree, 'HEAD'])
    expect(added.code, `fixture: worktree add failed\n${added.stderr}`).toBe(0)
    expect(existsSync(join(worktree, 'node_modules')), 'fixture: the hookless worktree starts without node_modules').toBe(false)
    seedScript(worktree)

    const outcome = await setup(worktree, { DSH_AGENT_TEAM_NODE_MODULES: sourceModules })
    expect(outcome.code, `worktree preparation failed\n${outcome.stdout}\n${outcome.stderr}`).toBe(0)
    expect(lstatSync(join(worktree, 'node_modules')).isSymbolicLink(), 'the worktree shares the prepared source').toBe(true)

    expect(runtimeLinkCount(sourceModules), 'the shared source must not gain harness links from a worktree run').toBe(sourceLinks)
    expect(readdirSync(sourceModules).sort().join(','), 'the shared source must keep its own entries').toBe(sourceStamp)
    expect(statSync(join(sourceModules, '@deepseek-ai')).mtimeMs, 'the shared scope directory must not be touched').toBe(scopeStamp)
  }, 600_000)

  it('refuses to prepare a worktree from an incomplete shared source, and never repairs it in place', async () => {
    const clone = await prepareClone()
    const prepared = await setup(clone)
    expect(prepared.code, `source preparation failed\n${prepared.stdout}`).toBe(0)
    const sourceModules = join(clone, 'node_modules')
    // The shared source is deliberately one harness link short: that is the input a script judged
    // before the link would "fix" by writing into the source checkout's node_modules.
    rmSync(join(sourceModules, '@deepseek-ai', 'dsh-fs-local'), { recursive: true, force: true })
    const sourceLinks = runtimeLinkCount(sourceModules)

    const worktree = ownedPath('worktree-incomplete')
    const added = await shell(clone, 'git', ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--detach', '--quiet', worktree, 'HEAD'])
    expect(added.code, `fixture: worktree add failed\n${added.stderr}`).toBe(0)
    seedScript(worktree)

    const outcome = await setup(worktree, { DSH_AGENT_TEAM_NODE_MODULES: sourceModules })
    expect(outcome.code, `an incomplete shared source must not be reported as ready\n${outcome.stdout}`).not.toBe(0)
    expect(runtimeLinkCount(sourceModules), 'the shared source must not be repaired from the worktree').toBe(sourceLinks)
    expect(existsSync(join(sourceModules, '@deepseek-ai', 'dsh-fs-local')), 'the missing source link must stay missing').toBe(false)
  }, 600_000)
})
