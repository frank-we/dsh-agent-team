import { afterEach, it, expect } from 'vitest'
import { join } from 'node:path'
import { UI04_SHOTS, closeScenario, openTeamPage, settleLayout } from './__external-agent-team-support.ts'

afterEach(async () => { await closeScenario() })

// Starting a Task swaps the composer for the board, so focus lands on its card, not the tab whose ring looked stray.
// These assertions pin the landing target and the two input modalities apart: a keyboard send rings the card,
// a mouse send focuses it without a visible ring — and opening the portaled dispatch menu takes the keyboard itself.
it('lands a started Task on its board card, keyboard and mouse', async () => {
  const { page, consoleWatch } = await openTeamPage()

  await page.getByRole('button', { name: '添加 Agent' }).click()
  const addAgent = page.getByRole('dialog', { name: '添加 Agent' })
  await addAgent.getByLabel('名称').fill('dispatch-worker')
  await addAgent.getByLabel(/^人设/).fill('派发菜单的键盘落点')
  await addAgent.getByRole('button', { name: '创建 Agent' }).click()
  await page.getByText('dispatch-worker', { exact: true }).waitFor({ timeout: 20_000 })

  await page.getByRole('button', { name: '新建项目' }).click()
  const createProject = page.getByRole('dialog', { name: '新建项目' })
  await createProject.getByLabel('名称').fill('delivery')
  await createProject.getByRole('button', { name: '创建项目' }).click()
  await page.getByRole('button', { name: '# delivery', exact: true }).click()

  const active = () => page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null
    return {
      role: element?.getAttribute('role') ?? null,
      label: element?.getAttribute('aria-label') ?? null,
      taskRef: element?.getAttribute('data-team-task-ref') ?? null,
      focusVisible: element?.matches(':focus-visible') ?? false,
    }
  })

  const startTask = async (body: string, send: 'enter' | 'click'): Promise<void> => {
    const composer = page.getByRole('textbox', { name: '消息内容' })
    await composer.waitFor()
    const toggle = page.getByRole('button', { name: '讨论/任务' })
    await toggle.focus()
    await page.keyboard.press('Space')
    await expect.poll(() => toggle.getAttribute('aria-pressed')).toBe('true')
    await page.getByRole('checkbox', { name: '作为任务' }).check()
    await composer.fill(body)
    if (send === 'enter') await composer.press('Enter')
    else await page.getByRole('button', { name: '发送', exact: true }).click()
    await expect.poll(() => page.getByRole('tab', { name: '看板' }).getAttribute('aria-selected')).toBe('true')
  }

  // Keyboard send: the card, not the tab, is the landing target, and it carries the
  // focus ring (the same `.boardCard:focus-visible` every board card takes).
  await startTask('键盘发送的任务', 'enter')
  await expect.poll(async () => (await active()).label).toBe('打开 Task #1')
  const keyboard = await active()
  expect(keyboard.role).not.toBe('tab')
  expect(keyboard.taskRef).toMatch(/^task:/)
  expect(keyboard.focusVisible).toBe(true)
  await settleLayout(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'task-focus-card-desktop.png'), fullPage: true })

  // The ring must survive the narrow board, whose columns scroll horizontally.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor()
  await settleLayout(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'task-focus-card-narrow.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })

  // Mouse send: focus still lands on the new card, but a pointer-driven focus draws
  // no visible ring — the stray blue circle cannot come from this path.
  await page.getByRole('tab', { name: '主对话' }).click()
  await startTask('鼠标发送的任务', 'click')
  await expect.poll(async () => (await active()).label).toBe('打开 Task #2')
  const mouse = await active()
  expect(mouse.role).not.toBe('tab')
  expect(mouse.taskRef).toMatch(/^task:/)
  expect(mouse.focusVisible).toBe(false)

  const dispatch = page.getByRole('button', { name: '派发', exact: true }).first()
  await dispatch.click()
  const picker = page.locator('[data-board-dispatch-picker]')
  await picker.waitFor()
  const landing = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null
    const panel = element?.closest('[data-board-dispatch-picker]') as HTMLElement | null
    return {
      inside: panel !== null,
      text: element?.textContent?.trim() ?? '',
      unplaced: panel === null ? null : panel.style.visibility === 'hidden',
    }
  })
  expect(landing.inside, 'opening the portaled menu takes the keyboard').toBe(true)
  expect(landing.text).toBe('dispatch-worker')
  expect(landing.unplaced, 'the row takes focus only once the panel is placed').toBe(false)
  await page.keyboard.press('Space')
  const confirm = picker.getByRole('button', { name: '确认派发' })
  await expect.poll(async () => confirm.isEnabled()).toBe(true)
  await page.keyboard.press('Tab')
  expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.closest('[data-board-dispatch-picker]') !== null), 'Tab stays in the menu once a row is picked, so confirm is reachable without the mouse').toBe(true)
  expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.textContent?.trim() ?? '')).toBe('确认派发')
  await page.keyboard.press('Escape')

  // Zero addressable Members: the row list empties, the confirm is disabled, and the panel itself has to
  // hold the keyboard. It is `tabIndex={-1}` for exactly that reason, so Tab must leave it for a real
  // control instead of landing back on the layer.
  await page.getByRole('button', { name: '打开 dispatch-worker 的会话' }).click()
  await page.getByRole('button', { name: 'dispatch-worker 的操作' }).click()
  await page.getByRole('menuitem', { name: '归档' }).click()
  const archiveDialog = page.getByRole('dialog')
  await archiveDialog.getByRole('button', { name: '归档' }).click()
  await page.getByRole('button', { name: '# delivery', exact: true }).click()
  await page.getByRole('tab', { name: '看板' }).click()
  await dispatch.click()
  await picker.waitFor()
  const emptyLanding = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null
    return {
      onPanel: element?.hasAttribute('data-board-dispatch-picker') ?? false,
      label: element?.getAttribute('aria-label') ?? null,
      tabIndex: element?.tabIndex ?? null,
      rows: document.querySelectorAll('[data-board-dispatch-picker] button:not(:disabled)').length,
    }
  })
  expect(emptyLanding.rows, 'no Member can be picked any more').toBe(0)
  expect(emptyLanding.onPanel, 'the panel itself holds the keyboard').toBe(true)
  expect(emptyLanding.label).toBe('派给谁')
  expect(emptyLanding.tabIndex).toBe(-1)
  await page.keyboard.press('Tab')
  const afterEmptyTab = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null
    return { onPanel: element?.hasAttribute('data-board-dispatch-picker') ?? false, tag: element?.tagName ?? null }
  })
  expect(afterEmptyTab.onPanel, 'Tab leaves the layer instead of landing back on it').toBe(false)
  expect(afterEmptyTab.tag).not.toBe(null)
  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
}, 180_000)
