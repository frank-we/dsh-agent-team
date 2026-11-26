import { afterEach, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { FsError } from '@deepseek-ai/dsh-fs'
import { memoryFilesWorld } from './helpers/private-memory-files-world.ts'
import type { MemoryFilesWorld } from './helpers/private-memory-files-world.ts'

const worlds: MemoryFilesWorld[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const w of worlds.splice(0).reverse()) await w.dispose()
})
async function world() {
  const w = await memoryFilesWorld()
  worlds.push(w)
  await w.files.read('memory.md', w.useA)
  return w
}

for (const withdraw of [false, true]) {
  it(`held real read returns only while its exact owner is current (${withdraw})`, async () => {
    const w = await world()
    const fs = w.boot.ctx.fs
    const real = fs.readText.bind(fs)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const reading = vi.spyOn(fs, 'readText').mockImplementation(async (...args) => {
      const content = await real(...args)
      entered.resolve()
      await release.promise
      return content
    })
    const operation = w.files.read('memory.md', w.useA)
    const settled = operation.then(value => ({ kind: 'returned' as const, value }),
      error => ({ kind: 'error' as const, message: String(error) }))
    try {
      await entered.promise
      if (withdraw) w.valid.a = false
      release.resolve()
      const result = await settled
      expect(result.kind).toBe(withdraw ? 'error' : 'returned')
      if (result.kind === 'returned') expect(result.value.content).toBe('base')
      expect(await w.bytes()).toBe('base')
    } finally {
      release.resolve()
      await settled
      reading.mockRestore()
    }
  })
}

for (const action of ['release', 'dispose'] as const) {
  it(`${action} fences and cleans a copy while checkout is already writing`, async () => {
    const w = await world()
    const fs = w.boot.ctx.fs
    const real = fs.writeText.bind(fs)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let copyPath = ''
    const writing = vi.spyOn(fs, 'writeText').mockImplementation(async (...args) => {
      const outcome = await real(...args)
      copyPath = fs.processPath(args[0])
      entered.resolve()
      await release.promise
      return outcome
    })
    const operation = w.files.checkout('memory.md', w.useA)
    const settled = operation.then(value => ({ kind: 'returned' as const, value }),
      error => ({ kind: 'error' as const, message: String(error) }))
    let cleanup: Promise<void> | undefined
    try {
      await entered.promise
      expect(existsSync(copyPath), 'the real copy was written before cleanup began').toBe(true)
      cleanup = action === 'release' ? w.files.release(w.useA.agent) : w.files.dispose()
      release.resolve()
      const result = await settled
      await cleanup
      expect(result.kind, 'cleanup cannot publish a new usable copy ref').toBe('error')
      expect(existsSync(copyPath), 'cleanup owns in-flight copies as well as registered refs').toBe(false)
      expect(await w.bytes()).toBe('base')
    } finally {
      release.resolve()
      await settled
      await cleanup
      writing.mockRestore()
    }
  })
}

it('keeps the matched successful checkout and cleans only its Agent after completion', async () => {
  const w = await world()
  const copyA = await w.files.checkout('memory.md', w.useA)
  const copyB = await w.files.checkout('memory.md', w.useB)
  expect(existsSync(copyA.copyPath)).toBe(true)
  expect(existsSync(copyB.copyPath)).toBe(true)
  await w.files.release(w.useA.agent)
  expect(existsSync(copyA.copyPath)).toBe(false)
  expect(existsSync(copyB.copyPath)).toBe(true)
  expect((await w.files.publish(copyA.copyRef, w.useA)).kind).toBe('rejected')
  expect((await w.files.publish(copyB.copyRef, w.useB)).kind).toBe('committed')
})

it('fences a commit whose owner is released while its own resolve is held', async () => {
  const w = await world()
  const base = await w.files.read('memory.md', w.useA)
  const fs = w.boot.ctx.fs
  const realResolve = fs.resolve.bind(fs)
  const entered = Promise.withResolvers<void>()
  const hold = Promise.withResolvers<void>()
  const resolving = vi.spyOn(fs, 'resolve').mockImplementation(async (...args) => {
    const target = await realResolve(...args)
    entered.resolve()
    await hold.promise
    return target
  })
  const writing = vi.spyOn(fs, 'writeText')
  const operation = w.files.commit({ filePath: 'memory.md', baseRevision: base.revision, content: 'after release' }, w.useA)
  let releasing: Promise<void> | undefined
  try {
    await entered.promise
    releasing = w.files.release(w.useA.agent)
    hold.resolve()
    expect((await operation).kind, 'a release inside the window is not rescued by the caller').toBe('rejected')
    await releasing
    expect(writing, 'the released Agent never reaches a canonical writer').not.toHaveBeenCalled()
    expect(await w.bytes()).toBe('base')
  } finally {
    hold.resolve()
    await operation.catch(() => {})
    await releasing
    resolving.mockRestore()
    writing.mockRestore()
  }
}, 60_000)

it('hands a copy directory created before registration to its owner', async () => {
  const w = await world()
  const fs = w.boot.ctx.fs
  const realWrite = fs.writeText.bind(fs)
  let copyPath = ''
  const failing = vi.spyOn(fs, 'writeText').mockImplementation(async (...args) => {
    copyPath = fs.processPath(args[0])
    await realWrite(...args)
    throw new FsError('copy publication failed', 'FS_IO_ERROR')
  })
  try {
    await expect(w.files.checkout('memory.md', w.useA)).rejects.toThrow()
    expect(copyPath.endsWith('/content'), 'the copy file was created before the failure').toBe(true)
    expect(existsSync(dirname(copyPath)), 'the failed directory stays on the owned ledger').toBe(true)
    await w.files.release(w.useA.agent)
    expect(existsSync(dirname(copyPath)), 'an owner must clean a directory created before registration').toBe(false)
    expect(await w.bytes()).toBe('base')
  } finally {
    failing.mockRestore()
  }
}, 60_000)

it('starts no further read step once the owner leaves during a held read', async () => {
  const w = await world()
  const fs = w.boot.ctx.fs
  const realRead = fs.readText.bind(fs)
  const realStat = fs.stat.bind(fs)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let stats = 0
  const counting = vi.spyOn(fs, 'stat').mockImplementation(async (...args) => {
    stats += 1
    return await realStat(...args)
  })
  const reading = vi.spyOn(fs, 'readText').mockImplementation(async (...args) => {
    const content = await realRead(...args)
    entered.resolve()
    await release.promise
    return content
  })
  const operation = w.files.read('memory.md', w.useA).then(
    value => ({ kind: 'returned' as const, value }),
    error => ({ kind: 'error' as const, message: String(error) }))
  try {
    await entered.promise
    expect(stats, 'the read observed the file once before its content arrived').toBe(1)
    w.valid.a = false
    release.resolve()
    expect((await operation).kind, 'a withdrawn owner never receives the content').toBe('error')
    expect(stats, 'no further stat runs once the owner is gone').toBe(1)
  } finally {
    release.resolve()
    await operation
    counting.mockRestore()
    reading.mockRestore()
  }
}, 60_000)
