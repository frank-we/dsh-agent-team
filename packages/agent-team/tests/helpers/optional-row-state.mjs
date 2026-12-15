/**
 * Shared behavior state the row fixture modules and the spec both import.
 *
 * The state lives on `globalThis`: the Loader imports the row fixture through a
 * runtime `import()` (Node's own ESM loader), while the spec's import goes
 * through the runner's transform pipeline — two module instances of this file
 * in one process. A process-global slot is the one identity both sides share.
 */
const key = Symbol.for('@contexera/dsh-agent-team/tests/optional-row-state')

const shared = globalThis[key] ??= {
  calls: [],
  replacementCalls: [],
  /** 'done' | 'held' — held resolves through the exported gates. */
  probeMode: 'done',
  /** Gate pair for the held-body fixture: started receives the starting Agent session id. */
  held: { started: null, release: null },
}

export const state = shared

export function recordCall(target, value) {
  state[target].push(value)
}
