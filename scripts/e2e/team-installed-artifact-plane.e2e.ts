/**
 * N10 B1: the installed artifact plane.
 *
 * I01/I02 under the real install form the entry demands: the built bundle is
 * staged the way `dsh plugin add` installs it (no source tree, dependencies
 * closed inside the staged package) and mounted as a profile package of a real
 * temporary profile, loaded by the public Web scaffold — never a command-line
 * overlay over the source checkout. The assertions read the running
 * composition (Host/Client mounts through the staged install), the version the
 * Host derives from the installed manifest, the management surface's own row
 * states, and the ordinary session's absence of Team panel content while the
 * same profile still carries the bundle.
 *
 * The negative lane mutates the staged copy after staging — a missing client
 * entry and a missing satellite-row entry — and asserts the real refusal
 * channels: the boot diagnostic names the entry and its module error, and the
 * Host's own inventory shows the row without an active fiber while its
 * successful sibling rows keep running. Whether the plugin management page
 * must additionally render a non-activated row is settled by architecture
 * ruling (2026-11-08: option 1 — the boot-level refusal plus the genuinely
 * non-activated row satisfies "no silent skip"), so no page-state assertion is
 * invented here, and no DOM attribute is ever defaulted into a state.
 */
import { afterEach, it, expect } from 'vitest'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { readFile, readdir, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'
import { readPluginInventory } from '@deepseek-ai/dsh-host-plugin-inventory'
import {
  CHROME, HOME, STAGED_BUNDLE, TEAM_ROOT, UI11_SHOTS,
  closeScenario, connectFreshWorkspaceZh, installLocalBundle, launchWebScaffold,
  openSettings, watchConsole,
} from './__external-agent-team-support.ts'
import type { WebScaffold } from './__external-agent-team-support.ts'

let scaffold: WebScaffold | undefined
let browser: Browser | undefined

afterEach(async () => {
  await browser?.close(); browser = undefined
  await scaffold?.close(); scaffold = undefined
  await closeScenario()
})

async function bootInstalledPage(): Promise<{ page: Page; consoleWatch: { warnings: string[]; pageErrors: string[] } }> {
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  const consoleWatch = watchConsole(page)
  await page.goto(scaffold!.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold!.workspaceCwd, 'team-workspace')
  return { page, consoleWatch }
}

/**
 * The Host's own inventory: per-entry config `enabled` joined with the live
 * `fiberPhase` (null without a live fiber). This is the composition truth the
 * plugin manager page renders from — reading it here asserts state instead of
 * inferring it from DOM attributes.
 */
async function inventory(): Promise<{
  rows: Array<{ id: string; module: string; enabled: boolean; phase: string | null }>
  presets: Array<{ id: string; isDefault: boolean; modules: string[] }>
}> {
  const snapshot = await readPluginInventory(scaffold!.ctx)
  return {
    rows: snapshot.entries.map(entry => ({
      id: entry.entryId,
      module: entry.moduleName,
      enabled: entry.enabled,
      phase: entry.fiberPhase,
    })),
    presets: (snapshot.agentPresets ?? []).map(group => ({
      id: group.id,
      isDefault: group.isDefault,
      modules: group.rows.map(row => row.moduleName),
    })),
  }
}

/** One bundle row's real state, or undefined when the entry is not listed at all. */
async function rowState(rowPrefix: string): Promise<{ id: string; module: string; enabled: boolean; phase: string | null } | undefined> {
  return (await inventory()).rows.find(row => row.id.includes(rowPrefix))
}

/**
 * The broken row must first be a real, enabled configuration row — a row that
 * is simply absent is a different fact — and only then be shown to have no
 * live fiber. The two are asserted separately, never one `?? null`.
 */
async function expectRowWithoutActiveFiber(rowPrefix: string, module: string): Promise<void> {
  const row = await rowState(rowPrefix)
  expect(row, `the inventory lists row ${rowPrefix}`).toBeDefined()
  expect(row!.module, `row ${rowPrefix} module`).toBe(module)
  expect(row!.enabled, `row ${rowPrefix} is enabled in configuration`).toBe(true)
  expect(row!.phase, `row ${rowPrefix} has no live fiber`).toBe(null)
}

async function expectRowActive(rowPrefix: string): Promise<void> {
  const row = await rowState(rowPrefix)
  expect(row, `the inventory lists row ${rowPrefix}`).toBeDefined()
  expect(row!.phase, `row ${rowPrefix} fiberPhase`).toBe('active')
}

/** Boot while capturing the real boot diagnostic channel, then restore it. */
async function bootCapturingDiagnostic(): Promise<{ error: unknown; diagnostic: string }> {
  const original = process.stderr.write.bind(process.stderr)
  let diagnostic = ''
  process.stderr.write = ((chunk: unknown, ...rest: unknown[]): boolean => {
    diagnostic += String(chunk)
    return (original as (...args: unknown[]) => boolean)(chunk, ...rest)
  }) as typeof process.stderr.write
  try {
    scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] } })
    return { error: undefined, diagnostic }
  } catch (error) {
    return { error, diagnostic }
  } finally {
    process.stderr.write = original
  }
}

/** Recursive sha256 manifest of every regular file under `root/rel`; a file scope hashes itself. */
async function hashTree(root: string, rel: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const hashFile = async (path: string, key: string): Promise<void> => {
    out[key] = createHash('sha256').update(await readFile(path)).digest('hex')
  }
  const statOf = await stat(join(root, rel))
  if (!statOf.isDirectory()) {
    await hashFile(join(root, rel), basename(rel))
    return out
  }
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
      const child = dir === '' ? entry.name : `${dir}/${entry.name}`
      if (entry.isDirectory()) await walk(child)
      else await hashFile(join(root, child), child)
    }
  }
  await walk(rel)
  return out
}

it('stages exactly the built bytes the gates ran', async () => {
  // The installed bundle must be the artifact the full gates measured: every
  // shipped runtime file of the staged copy is byte-identical to this tree's
  // built output, so the smoke/gates numbers describe the installed bytes.
  await installLocalBundle()
  const scopes = [
    'packages/agent-team/lib',
    'packages/tool-agent-team/lib',
    'packages/client-agent-team/lib',
    'packages/agent-team/core-skills',
    'cordis.patch.yml',
  ]
  for (const scope of scopes) {
    if (!existsSync(join(TEAM_ROOT, scope))) continue
    const built = await hashTree(TEAM_ROOT, scope)
    const staged = await hashTree(STAGED_BUNDLE, scope)
    expect(Object.keys(staged).sort(), `${scope}: file sets differ`).toEqual(Object.keys(built).sort())
    for (const [rel, hash] of Object.entries(built)) {
      expect(staged[rel], `${scope}/${rel} differs between built tree and staged install`).toBe(hash)
    }
    console.log(`PROBE_IDENTITY ${scope}: ${Object.keys(built).length} files byte-identical`)
  }
}, 240_000)

it('loads the staged bundle as the actual installed artifact plane', async () => {
  await installLocalBundle()

  // Staged identity: the staged manifest is this build's manifest, and the
  // staged copy carries built outputs only — the installer copy filters the
  // source plane out, so nothing can resolve back into `src/`.
  const stagedManifest = JSON.parse(await readFile(join(STAGED_BUNDLE, 'package.json'), 'utf8')) as { version: string }
  const builtManifest = JSON.parse(await readFile(join(TEAM_ROOT, 'package.json'), 'utf8')) as { version: string }
  expect(stagedManifest.version).toBe(builtManifest.version)
  expect(stagedManifest.version).not.toBe('')
  expect(existsSync(join(STAGED_BUNDLE, 'packages/agent-team/lib/index.js'))).toBe(true)
  expect(existsSync(join(STAGED_BUNDLE, 'packages/client-agent-team/lib/index.js'))).toBe(true)
  expect(existsSync(join(STAGED_BUNDLE, 'packages/agent-team/src'))).toBe(false)
  expect(existsSync(join(STAGED_BUNDLE, 'cordis.patch.yml'))).toBe(true)

  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] } })
  const { page, consoleWatch } = await bootInstalledPage()

  // Official install form: a profile document mounts the staged package dir.
  const profileFiles = await readdir(join(HOME, 'profiles', 'scaffold'))
  const carriers: string[] = []
  for (const name of profileFiles.filter(name => name.endsWith('.yml') || name.endsWith('.json') || name.endsWith('.yaml'))) {
    if ((await readFile(join(HOME, 'profiles', 'scaffold', name), 'utf8')).includes(STAGED_BUNDLE)) carriers.push(name)
  }
  expect(carriers.length, `profile documents naming the staged package: ${carriers.join(', ')}`).toBeGreaterThan(0)

  // Real mounts through the staged install.
  expect(scaffold.ctx.get('agentTeam')).toBeDefined()
  expect(scaffold.ctx.clientModules.graph().entries.some(entry => entry.id === '@contexera/dsh-agent-team')).toBe(true)

  // The version the running Host derives comes from the installed manifest of
  // the staged copy — the same number the staged manifest states. The settings
  // block states the verdict in words; the Host operation is the read that
  // resolves the version from the staged install itself.
  const report = await scaffold.ctx.agentTeam.environmentForClient({})
  expect(report.verdict).toBe('ok')
  expect(report.bundleVersion).toBe(stagedManifest.version)
  await openSettings(page)
  const panel = page.getByRole('dialog')
  await panel.getByRole('button', { name: '团队', exact: true }).click()
  const block = panel.locator('[data-environment]')
  await block.waitFor()
  await expect.poll(async () => await block.getAttribute('data-environment')).toBe('ok')
  const text = (await block.textContent()) ?? ''
  expect(text).toContain('在支持范围内')
  expect(text).not.toContain('unknown')

  // The Host's own inventory carries the composition truth: each of the
  // bundle's rows is enabled and has a live fiber in the `active` phase. No
  // state is inferred from the management page's DOM here.
  const inv = await inventory()
  console.log('PROBE_INVENTORY', JSON.stringify(inv))
  const bundleRows = ['contexera-agent-team-host', 'contexera-agent-team-client', 'contexera-agent-team-invariant']
  for (const id of bundleRows) {
    const row = inv.rows.find(entry => entry.id.includes(id))
    expect(row, `inventory row ${id}`).toBeDefined()
    expect(row!.enabled, `row ${id} enabled`).toBe(true)
    expect(row!.phase, `row ${id} fiberPhase`).toBe('active')
  }
  expect(inv.presets.length, 'the installed bundle composes its preset groups').toBeGreaterThan(0)

  // The management page still renders for the human operator — captured as
  // user-visible evidence, with no state asserted from its attributes.
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'detached' }).catch(() => undefined)
  await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click()
  const pluginPanel = page.locator('[data-plugin-panel]')
  await pluginPanel.waitFor()
  await page.screenshot({ path: join(UI11_SHOTS, 'installed-artifact-plane.png'), fullPage: true })
  await page.keyboard.press('Escape')
  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
}, 240_000)

it('mounts no Team surface in the same installed-profile ordinary session', async () => {
  await installLocalBundle()
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] } })
  const { page, consoleWatch } = await bootInstalledPage()

  // The bundle is a package of this very temporary profile, and the ordinary
  // plane's own preset compositions are readable from the Host inventory …
  expect(existsSync(join(STAGED_BUNDLE, 'package.json'))).toBe(true)
  // … yet the ordinary session carries no Team panel content until the user
  // enters Team mode; the shell's Team entry is a Client row of the installed
  // bundle and is present by design (the isolation is on the session surface).
  expect(await page.locator('[data-team-action]').count()).toBe(0)
  expect(await page.locator('[data-team-count-badge]').count()).toBe(0)
  // The model side: the presets the ordinary plane composes name no Team
  // module — no Team tool row, no Team context, no Team persona — read from the
  // Host's own composition inventory, not inferred from the page.
  const inv = await inventory()
  console.log('PROBE_PRESETS', JSON.stringify(inv.presets))
  expect(inv.presets.length, 'the ordinary plane composes its presets').toBeGreaterThan(0)
  for (const preset of inv.presets) {
    const teamRows = preset.modules.filter(module => module.startsWith('@contexera/dsh-agent-team'))
    expect(teamRows, `ordinary preset ${preset.id} composes Team modules: ${teamRows.join(', ')}`).toEqual([])
  }
  await page.screenshot({ path: join(UI11_SHOTS, 'ordinary-session-no-team.png'), fullPage: true })
  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
}, 240_000)

it('refuses a missing client entry at mount instead of silently composing it', async () => {
  // Mutation 1: the bundle's client entry export disappears from the staged
  // copy. The Client row must not end up composed as if the file were there.
  await installLocalBundle()
  await rm(join(STAGED_BUNDLE, 'packages/client-agent-team/lib/index.js'), { force: true })
  const boot = await bootCapturingDiagnostic()
  if (boot.error !== undefined) {
    console.log('PROBE_CLIENT_THREW', String(boot.error), boot.diagnostic)
    const text = `${String(boot.error)}${boot.diagnostic}`
    // No disjunction: the refusal must name the entry, the module failure and
    // the exact missing file together — any one of them alone proves nothing.
    expect(text).toMatch(/contexera-agent-team-client/)
    expect(text).toMatch(/Cannot find module/)
    expect(text).toMatch(/client-agent-team\/lib\/index\.js/)
    return
  }
  console.log('PROBE_CLIENT_GRAPH', JSON.stringify(scaffold!.ctx.clientModules.graph().entries.map(entry => entry.id)))
  expect(scaffold!.ctx.clientModules.graph().entries.some(entry => entry.id === '@contexera/dsh-agent-team'),
    'the Client row composed from a missing entry — silent skip').toBe(false)
  // The real boot diagnostic names the entry, the module error and the exact
  // missing file …
  expect(boot.diagnostic).toMatch(/contexera-agent-team-client/)
  expect(boot.diagnostic).toMatch(/Cannot find module/)
  expect(boot.diagnostic).toMatch(/client-agent-team\/lib\/index\.js/)
  // … and the inventory shows that configured row without a live fiber, while
  // the Host row keeps its active one — sibling rows surviving is not success.
  await expectRowWithoutActiveFiber('contexera-agent-team-client', '@contexera/dsh-agent-team')
  await expectRowActive('contexera-agent-team-host')
  await closeScenario()
}, 240_000)

it('names the failing satellite row at boot and leaves it without an active fiber', async () => {
  // Mutation 2: the `./invariant` subpath entry disappears. The scaffold
  // refuses to activate that row — the boot diagnostic names the entry and the
  // module error, the row has no active fiber, and the Host row keeps serving.
  await installLocalBundle()
  await rm(join(STAGED_BUNDLE, 'packages/agent-team/lib/invariant.js'), { force: true })
  const boot = await bootCapturingDiagnostic()
  if (boot.error !== undefined) {
    console.log('PROBE_INV_THREW', String(boot.error), boot.diagnostic)
    const text = `${String(boot.error)}${boot.diagnostic}`
    // No disjunction: entry, module failure and the exact missing file.
    expect(text).toMatch(/contexera-agent-team-invariant/)
    expect(text).toMatch(/Cannot find module/)
    expect(text).toMatch(/agent-team\/lib\/invariant\.js/)
    return
  }
  expect(boot.diagnostic, 'the boot diagnostic must name the failing row').toMatch(/contexera-agent-team-invariant/)
  expect(boot.diagnostic).toMatch(/Cannot find module/)
  expect(boot.diagnostic).toMatch(/agent-team\/lib\/invariant\.js/)
  await expectRowWithoutActiveFiber('contexera-agent-team-invariant', '@contexera/dsh-agent-team/invariant')
  await expectRowActive('contexera-agent-team-host')
  const page = (await bootInstalledPage()).page
  await page.screenshot({ path: join(UI11_SHOTS, 'broken-artifact-missing-export.png'), fullPage: true })
  await closeScenario()
}, 240_000)
