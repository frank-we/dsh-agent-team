
import { afterEach, it, expect } from 'vitest'
import { join } from 'node:path'
import { BROWSER_ARTIFACTS, closeScenario, openTeamPage, settleLayout } from './__external-agent-team-support.ts'

afterEach(async () => { await closeScenario() })

it('reaches a Member row by real Tab order, with the ring drawn, and keeps the same action laid out and clickable at 390x844', async () => {
  const { page, consoleWatch } = await openTeamPage()

  await page.getByRole('button', { name: '添加 Agent' }).click()
  const create = page.getByRole('dialog', { name: '添加 Agent' })
  await create.getByLabel('名称').fill('keyboard-worker')
  await create.getByLabel(/^人设/).fill('键盘与窄屏下的行')
  await create.getByRole('button', { name: '创建 Agent' }).click()
  await page.getByText('keyboard-worker', { exact: true }).waitFor({ timeout: 20_000 })
  await settleLayout(page)

  const row = page.locator('[data-agent-row]').filter({ hasText: 'keyboard-worker' }).first()
  await row.waitFor()
  const openButton = page.getByRole('button', { name: '打开 keyboard-worker 的会话' })
  expect(await openButton.count()).toBe(1)

  await page.locator('body').click({ position: { x: 5, y: 5 } })
  let reached = false
  for (let press = 0; press < 80 && !reached; press++) {
    await page.keyboard.press('Tab')
    reached = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === '打开 keyboard-worker 的会话')
  }
  expect(reached, 'the row action is reachable by Tab alone').toBe(true)
  const ring = await page.evaluate(() => {
    const style = getComputedStyle(document.activeElement as Element)
    return { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth, visible: (document.activeElement as Element).matches(':focus-visible') }
  })
  expect(ring.visible, 'the focused action reports :focus-visible').toBe(true)
  expect(ring.outlineStyle !== 'none' && ring.outlineWidth !== '0px', 'the focus ring is drawn').toBe(true)
  await page.screenshot({ path: join(BROWSER_ARTIFACTS, 'ui-87-keyboard-desktop.png'), fullPage: true })

  await page.setViewportSize({ width: 390, height: 844 })
  await settleLayout(page)
  if (await page.locator('[data-sidebar-collapsed="true"]').count() > 0) await page.getByRole('button', { name: '打开侧边栏' }).click()
  await settleLayout(page)
  await row.waitFor({ timeout: 20_000 })
  const narrowOpen = page.getByRole('button', { name: '打开 keyboard-worker 的会话' })
  expect(await narrowOpen.count(), 'the row keeps its action at 390x844').toBe(1)
  const box = await narrowOpen.boundingBox()
  expect(box, 'the action is laid out at 390x844').not.toBeNull()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(390)
  await narrowOpen.click()
  await page.screenshot({ path: join(BROWSER_ARTIFACTS, 'ui-87-keyboard-narrow.png'), fullPage: true })

  expect(consoleWatch.pageErrors, 'no page error during either lane').toEqual([])
})
