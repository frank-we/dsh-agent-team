import { resolve } from 'node:path'
import tsconfigPaths from 'vite-tsconfig-paths'
import { defineConfig } from 'vitest/config'
import { harnessDir } from './scripts/harness-dir.mjs'
import { standardDecoratorPlugin } from './scripts/standard-decorators.ts'

// Root tsconfig.json is the match-all resolution facade (no include) for
// files in THIS repo: its paths map routes every @deepseek-ai/dsh-* import to
// the sibling deepseek-harness checkout source, and our own packages to
// ./packages/*. Files inside the harness tree are matched by harness's own
// tsconfig.base.json (registered as a second project), which routes their
// imports back to harness source. paths must win over package exports so a
// second module-singleton copy can never load.
const pathsPlugin = (): ReturnType<typeof tsconfigPaths> => tsconfigPaths({
  // scripts/harness-dir.mjs owns the checkout pointer for every consumer:
  // env override for certification runs, the daily sibling default otherwise,
  // fail-fast when the resolved checkout is missing.
  projects: ['./tsconfig.json', resolve(harnessDir, 'tsconfig.base.json')],
})

export default defineConfig({
  plugins: [pathsPlugin(), standardDecoratorPlugin()],
  resolve: {
    // Prefer .ts over stray .js build artifacts that linger in the harness
    // checkout's src trees; keeps this repo independent of their cleanup.
    extensions: ['.mts', '.ts', '.mjs', '.js', '.json'],
    // Harness sources live in a sibling workspace; rendered tests must still
    // share one React dispatcher with this repository's Testing Library.
    dedupe: ['react', 'react-dom'],
    alias: [
      { find: /^react$/, replacement: resolve('node_modules/react/index.js') },
      { find: /^react\/jsx-runtime$/, replacement: resolve('node_modules/react/jsx-runtime.js') },
      { find: /^react-dom$/, replacement: resolve('node_modules/react-dom/index.js') },
      { find: /^react-dom\/(.*)$/, replacement: resolve('node_modules/react-dom/$1') },
      { find: /^@testing-library\/react$/, replacement: resolve('node_modules/@testing-library/react/dist/index.js') },
      { find: /^@testing-library\/dom$/, replacement: resolve('node_modules/@testing-library/dom/dist/index.js') },
      { find: /^use-sync-external-store\/(.*)$/, replacement: resolve('node_modules/use-sync-external-store/$1') },
    ],
  },
  test: {
    // Keep the transform cache inside this checkout. The default lives under
    // `node_modules`, which every linked worktree shares as one symlink, so each
    // tree's entries pile into one directory that nothing evicts until the
    // lockfile changes. Per-checkout placement makes a tree's cache die with it
    // and lets teardown drop one tree without discarding another's warm cache.
    fsModuleCachePath: resolve(import.meta.dirname, '.vitest-cache'),
    // Timeout policy lives here rather than in per-file `vi.setConfig` calls, so
    // no file can quietly widen the budget for the whole suite. Only the
    // file-shared boot in `member-tool-policy.spec.ts` needs headroom — its
    // windows-lane boot has crossed vitest's 5s test and 10s hook defaults — and
    // it needs both, because the shared `beforeAll` carries a budget of its own.
    // The checkout fixture in `setup-worktree.spec.ts` needs both for the same
    // reason: the cost of one real clone is paid once by a cell and once by the
    // cleanup. The `afterAll` deletes nine clones, measured at 3.9s idle, so the
    // 10s hook default is only a 2.5x margin; the first cell builds one, measured
    // at 3.9s, so the 5s test default is only 1.27x — and two concurrent runs
    // cross the tighter of the two first. That hook's rejection is a post-hoc
    // check on a synchronous `rmSync`, so a timeout there never leaves a
    // half-deleted tree — it only turns an otherwise green file red. A per-file
    // timeout would be the same quiet widening this policy forbids, hence a
    // project; every file named in a project must also leave `suite`, or it runs
    // twice and doubles the clones it is meant to bound.
    projects: [
      {
        extends: true,
        test: {
          name: 'suite',
          include: ['packages/*/tests/**/*.spec.ts', 'packages/*/tests/**/*.client.spec.tsx'],
          exclude: ['**/member-tool-policy.spec.ts', '**/setup-worktree.spec.ts'],
          // The only project without a budget inherited one that was already too
          // tight: 5s sits at 1.27x the measured 3.9s clone, and two concurrent
          // runs cross the tighter of the two first. A budget that depends on
          // being alone is not a budget, so it matches the other 30s project.
          testTimeout: 30_000,
        },
      },
      {
        extends: true,
        test: {
          name: 'shared-host',
          include: ['packages/agent-team/tests/member-tool-policy.spec.ts'],
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
      {
        extends: true,
        test: {
          name: 'checkout-fixture',
          include: ['packages/agent-team/tests/setup-worktree.spec.ts'],
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
    ],
    // Every test file gets a throwaway DSH home so Agent Team boots can never
    // prune the developer's real Member memory directories.
    setupFiles: ['./scripts/isolate-dsh-home.setup.ts', './scripts/fullsuite-lock-heartbeat.setup.ts'],
    // Time rendering is zone-dependent by contract — a seat states the reader's
    // own clock, not the instant — so the suite needs one zone to mean anything.
    // Left to the runner, the same expectation reads as three different hours:
    // UTC in CI, UTC+8 on the machines this is maintained on. Pinning a zone
    // that is NOT UTC is the point: a formatter that reaches for `getUTCHours`
    // then renders a different time than the reader's clock and fails here,
    // which is exactly the bug the real literals below are meant to catch.
    env: { TZ: 'Asia/Shanghai' },
  },
})
