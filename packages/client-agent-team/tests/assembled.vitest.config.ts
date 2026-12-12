/**
 * The fixture's own runner: only the three card-202 files, always jsdom, never collected by the root
 * vitest includes (which take `*.spec.ts` only). Run it with
 * `npx vitest run --config packages/client-agent-team/tests/assembled.vitest.config.ts`.
 */
import { resolve } from 'node:path'
import tsconfigPaths from 'vite-tsconfig-paths'
import { defineConfig } from 'vitest/config'
import { harnessDir } from './harness-dir-shim.ts'

export default defineConfig({
  plugins: [tsconfigPaths({ projects: ['./tsconfig.json', resolve(harnessDir, 'tsconfig.base.json')] })],
  resolve: { dedupe: ['react', 'react-dom'] },
  test: {
    environment: 'jsdom',
    include: ['packages/client-agent-team/tests/assembled-team-journey.ts'],
    globalSetup: ['packages/client-agent-team/tests/assembled.global-setup.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    env: { TZ: 'Asia/Shanghai' },
  },
})
