/** Shared behavior state the row fixture modules and the spec both import. */
export const state = {
  calls: [],
  replacementCalls: [],
  /** 'done' | 'held' — held resolves through the exported gates. */
  probeMode: 'done',
  /** Gate pair for the held-body fixture: started resolves when the body starts. */
  held: { started: null, release: null },
}

export function recordCall(target, value) {
  state[target].push(value)
}
