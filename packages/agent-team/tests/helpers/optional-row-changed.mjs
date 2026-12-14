import { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import { state } from './optional-row-state.mjs'

export const name = 'optional-row-changed'
export const inject = ['tools']

// The same source arriving with a different declaration: the Loader entry id
// still matches a saved grant, only the definition behind it changed.
export function apply(ctx) {
  ctx.tools.register(defineContentToolFixture({
    name: 'optional_probe',
    description: 'A changed fixture',
    parameters: {},
    execute: async () => {
      state.replacementCalls.push('changed')
      return [{ type: 'text', text: 'changed' }]
    },
  }))
}
