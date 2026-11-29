/**
 * Card ③ lifecycle cells (P4–P7, P9) for the memory sub-plugin over a real `FsLocal` world.
 *
 * P4/P5 need a real publication window, so the world wraps the provider's own hooks
 * (`internals.inspectTemp` before publication, `writeText` after it). Both holds are bounded: a
 * cell that never reaches the window reports a named timeout, never a silent pass.
 */
import { describe, expect, it } from 'vitest'
import { memoryPluginWorld } from './helpers/memory-plugin-world.ts'
import type { PublicationHold, TeamMemoryRuntime } from './helpers/memory-plugin-world.ts'

/** A hold that never fills must fail the cell by name instead of hanging the run. */
async function bounded(promise: Promise<void>, message: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), 10_000)
  })
  try {
    await Promise.race([promise, deadline])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

describe('memory sub-plugin: withdrawal, release and close', () => {
  it('P4: a withdrawal before the publication checkpoint rejects and publishes nothing', async () => {
    const world = await memoryPluginWorld()
    const hold = await world.holdPublication()
    try {
      const plugin = await world.runtime()
      await plugin.install(world.agentA)
      const read = await plugin.execute(world.caller(world.agentA), { action: 'read', filePath: 'memory.md' })
      const revision = read.kind === 'read' ? read.revision : undefined
      const version = await world.canonicalVersion('memory.md')

      const writing = plugin.execute(world.caller(world.agentA), {
        action: 'commit', filePath: 'memory.md', baseRevision: revision!, content: 'controlled staging',
      })
      await bounded(hold.entered, 'P4: the commit never reached the provider pre-publication await')
      const staged = hold.staged()
      expect(staged).toBe('controlled staging')

      world.withdraw(world.agentA)
      hold.release()
      const result = await writing
      expect(result.kind).toBe('rejected')
      expect(await world.canonicalBytes('memory.md')).toBe('before')
      expect(await world.canonicalVersion('memory.md')).toBe(version)
    } finally {
      hold.release()
      await hold.restore()
      await world.dispose()
    }
  }, 60_000)

  /**
   * The two revocation paths the plugin forwards are different signals, and each needs its own cell:
   * P4 above aborts the port's `revoked`, this one aborts the installation's own signal. With the world handing the
   * caller a signal of its own, neither cell can be satisfied by the caller cancelling itself.
   */
  it('M14-1: the installation\'s own cancellation aborts an in-flight write, so the plugin forwards it', async () => {
    const world = await memoryPluginWorld()
    const hold = await world.holdPublication()
    try {
      const plugin = await world.runtime()
      const installation = await plugin.install(world.agentA)
      const read = await plugin.execute(world.caller(world.agentA), { action: 'read', filePath: 'memory.md' })
      const revision = read.kind === 'read' ? read.revision : undefined
      const version = await world.canonicalVersion('memory.md')

      const writing = plugin.execute(world.caller(world.agentA), {
        action: 'commit', filePath: 'memory.md', baseRevision: revision!, content: 'installation staged',
      })
      await bounded(hold.entered, 'M14-1: the commit never reached the provider pre-publication await')
      expect(hold.staged()).toBe('installation staged')

      // Only the installation is released: the caller's signal and the port's revocation stay clean, so
      // nothing but the plugin's own forwarding can abort this write. `release()` aborts that signal
      // synchronously, then drains — so it is started, never awaited, until the held write has settled.
      expect(world.signalOf(world.agentA).aborted, 'M14-1: the caller never cancelled').toBe(false)
      const releasing = installation.release()
      hold.release()
      const result = await writing
      await releasing
      expect(result.kind, 'M14-1: the released installation refuses the write').toBe('rejected')
      expect(await world.canonicalBytes('memory.md'), 'M14-1: nothing was published').toBe('before')
      expect(await world.canonicalVersion('memory.md'), 'M14-1: the file did not move').toBe(version)
    } finally {
      hold.release()
      await hold.restore()
      await world.dispose()
    }
  }, 60_000)

  it('P5: a withdrawal after the provider really published still reports committed', async () => {
    const world = await memoryPluginWorld()
    const hold = await world.holdAfterPublication()
    try {
      const plugin = await world.runtime()
      await plugin.install(world.agentA)
      const read = await plugin.execute(world.caller(world.agentA), { action: 'read', filePath: 'memory.md' })
      const revision = read.kind === 'read' ? read.revision : undefined

      const writing = plugin.execute(world.caller(world.agentA), {
        action: 'commit', filePath: 'memory.md', baseRevision: revision!, content: 'published before withdrawal',
      })
      await bounded(hold.entered, 'P5: the provider never published the controlled write')
      expect(hold.staged()).toBe('published before withdrawal')

      world.withdraw(world.agentA)
      hold.release()
      const result = await writing
      expect(result.kind).toBe('committed')
      expect(await world.canonicalBytes('memory.md')).toBe('published before withdrawal')
    } finally {
      hold.release()
      await hold.restore()
      await world.dispose()
    }
  }, 60_000)

  it('P6: release drains the exact Agent and deletes only that Agent copies', async () => {
    const world = await memoryPluginWorld()
    try {
      const plugin: TeamMemoryRuntime = await world.runtime()
      const installationA = await plugin.install(world.agentA)
      await plugin.install(world.agentB)
      const copyA = await plugin.execute(world.caller(world.agentA), { action: 'checkout', filePath: 'memory.md' })
      expect(copyA.kind).toBe('checked-out')
      const copyB = await plugin.execute(world.caller(world.agentB), { action: 'checkout', filePath: 'memory.md' })
      expect(copyB.kind).toBe('checked-out')
      const { writeFile } = await import('node:fs/promises')
      if (copyA.kind === 'checked-out') await writeFile(copyA.copyPath, 'copy-of-a')
      if (copyB.kind === 'checked-out') await writeFile(copyB.copyPath, 'copy-of-b')
      expect(await world.copyContents()).toEqual(['copy-of-a', 'copy-of-b'])

      world.withdraw(world.agentA)
      const releasing = installationA.release()
      // S5: the refusal and the abort both land before release's first await.
      expect(installationA.cancelled.aborted, 'P6: release aborts its own operation signal synchronously').toBe(true)
      await releasing

      expect((await plugin.execute(world.caller(world.agentA), { action: 'read', filePath: 'memory.md' })).kind)
        .toBe('rejected')
      // Exactly one Agent's copy is gone; the other Agent of the same Member keeps its own.
      expect(await world.copyContents()).toEqual(['copy-of-b'])
      expect(await world.canonicalBytes('memory.md')).toBe('before')
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('P7: close refuses everyone, is idempotent and leaves the canonical file alone', async () => {
    const world = await memoryPluginWorld()
    try {
      const plugin = await world.runtime()
      await plugin.install(world.agentA)
      await plugin.install(world.agentB)
      const version = await world.canonicalVersion('memory.md')
      await plugin.close()
      await expect(plugin.close()).resolves.toBeUndefined()
      expect((await plugin.execute(world.caller(world.agentA), { action: 'read', filePath: 'memory.md' })).kind)
        .toBe('rejected')
      expect((await plugin.execute(world.caller(world.agentB), { action: 'read', filePath: 'memory.md' })).kind)
        .toBe('rejected')
      expect(await world.canonicalBytes('memory.md')).toBe('before')
      expect(await world.canonicalVersion('memory.md')).toBe(version)
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('P9a: an execute without any installation is rejected', async () => {
    const world = await memoryPluginWorld()
    try {
      const plugin = await world.runtime()
      const result = await plugin.execute(world.caller(world.agentA), { action: 'read', filePath: 'memory.md' })
      expect(result.kind).toBe('rejected')
      expect(await world.canonicalBytes('memory.md')).toBe('before')
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('P9b: a bumped Session generation without a fresh install is rejected', async () => {
    const world = await memoryPluginWorld()
    try {
      const plugin = await world.runtime()
      await plugin.install(world.agentA)
      world.bumpGeneration(world.agentA)
      const result = await plugin.execute(world.caller(world.agentA), { action: 'read', filePath: 'memory.md' })
      expect(result.kind).toBe('rejected')
      expect(await world.canonicalBytes('memory.md')).toBe('before')
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('P10: release does not drop the canonical write protection while the exact scope is live', async () => {
    const world = await memoryPluginWorld()
    try {
      const plugin = await world.runtime()
      const installation = await plugin.install(world.agentA)
      // The plugin owns the install; the world installs nothing here, so a denial below is the
      // plugin's own protection and not a second registration of the test's making.
      expect(await world.writeDecision(world.agentA, 'memory.md')).toBe('deny')
      await installation.release()
      // The exact scope is still live, so the protection must still be there.
      expect(await world.writeDecision(world.agentA, 'memory.md')).toBe('deny')
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('P10 control: the decision instrument really distinguishes a live protection from none', async () => {
    const world = await memoryPluginWorld()
    try {
      // An Agent the plugin never installs: the only protection is the one this cell installs.
      expect(await world.writeDecision(world.agentOut, 'memory.md')).toBe('allow')
      const stop = world.installProtection(world.agentOut)
      expect(await world.writeDecision(world.agentOut, 'memory.md')).toBe('deny')
      stop()
      expect(await world.writeDecision(world.agentOut, 'memory.md')).toBe('allow')
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('P9: a spent installation releases its own Agent and never the Member successor', async () => {
    const world = await memoryPluginWorld()
    try {
      const plugin = await world.runtime()
      const installationA = await plugin.install(world.agentA)
      const installationB = await plugin.install(world.agentB)
      expect(installationA).not.toBe(installationB)
      await installationA.release()
      // Its own Agent is spent...
      expect((await plugin.execute(world.caller(world.agentA), { action: 'read', filePath: 'memory.md' })).kind)
        .toBe('rejected')
      // ...while the same Member's successor Agent keeps its own live resource.
      expect((await plugin.execute(world.caller(world.agentB), { action: 'read', filePath: 'memory.md' })).kind)
        .toBe('read')
      // Releasing the spent resource again must not reach the successor either.
      await installationA.release()
      expect((await plugin.execute(world.caller(world.agentB), { action: 'read', filePath: 'memory.md' })).kind)
        .toBe('read')
      // The successor's own resource still governs it, so a no-op release cannot pass here.
      await installationB.release()
      expect((await plugin.execute(world.caller(world.agentB), { action: 'read', filePath: 'memory.md' })).kind)
        .toBe('rejected')
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('S12: an Agent whose own scope exits without a release drains its copies before dispose returns', async () => {
    const world = await memoryPluginWorld()
    try {
      const plugin: TeamMemoryRuntime = await world.runtime()
      await plugin.install(world.agentA)
      await plugin.install(world.agentB)
      expect((await plugin.execute(world.caller(world.agentA), { action: 'checkout', filePath: 'memory.md' })).kind)
        .toBe('checked-out')
      expect((await plugin.execute(world.caller(world.agentB), { action: 'checkout', filePath: 'memory.md' })).kind)
        .toBe('checked-out')
      expect((await world.copyDirectories()).length, 'S12: both Agents staged one copy to begin with').toBe(2)

      // The exact Agent's own scope exits and nobody calls `release` for it.
      await (world.agentA as unknown as { ctx: { fiber: { dispose(): Promise<void> } } }).ctx.fiber.dispose()
      // Read with no sleep in between: a fire-and-forget drain would still show A's copy right here.
      expect((await world.copyDirectories()).length, 'S12: the exit drained its own copy before dispose returned').toBe(1)
      // The same Member's other Agent keeps its own resource (no over-draining).
      expect((await plugin.execute(world.caller(world.agentB), { action: 'read', filePath: 'memory.md' })).kind)
        .toBe('read')
      // The safety side is unchanged: the exited Agent cannot take a new step.
      expect((await plugin.execute(world.caller(world.agentA), { action: 'read', filePath: 'memory.md' })).kind)
        .toBe('rejected')
      expect(await world.canonicalBytes('memory.md')).toBe('before')
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('P6-2c: a step taken while release is in flight is refused by the release guard itself', async () => {
    const world = await memoryPluginWorld()
    let hold: PublicationHold | undefined
    let held: Promise<unknown> | undefined
    let releasing: Promise<void> | undefined
    try {
      const plugin: TeamMemoryRuntime = await world.runtime()
      const installation = await plugin.install(world.agentA)
      const read = await plugin.execute(world.caller(world.agentA), { action: 'read', filePath: 'memory.md' })
      const baseRevision = read.kind === 'read' ? read.revision : undefined

      // Release's first await is the files module's serial queue, so parking a real write at the
      // provider's pre-publication checkpoint parks release right after its synchronous
      // `#installations.delete`. That is a real window: no sleep stands in for it.
      hold = await world.holdPublication()
      held = plugin.execute(world.caller(world.agentA), {
        action: 'commit', filePath: 'memory.md', baseRevision: baseRevision!, content: 'held',
      }).catch(() => undefined)
      await bounded(hold.entered, 'P6-2c: the held write never reached the publication checkpoint')
      releasing = installation.release()

      const during = await plugin.execute(world.caller(world.agentA), { action: 'read', filePath: 'memory.md' })
        .then(
          result => ({ kind: result.kind, reason: 'reason' in result ? result.reason : '' }),
          (error: unknown) => ({ kind: `threw:${(error as Error).message}`, reason: '' }),
        )
      expect(during.kind, 'P6-2c: a step during release must settle as rejected, not throw').toBe('rejected')
      // The cause is the deletion that lands before release's first await. A cell reading only `kind`
      // cannot tell this refusal from the release-abort one, so this one reads the reason itself.
      expect(during.reason, 'P6-2c: the refusal is the release guard, not the installation abort')
        .toBe('this Agent has no active memory installation')

      expect(await world.canonicalBytes('memory.md')).toBe('before')
    } finally {
      // A red assertion has to red as an assertion: the hold is released and the parked work is
      // settled here, so a failing cell cannot report a timeout from its own cleanup instead.
      hold?.release()
      await Promise.allSettled([held, releasing].filter((pending): pending is Promise<unknown> => pending !== undefined))
      await world.dispose()
    }
  }, 60_000)

  it('P10-2: an exact Agent scope exit drops its own write protection and never another Agent\'s', async () => {
    const world = await memoryPluginWorld()
    try {
      const plugin: TeamMemoryRuntime = await world.runtime()
      await plugin.install(world.agentA)
      await plugin.install(world.agentB)
      // Reverse anchor: the protection is real before the exit, so "allow afterwards" cannot be
      // satisfied by a world that never protected anything. This half is the cell's denominator.
      expect(await world.writeDecision(world.agentA, 'memory.md'), 'P10-2: protected while its scope is live').toBe('deny')
      expect(await world.writeDecision(world.agentB, 'memory.md'), 'P10-2: the same Member\'s other Agent is protected').toBe('deny')

      await (world.agentA as unknown as { ctx: { fiber: { dispose(): Promise<void> } } }).ctx.fiber.dispose()

      // A direct write is the observable: the plugin's own hook is gone, so nothing denies it.
      expect(await world.writeDecision(world.agentA, 'memory.md'), 'P10-2: the exit removed the exact Agent\'s own hook').toBe('allow')
      // Withdrawal is per exact Agent, so the same Member's other Agent keeps its own protection.
      expect(await world.writeDecision(world.agentB, 'memory.md'), 'P10-2: and never the other Agent of the same Member').toBe('deny')
    } finally {
      await world.dispose()
    }
  }, 60_000)
})
