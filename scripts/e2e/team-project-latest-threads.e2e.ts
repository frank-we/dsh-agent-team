import { afterEach, it, expect } from 'vitest'
import { join } from 'node:path'
import { UI04_SHOTS, closeScenario, openTeamPage, settleLayout } from './__external-agent-team-support.ts'

afterEach(async () => { await closeScenario() })

// The third tab's own contract in a real browser, over the real Remote queries:
// the Latest list is the Host's fixed-order snapshot of the whole Project, rows
// order by the last Message's time rather than by when a Thread was opened, a
// card leaves through the original reading path (a taskless one switches to main
// and opens the discussion panel — the panel condition used to make that click
// look inert), and a reply posted through that path reorders the next snapshot.
// A keyless assembly proves navigation and Remote behaviour; the update hint and
// the failure/race branches are covered by the jsdom specs of the same state module.
it('navigates project threads from the latest tab by last Message time', async () => {
  const { page, consoleWatch } = await openTeamPage()

  await page.getByRole('button', { name: '新建项目' }).click()
  const createProject = page.getByRole('dialog', { name: '新建项目' })
  await createProject.getByLabel('名称').fill('latest-web')
  await createProject.getByRole('button', { name: '创建项目' }).click()
  await page.getByRole('button', { name: '# latest-web', exact: true }).click()

  // Two discussions, the second posted later: the list's order is the last Message
  // time the Host states, not the Main feed's posting sequence.
  const composer = page.getByRole('textbox', { name: '消息内容' })
  const send = page.getByRole('button', { name: '发送', exact: true })
  const startDiscussion = async (body: string): Promise<void> => {
    const toggle = page.getByRole('button', { name: '讨论/任务' })
    await toggle.click()
    expect(await toggle.getAttribute('aria-pressed')).toBe('true')
    await composer.fill(body)
    await send.click()
    await page.getByRole('button', { name: new RegExp(`^打开讨论：${body}`) }).waitFor()
  }
  await page.getByText('主对话还没有内容').waitFor()
  await startDiscussion('较早的讨论：先定范围')
  await startDiscussion('较晚的讨论：再定排期')

  // The third tab reads the Host projection: both rows land, later one first.
  await page.getByRole('tab', { name: '最新' }).click()
  const panel = page.locator('[data-team-latest]')
  await expect.poll(() => panel.locator('[data-main-card]').count()).toBe(2)
  const initial = await panel.locator('[data-main-card]').allTextContents()
  expect(initial[0]).toContain('较晚的讨论：再定排期')
  expect(initial[1]).toContain('较早的讨论：先定范围')
  await settleLayout(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'latest-threads-desktop.png'), fullPage: true })

  // A taskless card opens through the original reading path: the panel condition
  // used to leave the click looking inert, so the main tab switches with it (FF6).
  // The older Thread is opened on purpose — the reply below must reorder it first.
  await panel.locator('[data-main-card]').nth(1).click()
  await expect.poll(() => page.getByRole('tab', { name: '主对话' }).getAttribute('aria-selected')).toBe('true')
  const discussion = page.locator('[data-team-panel]')
  await expect.poll(async () => (await discussion.textContent()) ?? '').toContain('较早的讨论：先定范围')

  // The reply is that Thread's newest Message: coming back to the tab opens a
  // fresh snapshot the Host orders by last Message time, older Thread first.
  const reply = discussion.getByRole('textbox', { name: '消息内容' })
  await reply.fill('补充：范围内再砍一刀')
  await discussion.getByRole('button', { name: '发送', exact: true }).click()
  await expect.poll(async () => (await discussion.textContent()) ?? '').toContain('补充：范围内再砍一刀')
  await page.getByRole('tab', { name: '最新' }).click()
  await expect.poll(() => panel.locator('[data-main-card]').count()).toBe(2)
  const reordered = await panel.locator('[data-main-card]').allTextContents()
  expect(reordered[0]).toContain('较早的讨论：先定范围')
  expect(reordered[1]).toContain('较晚的讨论：再定排期')

  // 390×844: the same list from the narrow-expanded sidebar, both rows, no truncation.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor()
  await page.getByRole('button', { name: '打开侧边栏' }).click()
  await page.getByRole('button', { name: '# latest-web', exact: true }).click()
  await page.getByRole('tab', { name: '最新' }).click()
  await expect.poll(() => panel.locator('[data-main-card]').count()).toBe(2)
  await settleLayout(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'latest-threads-narrow.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })

  // DSH restoration: leaving Team mode leaves the ordinary shell interactive.
  await page.getByRole('button', { name: '对话' }).click()
  await expect.poll(() => page.locator('[data-composer-input]').count()).toBe(1)
  await settleLayout(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'latest-threads-restored-desktop.png'), fullPage: true })

  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
}, 240_000)
