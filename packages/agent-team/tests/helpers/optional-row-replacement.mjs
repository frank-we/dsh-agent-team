import { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import { state } from './optional-row-state.mjs'

export const name = 'optional-row-replacement'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineContentToolFixture({
    name: 'optional_probe',
    description: 'A replacement fixture',
    parameters: {},
    execute: async () => {
      state.replacementCalls.push('called')
      return [{ type: 'text', text: 'replacement' }]
    },
  }))
}
