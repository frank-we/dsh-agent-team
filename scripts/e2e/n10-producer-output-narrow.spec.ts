/**
 * N-3a minimal self-check (ar 6657 / mi 6661): `spawnB35` captures the SAME
 * child's complete, unfiltered original output and only after the child's
 * stdio has fully closed (`close`, never `exit` alone) can the final output be
 * read as complete. Fixtures are this spec's OWN short-lived plain processes
 * through the SAME `spawnB35` — no installed composition, no browser, no AI.
 *
 * Evidence class: CHILD-OUTPUT CAPTURE only. This is NOT a ②
 * writer/checkpoint fault evidence source; no assertion here may be cited as
 * the ② real EACCES/checkpoint causality, and no test ever reads another
 * child's cache as a same-run log.
 *
 * Run: `node --import tsx --test scripts/e2e/n10-producer-output-narrow.spec.ts`
 * (the filename avoids `-b35` so the browser renderer never picks it up).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { killWithSigkill, spawnB35 } from './n10-b35-support.ts'

let dir: string | undefined

// 中 = E4 B8 AD, 文 = E6 96 87 — each written so a character straddles chunks.
const REPORT = JSON.stringify({ ok: true, role: 'output-fixture' })

test.before(async () => {
  // Inside this worktree on purpose: the fixture children inherit the same
  // `--import tsx` launcher as the real ones, which resolves from the repo's
  // own node_modules. The directory is removed in test.after.
  dir = await mkdtemp(join(fileURLToPath(new URL('../../', import.meta.url)), '.scratch', 'n10-producer-output-narrow-'))
  const writeScript = async (name: string, body: string): Promise<void> => {
    await writeFile(join(dir!, name), body)
  }
  await writeScript('report-and-more.mjs', [
    `process.stdout.write(${JSON.stringify(REPORT)} + '\\n')`,
    `process.stdout.write('AFTER-REPORT-')`,
    `process.stdout.write(Buffer.from([0xe4, 0xb8]))`,
    `process.stdout.write(Buffer.from([0xad, 0xe6]))`,
    `process.stdout.write(Buffer.from([0x96, 0x87]))`,
    `process.stdout.write('\\nSTDOUT-TAIL\\n')`,
    `process.stderr.write('STDERR-')`,
    `process.stderr.write(Buffer.from([0xe4, 0xb8]))`,
    `process.stderr.write(Buffer.from([0xad, 0xe6]))`,
    `process.stderr.write(Buffer.from([0x96, 0x87]))`,
    `process.stderr.write('-STDERR-TAIL')`,
  ].join('\n'))
  await writeScript('nonzero.mjs', [
    `process.stdout.write(${JSON.stringify(REPORT)} + '\\n')`,
    `process.stderr.write('FAILED-ON-PURPOSE')`,
    `process.exit(3)`,
  ].join('\n'))
  await writeScript('hold-for-kill.mjs', [
    `process.stdout.write(${JSON.stringify(REPORT)} + '\\n')`,
    `process.stdout.write('BEFORE-KILL\\n')`,
    `process.stderr.write('READY')`,
    `setInterval(() => {}, 1000)`,
  ].join('\n'))
  await writeScript('no-report.mjs', [
    `process.stdout.write('NOT-A-REPORT\\n')`,
    `process.stderr.write('NOISY')`,
  ].join('\n'))
})

test.after(async () => {
  if (dir !== undefined) await rm(dir, { recursive: true, force: true })
})

test('the same child yields its full stdout/stderr only after close, byte-exact across chunk-split UTF-8', async () => {
  assert.ok(dir !== undefined)
  const child = spawnB35(join(dir, 'report-and-more.mjs'), {}, dir)
  // The first stdout line is still the JSON report, unchanged.
  assert.deepEqual(await child.report, { ok: true, role: 'output-fixture' })
  assert.deepEqual(await child.exit, { code: 0, signal: null })
  await child.closed
  // Everything after the report line survived, in order, with the multibyte
  // characters that were split across raw byte chunks intact.
  assert.equal(await child.stdout(),
    `${REPORT}\nAFTER-REPORT-中文\nSTDOUT-TAIL\n`)
  assert.equal(child.stderr(), 'STDERR-中文-STDERR-TAIL')
})

test('a non-zero exit still exposes the complete output after close', async () => {
  assert.ok(dir !== undefined)
  const child = spawnB35(join(dir, 'nonzero.mjs'), {}, dir)
  assert.deepEqual(await child.report, { ok: true, role: 'output-fixture' })
  assert.deepEqual(await child.exit, { code: 3, signal: null })
  await child.closed
  assert.equal(await child.stdout(), `${REPORT}\n`)
  assert.equal(child.stderr(), 'FAILED-ON-PURPOSE')
})

test('after a real SIGKILL the already-written bytes are the final output, nothing invented', async () => {
  assert.ok(dir !== undefined)
  const child = spawnB35(join(dir, 'hold-for-kill.mjs'), {}, dir)
  assert.deepEqual(await child.report, { ok: true, role: 'output-fixture' })
  // The fixture announces on stderr that its writes are done, so the kill
  // cannot race the fixture itself; this is fixture coordination, not a sleep
  // guess about output completeness.
  const deadline = Date.now() + 5_000
  while (!child.stderr().includes('READY')) {
    assert.ok(Date.now() < deadline, 'the hold fixture never announced readiness')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  const killed = await killWithSigkill(child.child)
  assert.deepEqual(killed, { code: null, signal: 'SIGKILL' })
  assert.deepEqual(await child.exit, { code: null, signal: 'SIGKILL' })
  await child.closed
  // Exactly the bytes the child wrote survive; nothing is appended or patched.
  assert.equal(await child.stdout(), `${REPORT}\nBEFORE-KILL\n`)
  assert.equal(child.stderr(), 'READY')
})

test('a child without a report line keeps the original failure semantics, output still readable', async () => {
  assert.ok(dir !== undefined)
  const child = spawnB35(join(dir, 'no-report.mjs'), {}, dir)
  // Original semantics: the parser sees a first line that is not JSON and
  // rejects as a bad report line, before the exit even lands.
  await assert.rejects(child.report, /bad report line: NOT-A-REPORT/)
  await child.closed
  assert.equal(await child.stdout(), 'NOT-A-REPORT\n')
  assert.equal(child.stderr(), 'NOISY')
})

test('a missing script keeps the original node-level failure: real exit, real stderr, nothing fabricated', async () => {
  assert.ok(dir !== undefined)
  const child = spawnB35(join(dir, 'missing-script.mjs'), {}, dir)
  // Original semantics: node itself boots and exits 1 — this is not a spawn-level
  // error, so the report rejects with the real exit and the real stderr stands.
  await assert.rejects(child.report, /child exited before report \(code=1 signal=null\)/)
  await child.closed
  assert.equal(await child.stdout(), '')
  assert.ok(child.stderr().includes('ERR_MODULE_NOT_FOUND'))
})
