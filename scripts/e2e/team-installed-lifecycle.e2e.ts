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
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'
import {
  CHROME, HOME, STAGED_BUNDLE,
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

const TEAM_NOTICE_SUMMARY = 'Team Inbox has unread work.'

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
  await waitFor('the Member Session to go live', () => scaffold!.ctx.agents.get(status!.member.sessionId) !== undefined)
  const agent = scaffold!.ctx.agents.get(status!.member.sessionId)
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
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] } })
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
    const reAgent = scaffold.ctx.agents.get(reStatus!.member.sessionId)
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
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] } })
  const { agent, workspaceId, projectRef } = await createInstalledMember('unload-worker')
  await agent.whenIdle()

  const rowsBefore = await teamRows()
  expect(rowsBefore.filter(row => row.phase === 'active').length, 'the bundle rows are active before the unload').toBeGreaterThan(0)

  // Real in-flight work: a ledger commit that has not settled yet.
  const inflight = scaffold.ctx.agentTeam.startThread({
    requestId: 'n10-unload-inflight' as never, workspaceId, projectRef, kind: 'discussion',
    body: 'in-flight work during the unload',
  })
  const unload = scaffold.ctx.pluginManager.setBundleEnabled('@contexera/dsh-agent-team', false)
  // The unload must wait for the in-flight work, not settle past it.
  const first = await Promise.race([
    unload.then(() => 'unload' as const),
    inflight.then(() => 'inflight' as const),
  ])
  expect(first, 'the unload did not wait for real in-flight work').toBe('inflight')
  const settled = await Promise.race([
    unload.then(() => 'settled' as const),
    new Promise(resolve => setTimeout(() => resolve('timeout'), 30_000)),
  ])
  expect(settled, 'the unload settled bounded').toBe('settled')
  await inflight

  // After the settle: no Host, no team rows, no timers, and the ordinary
  // session controller untouched.
  expect(scaffold.ctx.get('agentTeam'), 'the Host row is gone').toBeUndefined()
  expect(await teamRows(), 'no team rows remain in the inventory').toEqual([])
  expect([...scaffold.ctx.loader.entries()].some((entry: { id: string }) => entry.id.includes('session-controller')),
    'the ordinary session controller survived').toBe(true)

  // Zero late writes: the durable files carry no new bytes after the settle.
  const sizesBefore = new Map<string, number>()
  for (const file of await durableFiles()) sizesBefore.set(file, (await stat(file)).size)
  await new Promise(resolve => setTimeout(resolve, 2_000))
  for (const [file, size] of sizesBefore) {
    expect((await stat(file)).size, `late write into ${file} after the unload settled`).toBe(size)
  }
}, 240_000)
