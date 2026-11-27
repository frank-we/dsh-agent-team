import { afterEach, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { memoryFilesWorld } from './helpers/private-memory-files-world.ts'
import type { MemoryFilesWorld } from './helpers/private-memory-files-world.ts'

const mkdirHold = vi.hoisted(() => ({
  root: undefined as string | undefined,
  dirs: [] as string[],
  entered: undefined as (() => void) | undefined,
  release: undefined as Promise<void> | undefined,
}))
vi.mock('node:fs/promises', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return { ...real, mkdir: async (...args: Parameters<typeof real.mkdir>) => {
    const result = await real.mkdir(...args)
    const path = typeof args[0] === 'string' ? args[0] : ''
    const root = mkdirHold.root
    if (root !== undefined && path.startsWith(`${root}/`) && path.slice(root.length + 1).startsWith('copy-')) {
      mkdirHold.dirs.push(path)
      if (mkdirHold.entered !== undefined && mkdirHold.release !== undefined) {
        mkdirHold.entered()
        await mkdirHold.release
      }
    }
    return result
  } }
})

const worlds: MemoryFilesWorld[] = []
afterEach(async () => {
  mkdirHold.root = undefined
  mkdirHold.dirs = []
  mkdirHold.entered = undefined
  mkdirHold.release = undefined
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
  it(`checkout starts no copy resolve once its owner left during mkdir (${withdraw})`, async () => {
    const w = await world()
    const fs = w.boot.ctx.fs
    const copiesRootTarget = await fs.resolve(w.copiesRoot)
    mkdirHold.root = w.copiesRoot
    const entered = Promise.withResolvers<void>()
    const hold = Promise.withResolvers<void>()
    mkdirHold.entered = () => entered.resolve()
    mkdirHold.release = hold.promise
    const realResolve = fs.resolve.bind(fs)
    let copyResolves = 0
    const resolving = vi.spyOn(fs, 'resolve').mockImplementation(async (...args) => {
      const target = await realResolve(...args)
      if (fs.contains(copiesRootTarget, target)) copyResolves += 1
      return target
    })
    const operation = w.files.checkout('memory.md', w.useA).then(
      value => ({ kind: 'returned' as const, value }),
      error => ({ kind: 'error' as const, message: String(error) }))
    let cleanup: Promise<void> | undefined
    try {
      await entered.promise
      if (withdraw) cleanup = w.files.release(w.useA.agent)
      hold.resolve()
      const result = await operation
      await cleanup
      expect(result.kind).toBe(withdraw ? 'error' : 'returned')
      expect(copyResolves, 'a released owner starts no copy resolve after its mkdir returned').toBe(withdraw ? 0 : 1)
      expect(mkdirHold.dirs.length, 'the copy directory was really created before the window').toBe(1)
      expect(existsSync(mkdirHold.dirs[0]!), 'a copy created inside the window is still cleaned').toBe(!withdraw)
      expect(await w.bytes()).toBe('base')
    } finally {
      hold.resolve()
      await operation
      await cleanup
      resolving.mockRestore()
      mkdirHold.entered = undefined
      mkdirHold.release = undefined
      mkdirHold.root = undefined
    }
  }, 60_000)
}

for (const withdraw of [false, true]) {
  it(`publish starts no copy read once its ref died during canonical resolve (${withdraw})`, async () => {
    const w = await world()
    const copy = await w.files.checkout('memory.md', w.useA)
    const fs = w.boot.ctx.fs
    const copiesRootTarget = await fs.resolve(w.copiesRoot)
    const entered = Promise.withResolvers<void>()
    const hold = Promise.withResolvers<void>()
    const realResolve = fs.resolve.bind(fs)
    const resolving = vi.spyOn(fs, 'resolve').mockImplementation(async (...args) => {
      const target = await realResolve(...args)
      if (fs.contains(copiesRootTarget, target)) return target
      entered.resolve()
      await hold.promise
      return target
    })
    const realRead = fs.readText.bind(fs)
    let copyReads = 0
    const reading = vi.spyOn(fs, 'readText').mockImplementation(async (...args) => {
      if (fs.contains(copiesRootTarget, args[0])) copyReads += 1
      return realRead(...args)
    })
    const operation = w.files.publish(copy.copyRef, w.useA)
    let cleanup: Promise<void> | undefined
    try {
      await entered.promise
      if (withdraw) cleanup = w.files.release(w.useA.agent)
      hold.resolve()
      const result = await operation
      await cleanup
      expect(result.kind).toBe(withdraw ? 'rejected' : 'committed')
      expect(copyReads, 'a dead ref starts no copy read after canonical resolution').toBe(withdraw ? 0 : 1)
      expect(existsSync(copy.copyPath), 'a copy released inside the window is still cleaned').toBe(!withdraw)
      expect(await w.bytes()).toBe('base')
    } finally {
      hold.resolve()
      await operation
      await cleanup
      resolving.mockRestore()
      reading.mockRestore()
    }
  }, 60_000)
}
