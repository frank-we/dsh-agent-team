/**
 * N10 B3: the ordinary Session's continuation across Team mode and a full
 * unload (ar's 2026-11-08 dated-Ruling minimal form for I02/I09) — the same
 * installed profile, the same ordinary Session, real requests before, between
 * and after, with the post-switch records read from the Session itself.
 *
 * The deterministic adapter (free provider route + the model overlay) is the
 * same fixture the B1 delta lane uses; it changes only the routing landing
 * point. A full unload is the real bundle toggle through the plugin manager,
 * and the installed plane answers that toggle in two measured forms on this
 * fixture — applied live, or saved with `restart-required` — so the lane
 * accepts the answer it gets instead of pinning one, and itemises what
 * actually left either way: the profile manifest's selection list, the Host's
 * own row, the loader entries the bundle owned, the Client injection, the
 * Host's inventory, and then a new ordinary request on the same Session.
 */
import { afterEach, it, expect } from 'vitest'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { readPluginInventory } from '@deepseek-ai/dsh-host-plugin-inventory'
import {
  CHROME, HOME, STAGED_BUNDLE, TEAM_ROOT, UI11_SHOTS,
  closeScenario, connectFreshWorkspaceZh, installLocalBundle, launchWebScaffold, watchConsole,
} from './__external-agent-team-support.ts'
import type { WebScaffold } from './__external-agent-team-support.ts'

let scaffold: WebScaffold | undefined
let browser: Browser | undefined

afterEach(async () => {
  await browser?.close(); browser = undefined
  await scaffold?.close(); scaffold = undefined
  await closeScenario()
})

const PROVIDER = 'n10-deterministic'
const MODEL = 'n10-deterministic-model'
const BUNDLE = '@contexera/dsh-agent-team'
const MODEL_OVERLAY = join(TEAM_ROOT, 'scripts/e2e/n10-deterministic-model.overlay.yml')
const TEAM_NOTICE_SUMMARY = 'Team Inbox has unread work.'

class DeterministicAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  private readonly script: StreamChunk[][] = []

  enqueue(response: StreamChunk[]): void { this.script.push(response) }

  override providerInfo(provider: string): LlmProviderInfo { return { id: provider, name: 'N10 deterministic' } }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: MODEL, name: 'N10 deterministic model', contextWindow: 128_000 }])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    // Capacity rides resolveModel's nested context only: the Host's route
    // admission reads `context.contextWindow` and drops a top-level field.
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 128_000 } })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const next = this.script.shift()
    if (next === undefined) throw new Error('the deterministic adapter has no scripted response left')
    for (const chunk of next) yield chunk
  }
}

const text = (body: string): StreamChunk[] => [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: body },
  { type: 'block-end', index: 0, block: { type: 'text', text: body } },
  { type: 'usage', usage: { inputTokens: 10, outputTokens: body.length } },
  { type: 'finish', reason: { kind: 'stop' } },
]

const toolCall = (id: string, name: string, args: object): StreamChunk[] => [
  { type: 'block-start', index: 0, blockType: 'tool-call' },
  { type: 'tool-call-delta', index: 0, id: id as never, name, argumentsDelta: JSON.stringify(args) },
  { type: 'block-end', index: 0, block: { type: 'tool-call', id: id as never, name, arguments: JSON.stringify(args) } },
  { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
  { type: 'finish', reason: { kind: 'tool-calls' } },
]

function toolNamesOf(request: GenerateOptions): string[] {
  const tools = (request as { tools?: ReadonlyArray<{ name?: string }> }).tools ?? []
  return tools.map(tool => tool.name ?? '')
}

async function waitFor(what: string, holds: () => boolean, deadlineMs = 30_000): Promise<void> {
  const deadline = Date.now() + deadlineMs
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

/** Every durable file under the scaffold's own persistence root. */
async function durableFiles(): Promise<string[]> {
  const found: string[] = []
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const child = join(dir, entry.name)
      if (entry.isDirectory()) await walk(child)
      else found.push(child)
    }
  }
  await walk(scaffold!.persistenceRoot)
  return found
}

/** Byte sizes of every durable file, for the zero-late-write comparison. */
async function durableSizes(): Promise<Map<string, number>> {
  const sizes = new Map<string, number>()
  for (const file of await durableFiles()) sizes.set(file, (await stat(file)).size)
  return sizes
}

/** The Session's own records: ordinary turns only, and no Team notice ever. */
function sessionRecords(sessionId: Parameters<NonNullable<typeof scaffold>['ctx']['sessions']['get']>[0]) {
  const session = scaffold!.ctx.sessions.get(sessionId)
  expect(session, 'the ordinary Session is readable through the sessions registry').toBeDefined()
  return session!.ownEvents() as unknown as ReadonlyArray<{ type: string; data?: unknown }>
}

/** Drive one real turn on the ordinary Session through the shipped composer; returns the request count after it. */
async function driveOrdinaryTurn(
  page: Page,
  agent: NonNullable<ReturnType<NonNullType<typeof scaffold>['ctx']['agents']['get']>>,
  adapter: DeterministicAdapter, tag: string, baseline: number,
): Promise<number> {
  adapter.enqueue(toolCall(`${tag}-call`, 'bash', { command: `echo ${tag}` }))
  adapter.enqueue(text(`the ${tag} turn is done`))
  const composer = page.locator('[data-composer-input][contenteditable="true"]').last()
  await composer.waitFor()
  await composer.fill(`Run the echo command and answer briefly (${tag}).`)
  await composer.press('Enter')
  await waitFor(`the ${tag} request to reach the adapter`, () => adapter.requests.length > baseline)
  await agent.whenIdle()
  return adapter.requests.length
}

/** The recorded identity of this ordinary Session: its id, preset and input, per the I02 ruling. */
function recordOrdinaryIdentity(agent: NonNullable<ReturnType<NonNullable<typeof scaffold>['ctx']['agents']['list']>[number]>): void {
  const identity = {
    session: String(agent.session.id),
    preset: scaffold!.ctx.agentPresets.composedPreset(agent.ctx),
    selection: scaffold!.ctx.agentDefaultModel.currentSelection(),
  }
  console.log('PROBE_ORDINARY_SESSION', JSON.stringify(identity))
  expect(identity.preset, 'the ordinary Session is bound to an ordinary preset').toBeDefined()
  expect(identity.preset).not.toContain('team')
  expect(identity.selection).toMatchObject({ provider: PROVIDER, model: MODEL })
}

/** Boot the lane's fixture: the staged bundle on this profile plus the free-route deterministic adapter. */
async function bootLane(): Promise<{ page: Page; consoleWatch: { warnings: string[]; pageErrors: string[] }; adapter: DeterministicAdapter }> {
  await installLocalBundle()
  scaffold = await launchWebScaffold({
    harnessHome: HOME,
    profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] },
    extraOverlayPath: MODEL_OVERLAY,
  })
  const adapter = new DeterministicAdapter()
  // The fixture changes only the routing landing point: the route is free
  // before the registration and the composition the Host reports is identical
  // before and after it.
  expect(scaffold.ctx.llm.listProviders().map(provider => provider.id),
    'the deterministic provider route is already taken').not.toContain(PROVIDER)
  const before = await readPluginInventory(scaffold.ctx)
  scaffold.ctx.llm.registerAdapter([PROVIDER], adapter)
  expect(scaffold.ctx.llm.listProviders().map(provider => provider.id),
    'the deterministic provider route was not registered').toContain(PROVIDER)
  const after = await readPluginInventory(scaffold.ctx)
  const shape = (snapshot: Awaited<ReturnType<typeof readPluginInventory>>): string => JSON.stringify([
    ...snapshot.entries.map(entry => [entry.entryId, entry.enabled, entry.fiberPhase]),
    ...(snapshot.agentPresets ?? []).map(group => [group.id, group.isDefault, group.rows.map(row => row.moduleName)]),
  ])
  expect(shape(after), 'the adapter registration changed the composition').toBe(shape(before))

  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  const consoleWatch = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'n10-restore')
  return { page, consoleWatch, adapter }
}

it('keeps the same ordinary Session serving across Team mode and a full unload', async () => {
  const { page, adapter } = await bootLane()
  const agent = scaffold!.ctx.agents.list()[0]
  expect(agent, 'the ordinary Session has a live Agent').toBeDefined()
  recordOrdinaryIdentity(agent!)
  const sessionId = agent!.session.id

  // Turn 1 — before any Team contact.
  const afterFirst = await driveOrdinaryTurn(page, agent!, adapter, 'before-team', adapter.requests.length)
  expect(toolNamesOf(adapter.requests[afterFirst - 1]!).some(name => name.startsWith('team_'))).toBe(false)

  // Team mode mounts on the same profile …
  await page.getByRole('button', { name: '团队', exact: true }).click()
  await expect.poll(() => page.locator('[data-team-action]').count()).toBeGreaterThan(0)
  // … and back to ordinary mode: Team mode renames the browser seat's own top
  // row to the leave action, so the ordinary-mode rail row is not the way out.
  const leaveTeam = page.locator('button[data-team-action="leave"]')
  await leaveTeam.waitFor()
  await leaveTeam.click()
  await expect.poll(() => page.locator('[data-team-action]').count()).toBe(0)
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.agentTeamMode ?? null)).toBe(null)

  // Turn 2 — the same Session continues in ordinary mode after the switch.
  const afterSecond = await driveOrdinaryTurn(page, agent!, adapter, 'after-team-mode', adapter.requests.length)
  expect(afterSecond, 'the ordinary Session kept serving after the mode switch').toBeGreaterThan(afterFirst)
  const switchedRequest = adapter.requests[afterSecond - 1]!
  expect(toolNamesOf(switchedRequest).some(name => name.startsWith('team_'))).toBe(false)
  expect(JSON.stringify(switchedRequest)).not.toContain(BUNDLE)

  // The full unload — the real bundle toggle through the plugin manager.
  // The application answer is accepted explicitly rather than pinned: on this
  // fixture the same toggle was measured both applying live and saved for the
  // next start, and the ruling is that the answer does not decide whether the
  // Team actually left. So the lane itemises what actually left instead:
  // the manifest's selection list, the Host's own row, the loader entries the
  // bundle owned, the Client injection, the Host inventory, and then a new
  // ordinary request on the same Session.
  const unload = await scaffold!.ctx.pluginManager.setBundleEnabled(BUNDLE, false)
  console.log('PROBE_UNLOAD', JSON.stringify(unload))
  expect(unload.changed, 'the bundle toggle did not change the profile').toBe(true)
  expect(['applied', 'restart-required'], `the unload answer: ${String(unload.application)}`)
    .toContain(unload.application)
  if (unload.application === 'restart-required') {
    expect(typeof unload.restartReason, 'a saved unload names why it waits').toBe('string')
    console.log('PROBE_UNLOAD_REASON', String(unload.restartReason))
  }
  // The durable fact, read from the manifest's selection list itself: a
  // document merely naming the package proves nothing (a dependency does too).
  const manifest = JSON.parse(await readFile(join(HOME, 'profiles', 'scaffold', 'package.json'), 'utf8')) as {
    dsh?: { profile?: { bundles?: readonly string[] } }
  }
  const selectedBundles = manifest.dsh?.profile?.bundles ?? []
  console.log('PROBE_MANIFEST_BUNDLES', JSON.stringify(selectedBundles))
  expect(selectedBundles, 'the profile manifest still selects the bundle').not.toContain(BUNDLE)

  // What actually left, item by item, in either answer.
  expect(scaffold!.ctx.get('agentTeam'), 'the Team Host row outlived the unload').toBeUndefined()
  const teamEntries = ([...scaffold!.ctx.loader.entries()] as unknown as Array<{ id: string }>)
    .filter(entry => entry.id.includes('contexera-agent-team'))
  expect(teamEntries.map(entry => entry.id), 'loader entries the bundle owned outlived the unload').toEqual([])
  expect(scaffold!.ctx.clientModules.graph().entries.some(entry => entry.id === BUNDLE),
    'the Client injection outlived the unload').toBe(false)
  expect(await readBundleRows(), 'no team rows remain in the Host inventory').toEqual([])

  // Turn 3 — the same ordinary Session still serves real requests afterwards.
  const afterThird = await driveOrdinaryTurn(page, agent!, adapter, 'after-unload', adapter.requests.length)
  expect(afterThird, 'the ordinary Session kept serving after the unload').toBeGreaterThan(afterSecond)
  const lastRequest = adapter.requests[afterThird - 1]!
  expect(toolNamesOf(lastRequest).some(name => name.startsWith('team_'))).toBe(false)
  expect(JSON.stringify(lastRequest)).not.toContain(BUNDLE)

  // The Session's own records: ordinary turns only, no Team notice ever.
  const events = sessionRecords(sessionId)
  expect(events.filter(event => event.type === 'tool/call').length, 'each turn executed its ordinary tool').toBe(3)
  expect(events.filter(event => event.type === 'user/message'
    && JSON.stringify(event.data ?? {}).includes(TEAM_NOTICE_SUMMARY)).length, 'a Team notice reached the ordinary Session').toBe(0)
  await page.screenshot({ path: join(UI11_SHOTS, 'ordinary-session-after-unload.png'), fullPage: true })

  // Zero late writes after the unload settles.
  const sizesBefore = await durableSizes()
  await new Promise(resolve => setTimeout(resolve, 2_000))
  for (const [file, size] of sizesBefore) {
    expect((await stat(file)).size, `late write into ${file} after the unload settled`).toBe(size)
  }
}, 240_000)

/** The bundle rows the Host's own inventory still lists, read from the composition truth. */
async function readBundleRows(): Promise<Array<{ id: string; enabled: boolean }>> {
  const snapshot = await readPluginInventory(scaffold!.ctx)
  return snapshot.entries
    .filter(entry => entry.moduleName.startsWith(BUNDLE))
    .map(entry => ({ id: entry.entryId, enabled: entry.enabled }))
}
