/**
 * Card 184 / Story 33: per-file independence of the canonical private memory.
 *
 * The same-file version boundary — one committed writer with the loser as a
 * stale conflict (`member-memory-files.spec.ts:22-64`) and the absent-notes
 * `FS_NOT_OBSERVED` branch (`member-memory-files.spec.ts:147-163`) — is cited
 * from that spec, not re-run here. This file adds only what no existing cell
 * reads: two DIFFERENT files committing concurrently each commit once, and a
 * commit to one file leaves the other file's revision verbatim unchanged.
 * The module serializes every operation through one queue, so "per file" is
 * a property of the version accounting, not of the scheduling — these cells
 * pin exactly that accounting.
 */
import { afterEach, expect, it } from 'vitest'
import { isDeepStrictEqual } from 'node:util'
import { memoryFilesWorld } from './helpers/private-memory-files-world.ts'
import type { MemoryFilesWorld } from './helpers/private-memory-files-world.ts'
import type { MemoryFileRevision } from '../src/memory/member-memory-files.ts'

const worlds: MemoryFilesWorld[] = []
afterEach(async () => {
  for (const world of worlds.splice(0).reverse()) await world.dispose()
})

async function world(): Promise<MemoryFilesWorld> {
  const built = await memoryFilesWorld()
  worlds.push(built)
  return built
}

const versionOf = (revision: MemoryFileRevision): string => {
  if (revision.kind !== 'present') throw new Error('fixture: the file was expected to be present')
  return revision.version
}

it('commits concurrent writes to two different files once each, with both contents landing', async () => {
  const w = await world()
  const notesTarget = await w.boot.ctx.fs.resolve(`${w.canonicalRoot}/notes/topic.md`)
  const memory = await w.files.read('memory.md', w.useA)
  const notes = await w.files.read('notes/topic.md', w.useB)
  const outcomes = await Promise.all([
    w.files.commit({ filePath: 'memory.md', baseRevision: memory.revision, content: 'A memory line' }, w.useA),
    w.files.commit({ filePath: 'notes/topic.md', baseRevision: notes.revision, content: 'B notes line' }, w.useB),
  ])
  expect(outcomes[0]!.kind, 'the memory.md commit of the concurrent pair committed').toBe('committed')
  expect(outcomes[1]!.kind, 'the notes commit of the concurrent pair committed').toBe('committed')
  expect(await w.bytes(), 'the memory.md content is exactly what A submitted').toBe('A memory line')
  expect(await w.boot.ctx.fs.readText(notesTarget), 'the notes content is exactly what B submitted').toBe('B notes line')
}, 60_000)

it('a memory.md commit leaves the notes revision verbatim unchanged', async () => {
  const w = await world()
  const notesBefore = await w.files.read('notes/topic.md', w.useB)
  const memoryBefore = await w.files.read('memory.md', w.useA)
  const outcome = await w.files.commit(
    { filePath: 'memory.md', baseRevision: memoryBefore.revision, content: 'A2' }, w.useA)
  expect(outcome.kind, 'the memory.md commit committed').toBe('committed')
  const notesAfter = await w.files.read('notes/topic.md', w.useB)
  expect(notesAfter.revision, 'the other file\'s revision did not move').toEqual(notesBefore.revision)
  // The untouched revision still works as the notes CAS base: the version fence
  // of a file the writer never touched must still admit its own next writer.
  const notesOutcome = await w.files.commit(
    { filePath: 'notes/topic.md', baseRevision: notesAfter.revision, content: 'B2' }, w.useB)
  expect(notesOutcome.kind, 'the untouched file\'s revision still admits its own commit').toBe('committed')
}, 60_000)

it('a notes commit leaves the memory.md revision verbatim unchanged', async () => {
  const w = await world()
  const memoryBefore = await w.files.read('memory.md', w.useA)
  const notesBefore = await w.files.read('notes/topic.md', w.useB)
  const outcome = await w.files.commit(
    { filePath: 'notes/topic.md', baseRevision: notesBefore.revision, content: 'B1' }, w.useB)
  expect(outcome.kind, 'the notes commit committed').toBe('committed')
  const memoryAfter = await w.files.read('memory.md', w.useA)
  expect(memoryAfter.revision, 'the other file\'s revision did not move').toEqual(memoryBefore.revision)
}, 60_000)

it('after both files have committed, the two revisions are not one shared ledger', async () => {
  const w = await world()
  const memoryBefore = await w.files.read('memory.md', w.useA)
  const notesBefore = await w.files.read('notes/topic.md', w.useB)
  const memoryOutcome = await w.files.commit(
    { filePath: 'memory.md', baseRevision: memoryBefore.revision, content: 'A3' }, w.useA)
  const notesOutcome = await w.files.commit(
    { filePath: 'notes/topic.md', baseRevision: notesBefore.revision, content: 'B3' }, w.useB)
  expect(memoryOutcome.kind, 'the memory.md commit committed').toBe('committed')
  expect(notesOutcome.kind, 'the notes commit committed').toBe('committed')
  const memoryAfter = await w.files.read('memory.md', w.useA)
  const notesAfter = await w.files.read('notes/topic.md', w.useB)
  expect(memoryAfter.revision, 'memory.md sits at the version its own commit produced')
    .toEqual({ kind: 'present', version: (memoryOutcome as { newRevision: string }).newRevision })
  expect(notesAfter.revision, 'notes/topic.md sits at the version its own commit produced')
    .toEqual({ kind: 'present', version: (notesOutcome as { newRevision: string }).newRevision })
  expect(isDeepStrictEqual(memoryAfter.revision, notesAfter.revision),
    'the two files keep distinct revisions instead of one shared version').toBe(false)
}, 60_000)
