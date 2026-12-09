import { afterEach, expect, it } from 'vitest'
import { join } from 'node:path'
import {
  closeScenario, connectFreshWorkspaceZh, installLocalBundle, launchWebScaffold, settleLayout, watchConsole,
  CHROME, HOME, STAGED_BUNDLE, type WebScaffold,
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
  const row = page!.locator('[data-agent-row]').filter({ hasText: 'parity' }).first()
  await row.hover()
  await row.getByRole('button', { name: 'parity 的操作' }).click()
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

const SHOTS = '__TEAM_ROOT__/artifacts/browser/tool-selection'
/** The official todo row exactly as a Host-approved source row names it. */

it('drives the tool-catalog counterexamples through real pointers at both viewports', async () => {
  await installLocalBundle()
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] } })
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  const consoleWatch = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'parity-workspace')
  await page.getByRole('button', { name: '团队', exact: true }).click()

  // The Member the dialog edits: created through the real UI so the roster the
  // Client sees is the one the Host ledger carries.
  const projectDialog = page.getByRole('dialog', { name: '新建项目' })
  await page.getByRole('button', { name: '新建项目' }).click()
  await projectDialog.getByLabel('名称').fill('parity')
  await projectDialog.getByRole('button', { name: '创建项目' }).click()
  const addDialog = page.getByRole('dialog', { name: '添加 Agent' })
  await page.getByRole('button', { name: '添加 Agent' }).click()
  await addDialog.getByLabel('名称').fill('parity')
  await addDialog.getByRole('button', { name: '创建 Agent' }).click()
  await page.getByText('parity', { exact: true }).waitFor({ timeout: 20_000 })
  const workspaceId = scaffold.ctx.workspaceRegistry.list()[0]!.id
  const member = scaffold.ctx.agentTeam.members({ workspaceId })
    .find((entry: { member: { handle: string } }) => entry.member.handle === 'parity')
  expect(member).toBeDefined()

  // — 反例 4: the open dialog offers the preset's own todo row, the clicked
  //   token survives, and the save lands. —
  const editor = await openEditor()
  const region = toolRegion(editor)
  await rowCheckbox(editor, 'todo_write').waitFor({ timeout: 20_000 })
  await rowCheckbox(editor, 'todo_write').check()
  await expect.poll(async () => await rowCheckbox(editor, 'todo_write').isChecked()).toBe(true)
  await settleAnimationsSafe(page)
  await page.screenshot({ path: join(SHOTS, 'c4-checked-desktop.png'), fullPage: true })

  await editor.getByRole('button', { name: '保存', exact: true }).click()
  await expect.poll(async () => (await region.textContent()) ?? '').toContain('工具选择已保存')
  await expect.poll(async () => (await region.textContent()) ?? '').toContain('已保存')
  await expect.poll(async () => (await region.textContent()) ?? '').toContain('todo_write')
  await settleAnimationsSafe(page)
  await page.screenshot({ path: join(SHOTS, 'c4-saved-desktop.png'), fullPage: true })

  // Reopen: the saved set the Host carries is what the dialog projects.
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await expect.poll(() => page.getByRole('dialog', { name: '编辑 Agent' }).count()).toBe(0)
  const reopened = await openEditor()
  await rowCheckbox(reopened, 'todo_write').waitFor({ timeout: 20_000 })
  await expect.poll(async () => rowCheckbox(reopened, 'todo_write').isChecked()).toBe(true)
  await settleAnimationsSafe(page)
  await page.screenshot({ path: join(SHOTS, 'c5-reopened-desktop.png'), fullPage: true })
  await reopened.getByRole('button', { name: '关闭', exact: true }).click()

  // — 390×844: the narrow view carries the desktop save's outcome (one
  //   authority, no view-local guess) and drives the same check from the
  //   narrow-expanded sidebar. —
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor()
  await page.getByRole('button', { name: '打开侧边栏' }).click()
  const narrow = await openEditor()
  await rowCheckbox(narrow, 'todo_write').waitFor({ timeout: 20_000 })
  await expect.poll(async () => (await toolRegion(narrow).textContent()) ?? '').toContain('已保存')
  await settleAnimationsSafe(page)
  await page.screenshot({ path: join(SHOTS, 'c4-saved-mobile.png'), fullPage: true })
  await rowCheckbox(narrow, 'todo_write').check()
  await settleAnimationsSafe(page)
  await page.screenshot({ path: join(SHOTS, 'c4-checked-mobile.png'), fullPage: true })
  await narrow.getByRole('button', { name: '取消', exact: true }).click()
  await expect.poll(() => page.getByRole('dialog', { name: '编辑 Agent' }).count()).toBe(0)

  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
}, 240_000)

/** The dialog's own layout settle is the shared `settleLayout`. */
const settleAnimationsSafe = settleLayout
