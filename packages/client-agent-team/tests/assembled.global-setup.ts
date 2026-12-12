/**
 * Boots the fixture Host in the node-side setup: `profile-boot` computes its install anchor from
 * `import.meta.url` at module load, and under jsdom the Vite transform hands it a non-file scheme, so
 * the Host cannot be imported from a jsdom test file. One process, one Host.
 */
import { startFixtureHost, type FixtureHost } from './assembled-team-host.ts'

let host: FixtureHost | undefined

export async function setup(): Promise<void> {
  host = await startFixtureHost()
  process.env.ASSEMBLED_TEAM_ORIGIN = host.origin
  process.env.ASSEMBLED_TEAM_HOME = host.home
}

export async function teardown(): Promise<void> {
  await host?.close()
  host = undefined
}
