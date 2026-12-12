/**
 * The client composition card 202 needs, rebuilt from the assembly symbols both packages publish
 * (`@deepseek-ai/dsh-app-boot`: `bundlePatchPaths`/`loadOverlayPatches`/`composeEntries`;
 * `@deepseek-ai/dsh-client-modules`: `orderByModuleGraph`/`bootInjections`).
 *
 * Why a copy at all: the Harness owns an equivalent assembly in
 * `../deepseek-harness/apps/web/tests/assembled-boot.ts`, but that module is rooted at the Harness
 * checkout's own package directories and exposes no hook for an external plugin, so this
 * repository's built `lib/client.js` cannot ride it. No test file, no `lib/` internal and no
 * unexported symbol is imported here - that is the condition the card puts on this copy.
 *
 * The composition proves itself rather than merely not throwing: `describeRows` prints every row it
 * composed and `assertTeamRowPresent` fails when the Team plugin is not one of them.
 */
import { globSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { bundlePatchPaths, composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { bootInjections, orderByModuleGraph } from '@deepseek-ai/dsh-client-modules'
import type { ClientModuleLoaderTarget, WebBootEntry, WebBootGraph } from '@deepseek-ai/dsh-client-modules/client'
import { harnessDir } from '../../../scripts/harness-dir.mjs'

export const TEAM_PLUGIN_ID = '@contexera/dsh-agent-team'

export interface ComposedClientRow extends WebBootEntry {
  readonly bundlePath: string
}

export interface ComposedTeamClient {
  readonly rows: readonly ComposedClientRow[]
  readonly graph: WebBootGraph
  readonly bundles: ReadonlyMap<string, string>
}

interface PackageManifest {
  name?: string
  exports?: Record<string, string | { default?: string }>
  dsh?: { client?: { platform?: string; inject?: string[]; external?: string[]; immediately?: boolean } }
}

interface ComposedEntry {
  name?: unknown
  disabled?: unknown
}

const comboReference = (ids: readonly string[], rev: string): string =>
  `plugins/??${ids.map(id => `${id}/client.js`).join(',')}&rev=${rev}`

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const BUNDLE_LAYERS = ['packages/bundle/base', 'packages/bundle/web-app'].map(dir => ({
  dir: join(harnessDir, dir),
  manifest: join(harnessDir, dir, 'package.json'),
}))

const harnessManifests = new Map(globSync('packages/*/*/package.json', { cwd: harnessDir }).map((relative) => {
  const path = join(harnessDir, relative)
  const pkg = JSON.parse(readFileSync(path, 'utf8')) as PackageManifest
  if (pkg.name === undefined) throw new Error(`assembled team graph: workspace package has no name: ${path}`)
  return [pkg.name, path]
}))

const readManifest = (path: string): PackageManifest => JSON.parse(readFileSync(path, 'utf8')) as PackageManifest

function clientBundle(manifestPath: string, pkg: PackageManifest): string {
  const declared = pkg.exports?.['./client']
  const relative = typeof declared === 'string' ? declared : declared?.default
  if (relative === undefined) throw new Error(`assembled team graph: ${pkg.name ?? manifestPath} declares no ./client export`)
  return resolve(dirname(manifestPath), relative)
}

function rowOf(pkg: PackageManifest, manifestPath: string): ComposedClientRow {
  const declaration = pkg.dsh?.client
  const name = pkg.name
  if (name === undefined || declaration === undefined) throw new Error(`assembled team graph: incomplete row at ${manifestPath}`)
  return {
    id: name,
    url: comboReference([name], 'fx'),
    rev: 'fx',
    bundlePath: clientBundle(manifestPath, pkg),
    ...(declaration.inject === undefined ? {} : { inject: declaration.inject }),
    ...(declaration.external === undefined ? {} : { external: declaration.external }),
    ...(declaration.immediately === true ? { immediately: true } : {}),
  }
}

function harnessRows(): ComposedClientRow[] {
  const entries = composeEntries(BUNDLE_LAYERS.map((layer) => {
    const declared = (readManifest(layer.manifest) as { dsh: { bundle: { patch: string | string[] } } }).dsh.bundle
    return bundlePatchPaths(layer.dir, declared)
      .flatMap(patch => loadOverlayPatches('assembled team graph', patch))
  })) as ComposedEntry[]
  const rows: ComposedClientRow[] = []
  for (const entry of entries) {
    if (entry.disabled === true || typeof entry.name !== 'string') continue
    const manifestPath = harnessManifests.get(entry.name)
    if (manifestPath === undefined) continue
    const pkg = readManifest(manifestPath)
    if (pkg.dsh?.client?.platform !== 'web') continue
    if (pkg.name !== entry.name) {
      throw new Error(`assembled team graph: ${entry.name} resolved package ${pkg.name ?? '<unnamed>'}`)
    }
    rows.push(rowOf(pkg, manifestPath))
  }
  return rows
}

function teamRow(): ComposedClientRow {
  const manifestPath = join(REPO_ROOT, 'package.json')
  const pkg = readManifest(manifestPath)
  if (pkg.name !== TEAM_PLUGIN_ID) throw new Error(`assembled team graph: ${manifestPath} names ${pkg.name ?? '<unnamed>'}`)
  return rowOf(pkg, manifestPath)
}

/** The one row the Host preloads as a parser-blocking bootstrap batch, ahead of `AppWebEntry.create()`. */
const BOOTSTRAP_IDS: readonly string[] = ['@deepseek-ai/dsh-client-modules']

function bootGraph(rows: readonly ComposedClientRow[]): WebBootGraph {
  const ids = rows.map(row => row.id)
  const bootstrap = ids.filter(id => BOOTSTRAP_IDS.includes(id))
  const application = ids.filter(id => !BOOTSTRAP_IDS.includes(id))
  return {
    rev: 'fx',
    entries: rows.map(({ bundlePath: _bundlePath, ...entry }) => entry),
    // Two phases, as the Host composes them: the module system itself must already be a
    // registered row when `AppWebEntry.create()` asks `window.__ModuleLoader__` for it.
    batches: [
      ...(bootstrap.length === 0 ? [] : [{ phase: 'bootstrap' as const, url: comboReference(bootstrap, 'fx'), rev: 'fx', entries: bootstrap }]),
      ...(application.length === 0 ? [] : [{ phase: 'application' as const, url: comboReference(application, 'fx'), rev: 'fx', entries: application }]),
    ],
  }
}

/**
 * Compose the page's client rows, optionally omitting named rows.
 * @param options - `exclude` names rows this composition leaves out; a fixture never reloads, so the
 *   live-reload row is the one omission a snapshot-style mount needs.
 * @returns the ordered rows, the boot graph and every bundle body the graph references.
 */
export function composeTeamClientGraph(options: { readonly exclude?: readonly string[] } = {}): ComposedTeamClient {
  const omitted = new Set(options.exclude)
  const rows = (orderByModuleGraph([...harnessRows(), teamRow()]) as ComposedClientRow[])
    .filter(row => !omitted.has(row.id))
  const graph = bootGraph(rows)
  const bundles = new Map(rows.map(row => [row.url, readFileSync(row.bundlePath, 'utf8')]))
  for (const batch of graph.batches) {
    bundles.set(batch.url, batch.entries.map((id) => {
      const row = rows.find(candidate => candidate.id === id)
      if (row === undefined) throw new Error(`assembled team graph: batch names uncomposed row ${id}`)
      const code = bundles.get(row.url)
      if (code === undefined) throw new Error(`assembled team graph: missing bundle text for ${id}`)
      return code
    }).join('\n;\n'))
  }
  return { rows: [...rows], graph, bundles }
}

export function describeRows(client: ComposedTeamClient): string[] {
  return client.rows.map((row) => {
    const injects = row.inject === undefined ? '' : ` inject:${row.inject.join(',')}`
    return `  ${row.id}${injects} → ${row.bundlePath}`
  })
}

export function assertTeamRowPresent(client: ComposedTeamClient): void {
  const team = client.rows.find(row => row.id === TEAM_PLUGIN_ID)
  if (team === undefined) {
    throw new Error(`assembled team graph: ${TEAM_PLUGIN_ID} is absent from the composed graph (${client.rows.length} rows)`)
  }
  if (!client.graph.batches.some(batch => batch.entries.includes(TEAM_PLUGIN_ID))) {
    throw new Error(`assembled team graph: ${TEAM_PLUGIN_ID} has a row but no batch entry`)
  }
  if (!client.bundles.has(team.url)) {
    throw new Error(`assembled team graph: ${TEAM_PLUGIN_ID} declares ${team.bundlePath} but no bundle text was read`)
  }
}

export function moduleLoaderFacade(client: ComposedTeamClient): string {
  const [facade] = bootInjections(client.graph)
  if (facade?.kind !== 'script') throw new Error('assembled team graph: injected ModuleLoader facade row missing')
  return facade.text
}

export function bootstrapBatch(client: ComposedTeamClient): string {
  const url = client.graph.batches.find(batch => batch.phase === 'bootstrap')?.url
  const text = url === undefined ? undefined : client.bundles.get(url)
  if (text === undefined) throw new Error('assembled team graph: parser-preloaded bootstrap batch missing')
  return text
}

export type FixtureModuleLoader = ClientModuleLoaderTarget
export { pathToFileURL }
