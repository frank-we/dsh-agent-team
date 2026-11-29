import { afterEach, it, expect } from 'vitest'
import { join } from 'node:path'
import { UI05_SHOTS, closeScenario, openTeamPage, settleLayout } from './__external-agent-team-support.ts'

afterEach(async () => { await closeScenario() })

// The Profile face of the edit-Agent dialog in a real browser: region, Host facts, empty state, 390×844.
it('shows the Member profile region in the editor at both viewports', async () => {
  const { page, consoleWatch } = await openTeamPage()

  const addAgent = async (handle: string): Promise<void> => {
    await page.getByRole('button', { name: '添加 Agent' }).click()
    const create = page.getByRole('dialog', { name: '添加 Agent' })
    await create.getByLabel('名称').fill(handle)
    await create.getByLabel('说明').fill(`${handle} 的说明`)
    await create.getByRole('button', { name: '创建 Agent' }).click()
    await page.getByText(handle, { exact: true }).waitFor({ timeout: 20_000 })
  }
  await addAgent('profiles')

  const openEditor = async () => {
    const row = page.locator('[class*="agentRow"]').filter({ hasText: 'profiles' }).first()
    await row.hover()
    await row.getByRole('button', { name: 'profiles 的操作' }).click()
    await page.getByRole('menuitem', { name: '编辑 Agent' }).click()
    const editor = page.getByRole('dialog', { name: '编辑 Agent' })
    await editor.waitFor()
    return editor
  }

  const editor = await openEditor()
  const region = editor.locator('[data-team-profile-authoring]')
  await region.waitFor({ timeout: 20_000 })

  expect(await editor.locator('[data-team-profile-authoring]').count()).toBe(1)
  expect(await region.getAttribute('data-member-profile')).toBeTruthy()

  const desiredRow = region.locator('[data-desired-revision]')
  await desiredRow.waitFor({ timeout: 20_000 })
  const desiredRevision = await desiredRow.getAttribute('data-desired-revision')
  expect(desiredRevision).toBeTruthy()

  const surface = region.locator('[data-address]')
  await surface.waitFor()
  expect(await surface.getAttribute('data-address')).toBe('this')

  expect(await region.textContent()).toContain('还没有 Profile')

  await settleLayout(page)
  await page.screenshot({ path: join(UI05_SHOTS, 'profile-editor-desktop.png'), fullPage: true })

  const closeControl = editor.getByRole('button', { name: '关闭', exact: true })
  await closeControl.waitFor()
  await closeControl.focus()
  await expect.poll(async () => (await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? ''))).toBe('关闭')
  await page.keyboard.press('Enter')
  await expect.poll(() => page.getByRole('dialog', { name: '编辑 Agent' }).count()).toBe(0)

  const reopened = await openEditor()
  const reopenedRegion = reopened.locator('[data-team-profile-authoring]')
  await reopenedRegion.waitFor({ timeout: 20_000 })
  await expect.poll(async () => (await reopenedRegion.locator('[data-desired-revision]').getAttribute('data-desired-revision'))).toBe(desiredRevision)

  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor({ timeout: 20_000 })
  await page.getByRole('button', { name: '打开侧边栏' }).click()
  const narrow = await openEditor()
  const narrowRegion = narrow.locator('[data-team-profile-authoring]')
  await narrowRegion.waitFor({ timeout: 20_000 })
  await expect.poll(async () => (await narrowRegion.locator('[data-desired-revision]').getAttribute('data-desired-revision'))).toBe(desiredRevision)
  expect(await narrowRegion.getAttribute('data-member-profile')).toBe(await region.getAttribute('data-member-profile'))
  expect(await narrowRegion.textContent()).toContain('还没有 Profile')
  await settleLayout(page)
  await page.screenshot({ path: join(UI05_SHOTS, 'profile-editor-mobile.png'), fullPage: true })
  await narrow.getByRole('button', { name: '关闭', exact: true }).click()

  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
  await page.setViewportSize({ width: 1440, height: 960 })
  await settleLayout(page)
  await page.getByRole('button', { name: '添加 Agent' }).click()
  await page.getByRole('dialog', { name: '添加 Agent' }).getByRole('button', { name: '取消' }).click()
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
})