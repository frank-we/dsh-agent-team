import { heartbeat } from './fullsuite-lock-state.mjs'

// The second writer of the window lock: a worker blocked inside one long
// synchronous test body cannot run a timer, so the wrapper's beat is what keeps a
// live-but-blocked run from being reclaimed. `unref` is required — a referenced
// timer would keep the run alive.
const dir = process.env.DSH_FULLSUITE_LOCK
const token = process.env.DSH_FULLSUITE_LOCK_TOKEN

if (dir && token) {
  // 15s against the wrapper's 20s: the two intervals drift against each other on
  // purpose, so a single missed beat never looks like silence.
  setInterval(() => {
    heartbeat(dir, token)
  }, 15_000).unref()
}
