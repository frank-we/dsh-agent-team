import { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import { state } from './optional-row-state.mjs'

export const name = 'optional-row-fixture'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineContentToolFixture({
    name: 'optional_probe',
    description: 'A local behavioral fixture',
    parameters: {},
    execute: async () => {
      if (state.probeMode === 'held') {
        state.held.started?.()
        await state.held.release?.promise
        state.calls.push('executed')
        return [{ type: 'text', text: 'finished' }]
      }
      state.calls.push('executed')
      return [{ type: 'text', text: 'done' }]
    },
  }))
  ctx.tools.register(defineContentToolFixture({
    name: 'optional_extra',
    description: 'Conflicting fixture',
    parameters: {},
    execute: async () => [{ type: 'text', text: 'extra' }],
  }))
}
