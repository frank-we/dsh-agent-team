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

  // Put a real Host into the stopped state a failed flush records, through its own ticket.
  const team = scaffold!.ctx.agentTeam
  const statuses = team.members() as unknown as ReadonlyArray<{
    member: { memberId: string; workspaceId: string; handle: string; state: string }
  }>
  const stopped = statuses.find(entry => entry.member.handle === 'stopped-worker')!
  const key = { memberId: stopped.member.memberId, workspaceId: stopped.member.workspaceId }
  const ledger = team['ledger']!
  // The Module answers by key and exact Agent: the only reader an assertion may use.
  // The pinned Agent, never whichever one the address happens to hold now: the
  // current handle would make `read`'s own "same exact Agent" guard an identity
  // and answer with a successor's record instead of reporting the swap.
  const actualOf = (address: { memberId: string; workspaceId: string }, agent: unknown): { stop?: { stages?: { flush?: { detail?: string } } } } | undefined =>
    team['notifications'].read(address as never, agent as never)
  // The receipt commits before activation is awaited, so wait for the address to
  // settle, then capture the owner there; a missing one reports every condition
  // the resolver checks rather than guessing which is absent.
  // Wait on the resolver's own verdict, not on the handle it may precede: a
  // handle landing one step before the Binding would report "not qualified" when
  // the truth is "not yet", and the named error is for the timeout.
  const awaitOwner = async (address: { memberId: string; workspaceId: string }) => {
    const resolveOwner = () => team['notificationOwnerFor'](address as never)
    const deadline = Date.now() + 20_000
    let owner = resolveOwner()
    while (owner === undefined && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 100))
      owner = resolveOwner()
    }
    if (owner !== undefined) return owner
    const entries = (team['executionOwners'].entries(address.memberId) as unknown as ReadonlyArray<{ key: { workspaceId: string }; handle: { agent: { session: { id: string } } } }>)
    const scopes = entries.map(entry => entry.key.workspaceId)
    const firstAgent = entries[0]?.handle.agent
    const binding = firstAgent === undefined
      ? undefined
      : team['currentWorkspaceBindingFor'](address.memberId as never, address.workspaceId as never, firstAgent.session.id as never)
    const row = ledger.getMember(address.memberId as never) as { state?: string } | undefined
    throw new Error(`the Member holds no qualified notification address to stop`
      + ` (addresses=${JSON.stringify(scopes)}`
      + ` memberState=${String(row?.state)}`
      + ` participates=${String(ledger.participatesIn(address.memberId as never, address.workspaceId as never))}`
      + ` binding=${binding === undefined ? 'none' : 'present'})`)
  }
  const owner = await awaitOwner(key)
  const ticket = team['notifications'].beginVerification(owner, 'flush')
  if (ticket === undefined) throw new Error('the flush verification ticket was refused for the stopped-worker address')
  const applied = ticket.fail({
    detail: 'flush confirmed no durability listener: queued notices are not durable',
    occurredAt: new Date().toISOString(),
  })
  // A refused ticket recorded no stop: report it here, not as a later poll timeout.
  expect(applied, 'the flush ticket recorded the stop').toBe(true)
  ticket.end()

  // A trivial ledger change refetches the rows; the healthy row keeps no diagnostic.
  await addAgent('healthy-worker')
  const stoppedRow = page.locator('[data-agent-row]').filter({ hasText: 'stopped-worker' }).first()
  await stoppedRow.waitFor()
  await settleLayout(page)

  // Desktop: the stopped row and its menu, on a Member that still reports available.
  await page.screenshot({ path: join(UI10_SHOTS, 'notification-stopped-row.png'), fullPage: true })
  await stoppedRow.hover()
  await page.getByRole('button', { name: 'stopped-worker 的操作' }).click()
  const entry = page.getByRole('menuitem', { name: '恢复' })
  await entry.waitFor()
  await page.screenshot({ path: join(UI10_SHOTS, 'notification-stopped-menu.png'), fullPage: true })
  await page.keyboard.press('Escape')

  // The narrow lane reads the same row and menu at 390px, sidebar reopened first.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor()
  await page.getByRole('button', { name: '打开侧边栏' }).click()
  await settleLayout(page)
  await stoppedRow.waitFor({ timeout: 20_000 })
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
  await settleLayout(page)

  // Keyboard modality: the trigger opens the menu and arrow keys reach the entry.
  const stoppedTrigger = stoppedRow.locator('button[aria-haspopup="menu"]')
  await stoppedTrigger.focus()
  await page.keyboard.press('Enter')
  const keyboardEntry = page.getByRole('menuitem', { name: '恢复' })
  await keyboardEntry.waitFor({ timeout: 10_000 })
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.waitForTimeout(150)
  const focusedText = await page.evaluate(() => document.activeElement?.textContent ?? '')
  expect(focusedText).toContain('恢复')
  await page.keyboard.press('Escape')
  await expect.poll(() => stoppedTrigger.getAttribute('aria-expanded'), { timeout: 5_000 }).toBe('false')

  // Success: the same action routes through the Host's recovery and the stop clears.
  await stoppedRow.hover()
  await page.getByRole('button', { name: 'stopped-worker 的操作' }).click()
  await page.getByRole('menuitem', { name: '恢复' }).click()
  // A view that stopped resolving is not a cleared stop: recovery must not pass
  // this cell by swapping the Agent generation, so the read must succeed first.
  await expect.poll(() => {
    const view = actualOf(key, owner.agent)
    if (view === undefined) throw new Error('the stopped-worker address no longer resolves to the same exact Agent')
    return view.stop === undefined
  }, { timeout: 20_000 }).toBe(true)
  expect(actualOf(key, owner.agent), 'the stopped-worker address still resolves to the same exact Agent after recovery').toBeDefined()

  // Fault still stands: a no-durability listener makes the recovery re-establish it.
  const sessions = scaffold!.ctx.sessions as { flush: (session: unknown) => Promise<boolean> }
  const realFlush = sessions.flush.bind(sessions)
  sessions.flush = async () => false
  await addAgent('still-faulted')
  const stillStatuses = scaffold!.ctx.agentTeam.members() as unknown as ReadonlyArray<{ member: { memberId: string; handle: string; workspaceId: string } }>
  const still = stillStatuses.find(entry => entry.member.handle === 'still-faulted')!
  const stillKey = { memberId: still.member.memberId, workspaceId: still.member.workspaceId }
  // Seed through the pipeline that records it: spend the flush ticket, fail it, end it.
  const stillOwner = await awaitOwner(stillKey)
  const stillTicket = team['notifications'].beginVerification(stillOwner, 'flush')
  if (stillTicket === undefined) throw new Error('the flush verification ticket was refused for the still-faulted address')
  const stillApplied = stillTicket.fail({ detail: 'flush confirmed no durability listener: queued notices are not durable', occurredAt: new Date().toISOString() })
  expect(stillApplied, 'the still-faulted flush ticket recorded the stop').toBe(true)
  stillTicket.end()
  await addAgent('healthy-second')
  const stillRow = page.locator('[data-agent-row]').filter({ hasText: 'still-faulted' }).first()
  await stillRow.waitFor()
  await stillRow.hover()
  await page.getByRole('button', { name: 'still-faulted 的操作' }).click()
  await page.getByRole('menuitem', { name: '恢复' }).click()
  await expect.poll(() => actualOf(stillKey, stillOwner.agent)?.stop?.stages?.flush?.detail !== undefined, { timeout: 20_000 }).toBe(true)

  // Ordinary recovery: with the medium healed the same entry clears the stop.
  sessions.flush = realFlush
  await stillRow.hover()
  await page.getByRole('button', { name: 'still-faulted 的操作' }).click()
  await page.getByRole('menuitem', { name: '恢复' }).click()
  await expect.poll(() => {
    const view = actualOf(stillKey, stillOwner.agent)
    if (view === undefined) throw new Error('the still-faulted address no longer resolves to the same exact Agent')
    return view.stop === undefined
  }, { timeout: 20_000 }).toBe(true)
  expect(actualOf(stillKey, stillOwner.agent), 'the still-faulted address still resolves to the same exact Agent after recovery').toBeDefined()

  // Transport error: the action fails visibly as the row alert, never silently.
  const remoteHost = scaffold!.ctx.agentTeam as unknown as { recoverMember: () => Promise<unknown> }
  const realRecover = remoteHost.recoverMember.bind(scaffold!.ctx.agentTeam)
  remoteHost.recoverMember = async () => { throw new Error('connection lost (e2e seam)') }
  await stillRow.hover()
  await page.getByRole('button', { name: 'still-faulted 的操作' }).click()
  await page.getByRole('menuitem', { name: '恢复' }).click()
  await page.getByRole('alert').waitFor({ timeout: 20_000 })
  remoteHost.recoverMember = realRecover as never
  await page.keyboard.press('Escape')

  expect(consoleWatch.pageErrors).toEqual([])
})
