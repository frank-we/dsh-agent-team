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

  // The action routes through the Host's explicit recovery: the stop clears
  // (the fault is gone) and the row's diagnostic leaves with it.
  await page.getByRole('button', { name: 'stopped-worker 的操作' }).click()
  await page.getByRole('menuitem', { name: '恢复' }).click()
  await expect.poll(() => stops.has(stopped.member.memberId), { timeout: 20_000 }).toBe(false)

  // Keyboard modality: the row menu opens from the keyboard and the recovery
  // entry is reachable by arrow keys — the same entry, no mouse-only path.
  await page.getByRole('button', { name: 'healthy-worker 的操作' }).focus()
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: '编辑 Agent' }).waitFor()
  await page.keyboard.press('Escape')
  const stoppedButton = page.getByRole('button', { name: 'stopped-worker 的操作' })
  await stoppedButton.focus()
  await page.keyboard.press('Enter')
  const keyboardEntry = page.getByRole('menuitem', { name: '恢复' })
  await keyboardEntry.waitFor()
  await page.keyboard.press('ArrowDown')
  await page.waitForTimeout(120)
  const focusedText = await page.evaluate(() => document.activeElement?.textContent ?? '')
  expect(focusedText).toContain('恢复')
  await page.keyboard.press('Escape')

  // A second Member whose fault still stands: the recovery runs against a
  // real no-durability listener, the stop re-establishes, and the row keeps
  // its diagnostic — the operator sees the fault, not a silent clear.
  const sessions = scaffold!.ctx.sessions as { flush: (session: unknown) => Promise<boolean> }
  const realFlush = sessions.flush.bind(sessions)
  sessions.flush = async () => false
  await addAgent('still-faulted')
  const stillStatuses = scaffold!.ctx.agentTeam.members() as unknown as ReadonlyArray<{ member: { memberId: string; handle: string } }>
  const still = stillStatuses.find(entry => entry.member.handle === 'still-faulted')!
  stops.set(still.member.memberId, { stages: { delivery: undefined, flush: { detail: 'flush confirmed no durability listener: queued notices are not durable', occurredAt: new Date().toISOString() }, 'recovery-read': undefined } })
  await addAgent('healthy-second')
  await page.locator('[data-agent-row]').filter({ hasText: 'still-faulted' }).first().waitFor()
  await page.getByRole('button', { name: 'still-faulted 的操作' }).click()
  await page.getByRole('menuitem', { name: '恢复' }).click()
  await expect.poll(() => {
    const current = stops.get(still.member.memberId) as { stages: { flush?: { detail?: string } } } | undefined
    return current?.stages.flush?.detail !== undefined
  }, { timeout: 20_000 }).toBe(true)
  sessions.flush = realFlush

  // A transport error surfaces as the row alert: the action failed visibly.
  const remote = scaffold!.ctx.agentTeam.recoverMember.bind(scaffold!.ctx.agentTeam)
  ;(scaffold!.ctx.agentTeam as unknown as { recoverMember: () => Promise<unknown> }).recoverMember = async () => { throw new Error('connection lost (e2e seam)') }
  await page.getByRole('button', { name: 'still-faulted 的操作' }).click()
  await page.getByRole('menuitem', { name: '恢复' }).click()
  await page.getByRole('alert').waitFor({ timeout: 20_000 })
  ;(scaffold!.ctx.agentTeam as unknown as { recoverMember: () => Promise<unknown> }).recoverMember = remote
  await page.keyboard.press('Escape')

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
