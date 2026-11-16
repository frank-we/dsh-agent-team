import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as ToolTodo from '@deepseek-ai/dsh-tool-todo'
import { ToolSourcePool, ToolSourcePreparationError, type ToolSourceRow } from '../src/tool-source-pool.ts'

const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

/** The official todo row exactly as a Host-approved source row names it. */
const todoRow = (): ToolSourceRow => ({
  id: 'official-tool-todo',
  name: '@deepseek-ai/dsh-tool-todo',
  config: { allowParallelInProgress: false },
})

/**
 * A real Loader composition over the official row. Only module resolution is
 * stubbed, the way every composition spec in this package stubs it: the row's
 * module namespace is the shipped plugin, so its own `apply` registers the
 * definition through the real Tools registry.
 */
async function boot(
  modules: Map<string, unknown> = new Map([['@deepseek-ai/dsh-tool-todo', ToolTodo]]),
  withProjections = true,
): Promise<{ ctx: Context; pool: ToolSourcePool }> {
  const ctx = new Context()
  contexts.push(ctx)
  ctx.baseUrl = import.meta.url
  await ctx.plugin(Loader)
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as unknown as NonNullable<typeof ctx.loader.internal>
  await ctx.plugin(SystemPrompt)
  if (withProjections) await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(ToolRuntime)
  // A Host row is what owns a pool in production; reading `loader` needs that
  // owning fiber's own inject, so the fixture mounts one here too.
  const owner = await ctx.plugin({ name: 'tool-source-pool-owner', inject: ['loader', 'tools'], apply() {} })
  return { ctx, pool: new ToolSourcePool({ ctx: owner.ctx }) }
}

describe('tool source pool', () => {
  it('prepares and publishes the official tool-only generation, and disposal removes its registration', async () => {
    const { ctx, pool } = await boot()
    const prepared = await pool.prepare([todoRow()])
    expect(prepared.definitions.has('todo_write')).toBe(true)
    expect(prepared.rows.get('official-tool-todo')).toEqual(['todo_write'])
    // The draft is hidden: its definition resolves at the draft's scope only.
    expect(ctx.tools.get('todo_write', prepared.key)).toBe(prepared.definitions.get('todo_write'))
    expect(ctx.tools.schemas()).not.toContainEqual(expect.objectContaining({ name: 'todo_write' }))

    await pool.publish(prepared)
    const current = pool.current()
    const definition = current?.definitions.get('todo_write')
    expect(definition).toBe(ctx.tools.get('todo_write', current?.key))
    expect(definition?.name).toBe('todo_write')
    expect(typeof definition?.execute).toBe('function')

    await pool.dispose()
    expect(ctx.tools.get('todo_write', current?.key)).toBeUndefined()
    expect(pool.current()).toBeUndefined()
  })

  it('refuses a row waiting for a service the composition does not supply, disposing the draft and keeping the current', async () => {
    const { ctx, pool } = await boot()
    await pool.publish(await pool.prepare([todoRow()]))
    const live = pool.current()?.definitions.get('todo_write')

    const starved = await boot(undefined, false)
    await expect(starved.pool.prepare([todoRow()])).rejects.toThrow(ToolSourcePreparationError)
    await expect(starved.pool.prepare([todoRow()])).rejects.toThrow(/sessionProjections/)
    expect(starved.pool.current()).toBeUndefined()
    // A refused draft holds no scoped registration behind it.
    expect(starved.ctx.tools.schemas()).toEqual([])

    expect(pool.current()?.definitions.get('todo_write')).toBe(live)
    expect(ctx.tools.get('todo_write', pool.current()?.key)).toBe(live)
  })

  it('retires the previous generation only when a successful replacement publishes', async () => {
    const { ctx, pool } = await boot()
    await pool.publish(await pool.prepare([todoRow()]))
    const firstDefinition = pool.current()?.definitions.get('todo_write')
    const firstKey = pool.current()?.key

    const replacement = await pool.prepare([todoRow()])
    expect(replacement.definitions.get('todo_write')).not.toBe(firstDefinition)
    expect(ctx.tools.get('todo_write', firstKey)).toBe(firstDefinition)

    await pool.publish(replacement)
    expect(pool.current()?.generationId).toBe(replacement.generationId)
    expect(ctx.tools.get('todo_write', firstKey)).toBeUndefined()
    expect(ctx.tools.get('todo_write', pool.current()?.key)).toBe(replacement.definitions.get('todo_write'))
  })

  it('discards an unpublished draft without touching the current generation', async () => {
    const { ctx, pool } = await boot()
    await pool.publish(await pool.prepare([todoRow()]))
    const live = pool.current()?.definitions.get('todo_write')

    const draft = await pool.prepare([todoRow()])
    expect(ctx.tools.get('todo_write', draft.key)).toBe(draft.definitions.get('todo_write'))
    await pool.discardDraft()
    expect(ctx.tools.get('todo_write', draft.key)).toBeUndefined()
    expect(pool.current()?.definitions.get('todo_write')).toBe(live)
    expect(ctx.tools.get('todo_write', pool.current()?.key)).toBe(live)
  })

  it('refuses a row whose module cannot be imported, with no registration left behind', async () => {
    const { ctx, pool } = await boot(new Map())
    // The Loader logs the import failure and leaves the row without a fiber, so
    // the audit's own diagnostic is the row that never started.
    await expect(pool.prepare([todoRow()])).rejects.toThrow(/official-tool-todo.*never started/)
    expect(pool.current()).toBeUndefined()
    expect(ctx.tools.schemas()).toEqual([])
  })
})
