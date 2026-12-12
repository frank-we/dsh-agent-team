/**
 * Boots the fixture Host in the node-side setup: `profile-boot` computes its install anchor from
 * `import.meta.url` at module load, and under jsdom the Vite transform hands it a non-file scheme, so
 * the Host cannot be imported from a jsdom test file. One process, one Host.
 *
 * Everything the jsdom journey needs from the Host arrives through the environment: the bound origin,
 * the browser cookie the launch-token redirect mints, and the Workspace the Team surfaces are scoped
 * to. The journey itself posts the page's own `client-request` envelopes through that cookie, so no
 * Host-side module is imported into jsdom.
 *
 * The setup also arranges the facts a fresh Host cannot have on its own: a provider with two nameable
 * models (no credentials in a throwaway home), one shared Profile revision for the dialog's "use the
 * Profile revision" source, and the Workspace a first-use browser would register. All three are
 * written through the shipped seams - the LLM registry in this process, the Human's own Remote for the
 * Profile and the Workspace - so the journey starts from a state a user could have reached.
 */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  callHost, registerFixtureProvider, startFixtureHost, type FixtureHost, FIXTURE_PROVIDER, TEMPLATE_MODEL,
} from './assembled-team-host.ts'

/** The name the journey's dialog offers for the seeded shared Profile. */
export const SEEDED_PROFILE_NAME = '模板'

let host: FixtureHost | undefined

/**
 * Seed one shared Profile revision whose model is the template's own.
 * @param origin - the bound origin.
 * @param cookie - the browser cookie.
 * @returns the Host's answer.
 */
async function seedSharedProfile(origin: string, cookie: string): Promise<unknown> {
  return callHost(origin, cookie, 'agentTeam/submitAgentProfile', {
    request: {
      requestId: crypto.randomUUID(),
      expectedVersion: 0,
      name: SEEDED_PROFILE_NAME,
      config: {
        persona: '',
        preset: 'team-member',
        model: { provider: FIXTURE_PROVIDER, model: TEMPLATE_MODEL },
        permissions: { shell: { kind: 'unset' }, fileWrite: { kind: 'unset' }, network: { kind: 'unset' } },
        delegation: { kind: 'unset' },
        concurrency: { maxParallelAttempts: { kind: 'unset' } },
        budget: { maxTokensPerAttempt: { kind: 'unset' }, maxAttemptsPerTask: { kind: 'unset' } },
        memoryPolicy: { autoPublish: { kind: 'unset' }, requireConfirmation: { kind: 'unset' } },
      },
    },
  })
}

/**
 * Register the Workspace the Team surfaces are scoped to, over a directory in the throwaway home.
 * @param fixture - the booted Host.
 * @returns the registered Workspace id.
 */
async function registerWorkspace(fixture: FixtureHost): Promise<string> {
  const workspaceDir = join(fixture.home, 'workspace')
  await mkdir(workspaceDir, { recursive: true })
  const answer = await callHost(fixture.origin, fixture.cookie, 'workspace/create', { request: { path: workspaceDir } })
  const workspaceId = (answer.value as { workspace?: { workspaceId?: string } } | undefined)?.workspace?.workspaceId
  if (workspaceId === undefined) {
    throw new Error(`assembled team setup: the Host registered no Workspace: ${JSON.stringify(answer).slice(0, 400)}`)
  }
  return workspaceId
}

export async function setup(): Promise<void> {
  host = await startFixtureHost()
  registerFixtureProvider(host.ctx)
  process.env.ASSEMBLED_TEAM_ORIGIN = host.origin
  process.env.ASSEMBLED_TEAM_HOME = host.home
  process.env.ASSEMBLED_TEAM_COOKIE = host.cookie
  process.env.ASSEMBLED_TEAM_WORKSPACE = await registerWorkspace(host)
  const seeded = await seedSharedProfile(host.origin, host.cookie)
  const profile = (seeded as { value?: { kind?: string } }).value
  if (profile?.kind !== 'accepted') {
    throw new Error(`assembled team setup: the seed Profile was refused: ${JSON.stringify(seeded).slice(0, 400)}`)
  }
}

export async function teardown(): Promise<void> {
  await host?.close()
  host = undefined
}
