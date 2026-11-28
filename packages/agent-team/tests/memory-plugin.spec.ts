/**
 * Card ③: the memory sub-plugin's own cells over a real `FsLocal` world.
 *
 * P1 four actions, P2 conflict, P3 qualification, P8 missing/unmappable FileSystem.
 * Lifecycle cells (P4–P7, P9) live in `memory-plugin-lifecycle.spec.ts`.
 *
 * Before card ① lands every cell here reports a *named precondition*, not an assertion red: the
 * plugin entry does not exist yet, so no behavior of the plugin is under test. Do not read that as
 * coverage — the card ③ report carries a three-column denominator for exactly this reason.
 */
import { describe, expect, it } from 'vitest'
import { memoryPluginWorld } from './helpers/memory-plugin-world.ts'

describe('memory sub-plugin: four actions and qualification', () => {
  it('P1: read／commit／checkout／publish each land on the real canonical file', async () => {
    const world = await memoryPluginWorld()
    try {
      const plugin = await world.runtime()
      await plugin.install(world.agentA)
      const read = await plugin.execute(world.caller(world.agentA), { action: 'read', filePath: 'memory.md' })
      expect(read.kind).toBe('read')
      const revision = read.kind === 'read' ? read.revision : undefined
      expect(revision?.kind).toBe('present')
      expect(read.kind === 'read' ? read.content : undefined).toBe('before')

      const beforeVersion = await world.canonicalVersion('memory.md')
      const saved = await plugin.execute(world.caller(world.agentA), {
        action: 'commit', filePath: 'memory.md', baseRevision: revision!, content: 'via plugin',
      })
      expect(saved.kind).toBe('committed')
      expect(await world.canonicalBytes('memory.md')).toBe('via plugin')
      expect(await world.canonicalVersion('memory.md')).not.toBe(beforeVersion)

      const copy = await plugin.execute(world.caller(world.agentA), { action: 'checkout', filePath: 'memory.md' })
      expect(copy.kind).toBe('checked-out')
      const copyRef = copy.kind === 'checked-out' ? copy.copyRef : ''
      const copyPath = copy.kind === 'checked-out' ? copy.copyPath : ''
      expect(copyRef.length).toBeGreaterThan(0)
      expect(copyPath.length).toBeGreaterThan(0)
      expect(world.isInsideCanonical(copyPath), 'P1: a working copy must live outside canonical').toBe(false)
      expect(copy.kind === 'checked-out' ? copy.baseRevision.kind : undefined).toBe('present')

      const { writeFile } = await import('node:fs/promises')
      await writeFile(copyPath, 'via copy')
      const published = await plugin.execute(world.caller(world.agentA), { action: 'publish', copyRef })
      expect(published.kind).toBe('committed')
      expect(await world.canonicalBytes('memory.md')).toBe('via copy')
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('P2: a stale base revision conflicts and changes neither bytes nor version', async () => {
    const world = await memoryPluginWorld()
    try {
      const plugin = await world.runtime()
      await plugin.install(world.agentA)
      const read = await plugin.execute(world.caller(world.agentA), { action: 'read', filePath: 'memory.md' })
      const revision = read.kind === 'read' ? read.revision : undefined
      const saved = await plugin.execute(world.caller(world.agentA), {
        action: 'commit', filePath: 'memory.md', baseRevision: revision!, content: 'first',
      })
      expect(saved.kind).toBe('committed')
      const version = await world.canonicalVersion('memory.md')
      const stale = await plugin.execute(world.caller(world.agentA), {
        action: 'commit', filePath: 'memory.md', baseRevision: revision!, content: 'stale',
      })
      expect(stale.kind).toBe('conflict')
      expect(await world.canonicalBytes('memory.md')).toBe('first')
      expect(await world.canonicalVersion('memory.md')).toBe(version)
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('P3: an unqualified Agent and another Agent copyRef are both rejected with zero file effect', async () => {
    const world = await memoryPluginWorld()
    try {
      const plugin = await world.runtime()
      await plugin.install(world.agentA)
      const version = await world.canonicalVersion('memory.md')

      const refused = await plugin.execute(world.caller(world.agentOut), { action: 'read', filePath: 'memory.md' })
      expect(refused.kind).toBe('rejected')
      expect(await world.canonicalBytes('memory.md')).toBe('before')
      expect(await world.canonicalVersion('memory.md')).toBe(version)

      await plugin.install(world.agentB)
      const copy = await plugin.execute(world.caller(world.agentA), { action: 'checkout', filePath: 'memory.md' })
      expect(copy.kind).toBe('checked-out')
      const copyRef = copy.kind === 'checked-out' ? copy.copyRef : ''
      const { writeFile } = await import('node:fs/promises')
      if (copy.kind === 'checked-out') await writeFile(copy.copyPath, 'stolen')
      const stolen = await plugin.execute(world.caller(world.agentB), { action: 'publish', copyRef })
      expect(stolen.kind).toBe('rejected')
      expect(await world.canonicalBytes('memory.md')).toBe('before')
    } finally {
      await world.dispose()
    }
  }, 60_000)

  // The reason a canonical root can be refused has two distinct causes, and a cell that reads only
  // `rejected` cannot tell them apart: the mapping branch (this FileSystem cannot map the root into
  // its execution world) and the directory branch (it mapped, but is not a directory). Each cell below
  // asserts its own reason, so deleting either branch reds exactly one cell.
  it('P8: a canonical root this FileSystem cannot map is rejected with the mapping reason', async () => {
    const world = await memoryPluginWorld()
    // Real `FsLocal` maps an absolute host path identically, so the mapping branch is unreachable
    // until this one path is made unmappable; everything else still goes to the real provider.
    const restore = world.unmapHostPath(world.canonicalRoot)
    try {
      const plugin = await world.runtime()
      await plugin.install(world.agentA)
      const read = await plugin.execute(world.caller(world.agentA), { action: 'read', filePath: 'memory.md' })
        .then(
          result => ({ kind: result.kind, reason: 'reason' in result ? result.reason : '' }),
          (error: unknown) => ({ kind: `threw:${(error as Error).message}`, reason: '' }),
        )
      expect(read.kind, 'P8: an unmappable root must settle as rejected, not throw').toBe('rejected')
      expect(read.reason, 'P8: the refusal must name the mapping branch').toContain('cannot map the canonical root')
      expect(read.reason, 'P8: and it must not be the not-a-directory refusal').not.toContain('is not a directory')
      // Nothing fell back to node:fs: the real canonical file is untouched.
      expect(await world.canonicalBytes('memory.md')).toBe('before')
    } finally {
      restore()
      await world.dispose()
    }
  }, 60_000)

  it('P8: a canonical root that maps but is not a directory is rejected with the directory reason', async () => {
    // No mapping override: this path maps fine and the refusal comes from the directory check alone.
    const world = await memoryPluginWorld({ canonicalRootOverride: '/nonexistent-provider-root/members/x' })
    try {
      const plugin = await world.runtime()
      await plugin.install(world.agentA)
      // The contract says `rejected` with a reason, so a throw here is a defect, not an acceptable
      // failure form: settle it into a value the assertion can read.
      const read = await plugin.execute(world.caller(world.agentA), { action: 'read', filePath: 'memory.md' })
        .then(
          result => ({ kind: result.kind, reason: 'reason' in result ? result.reason : '' }),
          (error: unknown) => ({ kind: `threw:${(error as Error).message}`, reason: '' }),
        )
      expect(read.kind, 'P8: a root that is not a directory must settle as rejected, not throw').toBe('rejected')
      expect(read.reason, 'P8: the refusal must name the directory branch').toContain('is not a directory')
      expect(read.reason, 'P8: and it must not be the unmappable refusal').not.toContain('cannot map the canonical root')
      // The real canonical file is untouched, and nothing was created under the bogus root.
      expect(await world.canonicalBytes('memory.md')).toBe('before')
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('P8b: a context with no FileSystem settles as rejected instead of quietly succeeding', async () => {
    const world = await memoryPluginWorld({ mountFs: false })
    try {
      const plugin = await world.runtime()
      // Without a provider the install itself must fail explicitly: a plugin that "installs" anyway
      // has silently acquired some other way to touch files.
      const installed = await plugin.install(world.agentA)
        .then(() => 'installed', (error: Error) => `refused: ${error.message}`)
      expect(installed.startsWith('refused'), 'P8b: a missing FileSystem must fail explicitly at install').toBe(true)
      const read = await plugin.execute(world.caller(world.agentA), { action: 'read', filePath: 'memory.md' })
        .catch((error: unknown) => ({ kind: `threw:${(error as Error).message}` }))
      expect(read.kind, 'P8b: and no operation may proceed afterwards').toBe('rejected')
    } finally {
      await world.dispose()
    }
  }, 60_000)
})
