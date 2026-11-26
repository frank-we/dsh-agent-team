import { defineContentToolFixture } from '@deepseek-ai/dsh-tools'

/**
 * A global registration that serves the *same* tool name the pool's official
 * todo row serves, with its own description and body. It is the real same-name,
 * different-definition shape #70 is about: two sources, one name, two rows.
 */
export const name = 'optional-row-same-name'

export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineContentToolFixture({
    name: 'todo_write',
    description: 'A global registration that also serves todo_write',
    parameters: {},
    execute: async () => [{ type: 'text', text: 'global same-name row' }],
  }))
}
