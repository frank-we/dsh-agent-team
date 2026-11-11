/**
 * N-4a minimal self-check (ar 6768 / mi dispatch): the script staging owner's
 * own capabilities, exercised by calling the REAL `createB35ScriptStaging` —
 * no parent wiring, no installed window, no scan of the system tmp.
 *
 * Fixture discipline: every directory enumerated here is a fixture parent this
 * spec created itself; the 389 unknown-ownership historical directories are
 * never touched and never counted.
 *
 * Run: `node --import tsx --test scripts/e2e/n10-script-staging-narrow.spec.ts`
 * (the filename avoids `-b35` so the browser renderer never picks it up).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createB35ScriptStaging } from './n10-b35-support.ts'

let fixtureRoot: string | undefined

test.before(async () => {
  fixtureRoot = await mkdtemp(join(tmpdir(), 'n10-script-staging-narrow-'))
})

test.after(async () => {
  // Only this spec's own fixture root is removed; nothing else is ever touched.
  if (fixtureRoot !== undefined) await rm(fixtureRoot, { recursive: true, force: true })
})

const exclusiveParent = async (name: string): Promise<string> => {
  const parent = join(fixtureRoot!, name)
  await mkdir(parent)
  return parent
}

test('one owner, many creations: original format, distinct roots, attribution before content', async () => {
  const parent = await exclusiveParent('create-many')
  const staging = createB35ScriptStaging(parent)
  const first = await staging.scriptFile([{ text: 'one' }])
  const second = await staging.scriptFile([{ text: 'two' }, { hold: true }])
  assert.notEqual(first, second)
  assert.equal(basename(first), 'script.json')
  assert.equal(basename(second), 'script.json')
  assert.ok(first.startsWith(join(parent, 'dsh-n10-b35-script-')))
  assert.ok(second.startsWith(join(parent, 'dsh-n10-b35-script-')))
  // The file format is the original one: the exact JSON of the entries.
  assert.equal(await readFile(first, 'utf8'), JSON.stringify([{ text: 'one' }]))
  assert.equal(await readFile(second, 'utf8'), JSON.stringify([{ text: 'two' }, { hold: true }]))
  await staging.dispose()
  await assert.rejects(stat(first), /ENOENT/)
  await assert.rejects(stat(second), /ENOENT/)
  // A second dispose on the emptied owner is a no-op.
  await staging.dispose()
})

test('dispose removes only its own registered roots: unregistered prefix dir and another owner survive', async () => {
  const parent = await exclusiveParent('ownership')
  const ownerA = createB35ScriptStaging(parent)
  const ownerB = createB35ScriptStaging(parent)
  const rootA = await ownerA.scriptFile([{ text: 'owned by A' }])
  const rootB = await ownerB.scriptFile([{ text: 'owned by B' }])
  // An unregistered same-prefix leftover this test created itself.
  const unregistered = await mkdtemp(join(parent, 'dsh-n10-b35-script-'))
  await writeFile(join(unregistered, 'someones-old-file.txt'), 'not mine')
  await ownerA.dispose()
  await assert.rejects(stat(rootA), /ENOENT/)
  // The roots are directories; `rootB` names the script FILE inside its root.
  const rootBDir = dirname(rootB)
  assert.equal(await stat(rootBDir).then(() => true, () => false), true, 'another owner’s root must survive')
  const stillThere = await readdir(parent)
  assert.ok(stillThere.includes(basename(unregistered)), 'the unregistered same-prefix dir must survive')
  assert.ok(stillThere.includes(basename(rootBDir)), 'another owner’s root must survive')
  // Cleanup of what THIS test created: the other owner and the unregistered dir.
  await ownerB.dispose()
  await rm(unregistered, { recursive: true, force: true })
})

test('a serialization failure throws the original error and its established root is still cleaned', async () => {
  const parent = await exclusiveParent('write-failure')
  const staging = createB35ScriptStaging(parent)
  const hostile = [{ get text(): string { throw new Error('serialization exploded') } }]
  // The root was created and registered BEFORE the content serialization ran,
  // so the thrown original error must not orphan it.
  await assert.rejects(staging.scriptFile(hostile), /serialization exploded/)
  const left = await readdir(parent)
  assert.equal(left.length, 1, 'exactly the established root remains after the failed create')
  await staging.dispose()
  const after = await readdir(parent)
  assert.equal(after.length, 0, 'dispose removes the root a failed create left behind')
})

test('a removal failure is reported per root without skipping the others', async () => {
  const parent = await exclusiveParent('partial-failure')
  const staging = createB35ScriptStaging(parent)
  const keep = await staging.scriptFile([{ text: 'survives' }])
  const doomed = await staging.scriptFile([{ text: 'unremovable' }])
  // The registered root is the DIRECTORY containing the script file.
  const doomedDir = dirname(doomed)
  // Deterministic removal failure on POSIX: the root directory is made
  // read-only while a nested file is still inside it.
  await writeFile(join(doomedDir, 'child.txt'), 'held')
  await chmod(doomedDir, 0o500)
  try {
    await assert.rejects(staging.dispose(), AggregateError)
  } finally {
    await chmod(doomedDir, 0o700)
  }
  // The failed root stays registered and is named; the successful one is gone.
  await assert.rejects(stat(keep), /ENOENT/)
  await stat(doomedDir) // still there
  await staging.dispose() // now it can be removed
  await assert.rejects(stat(doomedDir), /ENOENT/)
})
