import { afterEach, expect, it, vi } from 'vitest'
import { memoryFilesWorld } from './helpers/private-memory-files-world.ts'
import type { MemoryFilesWorld } from './helpers/private-memory-files-world.ts'

const worlds: MemoryFilesWorld[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const w of worlds.splice(0).reverse()) await w.dispose()
})

/**
 * The window this pins is the one between a recovered effect and the next one: the metadata read
 * completes, the step re-checks the owner, and only then may the content read start. A lease
 * withdrawn in a microtask during that re-check must leave the content read unstarted; the control
 * cell keeps the lease and must read exactly once.
 */
for (const withdraw of [false, true]) {
  it(`starts no new read after a microtask withdraws its owner (${withdraw})`, async () => {
    const w = await memoryFilesWorld()
    worlds.push(w)
    await w.files.read('memory.md', w.useA)
    const fs = w.boot.ctx.fs
    const realStat = fs.stat.bind(fs)
    const realRead = fs.readText.bind(fs)
    let metadataDone = false
    let queued = false
    let totalReads = 0
    let readsAfterWithdrawal = 0
    const stats = vi.spyOn(fs, 'stat').mockImplementation(async (...args) => {
      const result = await realStat(...args)
      metadataDone = true
      return result
    })
    const reads = vi.spyOn(fs, 'readText').mockImplementation(async (...args) => {
      totalReads += 1
      if (!w.valid.a) readsAfterWithdrawal += 1
      return realRead(...args)
    })
    const owner = { ...w.useA, assertCurrent() {
      w.useA.assertCurrent()
      if (withdraw && metadataDone && !queued) {
        queued = true
        queueMicrotask(() => { w.valid.a = false })
      }
    } }
    try {
      const result = await w.files.read('memory.md', owner).then(
        value => ({ kind: 'returned' as const, value }),
        error => ({ kind: 'error' as const, message: String(error) }))
      expect(result.kind).toBe(withdraw ? 'error' : 'returned')
      expect(readsAfterWithdrawal, 'a revoked owner starts no new read effect').toBe(0)
      if (!withdraw) {
        expect(totalReads).toBe(1)
        expect(result.kind === 'returned' && result.value.content === 'base').toBe(true)
      }
    } finally {
      stats.mockRestore()
      reads.mockRestore()
    }
  })
}
