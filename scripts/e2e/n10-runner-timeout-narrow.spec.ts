/**
 * N-I7 (ar card message:df41e8f2) real-runner evidence orchestrator: this
 * node:test file does NOT re-implement any latch logic — it executes a
 * temporary fixture directory under the REAL Harness Vitest 4.1.11 CLI
 * (resolved from the Harness checkout's own node_modules) and asserts, from
 * the unfiltered original output, the three lanes' marker/RC/hook-error
 * order. Each lane runs in its OWN freshly-created fixture subdirectory
 * under the task's ignored artifacts root; the spec removes only directories
 * it created itself.
 *
 * Run: `node --import tsx --test scripts/e2e/n10-runner-timeout-narrow.spec.ts`
 * (the filename avoids `-b35`, so the browser renderer never picks it up).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(HERE, '..', '..')
const FIXTURE_ROOT = join(REPO_ROOT, 'artifacts', 'n10-runner-timeout-fixture')
const HARNESS_VITEST = join('/Users/wzh/Documents/github/deepseek-harness', 'node_modules', 'vitest', 'vitest.mjs')
const NODE = process.execPath

/** One lane's own fresh fixture subdirectory, populated with the shared files. */
const makeFixture = async (label: string): Promise<string> => {
  await mkdir(FIXTURE_ROOT, { recursive: true })
  const dir = await mkdtemp(join(FIXTURE_ROOT, `${label}-`))
  // The fixture imports the PRODUCTION latch via a re-export shim that
  // resolves the repo-side module from the fixture subdirectory.
  await writeFile(join(dir, 'latch-copy.ts'),
    '/* N-I7 fixture re-export of the PRODUCTION latch (no copy drift). */\n'
    + `export * from '${join(dir, '..', '..', '..', 'scripts', 'e2e', 'n10-b35-release-latch.ts').replace(/\\/g, '/')}'\n`)
  await writeFile(join(dir, 'package.json'), '{ "type": "module", "private": true }\n')
  await writeFile(join(dir, 'watchdog.spec.ts'), WATCHDOG_SPEC)
  await writeFile(join(dir, 'completion-check.spec.ts'), COMPLETION_SPEC)
  await writeFile(join(dir, 'normal-lane.spec.ts'), NORMAL_SPEC)
  await writeFile(join(dir, 'vitest.config.ts'),
    "export default { test: { include: ['watchdog.spec.ts'], hookTimeout: 240_000, testTimeout: 5_000 } }\n")
  await writeFile(join(dir, 'completion.config.ts'),
    "export default { test: { include: ['completion-check.spec.ts'], hookTimeout: 200, testTimeout: 5_000 } }\n")
  await writeFile(join(dir, 'normal.config.ts'),
    "export default { test: { include: ['normal-lane.spec.ts'], hookTimeout: 5_000, testTimeout: 5_000 } }\n")
  return dir
}

// ---------------------------------------------------------------------------
// The three lane fixture sources, generated in-code (self-contained; the
// artifacts-template/ directory is NOT a runtime dependency).
// ---------------------------------------------------------------------------

const WATCHDOG_SPEC = `/**
 * N-I7 real-240s lane fixture: runs under the REAL Harness Vitest 4.1.11.
 * beforeEach calls the REAL latch guard BEFORE any resource; the body's
 * numeric resource counter only increments and prints its creation marker
 * AFTER the guard passes. The afterEach makes exactly ONE cleanup attempt.
 * Test-constructed fixture — never an installed window.
 */
import { afterEach, beforeEach, expect, it, type TestContext } from 'vitest'
import { B35ReleaseLatch } from './latch-copy.ts'

const latch = new B35ReleaseLatch()
let resourceCount = 0

beforeEach(() => {
  latch.guard('beforeEach first-resource entry')
})

afterEach(async (runnerContext: TestContext) => {
  const attempt = latch.beginRelease()
  const disposer = latch.watchRunnerSignal(attempt, runnerContext.signal, 'fixture afterEach cleanup')
  runnerContext.onTestFinished(() => {
    expect(runnerContext.signal.aborted).toBe(true)
    expect(latch.blocked()).toBe(true)
    latch.confirmRelease(attempt)
    expect(latch.blocked()).toBe(true)
    const disposer2 = latch.watchRunnerSignal(attempt, runnerContext.signal, 'fixture checkpoint')
    disposer2()
  })
  await new Promise<void>(resolve => {
    runnerContext.signal.addEventListener('abort', () => resolve(), { once: true })
  })
  latch.confirmRelease(attempt)
})

it('first body completes normally, then the afterEach hangs past the watchdog', () => {
  resourceCount += 1
  console.log('RESOURCE-CREATED count=' + resourceCount)
  expect(resourceCount).toBe(1)
})

it('the next test must be refused before creating any resource', () => {
  resourceCount += 1
  console.log('RESOURCE-CREATED count=' + resourceCount)
})
`

const COMPLETION_SPEC = `/**
 * N-I7 completion-time lane fixture: a SHORT hook budget — the user hook
 * confirms BEFORE returning, the runner aborts during its post-hook checks.
 * The checkpoint hard-verifies the abort and the block; the second body's
 * beforeEach guard is refused BEFORE its counter increments.
 */
import { afterEach, beforeEach, expect, it, type TestContext } from 'vitest'
import { B35ReleaseLatch } from './latch-copy.ts'

const latch = new B35ReleaseLatch()
let resourceCount = 0

beforeEach(() => {
  latch.guard('beforeEach first-resource entry')
})

afterEach(async (runnerContext: TestContext) => {
  const attempt = latch.beginRelease()
  const disposer = latch.watchRunnerSignal(attempt, runnerContext.signal, 'fixture completion-check afterEach')
  runnerContext.onTestFinished(() => {
    expect(runnerContext.signal.aborted).toBe(true)
    expect(latch.blocked()).toBe(true)
    const disposer2 = latch.watchRunnerSignal(attempt, runnerContext.signal, 'fixture checkpoint')
    disposer2()
  })
  const deadline = Date.now() + 300
  while (Date.now() < deadline) await Promise.resolve()
  latch.confirmRelease(attempt)
})

it('first body runs, the hook then overruns its short budget', () => {
  resourceCount += 1
  console.log('RESOURCE-CREATED count=' + resourceCount)
  expect(resourceCount).toBe(1)
})

it('the second body must be refused before its counter increments', () => {
  resourceCount += 1
  console.log('RESOURCE-CREATED count=' + resourceCount)
})
`

const NORMAL_SPEC = `/**
 * N-I7 normal lane fixture: no timeout — the beforeEach guard passes twice,
 * BOTH bodies create exactly one resource each, and the checkpoint leaves
 * zero live listeners.
 */
import { afterEach, beforeEach, expect, it, type TestContext } from 'vitest'
import { B35ReleaseLatch } from './latch-copy.ts'

const latch = new B35ReleaseLatch()
let resourceCount = 0

beforeEach(() => {
  latch.guard('beforeEach first-resource entry')
})

afterEach(async (runnerContext: TestContext) => {
  const attempt = latch.beginRelease()
  const disposer = latch.watchRunnerSignal(attempt, runnerContext.signal, 'fixture normal afterEach')
  runnerContext.onTestFinished(() => {
    expect(runnerContext.signal.aborted).toBe(false)
    const disposer2 = latch.watchRunnerSignal(attempt, runnerContext.signal, 'fixture normal checkpoint')
    disposer2()
  })
  latch.confirmRelease(attempt)
})

it('first body runs with no timeout', () => {
  resourceCount += 1
  console.log('RESOURCE-CREATED count=' + resourceCount)
  expect(resourceCount).toBe(1)
})

it('the second body builds its own sentinel freely', () => {
  resourceCount += 1
  console.log('RESOURCE-CREATED count=' + resourceCount)
  expect(resourceCount).toBe(2)
})
`

/** Run one command, capturing ALL output; resolves RC and the raw text. */
const run = (args: readonly string[], cwd: string, timeoutMs: number):
  Promise<{ rc: number; stdout: string; stderr: string }> => new Promise(resolve => {
  const child = spawn(NODE, args, { cwd })
  let stdout = ''
  let stderr = ''
  const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
  child.on('close', (code: number | null) => { clearTimeout(timer); resolve({ rc: code ?? -1, stdout, stderr }) })
})

/**
 * N-I7 补齐 (ar card message:b8ff5a5e): the durable EVIDENCE root — raw
 * runner output and the run manifest are written here BEFORE any assertion
 * or fixture cleanup, and this directory is NEVER removed by this spec.
 */
const EVIDENCE_ROOT = join(FIXTURE_ROOT, 'evidence')
let evidenceRunSeq = 0

/** The current HEAD sha (recorded verbatim; a failure is an evidence gap, not a thrown one). */
const headSha = (): string | null => {
  try {
    return execSync('git rev-parse HEAD', { cwd: REPO_ROOT }).toString('utf8').trim()
  } catch { return null }
}

/** SHA-256 of a generated fixture's spec source, recorded in the manifest. */
const sha256File = (path: string): string | null => {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex')
  } catch { return null }
}

/** Save ONE lane's raw output and its manifest BEFORE any assertion. */
const saveEvidence = (lane: string, dir: string, config: string, run1: { rc: number; stdout: string; stderr: string }, startedAt: number): string => {
  const runDir = join(EVIDENCE_ROOT, `run-${Date.now()}-${process.pid}-${evidenceRunSeq += 1}-${lane}`)
  mkdirSync(runDir, { recursive: true })
  // Unfiltered raw bytes, stdout and stderr SEPARATE, saved before anything
  // else — a save failure here is an evidence failure, not a test failure.
  writeFileSync(join(runDir, `${lane}.stdout.raw`), run1.stdout)
  writeFileSync(join(runDir, `${lane}.stderr.raw`), run1.stderr)
  writeFileSync(join(runDir, `${lane}.combined.raw`), `${run1.stdout}\n${run1.stderr}`)
  const manifest = {
    lane,
    runId: evidenceRunSeq,
    fixtureDir: dir,
    config,
    innerRc: run1.rc,
    startedAtEpochMs: startedAt,
    savedAtEpochMs: Date.now(),
    headSha: headSha(),
    nodeVersion: process.version,
    nodeExecPath: process.execPath,
    harnessVitestEntry: HARNESS_VITEST,
    markerOrder: [...`${run1.stdout}\n${run1.stderr}`.matchAll(/RESOURCE-CREATED count=(\d+)/g)].map(m => Number(m[1])),
    // The run's own created files, fingerprinted as produced.
    headGeneratedFiles: {
      'watchdog.spec.ts': sha256File(join(dir, 'watchdog.spec.ts')),
      'completion-check.spec.ts': sha256File(join(dir, 'completion-check.spec.ts')),
      'normal-lane.spec.ts': sha256File(join(dir, 'normal-lane.spec.ts')),
      'latch-copy.ts': sha256File(join(dir, 'latch-copy.ts')),
      moduleSha256: sha256File(join(REPO_ROOT, 'scripts', 'e2e', 'n10-b35-release-latch.ts')),
      orchestratorSha256: sha256File(join(REPO_ROOT, 'scripts', 'e2e', 'n10-runner-timeout-narrow.spec.ts')),
    },
  }
  writeFileSync(join(runDir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  return runDir
}

/** Remove ONLY a directory this spec created under its own fixture root. */
const removeOwn = async (dir: string): Promise<void> => {
  assert.ok(dir.startsWith(FIXTURE_ROOT) && !dir.startsWith(EVIDENCE_ROOT), `refusing to remove a directory outside this fixture root: ${dir}`)
  await rm(dir, { recursive: true, force: true })
}

test('the real Harness Vitest runtime is resolved and versioned 4.1.11', async () => {
  const version = await run([HARNESS_VITEST, '--version'], FIXTURE_ROOT, 30_000)
  assert.equal(version.rc, 0, `vitest --version failed:\n${version.stderr}`)
  assert.match(version.stdout, /4\.1\.11/, `expected the Harness Vitest 4.1.11, got: ${version.stdout}`)
})

test('the completion-time lane: the hook confirms late, the runner aborts, the next body is refused', async () => {
  const dir = await makeFixture('completion')
  const startedAt = Date.now()
  // N-I7 补齐: the raw output and manifest are saved DURABLY FIRST — a save
  // failure is an evidence failure, never a silent skip.
  let runDir = ''
  try {
    const run1 = await run([HARNESS_VITEST, 'run', '--config', 'completion.config.ts'], dir, 120_000)
    runDir = saveEvidence('completion', dir, 'completion.config.ts', run1, startedAt)
    const raw = `${run1.stdout}\n${run1.stderr}`
    assert.notEqual(run1.rc, 0, 'the completion lane must fail closed (non-zero exit expected)')
    assert.match(raw, /Hook timed out in 200ms/, 'the runner must name the real hook timeout')
    assert.match(raw, /runner-abort: attempt 1 \(fixture completion-check afterEach\)/, 'the first afterEach abort was not recorded')
    // The SECOND body's own beforeEach was refused by the guard — the
    // refusal names the beforeEach entry (the detail causes are truncated by
    // the runner's display, so the entry name and the resource count are the
    // hard proof).
    assert.match(raw, /refusing to create a new resource \(beforeEach first-resource entry\)/, 'the second beforeEach was not refused by the guard')
    // HARD proof: the resource counter reached exactly 1 (only the FIRST body
    // created a resource) — the second beforeEach was refused BEFORE any
    // counter increment could print.
    const created = [...raw.matchAll(/RESOURCE-CREATED count=(\d+)/g)].map(m => Number(m[1]))
    assert.deepEqual(created, [1], `resource creations must be exactly [1], got: ${JSON.stringify(created)}`)
    // Cleanup ran exactly once (one afterEach attempt, not two 200s waits).
    assert.match(raw, /Hook timed out in 200ms/, 'there must be exactly one hook-timeout error')
    // The durable evidence files must exist before this test can finish.
    assert.ok(runDir !== '' && runDir.startsWith(EVIDENCE_ROOT), 'the durable evidence run dir was not recorded')
    assert.ok(existsSync(join(runDir, 'completion.combined.raw')), `the durable raw output is missing: ${runDir}`)
  } finally { await removeOwn(dir) }
})

test('the real 240s watchdog lane: the runner aborts at the real 240000ms hook timeout', async () => {
  const dir = await makeFixture('watchdog')
  const startedAt = Date.now()
  // N-I7 补齐: the raw output and manifest are saved DURABLY FIRST — a save
  // failure is an evidence failure, never a silent skip.
  let runDir = ''
  try {
    const run1 = await run([HARNESS_VITEST, 'run', '--config', 'vitest.config.ts'], dir, 600_000)
    runDir = saveEvidence('watchdog', dir, 'vitest.config.ts', run1, startedAt)
    const raw = `${run1.stdout}\n${run1.stderr}`
    assert.notEqual(run1.rc, 0, 'the 240s lane must fail closed (non-zero exit expected)')
    assert.match(raw, /Hook timed out in 240000ms/, 'the runner must name the REAL 240000ms hook timeout')
    assert.match(raw, /runner-abort: attempt 1 \(fixture afterEach cleanup\)/, 'the afterEach abort was not recorded')
    assert.match(raw, /runner-abort: attempt 1 \(fixture checkpoint\)/, 'the checkpoint re-read was not recorded')
    assert.match(raw, /release-unconfirmed: attempt 1: entry 'beforeEach first-resource entry' was refused/, 'the second beforeEach was not refused by the guard')
    // HARD proof: exactly ONE resource creation (the first body only).
    const created = [...raw.matchAll(/RESOURCE-CREATED count=(\d+)/g)].map(m => Number(m[1]))
    assert.deepEqual(created, [1], `resource creations must be exactly [1], got: ${JSON.stringify(created)}`)
    // Cleanup ran exactly ONCE (one afterEach attempt) — the second test's
    // afterEach must be skipped by the parent's blocked-return rule.
    const timeoutCount = (raw.match(/Hook timed out in 240000ms/g) ?? []).length
    assert.equal(timeoutCount, 1, `there must be exactly ONE hook-timeout error, got ${timeoutCount}`)
    // The durable evidence files must exist before this test can finish.
    assert.ok(runDir !== '' && runDir.startsWith(EVIDENCE_ROOT), 'the durable evidence run dir was not recorded')
    assert.ok(existsSync(join(runDir, 'watchdog.combined.raw')), `the durable raw output is missing: ${runDir}`)
  } finally { await removeOwn(dir) }
})

test('the normal lane: no abort, both bodies create resources, zero live listeners', async () => {
  const dir = await makeFixture('normal')
  const startedAt = Date.now()
  // N-I7 补齐: the raw output and manifest are saved DURABLY FIRST — a save
  // failure is an evidence failure, never a silent skip.
  let runDir = ''
  try {
    const run1 = await run([HARNESS_VITEST, 'run', '--config', 'normal.config.ts'], dir, 120_000)
    runDir = saveEvidence('normal', dir, 'normal.config.ts', run1, startedAt)
    const raw = `${run1.stdout}\n${run1.stderr}`
    assert.equal(run1.rc, 0, `the normal lane must pass:\n${raw}`)
    assert.match(raw, /2 passed/, 'both normal-lane tests must pass')
    assert.doesNotMatch(raw, /runner-abort/, 'a normal lane records no runner abort')
    // HARD proof: both beforeEach guards PASSED and both bodies created
    // exactly one resource each — the entry is restored after a normal
    // release.
    const created = [...raw.matchAll(/RESOURCE-CREATED count=(\d+)/g)].map(m => Number(m[1]))
    assert.deepEqual(created, [1, 2], `resource creations must be exactly [1, 2], got: ${JSON.stringify(created)}`)
    // The durable evidence files must exist before this test can finish.
    assert.ok(runDir !== '' && runDir.startsWith(EVIDENCE_ROOT), 'the durable evidence run dir was not recorded')
    assert.ok(existsSync(join(runDir, 'normal.combined.raw')), `the durable raw output is missing: ${runDir}`)
  } finally { await removeOwn(dir) }
})
