import { afterEach, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { FsError } from '@deepseek-ai/dsh-fs'
import { memoryFilesWorld } from './helpers/private-memory-files-world.ts'
import type { MemoryFilesWorld } from './helpers/private-memory-files-world.ts'

const worlds: MemoryFilesWorld[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const world of worlds.splice(0).reverse()) await world.dispose()
})

async function world(): Promise<MemoryFilesWorld> {
  const built = await memoryFilesWorld()
  worlds.push(built)
  return built
}

it('uses actual read versions for CAS, copies and a visible retry', async () => {
  const w = await world()
  const a = await w.files.read('memory.md', w.useA)
  const b = await w.files.read('memory.md', w.useB)
  expect(a.revision).toEqual(b.revision)
  const intents: unknown[] = []
  const realWrite = w.boot.ctx.fs.writeText.bind(w.boot.ctx.fs)
  const spying = vi.spyOn(w.boot.ctx.fs, 'writeText').mockImplementation(async (...args) => {
    intents.push(args[2])
    return await realWrite(...args)
  })
  const outcomes = await Promise.all([
    w.files.commit({ filePath: 'memory.md', baseRevision: a.revision, content: 'first' }, w.useA),
    w.files.commit({ filePath: 'memory.md', baseRevision: b.revision, content: 'second' }, w.useB),
  ])
  spying.mockRestore()
  expect(intents, 'both writers carried the version they had read').toEqual([
    { kind: 'replaceIfVersion', version: String((a.revision as { version: string }).version) },
    { kind: 'replaceIfVersion', version: String((b.revision as { version: string }).version) },
  ])
  expect(outcomes.filter(value => value.kind === 'committed')).toHaveLength(1)
  expect(outcomes.filter(value => value.kind === 'conflict')).toHaveLength(1)
  expect(await w.bytes()).toBe(outcomes[0]!.kind === 'committed' ? 'first' : 'second')
  const fresh = await w.files.read('memory.md', w.useB)
  expect((await w.files.commit({ filePath: 'memory.md', baseRevision: fresh.revision, content: 'retry' }, w.useB)).kind)
    .toBe('committed')
  const copy = await w.files.checkout('memory.md', w.useA)
  await promisify(execFile)(process.execPath, ['-e',
    "require('node:fs').writeFileSync(process.argv[1], 'batch')", copy.copyPath])
  expect(await readFile(copy.copyPath, 'utf8')).toBe('batch')
  expect(await w.bytes()).toBe('retry')
  expect((await w.files.publish(copy.copyRef, w.useB)).kind).toBe('rejected')
  const movedOwner = { ...w.useA, binding: { ...w.useA.binding, generation: w.useA.binding.generation + 1 } }
  expect((await w.files.publish(copy.copyRef, movedOwner)).kind).toBe('rejected')
  const before = await w.files.read('memory.md', w.useA)
  await w.files.commit({ filePath: 'memory.md', baseRevision: before.revision, content: 'moved' }, w.useB)
  expect((await w.files.publish(copy.copyRef, w.useA)).kind).toBe('conflict')
  expect(await w.bytes()).toBe('moved')
  const newCopy = await w.files.checkout('memory.md', w.useA)
  await w.boot.ctx.fs.writeText(await w.boot.ctx.fs.resolve(newCopy.copyPath), 'published')
  expect((await w.files.publish(newCopy.copyRef, w.useA)).kind).toBe('committed')
  expect(await w.bytes()).toBe('published')
}, 60_000)

it('rechecks a withdrawn owner after a real held resolve before invoking a writer', async () => {
  const w = await world()
  const base = await w.files.read('memory.md', w.useA)
  const realResolve = w.boot.ctx.fs.resolve.bind(w.boot.ctx.fs)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let hold = true
  const resolving = vi.spyOn(w.boot.ctx.fs, 'resolve').mockImplementation(async (...args) => {
    const target = await realResolve(...args)
    if (hold) {
      hold = false
      entered.resolve()
      await release.promise
    }
    return target
  })
  const writing = vi.spyOn(w.boot.ctx.fs, 'writeText')
  const operation = w.files.commit({ filePath: 'memory.md', baseRevision: base.revision, content: 'must not land' }, w.useA)
  try {
    await entered.promise
    w.valid.a = false
    release.resolve()
    expect((await operation).kind).toBe('rejected')
    expect(writing).not.toHaveBeenCalled()
    expect(await w.bytes()).toBe('base')
  } finally {
    release.resolve()
    await operation.catch(() => {})
    resolving.mockRestore()
    writing.mockRestore()
  }
}, 60_000)

it('reports a real write followed by IO failure as unknown, never conflict or zero change', async () => {
  const w = await world()
  const base = await w.files.read('memory.md', w.useA)
  const realWrite = w.boot.ctx.fs.writeText.bind(w.boot.ctx.fs)
  const failure = vi.spyOn(w.boot.ctx.fs, 'writeText').mockImplementation(async (...args) => {
    await realWrite(...args)
    throw new FsError('test failure after actual publication', 'FS_IO_ERROR')
  })
  try {
    expect(await w.files.commit({ filePath: 'memory.md', baseRevision: base.revision, content: 'actually landed' }, w.useA))
      .toMatchObject({ kind: 'failed', code: 'FS_IO_ERROR', effect: 'unknown' })
    expect(await w.bytes()).toBe('actually landed')
  } finally {
    failure.mockRestore()
  }
}, 60_000)

it('never pairs old content with a new version, and retries a drifted read exactly once', async () => {
  const w = await world()
  const fs = w.boot.ctx.fs
  const realRead = fs.readText.bind(fs)
  let reads = 0
  const drifting = vi.spyOn(fs, 'readText').mockImplementation(async (...args) => {
    reads += 1
    const stale = await realRead(...args)
    if (reads === 1) await fs.writeText(w.target, 'written during the read')
    return stale
  })
  try {
    const read = await w.files.read('memory.md', w.useA)
    expect(reads, 'the drifted read was repeated exactly once').toBe(2)
    expect(read.content).toBe('written during the read')
    expect(read.revision).toEqual({ kind: 'present', version: String((await w.info())!.version) })
  } finally {
    drifting.mockRestore()
  }
  const alwaysDrifting = vi.spyOn(fs, 'readText').mockImplementation(async (...args) => {
    const stale = await realRead(...args)
    await fs.writeText(w.target, `${stale}!`)
    return stale
  })
  try {
    await expect(w.files.read('memory.md', w.useA)).rejects.toThrow(/changed while it was being read/)
  } finally {
    alwaysDrifting.mockRestore()
  }
}, 60_000)

it('creates an absent notes file once and reports the loser as a stale conflict', async () => {
  const w = await world()
  const absentA = await w.files.read('notes/topic.md', w.useA)
  const absentB = await w.files.read('notes/topic.md', w.useB)
  expect(absentA.revision).toEqual({ kind: 'absent' })
  expect(absentA.content).toBeUndefined()
  const outcomes = await Promise.all([
    w.files.commit({ filePath: 'notes/topic.md', baseRevision: absentA.revision, content: 'A' }, w.useA),
    w.files.commit({ filePath: 'notes/topic.md', baseRevision: absentB.revision, content: 'B' }, w.useB),
  ])
  expect(outcomes.filter(value => value.kind === 'committed')).toHaveLength(1)
  expect(outcomes.filter(value => value.kind === 'conflict')).toEqual([{ kind: 'conflict', code: 'FS_NOT_OBSERVED' }])
  const notesTarget = await w.boot.ctx.fs.resolve(`${w.canonicalRoot}/notes/topic.md`)
  expect(await w.boot.ctx.fs.readText(notesTarget)).toBe(outcomes[0]!.kind === 'committed' ? 'A' : 'B')
  const present = await w.files.read('notes/topic.md', w.useA)
  expect((await w.files.commit({ filePath: 'notes/topic.md', baseRevision: present.revision, content: 'C' }, w.useA)).kind)
    .toBe('committed')
  expect(await w.boot.ctx.fs.readText(notesTarget)).toBe('C')
  const absentCopy = await w.files.checkout('notes/other.md', w.useA)
  expect(absentCopy.baseRevision, 'an absent target keeps an absent base').toEqual({ kind: 'absent' })
  expect(await readFile(absentCopy.copyPath, 'utf8'), 'an absent target copies as empty').toBe('')
  await w.boot.ctx.fs.writeText(await w.boot.ctx.fs.resolve(absentCopy.copyPath), 'created from a copy')
  expect((await w.files.publish(absentCopy.copyRef, w.useA)).kind, 'publishing an absent base creates the file').toBe('committed')
  expect(await w.files.read('notes/other.md', w.useA)).toMatchObject({ content: 'created from a copy' })
}, 60_000)

it('drops only the released Agent copies, drains a held writer on dispose, and rejects a pre-aborted owner', async () => {
  const w = await world()
  const copyA = await w.files.checkout('memory.md', w.useA)
  const copyB = await w.files.checkout('memory.md', w.useB)
  expect(existsSync(copyA.copyPath)).toBe(true)
  expect(existsSync(copyB.copyPath)).toBe(true)
  await w.files.release(w.useA.agent)
  expect(existsSync(copyA.copyPath), 'the released Agent copy is gone').toBe(false)
  expect(existsSync(copyB.copyPath), 'the other Agent copy stays').toBe(true)
  expect((await w.files.publish(copyA.copyRef, w.useA)).kind).toBe('rejected')
  await w.boot.ctx.fs.writeText(await w.boot.ctx.fs.resolve(copyB.copyPath), 'from B')
  expect((await w.files.publish(copyB.copyRef, w.useB)).kind).toBe('committed')
  expect(await w.bytes()).toBe('from B')

  const base = await w.files.read('memory.md', w.useB)
  const realWrite = w.boot.ctx.fs.writeText.bind(w.boot.ctx.fs)
  const entered = Promise.withResolvers<void>()
  const hold = Promise.withResolvers<void>()
  let held = true
  const holding = vi.spyOn(w.boot.ctx.fs, 'writeText').mockImplementation(async (...args) => {
    const outcome = await realWrite(...args)
    if (held) {
      held = false
      entered.resolve()
      await hold.promise
    }
    return outcome
  })
  const writing = w.files.commit({ filePath: 'memory.md', baseRevision: base.revision, content: 'drained' }, w.useB)
  let disposed = false
  try {
    await entered.promise
    const closing = w.files.dispose().then(() => { disposed = true })
    await Promise.resolve()
    expect(disposed, 'dispose waits for the held writer').toBe(false)
    hold.resolve()
    await writing
    await closing
    expect(disposed).toBe(true)
    expect(await w.bytes()).toBe('drained')
  } finally {
    hold.resolve()
    await writing.catch(() => {})
    holding.mockRestore()
  }

}, 60_000)

it('rejects a pre-aborted owner before any writer runs', async () => {
  const w = await world()
  const base = await w.files.read('memory.md', w.useA)
  const aborted = new AbortController()
  aborted.abort()
  const preAborted = { ...w.useA, signal: aborted.signal }
  const writing = vi.spyOn(w.boot.ctx.fs, 'writeText')
  try {
    expect((await w.files.commit({ filePath: 'memory.md', baseRevision: base.revision, content: 'never' }, preAborted)).kind)
      .toBe('rejected')
    expect(writing, 'a pre-aborted owner never reaches a writer').not.toHaveBeenCalled()
    expect(await w.bytes()).toBe('base')
  } finally {
    writing.mockRestore()
  }
}, 60_000)
