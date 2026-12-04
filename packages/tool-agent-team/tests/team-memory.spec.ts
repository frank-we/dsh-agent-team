import { afterEach, describe, expect, it } from 'vitest'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { AGENT_TEAM_PRESET_MARKER } from '@contexera/dsh-agent-team/host'
import { memoryPluginWorld } from '../../agent-team/tests/helpers/memory-plugin-world.ts'
import { cleanups } from '../../agent-team/tests/helpers/member-harness.ts'
import { renderText, teamTools } from './render-text.ts'

/**
 * The tool is the model-visible half of the private-memory contract, so these cells drive the real
 * definition against the real Host with the real sub-plugin mounted: a stubbed host would prove the
 * forwarding shape and nothing about what the model is actually told.
 */

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

function tool(): ToolDefinition {
  const definition = teamTools().get('team_memory')
  if (definition === undefined) throw new Error('team_memory is not registered by the package index')
  return definition
}

function call(args: Record<string, unknown>, agent: unknown): Promise<unknown> {
  return tool().execute(args, { agent, callId: `call:${crypto.randomUUID()}`, signal: new AbortController().signal } as never)
}

describe('team_memory: four actions, honest results, strict entry', () => {
  it('T1: all four actions run through the Host and normalize to the contract union', async () => {
    const world = await memoryPluginWorld()
    cleanups.push(() => world.dispose())
    const runtime = await world.runtime()
    // The activation that would normally install this Agent ran before the plugin was mounted here.
    await runtime.install(world.agentA)

    const read = await call({ action: 'read', filePath: 'memory.md' }, world.agentA) as { kind: string; revision?: string; content?: string }
    expect(read.kind, 'T1: read normalizes').toBe('read')
    expect(read.revision, 'T1: read carries the real revision').toBeDefined()
    expect(read.content).toBe('before')

    const commit = await call({ action: 'commit', filePath: 'memory.md', baseVersion: read.revision, content: 'from the tool' }, world.agentA) as { kind: string; newRevision?: string }
    expect(commit.kind, 'T1: commit normalizes').toBe('committed')
    expect(commit.newRevision).toBeDefined()
    expect(await world.canonicalBytes('memory.md'), 'T1: the bytes really moved').toBe('from the tool')

    const checkout = await call({ action: 'checkout', filePath: 'memory.md' }, world.agentA) as { kind: string; copyRef?: string; copyPath?: string }
    expect(checkout.kind, 'T1: checkout normalizes').toBe('checked-out')
    expect(checkout.copyRef).toBeDefined()
    expect(checkout.copyPath).toBeDefined()
    const definition = tool()
    const checkoutText = renderText(definition, { action: 'checkout', filePath: 'memory.md' }, checkout)

    // Nothing wrote between checkout and publish, so a conflict here would be a defect, not a race.
    const publishArgs = { action: 'publish', copyRef: checkout.copyRef }
    const publish = await call(publishArgs, world.agentA) as { kind: string; newRevision?: string }
    expect(publish.kind, 'T1: an untouched copy publishes as committed').toBe('committed')
    expect(publish.newRevision).toBeDefined()
    const publishText = renderText(definition, publishArgs, publish)
    expect(await world.canonicalBytes('memory.md'), 'T1: publish moved the copy content into canonical').toBe('from the tool')

    // The other half, kept separate so neither path can hide behind the other: a real advance between
    // checkout and publish must conflict and must leave canonical alone.
    const stale = await call({ action: 'checkout', filePath: 'memory.md' }, world.agentA) as { copyRef?: string }
    const advanced = await call({ action: 'commit', filePath: 'memory.md', baseVersion: (await call({ action: 'read', filePath: 'memory.md' }, world.agentA) as { revision?: string }).revision, content: 'advanced elsewhere' }, world.agentA) as { kind: string }
    expect(advanced.kind).toBe('committed')
    expect(stale.copyRef).toBeDefined()
    const conflictArgs = { action: 'publish', copyRef: stale.copyRef }
    const conflicted = await call(conflictArgs, world.agentA) as { kind: string }
    expect(conflicted.kind, 'T1: a copy overtaken by another commit conflicts').toBe('conflict')
    const conflictText = renderText(definition, conflictArgs, conflicted)
    expect(await world.canonicalBytes('memory.md'), 'T1: a conflict leaves canonical alone').toBe('advanced elsewhere')

    if (process.env.RE2_142_READINGS === '1') console.info('RE2_142_READINGS', JSON.stringify({
      sampledAt: new Date().toISOString(), checkout, checkoutText, publishArgs, publish, publishText,
      conflictArgs, conflicted, conflictText, canonicalAfterConflict: await world.canonicalBytes('memory.md'),
    }))
    expect.soft(checkoutText, 'T1-U: real checkout is not durable memory').toContain('not durable memory')
    expect.soft(checkoutText, 'T1-U: durability requires explicit publish').toContain('until you explicitly publish')
    expect.soft(checkoutText).toContain(checkout.copyRef!)
    expect.soft(checkoutText).toContain(checkout.copyPath!)
    expect.soft(checkoutText).not.toContain('Committed')
    expect.soft(publishText, 'T1-P: real publish identifies the request copy').toContain(checkout.copyRef!)
    expect.soft(publishText).toContain('canonical private-memory file')
    expect.soft(publishText).toContain('Committed')
    expect.soft(publishText).toContain(publish.newRevision!)
    expect.soft(publishText).not.toContain('undefined')
    expect.soft(conflictText, 'T1-S: real conflict identifies the stale request copy').toContain(stale.copyRef!)
    expect.soft(conflictText).toContain('canonical private-memory file')
    expect.soft(conflictText).toContain('since checkout')
    expect.soft(conflictText).toContain('Conflict')
    expect.soft(conflictText).toContain('Nothing was written')
    expect.soft(conflictText).toContain('Re-read')
    expect.soft(conflictText).not.toContain('Committed')
    expect.soft(conflictText).not.toContain('undefined')
  }, 60_000)

  it('U: synthetic checkout render preserves the copy and explicitly denies durability before publish', () => {
    const text = renderText(tool(), { action: 'checkout', filePath: 'notes/synthetic.md' }, {
      kind: 'checked-out', filePath: 'notes/synthetic.md', copyRef: 'copy:red', copyPath: '/synthetic/copy',
    })
    expect({
      namesFile: text.includes('notes/synthetic.md'),
      namesCopy: text.includes('copyRef: copy:red'),
      namesPath: text.includes('copyPath: /synthetic/copy'),
      keepsInstruction: text.includes('Edit the copy, then publish it with this copyRef.'),
      sessionPrivate: text.includes('Session-private working copy'),
      notDurable: text.includes('not durable memory'),
      explicitPublish: text.includes('until you explicitly publish'),
      claimsCommit: text.includes('Committed'),
    }).toEqual({ namesFile: true, namesCopy: true, namesPath: true, keepsInstruction: true,
      sessionPrivate: true, notDurable: true, explicitPublish: true, claimsCommit: false })
  })

  it('P: synthetic publish render names the request copy and actual revision without inventing a filename', () => {
    const text = renderText(tool(), { action: 'publish', copyRef: 'copy:red' }, { kind: 'committed', newRevision: 'v2' })
    expect({
      committed: text.includes('Committed'),
      namesObject: text.includes('the canonical private-memory file for working copy copy:red'),
      actualRevision: text.includes('at revision v2'),
      missingField: text.includes('undefined'),
      guessesFilename: text.includes('memory.md'),
    }).toEqual({ committed: true, namesObject: true, actualRevision: true, missingField: false, guessesFilename: false })
  })

  it('S: synthetic stale publish render names the request copy and retains no-effect recovery', () => {
    const text = renderText(tool(), { action: 'publish', copyRef: 'copy:red' }, { kind: 'conflict', code: 'FS_STALE_VERSION' })
    expect({
      conflict: text.includes('Conflict'),
      namesObject: text.includes('the canonical private-memory file for working copy copy:red'),
      sinceCheckout: text.includes('since checkout'),
      noEffect: text.includes('Nothing was written'),
      recovery: text.includes('Re-read') && text.includes('merge'),
      claimsCommit: text.includes('Committed'),
      missingField: text.includes('undefined'),
      guessesFilename: text.includes('memory.md'),
    }).toEqual({ conflict: true, namesObject: true, sinceCheckout: true, noEffect: true,
      recovery: true, claimsCommit: false, missingField: false, guessesFilename: false })
  })

  it('T2: each of the four result classes renders its own truth and none impersonates another', () => {
    const definition = tool()
    const committed = renderText(definition, {}, { kind: 'committed', newRevision: 'v2' })
    const conflict = renderText(definition, {}, { kind: 'conflict', code: 'FS_STALE_VERSION' })
    const rejected = renderText(definition, {}, { kind: 'rejected', reason: 'this Agent has no active memory installation' })
    const failed = renderText(definition, {}, { kind: 'failed', code: 'EIO', effect: 'unknown', reason: 'the write failed mid-flight' })

    expect(committed).toContain('Committed')
    expect.soft(committed, 'T2: missing synthetic copyRef uses a neutral object').toContain('the private-memory file')
    expect.soft(committed).not.toContain('undefined')
    expect.soft(conflict, 'T2: missing synthetic copyRef uses a neutral object').toContain('the private-memory file')
    expect.soft(conflict).not.toContain('undefined')
    expect(conflict, 'T2: a conflict is never a success').toContain('Conflict')
    expect(conflict).toContain('Nothing was written')
    expect(conflict, 'T2: a conflict tells the model how to recover').toContain('Re-read')
    expect(rejected, 'T2: a rejection claims no file effect').toContain('no file effect')
    expect(rejected).not.toContain('may already have landed')
    // `failed + effect unknown` must never be read as a zero-effect refusal: the write may have landed.
    expect(failed, 'T2: an unknown effect says the write may already have landed').toContain('may already have landed')
    expect(failed).toContain('Effect unknown')
    expect(failed, 'T2: a failed write is not reported as a clean refusal').not.toContain('no file effect')
    expect(conflict).not.toContain('may already have landed')
  })

  /**
   * The two cells above build their value by hand, so they cannot see a field the tool's own view drops:
   * they agree with the implementation. These two drive the real Host, take the value `execute` returned —
   * already through `memoryResultView` — and render that.
   */
  it('M13-1: a committed outcome renders the file it wrote, from the value the tool really returned', async () => {
    const world = await memoryPluginWorld()
    cleanups.push(() => world.dispose())
    const runtime = await world.runtime()
    await runtime.install(world.agentA)
    const definition = tool()
    const read = await call({ action: 'read', filePath: 'memory.md' }, world.agentA) as { revision?: string }
    const args = { action: 'commit', filePath: 'memory.md', baseVersion: read.revision, content: 'm13 committed' }
    const value = await call(args, world.agentA) as { kind: string; filePath?: string }
    const text = renderText(definition, args, value)
    expect(value.kind, 'M13-1: the real Host committed').toBe('committed')
    expect(value.filePath, 'M13-1: the view carries the file it wrote').toBe('memory.md')
    expect(text, 'M13-1: the sentence names the file, not a hole').toContain('Committed memory.md at revision')
    expect(text, 'M13-1: no missing field reaches the model').not.toContain('undefined')
  }, 60_000)

  it('M13-2: a conflict renders the file it refused to write and still claims no effect', async () => {
    const world = await memoryPluginWorld()
    cleanups.push(() => world.dispose())
    const runtime = await world.runtime()
    await runtime.install(world.agentA)
    const definition = tool()
    const read = await call({ action: 'read', filePath: 'memory.md' }, world.agentA) as { revision?: string }
    await call({ action: 'commit', filePath: 'memory.md', baseVersion: read.revision, content: 'm13 advance' }, world.agentA)
    const args = { action: 'commit', filePath: 'memory.md', baseVersion: read.revision, content: 'm13 stale' }
    const value = await call(args, world.agentA) as { kind: string; filePath?: string }
    const text = renderText(definition, args, value)
    expect(value.kind, 'M13-2: the real Host reports the stale base').toBe('conflict')
    expect(value.filePath, 'M13-2: the view carries the file it refused').toBe('memory.md')
    expect(text, 'M13-2: the sentence names the file, not a hole').toContain('Conflict — memory.md changed since the base revision you read.')
    expect(text, 'M13-2: no missing field reaches the model').not.toContain('undefined')
    expect(text, 'M13-2: the refusal still claims no effect').toContain('Nothing was written')
    expect(await world.canonicalBytes('memory.md'), 'M13-2: the conflict wrote nothing').toBe('m13 advance')
  }, 60_000)

  it('T3a: an undeclared key is refused by the hand-written guard', async () => {
    const world = await memoryPluginWorld()
    cleanups.push(() => world.dispose())
    await expect(call({ action: 'read', filePath: 'memory.md', stray: true }, world.agentA))
      .rejects.toThrow(/team_memory does not accept stray/)
    // Naming someone else's memory is refused, never ignored: that is the privilege hole this guard closes.
    await expect(call({ action: 'read', filePath: 'memory.md', memberId: 'member:someone-else' }, world.agentA))
      .rejects.toThrow(/private memory is always the calling Agent's own Member/)
    await expect(call({ action: 'read', filePath: 'memory.md', workspace: 'workspace:elsewhere' }, world.agentA))
      .rejects.toThrow(/private memory is always the calling Agent's own Member/)
  }, 60_000)

  it('T3b: the parameter table never names memberId, canonicalRoot or workspace', () => {
    // The definition compiles its parameter table to `{ type, properties, required }`; the declared names live under `properties`.
    const properties = (tool().parameters as { properties: Record<string, unknown> }).properties
    const names = Object.keys(properties)
    expect(names, 'T3b: no memberId parameter').not.toContain('memberId')
    expect(names, 'T3b: no canonicalRoot parameter').not.toContain('canonicalRoot')
    expect(names, 'T3b: no workspace parameter').not.toContain('workspace')
    expect(names.sort()).toEqual(['action', 'baseVersion', 'content', 'copyRef', 'filePath'])
  })

  it('T4a: the definition carries the Team preset marker and the package index registers it', () => {
    const definition = tool() as unknown as Record<symbol, unknown>
    expect(definition[AGENT_TEAM_PRESET_MARKER], 'T4a: the definition is marked for the team-member preset').toBe(true)
    expect(teamTools().has('team_memory'), 'T4a: the package index registers it').toBe(true)
  })
})
