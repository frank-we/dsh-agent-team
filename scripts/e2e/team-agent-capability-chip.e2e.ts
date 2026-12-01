/**
 * #20 browser evidence: the capability chip on the Member row states this address's own capability
 * state, is drawn from the same Host projection the row was loaded with, and stays inside the
 * viewport — unclipped and clear of the row's own action — at the desktop and 390×844 widths.
 */

import { afterEach, expect, it } from 'vitest'
import { join } from 'node:path'
import { UI10_SHOTS, closeScenario, openTeamPage, scaffold, settleLayout } from './__external-agent-team-support.ts'

/** The word each state owes the reader, so a chip that renders the wrong one cannot pass as right. */
const WORD = { applied: '配置已在此生效', pending: '配置待在此生效' } as const

afterEach(async () => { await closeScenario() })

it('draws the address capability chip from the Host projection and keeps it in view at both widths', async () => {
  const { page, consoleWatch } = await openTeamPage()

  const handle = 'chip-worker'
  await page.getByRole('button', { name: '添加 Agent' }).click()
  const create = page.getByRole('dialog', { name: '添加 Agent' })
  await create.getByLabel('名称').fill(handle)
  await create.getByLabel('说明').fill('capability chip evidence')
  await create.getByRole('button', { name: '创建 Agent' }).click()
  await page.getByText(handle, { exact: true }).waitFor({ timeout: 20_000 })

  const workspaceId = scaffold!.ctx.workspaceRegistry.list()[0]!.id
  const hostState = (): string | undefined => (scaffold!.ctx.agentTeam.members({ workspaceId }) as unknown as ReadonlyArray<{
    member: { handle: string }
    capabilityState: string
  }>).find(entry => entry.member.handle === handle)?.capabilityState

  const row = page.locator('[data-agent-row]').filter({ hasText: handle }).first()
  await row.waitFor()
  const chip = row.locator('[data-team-member-capability]')
  await chip.waitFor()

  // The chip's word is one of the two states and that state's own word; Host agreement is a bounded eventual read,
  // because a fresh Member crosses pending→applied as activation lands and one snapshot can lag the drawn row.
  const shown = await chip.getAttribute('data-team-member-capability')
  expect(shown === 'applied' || shown === 'pending', 'the chip names a real capability state').toBe(true)
  expect((await chip.textContent())?.trim()).toBe(WORD[shown as keyof typeof WORD])
  await expect.poll(hostState, { timeout: 10_000 }).toBe(shown)

  await settleLayout(page)
  await page.screenshot({ path: join(UI10_SHOTS, 'capability-chip-desktop.png'), fullPage: true })

  /**
   * The chip's *text* box, not its element box: the span stretches to its grid track (as the handle and the
   * description beside it do), so the element box says nothing about where the word is drawn. The range also proves
   * the word is not truncated — a clipped sentence would pass any box check while reading as another state.
   */
  const textInside = async (width: number): Promise<{ left: number; right: number }> => {
    const measured = await chip.evaluate(element => {
      const range = document.createRange()
      range.selectNodeContents(element)
      const box = range.getBoundingClientRect()
      return { left: box.left, right: box.right, height: box.height, truncated: element.scrollWidth > element.clientWidth + 1 }
    })
    expect(measured.height, 'the word has a drawn line').toBeGreaterThan(0)
    expect(measured.left).toBeGreaterThanOrEqual(0)
    expect(measured.right).toBeLessThanOrEqual(width)
    expect(measured.truncated, 'the whole word is drawn, not clipped into a different state').toBe(false)
    return { left: measured.left, right: measured.right }
  }

  const desktop = await textInside(1440)
  // The action belongs to the row, not to the chip: the drawn word must stop before the action's box. The row menu
  // is revealed on hover, so the measurement happens in the state a reader actually sees it in.
  await row.hover()
  const menuButton = row.locator('button[aria-haspopup="menu"]')
  await menuButton.waitFor({ state: 'visible', timeout: 10_000 })
  const menuBox = await menuButton.boundingBox()
  expect(menuBox).not.toBeNull()
  expect(desktop.right).toBeLessThanOrEqual(menuBox!.x)

  // The narrow lane reads the same chip at 390px, sidebar reopened first.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor()
  await page.getByRole('button', { name: '打开侧边栏' }).click()
  await settleLayout(page)
  await row.waitFor({ timeout: 20_000 })
  await chip.waitFor()
  await page.screenshot({ path: join(UI10_SHOTS, 'capability-chip-narrow.png'), fullPage: true })
  await textInside(390)

  // The chip is text inside the row's own button, so keyboard reach is the row's and unchanged: the
  // trigger still opens its menu with Enter and the chip never becomes a tab stop of its own.
  expect(await chip.evaluate(element => element.tabIndex)).toBe(-1)
  const trigger = row.locator('button[aria-haspopup="menu"]')
  await row.hover()
  await trigger.waitFor({ state: 'visible', timeout: 10_000 })
  await trigger.focus()
  expect(await trigger.evaluate(element => element === document.activeElement), 'the row action still takes focus').toBe(true)
  // The row's own menu is the reachable path; the chip must not have taken it away.
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: '编辑 Agent' }).waitFor({ timeout: 10_000 })
  await page.screenshot({ path: join(UI10_SHOTS, 'capability-chip-narrow-menu.png'), fullPage: true })
  await page.keyboard.press('Escape')

  await page.setViewportSize({ width: 1440, height: 960 })
  await settleLayout(page)
  expect(consoleWatch.pageErrors).toEqual([])
})
