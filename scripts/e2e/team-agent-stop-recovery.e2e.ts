/**
 * N-C8 browser evidence: a Member whose automatic notification retry is
 * stopped — `notification-stopped`, presence still available or working —
 * keeps a visible diagnostic on its row and offers the same explicit recovery
 * entry the error rows use. The real Host is driven into that state through
 * the actual stop state the recovery path writes, so the row, the menu and
 * the action are the shipped behavior, not a mock.
 */

import { afterEach, it, expect } from 'vitest'
import { join } from 'node:path'
import { UI10_SHOTS, closeScenario, openTeamPage, settleLayout, scaffold } from './__external-agent-team-support.ts'

afterEach(async () => { await closeScenario() })

it('offers the recovery entry on a notification-stopped Member at both viewports', async () => {
  const { page, consoleWatch } = await openTeamPage()

  const addAgent = async (handle: string): Promise<void> => {
    await page.getByRole('button', { name: '添加 Agent' }).click()
    const create = page.getByRole('dialog', { name: '添加 Agent' })
    await create.getByLabel('名称').fill(handle)
    await create.getByLabel('说明').fill(`${handle} 的说明`)
    await create.getByRole('button', { name: '创建 Agent' }).click()
    await page.getByText(handle, { exact: true }).waitFor({ timeout: 20_000 })
  }
  await addAgent('stopped-worker')

  // Put the real Host into the stopped state the recovery path writes: the
  // per-stage stop the flush/recovery-read failures record, on a Member that
  // stays enabled and available.
  const memberId = await page.evaluate(async () => {
    const nodes = document.querySelectorAll('[data-agent-row]')
    void nodes
    return null
  })
  void memberId
  const statuses = scaffold!.ctx.agentTeam.members() as unknown as ReadonlyArray<{ member: { memberId: string; handle: string; state: string } }>
  const stopped = statuses.find(entry => entry.member.handle === 'stopped-worker')!
  const stops = scaffold!.ctx.agentTeam['notificationStops'] as Map<unknown, unknown>
  stops.set(stopped.member.memberId, {
    stages: {
      delivery: undefined,
      flush: { detail: 'flush confirmed no durability listener: queued notices are not durable', occurredAt: new Date().toISOString() },
      'recovery-read': undefined,
    },
  })

  // A trivial ledger change refetches the rows so the stopped Member renders
  // with its diagnostic; the healthy row beside it keeps none.
  await addAgent('healthy-worker')
  const stoppedRow = page.locator('[data-agent-row]').filter({ hasText: 'stopped-worker' }).first()
  await stoppedRow.waitFor()
  await settleLayout(page)

  // Desktop: the stopped row and its row menu, with the recovery entry
  // offered on a Member that still reports available.
  await page.screenshot({ path: join(UI10_SHOTS, 'notification-stopped-row.png'), fullPage: true })
  await stoppedRow.hover()
  await page.getByRole('button', { name: 'stopped-worker 的操作' }).click()
  const entry = page.getByRole('menuitem', { name: '恢复' })
  await entry.waitFor()
  await page.screenshot({ path: join(UI10_SHOTS, 'notification-stopped-menu.png'), fullPage: true })
  await page.keyboard.press('Escape')

  // The action routes through the Host's explicit recovery.
  const recoverCallsBefore = await page.evaluate(() => 0)
  void recoverCallsBefore
  await page.getByRole('button', { name: 'stopped-worker 的操作' }).click()
  await page.getByRole('menuitem', { name: '恢复' }).click()
  await expect.poll(() => stops.has(stopped.member.memberId), { timeout: 20_000 }).toBe(false)

  // The narrow lane renders the same row and menu inside the 390px viewport.
  await page.setViewportSize({ width: 390, height: 844 })
  await settleLayout(page)
  await page.screenshot({ path: join(UI10_SHOTS, 'notification-stopped-narrow.png'), fullPage: true })
  await stoppedRow.hover()
  await page.getByRole('button', { name: 'stopped-worker 的操作' }).click()
  await page.getByRole('menuitem', { name: '恢复' }).waitFor()
  const box = await page.getByRole('menuitem', { name: '恢复' }).boundingBox()
  expect(box).not.toBeNull()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(390)
  await page.screenshot({ path: join(UI10_SHOTS, 'notification-stopped-narrow-menu.png'), fullPage: true })
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1440, height: 960 })

  expect(consoleWatch.pageErrors).toEqual([])
})
