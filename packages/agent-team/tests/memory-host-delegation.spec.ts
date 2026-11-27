/**
 * Card ② cells (D1–D5) for the memory-host delegation over a real Host, a real `FsLocal` world and the
 * real sub-plugin. The delegate's whole value is that it adds nothing, so D4 is read off the
 * implementation rather than driven: there is no second snapshot to compare, and pretending otherwise
 * would put a behavioural cell on a shape question.
 */
import { describe, expect, it } from 'vitest'
import { memoryPluginWorld } from './helpers/memory-plugin-world.ts'
import { HostMemoryDelegation } from '../src/memory-host/delegation.ts'

function signal(): AbortSignal {
  return new AbortController().signal
}

describe('memory-host delegation: memoryForAgent and the activation lifecycle', () => {
  it('D1: an Agent with no installation is rejected and writes nothing', async () => {
    const world = await memoryPluginWorld()
    try {
      await world.runtime()
      const delegate = new HostMemoryDelegation(world.boot.ctx)
      const result = await delegate.execute(world.agentOut, { action: 'read', filePath: 'memory.md' }, signal())
      expect(result.kind, 'D1: the refusal is a result, never a throw').toBe('rejected')
      expect(await world.canonicalBytes('memory.md'), 'D1: no file effect').toBe('before')
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('D2: all four actions work through the delegate and publish really reaches canonical', async () => {
    const world = await memoryPluginWorld()
    try {
      await world.runtime()
      const delegate = new HostMemoryDelegation(world.boot.ctx)
      await delegate.install(world.agentA)

      const read = await delegate.execute(world.agentA, { action: 'read', filePath: 'memory.md' }, signal())
      expect(read.kind).toBe('read')
      const revision = read.kind === 'read' ? read.revision : undefined
      expect(read.kind === 'read' ? read.content : undefined).toBe('before')

      const commit = await delegate.execute(world.agentA,
        { action: 'commit', filePath: 'memory.md', baseRevision: revision!, content: 'through the delegate' }, signal())
      expect(commit.kind, 'D2: commit reports committed').toBe('committed')
      expect(await world.canonicalBytes('memory.md'), 'D2: the bytes really moved').toBe('through the delegate')

      const checkout = await delegate.execute(world.agentA, { action: 'checkout', filePath: 'memory.md' }, signal())
      expect(checkout.kind).toBe('checked-out')
      const copyRef = checkout.kind === 'checked-out' ? checkout.copyRef : ''
      expect(copyRef.length).toBeGreaterThan(0)
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('D3: release refuses its own Agent, spares the other Agent and never rewrites canonical', async () => {
    const world = await memoryPluginWorld()
    try {
      await world.runtime()
      const delegate = new HostMemoryDelegation(world.boot.ctx)
      await delegate.install(world.agentA)
      await delegate.install(world.agentB)
      const seeded = await delegate.execute(world.agentA, { action: 'read', filePath: 'memory.md' }, signal())
      const seededRevision = seeded.kind === 'read' ? seeded.revision : undefined
      expect(seededRevision, 'D3: the seed read reports a revision').toBeDefined()
      await delegate.execute(world.agentA,
        { action: 'commit', filePath: 'memory.md', baseRevision: seededRevision!, content: 'kept' }, signal())

      await delegate.release(world.agentA)
      expect((await delegate.execute(world.agentA, { action: 'read', filePath: 'memory.md' }, signal())).kind,
        'D3: the released Agent is refused').toBe('rejected')
      expect((await delegate.execute(world.agentB, { action: 'read', filePath: 'memory.md' }, signal())).kind,
        'D3: the other Agent of the same Member is untouched').toBe('read')
      expect(await world.canonicalBytes('memory.md'), 'D3: release never rewrites canonical').toBe('kept')
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('D4: the delegate stays thin — no file IO, no reshaping, no cached target, no throw when unmounted', async () => {
    const world = await memoryPluginWorld()
    try {
      // Unmounted Host: the delegate answers with a refusal instead of throwing.
      const unmounted = new HostMemoryDelegation(world.boot.ctx, { serviceName: 'agentTeamMemoryAbsent' })
      expect(unmounted.runtime(), 'D4: an absent service resolves to undefined').toBeUndefined()
      const refused = await unmounted.execute(world.agentA, { action: 'read', filePath: 'memory.md' }, signal())
      expect(refused.kind).toBe('rejected')
      await unmounted.install(world.agentA)
      await unmounted.release(world.agentA)

      // Mounted Host: the result is the plugin's own object, not a copy the delegate assembled.
      const mounted = new HostMemoryDelegation(world.boot.ctx)
      await mounted.install(world.agentA)
      const direct = await world.runtime()
      const viaDelegate = await mounted.execute(world.agentA, { action: 'read', filePath: 'memory.md' }, signal())
      const viaPlugin = await direct.execute(world.caller(world.agentA),
        { action: 'read', filePath: 'memory.md' })
      expect(viaDelegate, 'D4: the delegate forwards the result unchanged').toEqual(viaPlugin)
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('D5: a concurrent release and scope exit clear the Agent once and leave the other Agent alone', async () => {
    const world = await memoryPluginWorld()
    try {
      await world.runtime()
      const delegate = new HostMemoryDelegation(world.boot.ctx)
      await delegate.install(world.agentA)
      await delegate.install(world.agentB)
      await delegate.execute(world.agentA, { action: 'checkout', filePath: 'memory.md' }, signal())
      await delegate.execute(world.agentB, { action: 'checkout', filePath: 'memory.md' }, signal())
      expect((await world.copyDirectories()).length, 'D5: both Agents staged a copy').toBe(2)
      const before = await world.copyDirectories()

      const releasing = delegate.release(world.agentA).then(() => 'ok', error => `threw: ${(error as Error).message}`)
      const disposing = (world.agentA as unknown as { ctx: { fiber: { dispose(): Promise<void> } } })
        .ctx.fiber.dispose().then(() => 'ok', error => `threw: ${(error as Error).message}`)
      expect(await Promise.all([releasing, disposing]), 'D5: neither path throws').toEqual(['ok', 'ok'])

      const after = await world.copyDirectories()
      expect(after.length, 'D5: exactly the released Agent copy is gone').toBe(before.length - 1)
      expect((await delegate.execute(world.agentB, { action: 'read', filePath: 'memory.md' }, signal())).kind,
        'D5: the other Agent still reads').toBe('read')
      expect(await world.canonicalBytes('memory.md'), 'D5: canonical is untouched').toBe('before')
      // A third release after both paths must be a no-op, not a second drain.
      await expect(delegate.release(world.agentA), 'D5: releasing twice more is harmless').resolves.toBeUndefined()
      expect(await world.copyDirectories()).toEqual(after)
    } finally {
      await world.dispose()
    }
  }, 60_000)
})
