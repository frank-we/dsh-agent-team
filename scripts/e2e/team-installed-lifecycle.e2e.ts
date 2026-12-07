/**
 * N10 B2: the installed-plane lifecycle lanes — I07 (an exact reload during
 * notification scheduling must neither duplicate nor lose the notice) and I08
 * (a full unload must wait for real in-flight work, settle bounded, and leave
 * no late writes, timers or rows behind).
 *
 * The Member is created through the shipped Agent dialog — the path that boots
 * a real Member Session on this install. The lifecycle operations themselves
 * are the Host's own: the bundle toggle through the plugin manager and the Host
 * row's fiber restart. No fault is injected; the holds are real in-flight work.
 */
import { afterEach, it, expect } from 'vitest'
import { mkdir, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import {
  BROWSER_ARTIFACTS, CHROME, HOME, STAGED_BUNDLE, TEAM_ROOT,
  closeScenario, connectFreshWorkspaceZh, installLocalBundle, launchWebScaffold,
} from './__external-agent-team-support.ts'
import type { WebScaffold } from './__external-agent-team-support.ts'
import { readPluginInventory } from '@deepseek-ai/dsh-host-plugin-inventory'

let scaffold: WebScaffold | undefined
let browser: Browser | undefined

afterEach(async () => {
  await browser?.close(); browser = undefined
  await scaffold?.close(); scaffold = undefined
  await closeScenario()
})

interface AddressBindingRow { readonly currentSessionId: string; readonly state: string }
interface AddressLedgerFace { executionBindingOf(memberId: string, workspaceId: string): AddressBindingRow | undefined }
const addressBindingOf = (team: unknown, memberId: string, workspaceId: string): AddressBindingRow | undefined =>
  (team as { ledger: AddressLedgerFace }).ledger.executionBindingOf(memberId, workspaceId)
const addressSessionOf = (team: unknown, memberId: string, workspaceId: string): string => {
  const bound = addressBindingOf(team, memberId, workspaceId)
  if (bound === undefined) throw new Error(`Member '${memberId}' has no Binding in Workspace '${workspaceId}'`)
  return bound.currentSessionId
}
const TEAM_NOTICE_SUMMARY = 'Team Inbox has unread work.'
const PROVIDER = 'n10-lifecycle-deterministic'
const MODEL = 'n10-lifecycle-deterministic-model'
/** The overlay that points the composition's default model at the deterministic route. */
const MODEL_OVERLAY = join(TEAM_ROOT, 'scripts/e2e/n10-lifecycle-deterministic-model.overlay.yml')

/**
 * The lifecycle lane's own deterministic adapter. The scaffold's route-only
 * adapter cannot serve this lane: its `resolveModel` leaves the context
 * capacity unknown, so the Member's route admission stops every notice, and
 * its `stream()` refuses every request by design. The lane registers a
 * capacity-verifiable adapter on a free provider route — the ordinary-session
 * lane's existing pattern — without touching the Harness scaffold.
 */
class DeterministicAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  override providerInfo(provider: string): LlmProviderInfo { return { id: provider, name: 'N10 lifecycle deterministic' } }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: MODEL, name: 'N10 lifecycle deterministic model' }])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    // Capacity rides resolveModel's nested context only: the Host's route
    // admission reads `context.contextWindow` and drops a top-level field.
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 128_000 } })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const body = 'acknowledged'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: body }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: body } }
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: body.length } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function waitFor(what: string, holds: () => boolean, deadlineMs = 30_000): Promise<void> {
  const deadline = Date.now() + deadlineMs
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

/** The composition's team rows, as the Host's own inventory reports them right now. */
async function teamRows(): Promise<Array<{ id: string; enabled: boolean; phase: string | null }>> {
  const snapshot = await readPluginInventory(scaffold!.ctx)
  return snapshot.entries
    .filter(entry => entry.moduleName.startsWith('@contexera/dsh-agent-team'))
    .map(entry => ({ id: entry.entryId, enabled: entry.enabled, phase: entry.fiberPhase }))
}

/** Create one real Member through the shipped Agent dialog and return its live Agent. */
async function createInstalledMember(handle: string): Promise<{
  agent: NonNullable<ReturnType<NonNullable<typeof scaffold>['ctx']['agents']['get']>>
  workspaceId: string
  projectRef: string
  page: Page
}> {
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  await page.goto(scaffold!.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold!.workspaceCwd, 'n10-lifecycle')
  await page.getByRole('button', { name: '团队', exact: true }).click()
  const workspaceId = scaffold!.ctx.workspaceRegistry.list()[0]!.id
  const projectDialog = page.getByRole('dialog', { name: '新建项目' })
  await page.getByRole('button', { name: '新建项目' }).click()
  await projectDialog.getByLabel('名称').fill('n10 lifecycle')
  await projectDialog.getByRole('button', { name: '创建项目' }).click()
  const addDialog = page.getByRole('dialog', { name: '添加 Agent' })
  await page.getByRole('button', { name: '添加 Agent' }).click()
  await addDialog.getByLabel('名称').fill(handle)
  await addDialog.getByRole('button', { name: '创建 Agent' }).click()
  await page.getByText(handle, { exact: true }).waitFor({ timeout: 20_000 })
  const status = scaffold!.ctx.agentTeam.members({ workspaceId })
    .find((entry: { member: { handle: string } }) => entry.member.handle === handle)
  expect(status, 'the Members roster carries the created Member').toBeDefined()
  // The Member's Session boots a beat after its row renders — wait for the
  // live Agent instead of assuming the row implies the boot.
  await waitFor('the Member Session to go live', () => {
    const bound = addressBindingOf(scaffold!.ctx.agentTeam, String(status!.member.memberId), String(workspaceId))
    return bound !== undefined && scaffold!.ctx.agents.get(bound.currentSessionId as never) !== undefined
  })
  const agent = scaffold!.ctx.agents.get(addressSessionOf(scaffold!.ctx.agentTeam, String(status!.member.memberId), String(workspaceId)) as never)
  expect(agent, 'the Member has a live Agent').toBeDefined()
  const project = scaffold!.ctx.agentTeam.view({ workspaceId }).projects
    .find((entry: { name: string }) => entry.name === 'n10 lifecycle')
  return { agent: agent!, workspaceId, projectRef: (project as { projectRef: string }).projectRef, page }
}

/** Every durable Session file under the scaffold's persistence root. */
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

/**
 * BOTH durable stores with their store identity (ar 5898: a Session-root walk
 * alone is not the Team ledger, and an un-enumerated plane must never be
 * written as verified). The Team ledger lives at the loader home's own
 * `storages/agent_team.sqlite` (with its WAL/SHM siblings); anything missing
 * is recorded as missing, not skipped.
 */
async function durableStores(): Promise<Array<{ store: 'session' | 'team'; file: string; size: number | null }>> {
  const rows: Array<{ store: 'session' | 'team'; file: string; size: number | null }> = []
  for (const file of await durableFiles()) {
    rows.push({ store: 'session', file, size: (await stat(file)).size })
  }
  const storages = join(HOME, 'storages')
  let entries: Array<{ name: string }> = []
  try {
    entries = await readdir(storages)
  } catch {
    return [...rows, { store: 'team', file: storages, size: null }]
  }
  for (const entry of entries.filter(name => name.startsWith('agent_team.sqlite'))) {
    const file = join(storages, entry)
    rows.push({ store: 'team', file, size: (await stat(file)).size })
  }
  return rows
}

/** The Member Session's durable records, read through the public fold of its live Session. */
function noticeAdmissions(session: { ownEvents: () => readonly unknown[] }): number {
  const events = session.ownEvents() as unknown as ReadonlyArray<{ type: string; data?: unknown }>
  return events.filter(event => event.type === 'user/message'
    && JSON.stringify(event.data ?? {}).includes(TEAM_NOTICE_SUMMARY)).length
}

/** The Member's durable Session — read through the sessions registry, which survives the Host reload. */
function memberSession(sessionId: Parameters<NonNullable<typeof scaffold>['ctx']['sessions']['get']>[0]): { ownEvents: () => readonly unknown[] } {
  const session = scaffold!.ctx.sessions.get(sessionId)
  expect(session, 'the Member Session is live').toBeDefined()
  return session!
}

it('reloads the Host row during notification scheduling without duplicating or losing the notice', async () => {
  await installLocalBundle()
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] }, extraOverlayPath: MODEL_OVERLAY })
  scaffold.ctx.llm.registerAdapter([PROVIDER], new DeterministicAdapter())
  const { agent, workspaceId, projectRef } = await createInstalledMember('reload-worker')

  const entriesOf = (): Array<{ id: string; fiber: unknown }> => [...scaffold!.ctx.loader.entries()] as unknown as Array<{ id: string; fiber: unknown }>
  const hostEntry = entriesOf().find(entry => entry.id.includes('contexera-agent-team-host'))
  expect(hostEntry, 'the Host row is a loader entry').toBeDefined()
  const controllerEntry = entriesOf().find(entry => entry.id.includes('session-controller'))
  expect(controllerEntry, 'the session controller is a loader entry').toBeDefined()
  const hostServiceBefore = scaffold.ctx.get('agentTeam')
  const projectsBefore = scaffold.ctx.agentTeam.view({ workspaceId }).projects.length
  const controllerFiber = controllerEntry!.fiber

  // The mention arms the notice inside the first-fact window; the Host row
  // restarts while the batch is armed.
  const started = await scaffold.ctx.agentTeam.startThread({
    requestId: 'n10-reload-thread' as never, workspaceId, projectRef, kind: 'discussion',
    body: '@reload-worker the reload-window mention',
  })
  const reloadThreadRef = started.thread.threadRef
  await hostEntry!.fiber.restart()

  // The reload stands up a new Host instance over the same durable state.
  await waitFor('the reloaded Host to serve again', () => scaffold!.ctx.get('agentTeam') !== undefined
    && scaffold!.ctx.get('agentTeam') !== hostServiceBefore)
  expect(scaffold.ctx.agentTeam.view({ workspaceId }).projects.length, 'the reload kept the durable Projects').toBe(projectsBefore)
  // Identity compared as a boolean: asserting the Fiber objects themselves
  // would ask the reporter to serialize a Cordis fiber.
  expect(entriesOf().find(entry => entry.id.includes('session-controller'))?.fiber === controllerFiber,
    'the session controller survived the Host reload').toBe(true)

  // The notice lands exactly once — the reload neither re-delivered nor dropped
  // it. If the armed deadline did not survive the reload, the notice must at
  // least still be queued (debt preserved) — record which happened.
  const session = memberSession(agent.session.id)
  let admittedAfterReload = true
  try {
    await waitFor('the notice admitted into the Member Session', () => noticeAdmissions(session) >= 1, 60_000)
  } catch {
    admittedAfterReload = false
  }
  const queued = agent.inbox.nextStep.length + agent.inbox.nextTurn.length
  console.log('PROBE_RELOAD_OUTCOME', JSON.stringify({
    admittedAfterReload, admissions: noticeAdmissions(session), queued,
  }))
  if (admittedAfterReload) {
    await agent.whenIdle()
    expect(noticeAdmissions(session), 'the notice was admitted exactly once').toBe(1)
    const events = session.ownEvents() as unknown as ReadonlyArray<{ type: string }>
    // The delivered notice runs its own turn; an inherited conversation-turn
    // boundary from the pre-reload prefix may add one, so the assertion is a
    // bound, not an equality: the reload must never add a SECOND turn for the
    // same batch.
    expect(events.filter(event => event.type === 'turn/start').length, 'no duplicate turn for the delivered notice').toBeLessThanOrEqual(2)
  } else {
    // The armed notice did not survive the reload as a delivered or queued
    // item. The durable debt must still be owed by the ledger — read it from
    // the ledger itself, not from the live queue.
    // The old Member handle is not a live identity on the reloaded Host —
    // re-resolve the Member from the new instance over the same durable Session.
    const reStatus = scaffold.ctx.agentTeam.members({ workspaceId })
      .find((entry: { member: { handle: string } }) => entry.member.handle === 'reload-worker')
    const reAgent = scaffold.ctx.agents.get(addressSessionOf(scaffold.ctx.agentTeam, String(reStatus!.member.memberId), String(workspaceId)) as never)
    expect(reAgent, 'the reloaded Host serves the Member Session').toBeDefined()
    const inbox = scaffold.ctx.agentTeam.inboxForAgent(reAgent!, { workspaceId })
    const owed = inbox.items.find((item: { thread: { threadRef: string } }) => item.thread.threadRef === reloadThreadRef)
    console.log('PROBE_RELOAD_LEDGER_DEBT', JSON.stringify({
      owed: owed === undefined ? null : (owed as { unreadCount: number }).unreadCount,
    }))
    expect(owed, 'the ledger lost the mention Thread across the reload').toBeDefined()
    // A fresh mention on the reloaded Host delivers exactly one batch.
    await scaffold.ctx.agentTeam.startThread({
      requestId: 'n10-reload-thread-2' as never, workspaceId, projectRef, kind: 'discussion',
      body: '@reload-worker the post-reload mention',
    })
    await waitFor('the fresh notice admitted after the reload', () => noticeAdmissions(session) >= 1, 60_000)
    await agent.whenIdle()
    expect(noticeAdmissions(session), 'exactly one admission — no duplicate delivery').toBe(1)
  }
}, 240_000)

it('unloads the bundle around real in-flight work with a bounded settle and no late writes', async () => {
  await installLocalBundle()
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] }, extraOverlayPath: MODEL_OVERLAY })
  scaffold.ctx.llm.registerAdapter([PROVIDER], new DeterministicAdapter())
  const { agent, workspaceId, projectRef, page } = await createInstalledMember('unload-worker')
  await agent.whenIdle()

  const rowsBefore = await teamRows()
  expect(rowsBefore.filter(row => row.phase === 'active').length, 'the bundle rows are active before the unload').toBeGreaterThan(0)

  // I09 pre-unload positive (issue 37 line 117): the real Team Client row is
  // registered and the browser actually sits in Team mode, so the exit below
  // is observed from a live surface, never from a mode that was already left.
  expect(rowsBefore.some(row => row.id.includes('contexera-agent-team-client') && row.enabled && row.phase === 'active'),
    'the Team Client row is not registered active before the unload').toBe(true)
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.agentTeamMode ?? null)).not.toBe(null)
  const teamActionsBefore = await page.locator('[data-team-action]').count()
  expect(teamActionsBefore, 'no Team surface action is on the page before the unload').toBeGreaterThan(0)

  // Real in-flight work: a ledger commit that has not settled yet.
  const inflight = scaffold.ctx.agentTeam.startThread({
    requestId: 'n10-unload-inflight' as never, workspaceId, projectRef, kind: 'discussion',
    body: 'in-flight work during the unload',
  })

  // I08 flush hold at the PUBLIC seam (issue 37 line 271 allows the public
  // flush-hold time point; no fault is injected into the product): the shipped
  // flush entry awaits every `session/flush` listener, so an unresolved async
  // listener on the Member Session IS a real held flush. Scoped to this
  // Member's session so unrelated sessions never stall.
  const flushGate = Promise.withResolvers<void>()
  let flushHoldEntered = 0
  const memberSessionId = agent.session.id
  const offFlushHold = scaffold.ctx.on('session/flush', async (session: { id?: unknown }) => {
    if (String(session?.id) !== String(memberSessionId)) return
    flushHoldEntered += 1
    await flushGate.promise
  })

  // Arm the held flush for real: a second notice turn appends its events and
  // reaches its own checkpoint flush, which the gate above now holds — the
  // turn sticks pre-request with a genuinely in-flight flush.
  await scaffold.ctx.agentTeam.startThread({
    requestId: 'n10-unload-hold-mention' as never, workspaceId, projectRef, kind: 'discussion',
    body: '@unload-worker the flush-hold mention',
  })
  await waitFor('the held flush to enter the public seam', () => flushHoldEntered > 0, 60_000)

  const hostBefore = scaffold.ctx.get('agentTeam')
  // The live Session object is captured BEFORE the unload: the dispose
  // unwinds the Member Session from the store, so the store lookup answers
  // `undefined` afterwards — the object itself is what the turn assertions
  // read.
  const liveSession = memberSession(agent.session.id)
  const turnsBeforeUnload = (liveSession.ownEvents() as unknown as Array<{ type: string }>)
    .filter(event => event.type === 'turn/start').length
  // The BOTH-store actual bytes around the hold, recorded as observation —
  // never inferred from the hold (ar 5829/5898): whether the durable prefix
  // had already caught up stays a fact of this run, the release must never
  // shrink it, and no enumerated file may disappear.
  const storesAtUnload = await durableStores()
  const unload = scaffold.ctx.pluginManager.setBundleEnabled('@contexera/dsh-agent-team', false)
  // Guard both unload outcomes: a faulted dispose is an honest result, not an
  // unhandled rejection.
  unload.catch(() => {})
  const unloadOutcome = unload.then(() => 'settled' as const, () => 'faulted' as const)

  // The commit settles first — ordering only (kept contrast, never upgraded to
  // hold-hit evidence).
  const first = await Promise.race([
    unloadOutcome.then(() => 'unload' as const),
    inflight.then(() => 'inflight' as const),
  ])
  expect(first, 'the unload did not wait for real in-flight work').toBe('inflight')

  // I08 hold-hit causality: while the real flush hold is un-released, the
  // owning dispose promise must NOT settle or fault. (The release→bounded-
  // settle arm below is what makes this chain causal at this seam.) The
  // outcome is kept raw: a fault is an honest result, never re-labelled.
  const stillHeld = await Promise.race([
    unloadOutcome.then(outcome => outcome),
    new Promise(resolve => setTimeout(() => resolve('still-held'), 1_500)),
  ])
  console.log('PROBE_UNLOAD_FLUSH_HOLD', JSON.stringify({ flushHoldEntered, stillHeld }))
  expect(stillHeld, 'the owning dispose settled or faulted while the real flush hold was un-released').toBe('still-held')

  // Release: the held flush completes, the drain finishes, and the dispose
  // settles — the ACTUAL outcome, asserted as itself.
  flushGate.resolve()
  const releasedOutcome = await Promise.race([
    unloadOutcome,
    new Promise(resolve => setTimeout(() => resolve('timeout'), 30_000)),
  ])
  expect(releasedOutcome, 'after the held flush released, the owning dispose outcome').toBe('settled')
  await inflight
  await offFlushHold()

  // The BOTH-store record across the hold window, compared BIDIRECTIONALLY on
  // the path sets (ar 5956: an after-only loop catches appearances, never
  // disappearances): nothing may vanish, the ledger must exist, and each new
  // byte row is classified (SQLite WAL close-reorganization vs Session append)
  // so "size grew" is never conflated with a same-length overwrite or full
  // quiescence.
  const storesAfterSettle = await durableStores()
  const atPaths = new Set(storesAtUnload.map(row => row.file))
  const afterPaths = new Set(storesAfterSettle.map(row => row.file))
  expect(storesAtUnload.some(row => row.store === 'team' && row.file.endsWith('agent_team.sqlite')),
    'the Team ledger is not among the enumerated durable stores').toBe(true)
  const disappeared = [...atPaths].filter(file => !afterPaths.has(file))
  const appeared = [...afterPaths].filter(file => !atPaths.has(file))
  console.log('PROBE_UNLOAD_MEDIUM', JSON.stringify({
    at: storesAtUnload.map(row => ({ store: row.store, name: row.file.slice(row.file.lastIndexOf('/') + 1), size: row.size })),
    afterSettle: storesAfterSettle.map(row => ({ store: row.store, name: row.file.slice(row.file.lastIndexOf('/') + 1), size: row.size })),
    disappeared, appeared,
  }))
  expect(disappeared.filter(file => !file.endsWith('agent_team.sqlite-wal') && !file.endsWith('agent_team.sqlite-shm')),
    `durable files disappeared across the hold window: ${disappeared.join(', ')}`).toEqual([])
  // SQLite's own close semantics: after the last connection closes, the WAL is
  // checkpointed into the main database and the -wal/-shm siblings are
  // removed. That close-reorganization is recorded, never read as byte loss —
  // the data's landing shows in the main ledger's growth (4096→36864 in the
  // first run), not in the siblings' presence.
  for (const delta of storesAfterSettle) {
    const before = storesAtUnload.find(row => row.file === delta.file)
    expect(delta.size, `the durable medium regressed during the unload (${delta.store}): ${delta.name}`)
      .toBeGreaterThanOrEqual(before?.size ?? 0)
  }

  // Late old-chain negative: the pre-unload Host reference must not keep
  // serving new operations — or reads — after the settle. A refusal or a hang
  // both mean no continuation; only a served operation is the violation.
  const lateChainPromise = hostBefore.startThread({
    requestId: 'n10-unload-late-chain' as never, workspaceId, projectRef, kind: 'discussion',
    body: 'late chain probe',
  })
  lateChainPromise.catch(() => {})
  const lateChain = await Promise.race([
    lateChainPromise.then(() => 'served' as const, () => 'refused' as const),
    new Promise(resolve => setTimeout(() => resolve('hung'), 10_000)),
  ])
  // The read side is a SYNCHRONOUS ledger projection (this Host answers `view`
  // from memory), so the negative is a synchronous record, not a promise.
  let lateRead: 'served' | 'refused' = 'refused'
  let lateReadDetail: unknown = null
  try {
    const answer = hostBefore.view({ workspaceId })
    lateRead = 'served'
    lateReadDetail = { projects: (answer as { projects?: unknown[] }).projects?.length ?? null }
  } catch (error) {
    lateReadDetail = String(error)
  }
  console.log('PROBE_UNLOAD_LATE_CHAIN', JSON.stringify({ writeLateChain: lateChain, readLateChain: lateRead, readDetail: lateReadDetail }))
  // The zero-continuation contract is about the old chain's EFFECTS: new
  // operations must be refused and the medium must take no further bytes. A
  // synchronous read answered from the disposed Host's retained memory is a
  // stale snapshot with no effect — recorded here for ar/re rather than
  // self-judged into a defect or waived on my own authority.
  expect(lateChain, 'the late old chain kept serving a new operation after the unload').not.toBe('served')

  // No new model work after the entry closed: the Member Session gains no
  // further turn across the late-write window.
  const turnsAfterSettle = (liveSession.ownEvents() as unknown as Array<{ type: string }>)
    .filter(event => event.type === 'turn/start').length

  // After the settle: no Host, no team rows, no timers, and the ordinary
  // session controller untouched.
  expect(scaffold.ctx.get('agentTeam'), 'the Host row is gone').toBeUndefined()
  expect(await teamRows(), 'no team rows remain in the inventory').toEqual([])
  expect([...scaffold.ctx.loader.entries()].some((entry: { id: string }) => entry.id.includes('session-controller')),
    'the ordinary session controller survived').toBe(true)

  // Zero late writes after the settle: BOTH stores' path sets and sizes hold
  // across the observation window (full set equality, no positional pairing).
  const storesBefore = await durableStores()
  await new Promise(resolve => setTimeout(resolve, 2_000))
  const storesAfter = await durableStores()
  const lateBefore = new Set(storesBefore.map(row => row.file))
  const lateAfter = new Set(storesAfter.map(row => row.file))
  const missing = [...lateBefore].filter(file => !lateAfter.has(file))
  const added = [...lateAfter].filter(file => !lateBefore.has(file))
  expect(missing, `durable files disappeared after the settle: ${missing.join(', ')}`).toEqual([])
  expect(added, `durable files appeared after the settle: ${added.join(', ')}`).toEqual([])
  for (const before of storesBefore) {
    const after = storesAfter.find(row => row.file === before.file)
    expect(after?.size, `late write into ${before.store}/${before.file.slice(before.file.lastIndexOf('/') + 1)} after the unload settled`)
      .toBe(before.size)
  }
  const turnsAfterWindow = (liveSession.ownEvents() as unknown as Array<{ type: string }>)
    .filter(event => event.type === 'turn/start').length
  expect(turnsAfterWindow, 'a new model turn started after the entry closed').toBe(turnsAfterSettle)
  expect(turnsAfterSettle, 'the held turn added no extra turn beyond the pre-unload count')
    .toBeLessThanOrEqual(turnsBeforeUnload + 1)

  // I09 Client-side exit of the SAME unload (issue 37 line 117/155): the Team
  // surface withdraws, the ordinary shell continues in the same Session, and a
  // refresh must not resurrect Team or re-declare its surfaces.
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.agentTeamMode ?? null),
    { timeout: 10_000 }).toBe(null)
  // The「对话」button is the Team client's own back control: client.js renders
  // it (`backToConversations`) as data-team-action="leave" inside the Team
  // rail, and the shell's ordinary chrome never carries one. So the exit is
  // complete exactly when every data-team-action — that button included — has
  // left the page, never while one of them is still present.
  const teamBack = page.getByRole('button', { name: '对话', exact: true })
  await expect.poll(() => teamBack.count(), { timeout: 10_000 }).toBe(0)
  expect(await page.locator('[data-team-action]').count(), 'a Team surface action survived the unload').toBe(0)
  await page.screenshot({ path: join(BROWSER_ARTIFACTS, 'n10-i09-post-unload-ordinary-shell.png'), fullPage: true })
  const urlBeforeRefresh = page.url()
  await page.reload()
  await expect.poll(() => page.getByRole('button', { name: '对话', exact: true }).count(),
    { timeout: 15_000 }).toBe(0)
  expect(page.url(), 'the refresh moved the Session').toBe(urlBeforeRefresh)
  expect(await page.evaluate(() => document.documentElement.dataset.agentTeamMode ?? null),
    'the refresh resurrected Team mode').toBe(null)
  expect(await page.locator('[data-team-action]').count(), 'the refresh resurrected Team actions').toBe(0)
  await expect.poll(() => page.getByRole('button', { name: '团队', exact: true }).count(),
    { timeout: 10_000 }).toBe(0)
  expect(await teamRows(), 'the refresh re-mounted Team rows').toEqual([])
  expect(await page.evaluate(() => document.querySelectorAll('[data-team-thread]').length),
    'the refresh re-declared Team surfaces').toBe(0)
  console.log('PROBE_UNLOAD_CLIENT_EXIT', JSON.stringify({ urlBeforeRefresh, rowsAfterRefresh: await teamRows() }))
}, 240_000)



it('preserves stale Agent unload evidence with all post-unload read points', async () => {
  await installLocalBundle()
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] }, extraOverlayPath: MODEL_OVERLAY })
  const adapter = new DeterministicAdapter()
  scaffold.ctx.llm.registerAdapter([PROVIDER], adapter)
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'n10-lifecycle-two-address')
  const origin = scaffold.ctx.workspaceRegistry.list()[0]!
  await page.getByRole('button', { name: '团队', exact: true }).click()
  const projectDialog = page.getByRole('dialog', { name: '新建项目' })
  await page.getByRole('button', { name: '新建项目' }).click()
  await projectDialog.getByLabel('名称').fill('n10 lifecycle two address')
  await projectDialog.getByRole('button', { name: '创建项目' }).click()
  const addDialog = page.getByRole('dialog', { name: '添加 Agent' })
  await page.getByRole('button', { name: '添加 Agent' }).click()
  await addDialog.getByLabel('名称').fill('unload-two-address')
  await addDialog.getByRole('button', { name: '创建 Agent' }).click()
  const team = scaffold.ctx.agentTeam
  const memberStatus = (): { member: { memberId: string; handle: string } } | undefined => team.members({ workspaceId: origin.id })
    .find((entry: { member: { handle: string } }) => entry.member.handle === 'unload-two-address') as never
  await waitFor('the two-address Member roster', () => memberStatus() !== undefined)
  const memberId = memberStatus()!.member.memberId
  await waitFor('the origin Binding and Agent', () => {
    const binding = addressBindingOf(team, memberId, String(origin.id))
    return binding?.state === 'active' && scaffold!.ctx.agents.get(binding.currentSessionId as never) !== undefined
  }, 60_000)
  const originBinding = addressBindingOf(team, memberId, String(origin.id))!
  const originAgent = scaffold.ctx.agents.get(originBinding.currentSessionId as never)!
  const betaDir = join(scaffold.workspaceCwd, 'n10-lifecycle-two-address-beta')
  await mkdir(betaDir, { recursive: true })
  const beta = await scaffold.ctx.workspaceRegistry.create(betaDir, 'n10-lifecycle-two-address-beta')
  await page.getByRole('button', { name: '工作区，n10-lifecycle-two-address', exact: true }).click()
  await page.getByRole('menuitem', { name: 'n10-lifecycle-two-address-beta', exact: true }).click()
  await page.getByRole('button', { name: '工作区，n10-lifecycle-two-address-beta', exact: true }).waitFor({ timeout: 20_000 })
  await page.getByRole('button', { name: '添加 Agent' }).click()
  const betaAddDialog = page.getByRole('dialog', { name: '添加 Agent' })
  await betaAddDialog.getByRole('button', { name: '从其他 Workspace 引入' }).click()
  await betaAddDialog.getByRole('button', { name: '引入', exact: true }).click()
  await waitFor('the Beta Member relation', () => team.members({ workspaceId: beta.id })
    .some((entry: { member: { memberId: string } }) => entry.member.memberId === memberId), 30_000)
  expect(addressBindingOf(team, memberId, String(beta.id)), 'Beta join has no Binding before its own start').toBeUndefined()
  const betaProject = await team.createProject({
    requestId: 'n10-lifecycle-two-address-project' as never, workspaceId: beta.id, name: 'n10 lifecycle beta', description: '',
    memberIds: [memberId] as never,
  })
  const betaRow = page.locator('[data-agent-row]').filter({ hasText: 'unload-two-address' }).first()
  await betaRow.waitFor({ timeout: 20_000 })
  await betaRow.hover()
  await page.getByRole('button', { name: 'unload-two-address 的操作' }).click()
  await page.getByRole('menuitem', { name: '在此 Workspace 启动', exact: true }).click()
  await waitFor('the Beta Binding', () => addressBindingOf(team, memberId, String(beta.id))?.state === 'active', 60_000)
  const betaBinding = addressBindingOf(team, memberId, String(beta.id))!
  const betaSessionId = String(betaBinding.currentSessionId)
  await waitFor('the Beta Agent behind the exact Session', () => scaffold!.ctx.agents.get(betaSessionId as never) !== undefined, 60_000)
  const betaAgent = scaffold.ctx.agents.get(betaSessionId as never)!
  const betaRequestCount = adapter.requests.length
  await page.getByRole('button', { name: '打开 unload-two-address 的会话', exact: true }).click()
  await page.locator('[data-composer-input][contenteditable="true"]').last().waitFor({ timeout: 30_000 })
  await page.locator('[data-composer-input][contenteditable="true"]').last().fill('LIFECYCLE_B_POSITIVE')
  await page.locator('[data-composer-input][contenteditable="true"]').last().press('Enter')
  await waitFor('the Beta ordinary positive request', () => adapter.requests.slice(betaRequestCount)
    .some(request => String(request.sessionId) === betaSessionId && request.purpose === undefined), 60_000)
  await betaAgent.whenIdle()
  expect(adapter.requests.slice(betaRequestCount).filter(request => String(request.sessionId) === betaSessionId && request.purpose === undefined),
    'the Beta positive control makes one exact-session request').toHaveLength(1)
  const ownerStore = (team as unknown as { executionOwners: { entries(memberId: string): readonly { key: { memberId: string; workspaceId: string } }[] } }).executionOwners
  const sessionControllersBefore = [...scaffold.ctx.loader.entries()].filter((entry: { id: string }) => entry.id.includes('session-controller'))
    .map((entry: { id: string }) => entry.id).sort()
  const hostBefore = scaffold.ctx.get('agentTeam')
  const flushGate = Promise.withResolvers<void>()
  let flushHoldEntered = 0
  const offFlushHold = scaffold.ctx.on('session/flush', async (session: { id?: unknown }) => {
    if (String(session?.id) !== betaSessionId) return
    flushHoldEntered += 1
    await flushGate.promise
  })
  await team.startThread({
    requestId: 'n10-lifecycle-two-address-hold' as never, workspaceId: beta.id, projectRef: betaProject.project.projectRef,
    kind: 'discussion', body: '@unload-two-address lifecycle flush hold',
  })
  await waitFor('the Beta exact-session flush hold', () => flushHoldEntered > 0, 60_000)
  const originBefore = addressBindingOf(team, memberId, String(origin.id))
  const betaBefore = addressBindingOf(team, memberId, String(beta.id))
  const ownersBefore = ownerStore.entries(memberId)
  const teamActionsBefore = await page.locator('[data-team-action]').count()
  const storesAtUnload = await durableStores()
  expect(originBefore?.state, 'the origin Binding is active just before the unload').toBe('active')
  expect(betaBefore?.state, 'the Beta Binding is active just before the unload').toBe('active')
  expect(String(originBefore?.currentSessionId), 'A/B Bindings hold distinct Sessions')
    .not.toBe(String(betaBefore?.currentSessionId))
  expect(ownersBefore.map(row => String(row.key.workspaceId)).sort(), 'both exact owners exist just before the unload')
    .toEqual([String(origin.id), String(beta.id)].sort())
  expect(teamActionsBefore, 'no Team surface action is on the page just before the unload').toBeGreaterThan(0)
  const unload = scaffold.ctx.pluginManager.setBundleEnabled('@contexera/dsh-agent-team', false)
  unload.catch(() => {})
  const unloadOutcome = unload.then(() => 'settled' as const, () => 'faulted' as const)
  const stillHeld = await Promise.race([unloadOutcome, new Promise(resolve => setTimeout(() => resolve('still-held' as const), 1_500))])
  flushGate.resolve()
  const releasedOutcome = await Promise.race([unloadOutcome, new Promise(resolve => setTimeout(() => resolve('timeout' as const), 30_000))])
  await offFlushHold()
  const ownersAfter = ownerStore.entries(memberId).length
  const storesAfterSettle = await durableStores()
  const settlePaths = new Set(storesAfterSettle.map(row => row.file))
  const disappeared = [...new Set(storesAtUnload.map(row => row.file))].filter(file => !settlePaths.has(file))
  expect(storesAtUnload.some(row => row.store === 'team' && row.file.endsWith('agent_team.sqlite')),
    'the Team ledger is not among the enumerated durable stores').toBe(true)
  expect(disappeared.filter(file => !file.endsWith('agent_team.sqlite-wal') && !file.endsWith('agent_team.sqlite-shm')),
    `durable files disappeared across the unload: ${disappeared.join(', ')}`).toEqual([])
  for (const delta of storesAfterSettle) {
    const before = storesAtUnload.find(row => row.file === delta.file)
    expect(delta.size, `the durable medium regressed during the unload (${delta.store}): ${delta.file.slice(delta.file.lastIndexOf('/') + 1)}`)
      .toBeGreaterThanOrEqual(before?.size ?? 0)
  }
  const requestsBeforeLateChain = adapter.requests.length
  const lateChain = await Promise.race([hostBefore.startThread({
    requestId: 'n10-lifecycle-two-address-late' as never, workspaceId: beta.id, projectRef: betaProject.project.projectRef,
    kind: 'discussion', body: '@unload-two-address late chain',
  }).then(() => 'served' as const, () => 'refused' as const), new Promise(resolve => setTimeout(() => resolve('hung' as const), 10_000))])
  await new Promise(resolve => setTimeout(resolve, 2_000))
  const adapterAfterLateChain = adapter.requests.length
  const storesAfterLate = await durableStores()
  const latePaths = new Set(storesAfterLate.map(row => row.file))
  const lateMissing = [...settlePaths].filter(file => !latePaths.has(file))
  const lateAdded = [...latePaths].filter(file => !settlePaths.has(file))
  console.log('PROBE_STALE_AGENT_UNLOAD', JSON.stringify({
    flushHoldEntered, stillHeld, releasedOutcome, ownersBefore: ownersBefore.length, ownersAfter,
    adapterRequestsBefore: requestsBeforeLateChain, adapterRequestsAfter: adapterAfterLateChain,
    requestsDelta: adapterAfterLateChain - requestsBeforeLateChain, lateChain, sessionControllersBefore,
    disappeared, lateMissing, lateAdded,
    durableAtUnload: storesAtUnload.length, durableAfterSettle: storesAfterSettle.length, durableAfterLate: storesAfterLate.length,
  }))
  expect(releasedOutcome, 'unload settles after the Beta flush releases').toBe('settled')
  expect(ownersAfter, 'both exact owners release after unload').toBe(0)
  expect(lateChain, 'the old Team chain refuses a same-shape late operation').not.toBe('served')
  expect(adapterAfterLateChain, 'the late Team-path operation makes no Adapter request').toBe(requestsBeforeLateChain)
  expect([...scaffold.ctx.loader.entries()].filter((entry: { id: string }) => entry.id.includes('session-controller'))
    .map((entry: { id: string }) => entry.id).sort(), 'ordinary Session controllers remain exact').toEqual(sessionControllersBefore)
  expect(scaffold.ctx.get('agentTeam'), 'the Host row is gone after unload').toBeUndefined()
  expect(await teamRows(), 'Team rows disappear after unload').toEqual([])
  expect(lateMissing, `durable files disappeared in the late window: ${lateMissing.join(', ')}`).toEqual([])
  expect(lateAdded, `durable files appeared in the late window: ${lateAdded.join(', ')}`).toEqual([])
  for (const before of storesAfterSettle) {
    const after = storesAfterLate.find(row => row.file === before.file)
    expect(after?.size, `late write into ${before.store}/${before.file.slice(before.file.lastIndexOf('/') + 1)} after the unload settled`)
      .toBe(before.size)
  }
}, 300_000)

it('unloads the bundle around a held stored read, with the legacy chain stopped after it returns', async () => {
  await installLocalBundle()
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] }, extraOverlayPath: MODEL_OVERLAY })
  scaffold.ctx.llm.registerAdapter([PROVIDER], new DeterministicAdapter())
  const { agent, workspaceId } = await createInstalledMember('unload-read-worker')
  await agent.whenIdle()
  const turnsBefore = (agent.session.ownEvents() as unknown as Array<{ type: string }>)
    .filter(event => event.type === 'turn/start').length
  const noticesBefore = noticeAdmissions(agent.session)

  // The public persistence read seam (ar 00:24 ruling): the recovery read is
  // `StoredSessionReader.read` → `sessionPersistence.open(id,'read')` →
  // `handle.read()` → `handle.close()` (stored-session-reader.ts:117-124). Wrap
  // the ONE target read in place — same provider, receiver, arguments, return
  // value, medium and close; only this read pauses. No Team method, writer,
  // checkpoint or failure is replaced or fabricated.
  const persistence = (scaffold.ctx as unknown as {
    sessionPersistence: {
      open(id: unknown, access: 'read' | 'write'): Promise<{
        read(offset?: number): Promise<unknown>
        close(): Promise<void>
      }>
    }
  }).sessionPersistence
  const readGate = Promise.withResolvers<void>()
  let readHoldEntered = 0
  const originalOpen = persistence.open.bind(persistence)
  persistence.open = async (id: unknown, access: 'read' | 'write') => {
    const handle = await originalOpen(id, access)
    if (access !== 'read' || String(id) !== String(agent.session.id)) return handle
    const originalRead = handle.read.bind(handle)
    handle.read = async (offset?: number): Promise<unknown> => {
      readHoldEntered += 1
      await readGate.promise
      return originalRead(offset)
    }
    return handle
  }

  // Arm the seam first, then the MANUAL recovery on the healthy Member: its
  // lifecycle tail reads the stored session (index.ts:1500-1545 → 2833-2849).
  const memberStatus = scaffold.ctx.agentTeam.members({ workspaceId })
    .find((entry: { member: { handle: string; memberId: string } }) => entry.member.handle === 'unload-read-worker')
  const memberId = memberStatus!.member.memberId
  const recover = scaffold.ctx.agentTeam.recoverMember({
    requestId: 'n10-unload-read-recover' as never, memberId, workspaceId,
  })
  recover.catch(() => {})
  await waitFor('the stored read to enter the public seam', () => readHoldEntered > 0, 60_000)
  expect(readHoldEntered, 'the stored read never entered the public seam').toBeGreaterThan(0)

  // The real unload while that read is held: the owning dispose must neither
  // settle nor fault before the release.
  const hostBefore = scaffold.ctx.get('agentTeam')
  const unload = scaffold.ctx.pluginManager.setBundleEnabled('@contexera/dsh-agent-team', false)
  unload.catch(() => {})
  const unloadOutcome = unload.then(() => 'settled' as const, () => 'faulted' as const)
  const stillHeld = await Promise.race([
    unloadOutcome.then(outcome => outcome),
    new Promise(resolve => setTimeout(() => resolve('still-held'), 1_500)),
  ])
  expect(stillHeld, 'the owning dispose settled or faulted while the held stored read was un-released').toBe('still-held')

  // Release: the read returns into a revoked acceptance, so the recovery stops
  // with no new continuation, and the dispose keeps its own true outcome.
  readGate.resolve()
  const outcome = await Promise.race([
    unloadOutcome,
    new Promise(resolve => setTimeout(() => resolve('timeout'), 30_000)),
  ])
  expect(outcome, 'after the held stored read released, the owning dispose outcome').toBe('settled')
  const recoverOutcome = await Promise.race([
    recover.then(() => 'committed' as const, () => 'refused' as const),
    new Promise(resolve => setTimeout(() => resolve('hung'), 10_000)),
  ])
  const turnsAfter = (agent.session.ownEvents() as unknown as Array<{ type: string }>)
    .filter(event => event.type === 'turn/start').length
  const noticesAfter = noticeAdmissions(agent.session)
  const lateReadProbe = await (async (): Promise<string> => {
    try {
      hostBefore!.view({ workspaceId })
      return 'served'
    } catch {
      return 'refused'
    }
  })()
  console.log('PROBE_UNLOAD_READ_HOLD', JSON.stringify({
    readHoldEntered, stillHeld, outcome, recoverOutcome, lateReadProbe,
    turnsBefore, turnsAfter, noticesBefore, noticesAfter,
  }))
  expect(turnsAfter, 'a new turn opened on the held read after the unload').toBe(turnsBefore)
  expect(noticesAfter, 'a new notice rode on the recovery read after the unload').toBe(noticesBefore)
  expect(scaffold.ctx.get('agentTeam'), 'the Host row is gone').toBeUndefined()
  expect(await teamRows(), 'no Team rows remain').toEqual([])
}, 240_000)
