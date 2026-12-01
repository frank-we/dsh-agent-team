import { afterEach, describe, expect, it } from 'vitest'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { memoryPluginWorld } from '../../agent-team/tests/helpers/memory-plugin-world.ts'
import { cleanups } from '../../agent-team/tests/helpers/member-harness.ts'
import { renderText, teamTools } from './render-text.ts'

/**
 * Cell ⑦ of #104: the one combination nobody had a cell for — a note write that lands and an index
 * write that is refused. The ingredients existed (a single-file compare-and-swap with four exclusive
 * outcomes), the pairing never did.
 *
 * The two subjects below are deliberately the same world shape with only the subject swapped: first the
 * note lands and the index is refused, then the index lands and the note is refused. A cell that only
 * proved one of the two directions would stay green if the pair were reversed into a single silent path
 * (@mi's #274 lesson: swap the marker to the other side and six cells stay green).
 *
 * What is NOT built here, by ruling: a third "cross-instance" subject. Two different `team_memory`
 * instances would prove that two different trees disagree, which is the #260 false-green shape, not
 * this constraint.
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

async function installed(): Promise<Awaited<ReturnType<typeof memoryPluginWorld>> & { indexRevision: string }> {
  const world = await memoryPluginWorld()
  cleanups.push(() => world.dispose())
  const runtime = await world.runtime()
  await runtime.install(world.agentA)
  const read = await call({ action: 'read', filePath: 'memory.md' }, world.agentA) as { revision?: string }
  if (read.revision === undefined) throw new Error('the world seeds memory.md; its revision must be present')
  return Object.assign(world, { indexRevision: read.revision })
}

describe('cell ⑦: a note that landed and an index write that was refused stay individually visible', () => {
  it('subject A: the note lands, then the index write conflicts — the index did not move', async () => {
    const world = await installed()
    const indexBase = world.indexRevision

    // The note lands first. An absent base is the create path, not a compare against nothing.
    const note = await call({ action: 'commit', filePath: 'notes/cell-7-a.md', content: 'the durable finding' }, world.agentA) as { kind: string }
    expect(note.kind, 'subject A: the note is written').toBe('committed')
    expect(await world.canonicalBytes('notes/cell-7-a.md'), 'subject A: the note bytes are really there')
      .toBe('the durable finding')

    // Something else advances the index, so the base the caller read is now stale.
    const advanced = await call({ action: 'commit', filePath: 'memory.md', baseVersion: indexBase, content: 'index: v2' }, world.agentA) as { kind: string }
    expect(advanced.kind, 'subject A: the index really moved once').toBe('committed')

    // The index write the caller queued after its note now loses the compare-and-swap.
    const args = { action: 'commit', filePath: 'memory.md', baseVersion: indexBase, content: 'index: v3 that names the note' }
    const refused = await call(args, world.agentA) as { kind: string; filePath?: string }
    expect(refused.kind, 'subject A: the second index write conflicts').toBe('conflict')

    // The two halves are readable as two different facts, which is the whole point of the cell.
    expect(await world.canonicalBytes('memory.md'), 'subject A: a conflict writes nothing at all').toBe('index: v2')
    expect(await world.canonicalBytes('notes/cell-7-a.md'), 'subject A: the landed note is untouched')
      .toBe('the durable finding')

    // The refusal never claims to be an unknown effect: "may already have landed" would make the pair unreadable.
    const text = renderText(tool(), args, refused)
    expect(text, 'subject A: the refusal says nothing was written').toContain('Nothing was written')
    expect(text, 'subject A: a refusal is not an unknown effect').not.toContain('may already have landed')

    // Read side: the asymmetry is observable — the note has content, the index does not name it.
    const noteRead = await call({ action: 'read', filePath: 'notes/cell-7-a.md' }, world.agentA) as { kind: string; content?: string }
    expect(noteRead.content, 'subject A: the note reads back').toBe('the durable finding')
    const indexRead = await call({ action: 'read', filePath: 'memory.md' }, world.agentA) as { content?: string }
    expect(indexRead.content, 'subject A: the index never gained the note line').not.toContain('cell-7-a.md')
  }, 60_000)

  it('subject B: the index lands, then the note write conflicts — the note was never created', async () => {
    const world = await installed()

    // Same world shape, subject swapped: this time the index write wins the race.
    const advanced = await call({ action: 'commit', filePath: 'memory.md', baseVersion: world.indexRevision, content: 'index: v2 naming notes/cell-7-b.md' }, world.agentA) as { kind: string }
    expect(advanced.kind, 'subject B: the index is written').toBe('committed')
    expect(await world.canonicalBytes('memory.md'), 'subject B: the index really moved')
      .toBe('index: v2 naming notes/cell-7-b.md')

    // The note write loses: an absent base is a create, and the create finds the path already taken.
    const first = await call({ action: 'commit', filePath: 'notes/cell-7-b.md', content: 'first writer' }, world.agentA) as { kind: string }
    expect(first.kind, 'subject B: the first create wins').toBe('committed')
    const refused = await call({ action: 'commit', filePath: 'notes/cell-7-b.md', content: 'second writer' }, world.agentA) as { kind: string; code?: string }
    expect(refused.kind, 'subject B: the second create conflicts').toBe('conflict')
    expect(refused.code, 'subject B: an absent base that is taken reports the create conflict').toBe('FS_NOT_OBSERVED')

    // The note kept the first writer's bytes, and the index is the half that advanced.
    expect(await world.canonicalBytes('notes/cell-7-b.md'), 'subject B: the refused create wrote nothing').toBe('first writer')
    expect(await world.canonicalBytes('memory.md'), 'subject B: the index still names the note').toBe('index: v2 naming notes/cell-7-b.md')
  }, 60_000)
})