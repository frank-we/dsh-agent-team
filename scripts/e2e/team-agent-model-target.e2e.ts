import { afterEach, it, expect } from 'vitest'
import { join } from 'node:path'
import { UI04_SHOTS, closeScenario, openTeamPage, settleLayout } from './__external-agent-team-support.ts'

afterEach(async () => { await closeScenario() })

// The edit-Agent dialog's own contract in a real browser: it opens from the row menu, the model picker is a real menu a
// keyboard can drive, the model target's three facts are legible while the projection is loading and once it lands, and
// a target save goes through the narrow submission — the dialog stays open on the states it just produced. This is the
// carried-over #24 gate: that card had no visible control to verify, so the two viewports and the keyboard/focus,
// dialog-accessibility, loading/error/empty and DSH-restoration checks land here.
it('edits an Agent model target through the narrow submission at both viewports', async () => {
  const { page, consoleWatch } = await openTeamPage()

  const addAgent = async (handle: string): Promise<void> => {
    await page.getByRole('button', { name: '添加 Agent' }).click()
    const create = page.getByRole('dialog', { name: '添加 Agent' })
    await create.getByLabel('名称').fill(handle)
    await create.getByLabel(/^人设/).fill(`${handle} 的说明`)
    await create.getByRole('button', { name: '创建 Agent' }).click()
    await page.getByText(handle, { exact: true }).waitFor({ timeout: 20_000 })
  }
  await addAgent('targets')

  const openEditor = async () => {
    const row = page.locator('[class*="agentRow"]').filter({ hasText: 'targets' }).first()
    await row.hover()
    await row.getByRole('button', { name: 'targets 的操作' }).click()
    await page.getByRole('menuitem', { name: '编辑 Agent' }).click()
    const editor = page.getByRole('dialog', { name: '编辑 Agent' })
    await editor.waitFor()
    return editor
  }

  const editor = await openEditor()
  const targetRegion = editor.locator('[data-team-model-target]')
  await targetRegion.waitFor()

  // — Dialog accessibility: a labelled dialog with a reachable close control, and the Escape key belongs to the dialog. —
  expect(await editor.getAttribute('aria-label')).toBe('编辑 Agent')
  const closeControl = editor.getByRole('button', { name: '关闭', exact: true })
  await closeControl.waitFor()
  await expect.poll(async () => (await page.evaluate(() => document.activeElement?.tagName ?? ''))).toBe('INPUT')
  await page.keyboard.press('Escape')
  await expect.poll(() => page.getByRole('dialog', { name: '编辑 Agent' }).count()).toBe(0)

  // — Keyboard/focus on the picker: Enter opens the menu, the arrow walk enters the rows from the trigger, and
  //   Escape closes it and hands the keyboard back to the trigger it belongs to. —
  const reopened = await openEditor()
  const picker = reopened.getByRole('button', { name: '模型', exact: true })
  await expect.poll(async () => (await picker.textContent())?.trim()).toBe('跟随全局默认')
  await picker.focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => picker.getAttribute('aria-expanded')).toBe('true')
  const menu = page.locator('[role="menu"]').filter({ hasText: '跟随全局默认' })
  await menu.waitFor()
  // autoFocus opens the menu on its first row, so one arrow walks to the next. Reading the rows first makes the step,
  // not this deployment's catalog, the thing under test; the ArrowUp leg is the one this cell exists for — the row
  // above must stay reachable.
  const rows = menu.locator('button:not(:disabled)')
  const rowText = async (index: number): Promise<string> => ((await rows.nth(index).textContent()) ?? '').trim()
  expect(await rowText(0)).toBe('跟随全局默认')
  // Opening keeps the keyboard on the trigger (the probe reads role '' there, not 'menuitem'): what `autoFocus`
  // contributes is the walk's starting index, which is why the first ArrowDown lands on the second row.
  await expect.poll(async () => (await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? ''))).toBe('模型')
  await page.keyboard.press('ArrowDown')
  await expect.poll(async () => (await page.evaluate(() => document.activeElement?.getAttribute('role') ?? ''))).toBe('menuitem')
  await expect.poll(async () => (await page.evaluate(() => document.activeElement?.textContent?.trim() ?? ''))).toBe(await rowText(1))
  await page.keyboard.press('ArrowUp')
  await expect.poll(async () => (await page.evaluate(() => document.activeElement?.textContent?.trim() ?? ''))).toBe('跟随全局默认')
  await page.keyboard.press('Escape')
  await expect.poll(() => picker.getAttribute('aria-expanded')).toBe('false')
  await expect.poll(async () => (await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? ''))).toBe('模型')
  await settleLayout(page)

  // — The empty state before any target: following the Host default is said in words, and the three facts are present. —
  expect(await reopened.locator('[data-team-model-target]').textContent()).toContain('尚未实际应用')
  await page.screenshot({ path: join(UI04_SHOTS, 'model-target-desktop.png'), fullPage: true })

  // — The narrow submission: choose a pinned model, save, and read the accepted target back on screen. —
  // Which models the lane's profile exposes is not this scenario's business, so the row is taken from the picker itself.
  await picker.click()
  await menu.waitFor()
  const modelRows = (await menu.getByRole('menuitem').allTextContents()).map(text => text.trim())
  const pinnedModel = modelRows.find(text => text !== '' && text !== '跟随全局默认')
  expect(pinnedModel).toBeDefined()
  await menu.getByRole('menuitem', { name: pinnedModel!, exact: true }).click()
  await expect.poll(async () => (await picker.textContent())?.trim()).toBe(pinnedModel!)
  await page.screenshot({ path: join(UI04_SHOTS, 'model-target-pinned-desktop.png'), fullPage: true })
  await reopened.getByRole('button', { name: '保存' }).click()
  await expect.poll(async () => (await targetRegion.textContent()) ?? '').toContain('目标已保存')
  // The dialog stays open on the states the save produced: saved, echoed, and pending application are three sentences.
  expect(await targetRegion.textContent()).toContain('已保存，尚未实际应用')
  expect(await targetRegion.textContent()).toContain('会话回显')
  expect(await page.getByRole('dialog', { name: '编辑 Agent' }).count()).toBe(1)
  await settleLayout(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'model-target-saved-desktop.png'), fullPage: true })
  await reopened.getByRole('button', { name: '关闭', exact: true }).click()

  // — 390×844: the same dialog from the narrow-expanded sidebar, and the 390 screenshot the gate asks for. —
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor()
  await page.getByRole('button', { name: '打开侧边栏' }).click()
  const narrow = await openEditor()
  const narrowRegion = narrow.locator('[data-team-model-target]')
  await narrowRegion.waitFor()
  const narrowPicker = narrow.getByRole('button', { name: '模型', exact: true })
  await expect.poll(async () => (await narrowPicker.textContent())?.trim()).toBe(pinnedModel!)
  // The target the desktop view saved is the target this viewport reads: one authority, no view-local guess.
  await expect.poll(async () => (await narrowRegion.textContent()) ?? '').toContain('已保存，尚未实际应用')
  await settleLayout(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'model-target-mobile.png'), fullPage: true })
  await narrow.getByRole('button', { name: '关闭', exact: true }).click()

  // — DSH restoration: the dialog is gone and the ordinary shell is interactive again. —
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
  await page.setViewportSize({ width: 1440, height: 960 })
  await settleLayout(page)
  await page.getByRole('button', { name: '添加 Agent' }).click()
  await page.getByRole('dialog', { name: '添加 Agent' }).getByRole('button', { name: '取消' }).click()
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
  await settleLayout(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'model-target-restored-desktop.png'), fullPage: true })

  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
}, 240_000)
