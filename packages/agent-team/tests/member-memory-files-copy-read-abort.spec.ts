import { afterEach, expect, it, vi } from 'vitest'
import { FsError } from '@deepseek-ai/dsh-fs'
import type { FsTarget } from '@deepseek-ai/dsh-fs'
import { memoryFilesWorld } from './helpers/private-memory-files-world.ts'
import type { MemoryFilesWorld } from './helpers/private-memory-files-world.ts'
import type { MemoryFileOwner } from '../src/memory/member-memory-files.ts'

/**
 * The copy-read face of `publish`: a publication cancelled while the working
 * copy is being read must be reported as not having happened, while a real IO
 * failure stays unknown even when the owner happens to be aborted at the same
 * moment.
 *
 * The seam is the Module's own awaited read, not a hook inside the kernel read:
 * the spy resolves as soon as the Module is inside `readText` for the working
 * copy and hands the real provider only the arguments the Module passed. The
 * cancelled case therefore gets its `FS_ABORTED` from the provider itself (the
 * signal it was given is already aborted), never from reading successfully and
 * letting the recovered-after fence reject afterwards.
 */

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

interface CopyReadWindow {
  readonly opened: Promise<void>
  readonly abort: (reason: string) => void
  readonly owner: MemoryFileOwner
  release(): void
  copyReads(): number
  providerCode(): string | undefined
  writeCalls(): readonly string[]
  restore(): void
}

/**
 * Holds the Module inside its working-copy read. `failure` replaces the real
 * provider's answer with a test-owned IO fault, which is an input to the
 * error-classification contract, not a claim that a disk fault was produced.
 */
async function copyReadWindow(
  w: MemoryFilesWorld,
  failure?: { readonly message: string },
): Promise<CopyReadWindow> {
  const fs = w.boot.ctx.fs
  const copies = await fs.resolve(w.copiesRoot)
  const realRead = fs.readText.bind(fs)
  const realWrite = fs.writeText.bind(fs)
  const opened = Promise.withResolvers<void>()
  const released = Promise.withResolvers<void>()
  const controller = new AbortController()
  let reads = 0
  let code: string | undefined
  const reading = vi.spyOn(fs, 'readText').mockImplementation(async (target: FsTarget, signal?: AbortSignal) => {
    if (!fs.contains(copies, target)) return await realRead(target, signal)
    reads += 1
    opened.resolve()
    await released.promise
    if (failure !== undefined) throw new FsError(failure.message, 'FS_IO_ERROR')
    try {
      return await realRead(target, signal)
    } catch (error) {
      code = error instanceof FsError ? error.code : undefined
      throw error
    }
  })
  const writes: string[] = []
  const writing = vi.spyOn(fs, 'writeText').mockImplementation(async (...args) => {
    writes.push(args[0].displayPath)
    return await realWrite(...args)
  })
  return {
    opened: opened.promise,
    abort: reason => controller.abort(reason),
    owner: { ...w.useA, signal: controller.signal },
    release: () => released.resolve(),
    copyReads: () => reads,
    providerCode: () => code,
    writeCalls: () => writes,
    restore: () => {
      released.resolve()
      reading.mockRestore()
      writing.mockRestore()
    },
  }
}

it('reports a copy read the provider aborted as rejected, not as an unknown publication', async () => {
  const w = await world()
  const copy = await w.files.checkout('memory.md', w.useA)
  await w.boot.ctx.fs.writeText(await w.boot.ctx.fs.resolve(copy.copyPath), 'edited in the working copy')
  const window = await copyReadWindow(w)
  const operation = w.files.publish(copy.copyRef, window.owner)
  try {
    await window.opened
    window.abort('the copy read was cancelled')
    window.release()
    const result = await operation
    expect(window.providerCode(), 'the real provider aborted the read itself').toBe('FS_ABORTED')
    expect(window.copyReads(), 'the publication read the working copy exactly once').toBe(1)
    expect(result, 'a cancelled copy read did not publish anything')
      .toEqual({ kind: 'rejected', reason: 'read aborted' })
    expect(window.writeCalls(), 'the canonical writer never started').toEqual([])
    expect(await w.bytes()).toBe('base')
  } finally {
    window.restore()
    await operation.catch(() => {})
  }
}, 60_000)

it('publishes through the same read window when nobody cancels it', async () => {
  const w = await world()
  const copy = await w.files.checkout('memory.md', w.useA)
  await w.boot.ctx.fs.writeText(await w.boot.ctx.fs.resolve(copy.copyPath), 'edited in the working copy')
  const window = await copyReadWindow(w)
  const operation = w.files.publish(copy.copyRef, window.owner)
  try {
    await window.opened
    window.release()
    const result = await operation
    expect(window.copyReads()).toBe(1)
    expect(window.providerCode(), 'the real provider returned the copy content').toBeUndefined()
    expect(result.kind).toBe('committed')
    expect(window.writeCalls()).toHaveLength(1)
    expect(await w.bytes()).toBe('edited in the working copy')
  } finally {
    window.restore()
    await operation.catch(() => {})
  }
}, 60_000)

it('keeps a real IO failure unknown even when the owner is aborted at the same moment', async () => {
  const w = await world()
  const copy = await w.files.checkout('memory.md', w.useA)
  await w.boot.ctx.fs.writeText(await w.boot.ctx.fs.resolve(copy.copyPath), 'edited in the working copy')
  const window = await copyReadWindow(w, { message: 'the disk went away' })
  const operation = w.files.publish(copy.copyRef, window.owner)
  try {
    await window.opened
    window.abort('the owner was revoked while the read failed')
    window.release()
    const result = await operation
    expect(window.copyReads()).toBe(1)
    expect(result, 'a determined IO failure is never reclassified by the owner state')
      .toEqual({ kind: 'failed', code: 'FS_IO_ERROR', effect: 'unknown', reason: 'the disk went away' })
    expect(window.writeCalls(), 'the canonical writer never started').toEqual([])
    expect(await w.bytes()).toBe('base')
  } finally {
    window.restore()
    await operation.catch(() => {})
  }
}, 60_000)
