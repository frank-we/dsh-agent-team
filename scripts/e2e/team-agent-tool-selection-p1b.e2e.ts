import { afterEach, expect, it } from 'vitest'
import { join } from 'node:path'
import {
  CHROME, HOME, STAGED_BUNDLE, connectFreshWorkspaceZh, installLocalBundle, launchWebScaffold, settleLayout, watchConsole,
  type WebScaffold,
} from './__external-agent-team-support.ts'
import { chromium, type Browser, type Page } from 'playwright'

let scaffold: WebScaffold | undefined
let browser: Browser | undefined
let page: Page | undefined

afterEach(async () => {
  await browser?.close(); browser = undefined
  await scaffold?.close(); scaffold = undefined
})

/** The editor dialog the unified tool area lives in, opened from the row's own menu. */
async function openEditor(): Promise<ReturnType<Page['getByRole']>> {
  const row = page!.locator('[data-agent-row]').filter({ hasText: 'parity-clean' }).first()
  await row.hover()
  await row.getByRole('button', { name: 'parity-clean 的操作' }).click()
  await page!.getByRole('menuitem', { name: '编辑 Agent' }).click()
  const editor = page!.getByRole('dialog', { name: '编辑 Agent' })
  await editor.waitFor()
  return editor
}

/** The unified tool region, addressed by its own data attribute. */
function toolRegion(editor: ReturnType<Page['getByRole']>) {
  return editor.locator('[data-team-tool-selection]')
}

/** One row's checkbox by its accessible name (the row label is the tool name). */
function rowCheckbox(editor: ReturnType<Page['getByRole']>, name: string) {
  return toolRegion(editor).getByRole('checkbox', { name, exact: true })
}

/** One catalog row of one class carrying one tool name. */
function catalogRow(editor: ReturnType<Page['getByRole']>, kind: string, name: string) {
  return toolRegion(editor).locator(`[data-tool-row="${kind}"]`).filter({ hasText: name })
}

const SHOTS = '__TEAM_ROOT__/artifacts/browser/tool-selection'
/** The official todo row exactly as a Host-approved source row names it. */
const POOL_ROW = { id: 'official-tool-todo', name: '@deepseek-ai/dsh-tool-todo', config: { allowParallelInProgress: false } }

/** The Host's own read surface speaking as the owning Human: the execute
 * observation reads the same catalog contract the dialog's save re-reads.
 * Dispatch rides the carrier-independent Gateway seam with the
 * authenticated-browser owner peer — the same owner principal the real HTTP
 * Remote binds into the invocation. */
function ownerTeam(): {
  memberToolOptions(request: { memberId: string }): Promise<{
    saved: { version: number; grants: readonly { name: string }[] }
    application: { kind: string }
    effective: { kind: string; grants?: readonly { name: string }[] }
    options: readonly { kind: string; name: string }[]
  }>
} {
  const ctx = scaffold!.ctx as unknown as {
    typertGateway: {
      invoke(request: {
        readonly namespace: string; readonly method: string
        readonly args: Readonly<Record<string, unknown>>; readonly peer: unknown
      }): Promise<unknown>
    }
    connection: { browserPeer: unknown }
  }
  const peer = ctx.connection.browserPeer
  return {
    memberToolOptions: async request => await ctx.typertGateway.invoke({
      peer, namespace: 'agentTeam', method: 'memberToolOptions', args: { request },
    }) as {
      saved: { version: number; grants: readonly { name: string }[] }
      application: { kind: string }
      effective: { kind: string; grants?: readonly { name: string }[] }
      options: readonly { kind: string; name: string }[]
    },
  }
}

it('saves a clean current authority on the 390×844 dialog with an enabled save and a real re-read', async () => {
  await installLocalBundle()
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] } })
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  // The narrow lane from the very start: this Member's clean authority must
  // stand on its own at 390×844 — no desktop save may precede it.
  page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'zh-CN' })
  const consoleWatch = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'parity-workspace')
  // A fresh Member the file alone owns: created through the Host's own
  // admission (the same preset the dialog creates through) before the roster
  // ever mounts, so the panel's first read already carries it — a member-added
  // commit derives thread-ref change scopes only and wakes no mounted roster.
  const workspaceId = scaffold.ctx.workspaceRegistry.list()[0]!.id
  const added = await scaffold.ctx.agentTeam.addMember({
    requestId: 'p1b-clean-member' as never, workspaceId: workspaceId as never,
    handle: 'parity-clean', description: 'P1b clean authority lane', presetId: 'team-member',
    projectRefs: [],
  })
  const memberId = String((added.status.member as { memberId: string }).memberId)

  await page.getByRole('button', { name: '团队', exact: true }).click()
  // The 390 breakpoint collapses the sidebar, so the roster row is visible only
  // once the column is expanded — the same entry the editor dialog is driven
  // through.
  await page.locator('[data-sidebar-collapsed="true"]').waitFor()
  await page.getByRole('button', { name: '打开侧边栏' }).click()
  await page.getByText('parity-clean', { exact: true }).waitFor({ timeout: 20_000 })

  // Generation 1 publishes before the dialog opens and this file never
  // publishes again: the read the clean Member's dialog makes carries only
  // current, authorizable objects — no retired generation, no held draft.
  const pool = (scaffold.ctx.agentTeam as unknown as { toolSourcePool: { prepare: (rows: readonly unknown[]) => Promise<unknown>; publish: (prepared: unknown) => Promise<void> } }).toolSourcePool
  await pool.publish(await pool.prepare([POOL_ROW]))

  // The expanded narrow column drives the dialog through the real narrow layout.
  const editor = await openEditor()
  const region = toolRegion(editor)
  await rowCheckbox(editor, 'todo_write').waitFor({ timeout: 20_000 })

  // The clean baseline: no confirmation sentence, no saved-unavailable row,
  // and the offered checkbox is enabled — nothing holds this dialog.
  await expect.poll(async () => catalogRow(editor, 'saved-unavailable', 'todo_write').count()).toBe(0)
  await expect.poll(async () => (await region.textContent()) ?? '').not.toContain('需重新确认')
  await expect.poll(async () => rowCheckbox(editor, 'todo_write').isEnabled()).toBe(true)
  await settleLayout(page)
  await page.screenshot({ path: join(SHOTS, 'p1b-clean-initial-mobile.png'), fullPage: true })

  // The bearing judgment: a clean current authority checks and the save stays
  // enabled. A disabled save here is a Client defect, not a test limitation.
  await rowCheckbox(editor, 'todo_write').check()
  const save = editor.getByRole('button', { name: '保存', exact: true })
  await expect.poll(async () => save.isEnabled()).toBe(true)
  await save.click()
  await expect.poll(async () => (await region.textContent()) ?? '').toContain('工具选择已保存')
  await settleLayout(page)
  await page.screenshot({ path: join(SHOTS, 'p1b-saved-mobile.png'), fullPage: true })

  // Reopen: the Host's own re-read carries the saved grant.
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await expect.poll(() => page.getByRole('dialog', { name: '编辑 Agent' }).count()).toBe(0)
  const reopened = await openEditor()
  await rowCheckbox(reopened, 'todo_write').waitFor({ timeout: 20_000 })
  await expect.poll(async () => rowCheckbox(reopened, 'todo_write').isChecked()).toBe(true)
  await settleLayout(page)
  await reopened.getByRole('button', { name: '关闭', exact: true }).click()

  // The granted object is durable and re-read selected, but no live Session
  // exists for a Member the Host has never woken: the execute surface honestly
  // projects `no-live-session` — an 'applied'/'known' claim here would need a
  // real live Agent, which belongs to a lifecycle phase outside this lane.
  const memberSessionId = String((added.status.member as { sessionId: string }).sessionId)
  const team = ownerTeam()
  const after = await team.memberToolOptions({ memberId })
  expect(after.application.kind).not.toBe('confirmation-required')
  expect(after.effective).toEqual({ kind: 'no-live-session' })
  expect(after.saved.grants).toContainEqual(expect.objectContaining({ name: 'todo_write' }))
  expect(scaffold.ctx.agents.get(memberSessionId)).toBeUndefined()

  // The narrow dialog must not spill past the 390px viewport.
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth)
  expect(scrollWidth).toBeLessThanOrEqual(390)

  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
}, 240_000)
