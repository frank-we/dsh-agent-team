import { afterEach, expect, it } from 'vitest'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {
  AgentTeamAddMemberFromProfileResult,
  AgentTeamAgentProfileRevisionsResult,
  AgentTeamAgentProfilesResult,
  AgentTeamMemberDesiredProfileResult,
  AgentTeamSubmitAgentProfileResult,
} from '@contexera/dsh-agent-team/types'
import { UI05_SHOTS, closeScenario, openTeamPage, scaffold, settleLayout } from './__external-agent-team-support.ts'

afterEach(async () => { await closeScenario() })

/**
 * 146 · the personal persona slice in the original Member editor, in a real browser.
 *
 * The shared template and the two Members are necessary setup and are authored through the owner gateway (the same
 * Host writes the settings page performs); the reading under test is the Human's own action: open A's editor, edit
 * the personal persona with the keyboard, save, and see the Host's personal revision, its shared source and the
 * difference in place. Setup does not re-verify 125's creation model.
 */
const NEUTRAL_CONFIG = {
  persona: 'TEMPLATE_V1',
  preset: 'team-member',
  // The wire input takes omitted lists as `unrestricted`; an empty array would narrow them to "nothing allowed".
  skills: [],
  tools: [],
  permissions: { shell: { kind: 'unset' }, fileWrite: { kind: 'unset' }, network: { kind: 'unset' } },
  delegation: { kind: 'unset' },
  concurrency: { maxParallelAttempts: { kind: 'unset' } },
  budget: { maxTokensPerAttempt: { kind: 'unset' }, maxAttemptsPerTask: { kind: 'unset' } },
  memoryPolicy: { autoPublish: { kind: 'unset' }, requireConfirmation: { kind: 'unset' } },
} as const

it('edits one Member personal persona and leaves the shared template and the other Member alone', async () => {
  const { page, consoleWatch } = await openTeamPage()
  await page.getByRole('button', { name: '添加 Agent' }).waitFor({ timeout: 20_000 })
  const ctx = scaffold!.ctx as unknown as {
    readonly typertGateway: { invoke(input: unknown): Promise<unknown> }
    readonly connection: { readonly browserPeer: unknown }
    readonly workspaceRegistry: { list(): readonly { readonly id: WorkspaceId }[] }
  }
  const workspaceId = ctx.workspaceRegistry.list()[0]!.id
  const invoke = async (method: string, request: unknown): Promise<unknown> =>
    await ctx.typertGateway.invoke({ peer: ctx.connection.browserPeer, namespace: 'agentTeam', method, args: { request } })
  let sequence = 0
  const requestId = (): string => `personal-146-${sequence += 1}`

  const authored = await invoke('submitAgentProfile', {
    requestId: requestId(), expectedVersion: 0, name: 'personal-146-template', config: NEUTRAL_CONFIG,
  }) as AgentTeamSubmitAgentProfileResult
  expect(authored.kind).toBe('accepted')
  if (authored.kind !== 'accepted') throw new Error('template was not created')
  const sharedProfileId = authored.profile.profileId
  const sharedV1 = authored.revision.revisionId

  const addMember = async (handle: string): Promise<string> => {
    const result = await invoke('addMemberFromProfile', {
      requestId: requestId(), workspaceId, handle, description: `146 ${handle}`, projectRefs: [], profileRevisionId: sharedV1,
    }) as AgentTeamAddMemberFromProfileResult
    expect(result.kind).toBe('accepted')
    if (result.kind !== 'accepted') throw new Error(`member ${handle} was not created`)
    return String(result.value.member.memberId)
  }
  const memberA = await addMember('personal-a')
  const memberB = await addMember('personal-b')

  const personalOf = async (memberId: string): Promise<AgentTeamAgentProfileRevisionsResult> =>
    await invoke('agentProfileRevisions', { profileId: `profile:${memberId}` }) as AgentTeamAgentProfileRevisionsResult
  const desiredOf = async (memberId: string): Promise<AgentTeamMemberDesiredProfileResult> =>
    await invoke('memberDesiredProfile', { memberId }) as AgentTeamMemberDesiredProfileResult
  const sharedNow = async (): Promise<AgentTeamAgentProfileRevisionsResult> => {
    const result = await invoke('agentProfileRevisions', { profileId: sharedProfileId }) as AgentTeamAgentProfileRevisionsResult
    return result
  }

  const before = await personalOf(memberA)
  expect(before.kind).toBe('found')
  if (before.kind !== 'found') throw new Error('no personal profile for A')
  expect(before.profile.headVersion).toBe(1)
  expect(before.revisions[0]!.origin).toMatchObject({ kind: 'member-local', sourceRevisionId: sharedV1 })
  const desiredB = await desiredOf(memberB)
  const sharedBefore = await sharedNow()

  await page.getByText('personal-a', { exact: true }).first().waitFor({ timeout: 30_000 })
  const editor = page.getByRole('dialog', { name: '编辑 Agent' })
  const openEditor = async (handle: string): Promise<void> => {
    const row = page.locator('[data-agent-row]').filter({ hasText: handle }).first()
    await row.hover()
    await row.getByRole('button', { name: `${handle} 的操作` }).click()
    await page.getByRole('menuitem', { name: '编辑 Agent' }).click()
    await editor.waitFor({ timeout: 20_000 })
    await editor.locator('[data-member-personal-profile]').waitFor({ timeout: 20_000 })
  }
  await openEditor('personal-a')
  const area = editor.locator('[data-member-personal-profile]')
  // The shared source and the personal revision are Host facts read in place, not the template's current head.
  await expect.poll(async () => (await area.textContent())?.includes(String(sharedV1)) ?? false, { timeout: 20_000 }).toBe(true)
  expect(await area.textContent()).toContain('TEMPLATE_V1')

  const persona = area.getByLabel('个人人设', { exact: true })
  await area.getByRole('button', { name: '编辑个人人设' }).click()
  await persona.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('PERSONAL_BROWSER_NEW')
  await expect.poll(async () => await persona.inputValue()).toBe('PERSONAL_BROWSER_NEW')
  await settleLayout(page)
  await page.screenshot({ path: join(UI05_SHOTS, 'personal-edit-desktop.png'), fullPage: true })
  await area.getByRole('button', { name: '保存个人配置' }).click()

  await expect.poll(async () => {
    const read = await personalOf(memberA)
    return read.kind === 'found' ? read.profile.headVersion : 0
  }, { timeout: 30_000 }).toBe(2)
  const after = await personalOf(memberA)
  if (after.kind !== 'found') throw new Error('personal profile vanished after save')
  const afterHead = after.revisions.find(row => row.revisionId === after.profile.headRevisionId)!
  expect(afterHead.config.persona).toBe('PERSONAL_BROWSER_NEW')
  expect(afterHead.origin).toMatchObject({ kind: 'member-local', memberId: memberA, sourceRevisionId: sharedV1 })
  const desiredA = await desiredOf(memberA)
  expect(desiredA.revisionId).toBe(afterHead.revisionId)

  // Same place: the new personal revision, its shared source and the difference; the shared template and B did not move.
  await expect.poll(async () => (await area.textContent())?.includes('PERSONAL_BROWSER_NEW') ?? false, { timeout: 20_000 }).toBe(true)
  expect(await area.textContent()).toContain(String(sharedV1))
  expect(await area.textContent()).toContain('人设')
  expect(await sharedNow()).toStrictEqual(sharedBefore)
  expect(await desiredOf(memberB)).toStrictEqual(desiredB)

  // Cold reopen reads the same personal values.
  await editor.getByRole('button', { name: '关闭', exact: true }).click()
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
  await openEditor('personal-a')
  const reopened = await editor.locator('[data-member-personal-profile]').textContent()
  expect(reopened).toContain('PERSONAL_BROWSER_NEW')
  expect(reopened).toContain(String(sharedV1))

  // A later shared-template revision must not move A's stored personal value (nor B).
  const revised = await invoke('submitAgentProfile', {
    requestId: requestId(), profileId: sharedProfileId, expectedVersion: 1, name: 'personal-146-template',
    config: { ...NEUTRAL_CONFIG, persona: 'TEMPLATE_V2' },
  }) as AgentTeamSubmitAgentProfileResult
  expect(revised.kind).toBe('accepted')
  await editor.getByRole('button', { name: '关闭', exact: true }).click()
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
  await openEditor('personal-a')
  const afterSharedEdit = await editor.locator('[data-member-personal-profile]').textContent()
  expect(afterSharedEdit).toContain('PERSONAL_BROWSER_NEW')
  expect(afterSharedEdit).not.toContain('TEMPLATE_V2')

  // Both widths: full viewport, no horizontal overflow, the editor reachable and its personal area readable.
  const overflow = async (): Promise<{ scroll: number; client: number }> =>
    await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(await overflow()).toStrictEqual({ scroll: 1440, client: 1440 })
  await settleLayout(page)
  await page.screenshot({ path: join(UI05_SHOTS, 'personal-edit-reopened-desktop.png'), fullPage: true })
  await editor.getByRole('button', { name: '关闭', exact: true }).click()
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)

  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor({ timeout: 20_000 })
  await page.getByRole('button', { name: '打开侧边栏' }).click()
  await openEditor('personal-a')
  const narrowArea = editor.locator('[data-member-personal-profile]')
  const narrowText = await narrowArea.textContent()
  expect(narrowText).toContain('PERSONAL_BROWSER_NEW')
  expect(narrowText).toContain(String(sharedV1))
  const narrowOverflow = await overflow()
  expect(narrowOverflow.scroll <= narrowOverflow.client).toBe(true)
  await settleLayout(page)
  await page.screenshot({ path: join(UI05_SHOTS, 'personal-edit-mobile.png'), fullPage: true })
  await editor.getByRole('button', { name: '关闭', exact: true }).click()
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
}, 300_000)
