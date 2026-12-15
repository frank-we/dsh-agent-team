import { afterEach, expect, it } from 'vitest'
import { join } from 'node:path'
import type { Locator } from 'playwright'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {
  AgentTeamAgentProfileRevisionsResult,
  AgentTeamMemberDesiredProfileResult,
} from '@contexera/dsh-agent-team/types'
import { UI05_SHOTS, closeScenario, openSettings, openTeamPage, scaffold, settleLayout } from './__external-agent-team-support.ts'

afterEach(async () => { await closeScenario() })

// 146 · every write here is a control the Human has: the Profile form authors the template, the Add Agent dialog
// creates A and B from it, and the personal edit is the Member editor's own control. The gateway is read-only.
const TEMPLATE = 'personal-146-template'

it('edits one Member personal persona and leaves the shared template and the other Member alone', async () => {
  const { page, consoleWatch } = await openTeamPage()
  await page.getByRole('button', { name: '添加 Agent' }).waitFor({ timeout: 20_000 })
  const ctx = scaffold!.ctx as unknown as {
    readonly typertGateway: {
      invoke(input: { readonly namespace: string; readonly method: string; readonly args: Readonly<Record<string, unknown>>; readonly peer: unknown }): Promise<unknown>
    }
    readonly connection: { readonly browserPeer: unknown }
    readonly workspaceRegistry: { list(): readonly { readonly id: WorkspaceId }[] }
    readonly agentTeam: {
      membersForClient(request: { readonly workspaceId: WorkspaceId }): readonly { readonly member: { readonly handle: string; readonly memberId: string; readonly description: string } }[]
    }
  }
  const workspaceId = ctx.workspaceRegistry.list()[0]!.id
  // The descriptor field is `request` per Remote, `_request` for the Profile list; any other name fails first.
  const read = async (method: string, args: Readonly<Record<string, unknown>>): Promise<unknown> => {
    const result = await ctx.typertGateway.invoke({ peer: ctx.connection.browserPeer, namespace: 'agentTeam', method, args })
    console.log(`146-read ${method} ${JSON.stringify(args)} → ${JSON.stringify(result)}`)
    return result
  }

  const openProfileSettings = async (): Promise<Locator> => {
    await openSettings(page)
    const settings = page.getByRole('dialog').first()
    await settings.getByRole('button', { name: '团队', exact: true }).click()
    await settings.getByRole('tab', { name: 'Profile', exact: true }).click()
    const authoring = settings.locator('section[aria-label="Profile"]')
    await authoring.waitFor({ timeout: 20_000 })
    return authoring
  }
  const closeProfileSettings = async (): Promise<void> => {
    await page.getByRole('dialog').first().getByRole('button', { name: '关闭', exact: true }).first().click()
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
  }
  // Each Member's own copy carries the template's name, so the shared row is the first one; the Host read proves it.
  const templateRow = (authoring: Locator): Locator => authoring.getByRole('listitem')
    .filter({ hasText: TEMPLATE })
    .first()

  const authorTemplate = async (persona: string): Promise<void> => {
    const authoring = await openProfileSettings()
    await authoring.getByRole('button', { name: '新建 Profile' }).click()
    await authoring.getByLabel('名称', { exact: true }).fill(TEMPLATE)
    await authoring.getByLabel('人设', { exact: true }).fill(persona)
    await authoring.getByLabel('预设（Preset）').fill('team-member')
    await authoring.getByRole('button', { name: '保存为新版本' }).click()
    await expect.poll(() => templateRow(authoring).count(), { timeout: 30_000 }).toBe(1)
    await expect.poll(async () => (await templateRow(authoring).textContent())?.includes('v1') ?? false).toBe(true)
    await closeProfileSettings()
  }
  const reviseTemplate = async (persona: string, version: number): Promise<void> => {
    const authoring = await openProfileSettings()
    await templateRow(authoring).getByRole('button').first().click()
    await authoring.getByRole('heading', { name: '版本历史', exact: true }).waitFor({ timeout: 20_000 })
    const field = authoring.getByLabel('人设', { exact: true })
    await field.fill(persona)
    await expect.poll(async () => await field.inputValue()).toBe(persona)
    await authoring.getByRole('button', { name: '保存为新版本', exact: true }).click()
    await expect.poll(async () => (await templateRow(authoring).textContent())?.includes(`v${version}`) ?? false, { timeout: 30_000 }).toBe(true)
    await closeProfileSettings()
  }

  const createFromTemplate = async (handle: string): Promise<void> => {
    await page.getByRole('button', { name: '添加 Agent' }).click()
    const dialog = page.getByRole('dialog', { name: '添加 Agent' })
    await dialog.waitFor({ timeout: 20_000 })
    const trigger = (label: string): Locator => dialog.getByRole('button', { name: label, exact: true })
    const choose = async (label: string, row: string): Promise<void> => {
      await expect.poll(async () => await trigger(label).isDisabled()).toBe(false)
      await trigger(label).click()
      await page.getByRole('menuitem', { name: row, exact: true }).click()
    }
    await choose('初始配置', '使用 Profile 版本')
    await expect.poll(async () => (await trigger('初始配置').textContent())?.includes('使用 Profile 版本') ?? false).toBe(true)
    await choose('共享 Profile', TEMPLATE)
    await choose('版本', `v1 ${TEMPLATE}`)
    await dialog.getByLabel('名称', { exact: true }).fill(handle)
    await dialog.getByRole('button', { name: '创建 Agent' }).click()
    await page.locator('[data-agent-row]').filter({ hasText: handle }).first().waitFor({ timeout: 30_000 })
  }

  await authorTemplate('TEMPLATE_V1')
  await createFromTemplate('personal-a')
  await createFromTemplate('personal-b')

  const templateRead = await read('agentProfiles', { _request: {} }) as {
    readonly profiles: readonly { readonly profileId: string; readonly name: string; readonly headRevisionId: string; readonly headVersion: number }[]
  }
  // The shared head is the row without the reserved `profile:member:` prefix, not the first name match.
  const template = templateRead.profiles.find(profile => profile.name === TEMPLATE && !profile.profileId.startsWith('profile:member:'))
  if (template === undefined) throw new Error('the settings form created no shared Profile')
  expect(template.headVersion).toBe(1)
  const sharedProfileId = template.profileId
  const sharedV1 = template.headRevisionId

  const memberIdOf = (handle: string): string => {
    const member = ctx.agentTeam.membersForClient({ workspaceId }).find(entry => entry.member.handle === handle)
    if (member === undefined) throw new Error(`the Add Agent dialog created no Member '${handle}'`)
    return member.member.memberId
  }
  const memberA = memberIdOf('personal-a')
  const memberB = memberIdOf('personal-b')
  const personaOf = (memberId: string): string | undefined =>
    ctx.agentTeam.membersForClient({ workspaceId }).find(entry => entry.member.memberId === memberId)?.member.description

  const personalOf = async (memberId: string): Promise<AgentTeamAgentProfileRevisionsResult> =>
    await read('agentProfileRevisions', { request: { profileId: `profile:${memberId}` } }) as AgentTeamAgentProfileRevisionsResult
  const desiredOf = async (memberId: string): Promise<AgentTeamMemberDesiredProfileResult> =>
    await read('memberDesiredProfile', { request: { memberId } }) as AgentTeamMemberDesiredProfileResult
  const sharedNow = async (): Promise<AgentTeamAgentProfileRevisionsResult> =>
    await read('agentProfileRevisions', { request: { profileId: sharedProfileId } }) as AgentTeamAgentProfileRevisionsResult

  const sharedAuthored = await sharedNow()
  if (sharedAuthored.kind !== 'found') throw new Error('the shared Profile has no revision read')
  expect(sharedAuthored.profile.headRevisionId).toBe(sharedV1)
  expect(sharedAuthored.revisions.find(row => row.revisionId === sharedV1)?.config.persona).toBe('TEMPLATE_V1')

  const before = await personalOf(memberA)
  expect(before.kind).toBe('found')
  if (before.kind !== 'found') throw new Error('no personal profile for A')
  expect(before.profile.headVersion).toBe(1)
  expect(before.revisions[0]!.origin).toMatchObject({ kind: 'member-local', sourceRevisionId: sharedV1 })
  const desiredB = await desiredOf(memberB)
  const sharedBefore = await sharedNow()

  await page.getByText('personal-a', { exact: true }).first().waitFor({ timeout: 30_000 })
  const editor = page.getByRole('dialog', { name: '成员详情' })
  const openEditor = async (handle: string): Promise<void> => {
    const row = page.locator('[data-agent-row]').filter({ hasText: handle }).first()
    await row.hover()
    await row.getByRole('button', { name: `${handle} 的操作` }).click()
    await page.getByRole('menuitem', { name: '编辑 Agent' }).click()
    await editor.waitFor({ timeout: 20_000 })
    await editor.locator('[data-member-personal-profile]').waitFor({ timeout: 20_000 })
    // The personal read starts when this dialog mounts; wait for its answer instead of sampling the loading word.
    await expect.poll(async () => (await editor.locator('[data-member-personal-profile]').textContent())?.includes('读取中…') ?? true,
      { timeout: 20_000 }).toBe(false)
  }
  await openEditor('personal-a')
  const area = editor.locator('[data-member-personal-profile]')
  // The area names the source in words; the retired no-diff claim and any revision id stay off it (one-version refactor, 1520f9e4).
  await expect.poll(async () => (await area.textContent())?.includes('来源：这个成员原来的个人配置') ?? false,
    { timeout: 20_000 }).toBe(true)
  expect(await area.textContent()).not.toContain('profile-revision:')
  expect(await area.textContent()).not.toContain('这个个人 revision 没有差异')

  // Read-only by design (#422 moved the editor out); the sentence below is the only way to the box the model reads.
  expect(await area.textContent()).toContain('人设: TEMPLATE_V1')
  expect(await area.getByRole('button', { name: '编辑个人人设' }).count()).toBe(0)
  expect(await area.getByRole('button', { name: '保存个人配置' }).count()).toBe(0)
  expect(await area.locator('textarea').count()).toBe(0)

  const noteBeforeEntry = await area.evaluate(element => {
    const note = element.querySelector('[data-personal-desired-note]') as HTMLElement | null
    const entry = Array.from(element.querySelectorAll('button')).find(button => button.textContent === '去左栏改人设') as HTMLElement | undefined
    if (note === null || entry === undefined) return false
    return (entry.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_PRECEDING) === Node.DOCUMENT_POSITION_PRECEDING
  })
  expect(noteBeforeEntry, 'the desired-version sentence must not follow the control it is not describing').toBe(true)
  await area.getByRole('button', { name: '去左栏改人设' }).click()
  const persona = editor.getByRole('textbox', { name: /^人设/ })
  await expect.poll(async () => await persona.evaluate(element => element === document.activeElement)).toBe(true)
  await expect.poll(async () => await persona.inputValue()).toBe('TEMPLATE_V1')
  await persona.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('PERSONAL_BROWSER_NEW')
  await expect.poll(async () => await persona.inputValue()).toBe('PERSONAL_BROWSER_NEW')
  await settleLayout(page)
  await page.screenshot({ path: join(UI05_SHOTS, 'personal-edit-desktop.png'), fullPage: true })
  await editor.getByRole('button', { name: '保存', exact: true }).click()

  await expect.poll(async () => personaOf(memberA), { timeout: 30_000 }).toBe('PERSONAL_BROWSER_NEW')
  const after = await personalOf(memberA)
  if (after.kind !== 'found') throw new Error('personal profile vanished after save')
  // Saving from that box leaves this version at 1: the personal Profile is not written from here, and this line is the only reading that says so.
  expect(after.profile.headVersion).toBe(1)
  expect(after.revisions.find(row => row.revisionId === after.profile.headRevisionId)?.config.persona).toBe('TEMPLATE_V1')
  await expect.poll(async () => (await area.textContent())?.includes('人设: TEMPLATE_V1') ?? false, { timeout: 20_000 }).toBe(true)
  expect(await area.textContent()).toContain('来源：这个成员原来的个人配置')
  expect(await sharedNow()).toStrictEqual(sharedBefore)
  expect(await desiredOf(memberB)).toStrictEqual(desiredB)

  // A member write republishes the roster, so dismiss by the Escape this surface binds rather than racing a re-render.
  await settleLayout(page)
  await page.keyboard.press('Escape')
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
  await openEditor('personal-a')
  const reopened = await editor.locator('[data-member-personal-profile]').textContent()
  expect(reopened).toContain('TEMPLATE_V1')
  expect(await personaOf(memberA)).toBe('PERSONAL_BROWSER_NEW')
  expect(reopened).toContain('来源：这个成员原来的个人配置')

  await editor.getByRole('button', { name: '关闭', exact: true }).click()
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
  await reviseTemplate('TEMPLATE_V2', 2)
  const sharedAfter = await sharedNow()
  if (sharedAfter.kind !== 'found') throw new Error('the shared Profile lost its revisions')
  expect(sharedAfter.profile.headVersion).toBe(2)
  expect(sharedAfter.revisions.find(row => row.revisionId === sharedAfter.profile.headRevisionId)?.config.persona).toBe('TEMPLATE_V2')
  await openEditor('personal-a')
  const afterSharedEdit = await editor.locator('[data-member-personal-profile]').textContent()
  expect(afterSharedEdit).toContain('TEMPLATE_V1')
  expect(afterSharedEdit).not.toContain('TEMPLATE_V2')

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
  expect(narrowText).toContain('TEMPLATE_V1')
  expect(narrowText).toContain('来源：这个成员原来的个人配置')
  const narrowOverflow = await overflow()
  expect(narrowOverflow.scroll <= narrowOverflow.client).toBe(true)
  await settleLayout(page)
  await page.screenshot({ path: join(UI05_SHOTS, 'personal-edit-mobile.png'), fullPage: true })
  await narrowArea.scrollIntoViewIfNeeded()
  await settleLayout(page)
  await page.screenshot({ path: join(UI05_SHOTS, 'personal-edit-mobile-personal.png'), fullPage: true })
  await editor.getByRole('button', { name: '关闭', exact: true }).click()
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
}, 300_000)
