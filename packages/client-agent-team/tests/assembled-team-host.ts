/**
 * The real Host side of card 202's fixture: one web Profile booted in this process through the
 * public `runProfile` entry, over a throwaway `DSH_HOME`, on an OS-assigned port.
 *
 * Why `runProfile`: the Harness assembles a whole Host in its own e2e scaffold, and that recipe
 * (`composeProfile` + `initProfile` + `PluginPackages` + `provideCmdline` + `appReady` + shutdown) is
 * exactly what `apps/cli/src/profile-boot.ts` already ships behind the package's `./profile-boot`
 * export. Copying the scaffold would copy the very code that drifts; calling the public entry does
 * not. `cordis.patch.yml` in this repository is already a top-level entry list, so it is handed to
 * the same `--patch` overlay channel unchanged.
 *
 * Two shapes are easy to get wrong and are pinned here:
 * - `runProfile` takes a frozen `LaunchEnvironmentSnapshot`, not `process.env`; the snapshot is built
 *   with this fixture's own `DSH_HOME` so no operator home and no other instance's profile is read.
 * - `webServer.getOrigin()` throws before `listen` binds and `port` reads `undefined`, so the boot is
 *   awaited by polling `getOrigin()`; the URL is never assembled by hand.
 *
 * One Host per process: `runProfile` installs process-wide concerns (proxy, fail-loud, shutdown), so
 * the caller boots one and closes it in `afterAll`; a spec that wants two Hosts wants two processes.
 */

import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { initializeProfileFromDefault, runProfile } from '@deepseek-ai/dsh/profile-boot'
import { CHOSEN_MODEL, FIXTURE_PROVIDER, TEMPLATE_MODEL } from './assembled-team-values.ts'
import { callHost, loginCookie } from './assembled-team-wire.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
/** The shipped web profile: the bundles a `dsh web` Host mounts. */
const WEB_PROFILE = 'web'
/** The fixture's own profile name, so nothing collides with an operator's named profiles. */
const FIXTURE_PROFILE = 'assembled-team-202'
/** How long the bind may take before the fixture calls it a failed boot. */
const BIND_TIMEOUT_MS = 30_000

/**
 * The provider-shaped object handed to the Host's LLM registry.
 *
 * Structural, not `extends LlmAdapter`: the runtime facade resolves `@deepseek-ai/dsh-llm` to the
 * package's TypeScript source, whose experimental decorators this repository's transform does not
 * compile - the same class of constraint that keeps `profile-boot` out of jsdom. The registry calls
 * four methods on whatever it is given, so the fixture answers those four and nothing else.
 */
const fixtureAdapter = {
  providerInfo(provider: string): { id: string; name: string } {
    return { id: provider, name: 'Assembled fixture' }
  },
  providerRetryPolicy(): undefined {
    return undefined
  },
  async listModels(provider: string): Promise<readonly { provider: string; id: string; name: string }[]> {
    // Every row carries its own route: the registry rejects a model whose `provider` is not the one asked for.
    return [
      { provider, id: TEMPLATE_MODEL, name: 'Fixture template' },
      { provider, id: CHOSEN_MODEL, name: 'Fixture chosen' },
    ]
  },
  async resolveModel(provider: string, model: string): Promise<{ provider: string; id: string; name: string }> {
    return { provider, id: model, name: model }
  },
  stream(): AsyncIterable<never> {
    throw new Error('assembled team host: the fixture provider never streams a completion')
  },
}

/**
 * Register the fixture provider in the Host's LLM registry.
 *
 * Why in-process and not a patch row: the route set is empty in a throwaway home (no provider
 * credentials), and a package row would have to be installed into the profile's node_modules. The
 * registration is the same call the provider plugin makes, so the catalog, the picker and the route
 * check all read one real registry entry.
 * @param ctx - the settled Host context.
 */
export function registerFixtureProvider(ctx: { get(name: string): unknown }): void {
  const llm = ctx.get('llm') as { registerAdapter(providers: string[], adapter: unknown): unknown } | undefined
  if (llm === undefined) throw new Error('assembled team host: the Host exposes no llm service')
  llm.registerAdapter([FIXTURE_PROVIDER], fixtureAdapter)
}

export { CHOSEN_MODEL, FIXTURE_PROVIDER, TEMPLATE_MODEL }
export { callHost, loginCookie }
export type { FixtureAnswer } from './assembled-team-wire.ts'

export interface FixtureHost {
  /** The bound Host origin, e.g. `http://127.0.0.1:54321`, read from `getOrigin()`. */
  readonly origin: string
  /** The settled root context, for Host-side read-backs in the journey. */
  readonly ctx: { get(name: string): unknown }
  /** The throwaway home this Host owns; removed by {@link close}. */
  readonly home: string
  /** The browser cookie the page would hold after the launch-token redirect. */
  readonly cookie: string
  /** Stop the Host and delete the throwaway home. */
  close(): Promise<void>
}

interface WebServerLike {
  getOrigin(): string
}

/** Poll `getOrigin()` until the Host has bound, or fail with what it said. */
async function boundOrigin(ctx: { get(name: string): unknown }): Promise<string> {
  const deadline = Date.now() + BIND_TIMEOUT_MS
  let last: unknown
  while (Date.now() < deadline) {
    const server = ctx.get('webServer') as WebServerLike | undefined
    if (server !== undefined) {
      try {
        return server.getOrigin()
      } catch (error) {
        last = error
      }
    }
    await new Promise(resolveWait => setTimeout(resolveWait, 25))
  }
  throw new Error(`assembled team host: webServer did not bind within ${String(BIND_TIMEOUT_MS)}ms (last: ${String(last)})`)
}

/**
 * Boot one real web Host for this fixture over a throwaway home and an OS-assigned port.
 * @returns the bound origin, the root context and the closer.
 */
export async function startFixtureHost(): Promise<FixtureHost> {
  const home = await mkdtemp(join(tmpdir(), 'dsh-assembled-team-home-'))
  // The profile tools resolve `DSH_HOME` from the process environment when they run, so the fixture
  // pins it for the whole boot and restores what the operator had afterwards.
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const restoreHome = (): void => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }
  initializeProfileFromDefault(FIXTURE_PROFILE, WEB_PROFILE, home)
  // `port: 0` asks the OS for a free port: the fixture must never take a port an operator instance
  // already holds, and the overlay channel is the same one `dsh --patch` uses.
  const portOverlay = join(home, 'port-overlay.yml')
  await writeFile(portOverlay, '- id: webserver\n  config:\n    host: 127.0.0.1\n    port: 0\n')
  // The profile tree resolves plugin names from its own directory, so the repository under test is
  // linked in the way `dsh plugin add` would leave it.
  const profileNodeModules = join(home, 'profiles', FIXTURE_PROFILE, 'node_modules', '@contexera')
  await mkdir(profileNodeModules, { recursive: true })
  await symlink(REPO_ROOT, join(profileNodeModules, 'dsh-agent-team'), 'junction')
  const environment = createLaunchEnvironmentSnapshot([{
    source: 'process',
    values: { ...process.env as Record<string, string>, DSH_HOME: home },
  }])
  const { ctx, shutdown } = await runProfile({
    environment,
    profile: FIXTURE_PROFILE,
    patchFiles: [join(REPO_ROOT, 'cordis.patch.yml'), portOverlay],
    args: [],
  })
  const origin = await boundOrigin(ctx)
  const cookie = await loginCookie(ctx, origin)
  return {
    origin,
    ctx,
    home,
    cookie,
    close: async () => {
      await shutdown.shutdown(0)
      restoreHome()
      // The home this call deletes is the one this fixture minted under the system temp directory;
      // refuse anything else rather than deleting a directory the caller did not own.
      if (!home.startsWith(tmpdir())) throw new Error(`assembled team host: refusing to delete ${home}`)
      await rm(home, { recursive: true, force: true })
      // The isolation claim is checkable, so it is checked: a leftover home means the run touched a
      // tree it did not clean up.
      if (existsSync(home)) throw new Error(`assembled team host: the throwaway home survived cleanup: ${home}`)
    },
  }
}
