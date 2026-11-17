/** Declaration for the shared mutable behavior state in `optional-row-state.mjs`. */

export declare const state: {
  calls: string[]
  replacementCalls: string[]
  /** 'done' executes immediately; 'held' gates the body through `held`. */
  probeMode: 'done' | 'held'
  /** Gate pair for the held-body fixture: `started` resolves when the body starts. */
  held: {
    started: (() => void) | null
    release: { readonly promise: Promise<void>; readonly resolve: () => void } | null
  }
}
