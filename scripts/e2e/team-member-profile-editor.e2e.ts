import { afterEach, it, expect } from 'vitest'
import { join } from 'node:path'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { Locator } from 'playwright'
import type { AgentTeamAgentProfile, AgentTeamAgentProfileRevisionsResult, AgentTeamProfileRevision } from '@contexera/dsh-agent-team/types'
import { UI05_SHOTS, closeScenario, openSettings, openTeamPage, scaffold, settleLayout } from './__external-agent-team-support.ts'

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
const JOURNEY_PROVIDER = 'runtime-v2-profile-journey'
const JOURNEY_MODEL = 'template-model'
const A_INPUT = 'PROFILE_A_INPUT'
const B_INPUT = 'PROFILE_B_INPUT'
const A_REPLY = 'acknowledged PROFILE_A_REPLY'
const B_REPLY = 'acknowledged PROFILE_B_REPLY'

class JourneyAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  override providerInfo(provider: string): LlmProviderInfo { return { id: provider, name: 'profile journey deterministic' } }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: JOURNEY_MODEL, name: 'template model' }])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 128_000 } })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const asked = JSON.stringify(options.messages)
    const body = asked.includes(A_INPUT) ? A_REPLY : asked.includes(B_INPUT) ? B_REPLY : 'acknowledged'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: body }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: body } }
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: body.length } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

interface HostFaces {
  readonly workspaceRegistry: { list(): readonly { readonly id: unknown }[] }
  readonly typertGateway: { invoke(request: { readonly namespace: string; readonly method: string; readonly args: Readonly<Record<string, unknown>>; readonly peer: unknown }): Promise<unknown> }
  readonly connection: { readonly browserPeer: unknown }
  readonly agents: { get(sessionId: unknown): { readonly session: { readonly id: unknown; ownEvents(): readonly unknown[] }; whenIdle(): Promise<void> } | undefined }
  readonly sessionProjections: { snapshot(session: unknown): { readonly values: { readonly modelSelection?: { readonly lastUsed?: unknown } } } }
  readonly llm: { registerAdapter(providers: readonly string[], adapter: unknown): void }
  readonly agentTeam: { membersForClient(request: { readonly workspaceId: unknown }): readonly { member: { memberId: string; handle: string }; sessions: readonly { workspaceId: string; sessionId: string }[] }[] }
  readonly agentDefaultModel: { currentSelection(): { readonly provider: string; readonly model: string } }
}

it('creates two Members from one shared Profile revision and each answers with the template model', async () => {
  const { page, consoleWatch } = await openTeamPage()
  await page.getByRole('button', { name: '添加 Agent' }).waitFor({ timeout: 20_000 })
  const ctx = scaffold!.ctx as unknown as HostFaces
  const adapter = new JourneyAdapter()
  ctx.llm.registerAdapter([JOURNEY_PROVIDER], adapter)
  const workspaceId = ctx.workspaceRegistry.list()[0]!.id
  const ownerInvoke = async (method: string, request: unknown): Promise<unknown> =>
    await ctx.typertGateway.invoke({ peer: ctx.connection.browserPeer, namespace: 'agentTeam', method, args: { request } })

  const openRowSession = async (handle: string): Promise<void> => {
    const row = page.locator('[data-agent-row]').filter({ hasText: handle }).first()
    await row.waitFor({ timeout: 20_000 })
    await row.getByRole('button', { name: `打开 ${handle} 的会话` }).click()
    await page.locator('[data-composer-input][contenteditable="true"]').first().waitFor({ timeout: 20_000 })
  }
  const turn = async (marker: string, reply: string): Promise<void> => {
    const input = page.locator('[data-composer-input][contenteditable="true"]').first()
    await input.fill(marker)
    await input.press('Enter')
    await page.getByText(reply, { exact: true }).first().waitFor({ timeout: 30_000 })
  }
  const backToTeam = async (): Promise<void> => {
    if (await page.locator('[data-team-workspace-trigger]').count() === 0) {
      await page.getByRole('button', { name: '团队', exact: true }).click()
      await page.locator('[data-team-workspace-trigger]').waitFor({ timeout: 20_000 })
    }
  }

  const compositionDefault = ctx.agentDefaultModel.currentSelection()
  expect(compositionDefault.model).not.toBe(JOURNEY_MODEL)

  await openSettings(page)
  const settings = page.getByRole('dialog')
  await settings.getByRole('button', { name: 'Profile', exact: true }).click()
  const authoring = settings.locator('section[aria-label="Profile"]')
  await authoring.waitFor({ timeout: 20_000 })
  await authoring.getByRole('button', { name: '新建 Profile' }).click()
  await authoring.getByLabel('名称', { exact: true }).fill('journey-template')
  await authoring.getByLabel('预设（Preset）').fill('team-member')
  await authoring.getByLabel('模型提供方（留空则沿用默认）').fill(JOURNEY_PROVIDER)
  await authoring.getByLabel('模型名称').fill(JOURNEY_MODEL)
  await authoring.getByRole('button', { name: '保存为新版本' }).click()
  await expect.poll(async () => (await authoring.textContent())?.includes('journey-template') ?? false, { timeout: 20_000 }).toBe(true)
  const authored = await ctx.typertGateway.invoke({
    peer: ctx.connection.browserPeer, namespace: 'agentTeam', method: 'agentProfiles', args: { _request: {} },
  }) as { profiles: readonly { profileId: string; name: string; headRevisionId: string }[] }
  const template = authored.profiles.find(profile => profile.name === 'journey-template')!
  const profileId = template.profileId
  const readProfile = async (): Promise<{ profile: AgentTeamAgentProfile; revisions: readonly AgentTeamProfileRevision[] }> => {
    const result = await ownerInvoke('agentProfileRevisions', { profileId }) as AgentTeamAgentProfileRevisionsResult
    expect(result.kind).toBe('found')
    return result as { profile: AgentTeamAgentProfile; revisions: readonly AgentTeamProfileRevision[] }
  }
  const v1Read = await readProfile()
  expect(v1Read.profile.headVersion).toBe(1)
  const chosenRevision = v1Read.profile.headRevisionId
  const v1 = structuredClone(v1Read.revisions.find(row => row.revisionId === chosenRevision)!)
  expect(v1.version).toBe(1)
  const templateConfig = structuredClone(v1.config)
  const editedPersona = 'PROFILE_EDIT_V2_129'
  const authoredRow = authoring.getByRole('listitem')
    .filter({ hasText: 'journey-template' })
    .filter({ has: page.getByRole('button', { name: '编辑', exact: true }) })
  await authoredRow.getByRole('button', { name: '编辑', exact: true }).click()
  await authoring.getByRole('heading', { name: '版本历史', exact: true }).waitFor({ timeout: 20_000 })
  await settleLayout(page)
  const persona = authoring.getByLabel('人设', { exact: true })
  await persona.fill(editedPersona)
  await expect.poll(async () => await persona.inputValue()).toBe(editedPersona)
  await authoring.getByRole('button', { name: '保存为新版本', exact: true }).click()
  await expect.poll(async () => await authoredRow.textContent()).toContain('v2')
  for (const version of ['v1', 'v2']) {
    const historyRow = authoring.getByRole('listitem')
      .filter({ has: page.getByRole('button', { name: '选为 desired', exact: true }) })
      .filter({ hasText: 'journey-template' })
      .filter({ has: page.getByText(version, { exact: true }) })
    await expect.poll(() => historyRow.count()).toBe(1)
    expect(await historyRow.isVisible()).toBe(true)
  }
  const revised = await readProfile()
  expect(revised.profile.profileId).toBe(profileId)
  expect(revised.profile.headVersion).toBe(2)
  expect(revised.revisions.map(row => row.version)).toStrictEqual([1, 2])
  const v2 = structuredClone(revised.revisions.find(row => row.revisionId === revised.profile.headRevisionId)!)
  expect(v2.version).toBe(2)
  expect(v2.revisionId).not.toBe(v1.revisionId)
  expect(v2.config).toStrictEqual({ ...v1.config, persona: editedPersona })
  expect(revised.revisions.find(row => row.revisionId === v1.revisionId)).toStrictEqual(v1)
  await settings.getByRole('button', { name: '关闭', exact: true }).first().click()
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)

  const entriesOf = (): Array<{ id: string; fiber: { restart(): Promise<void> } }> =>
    [...scaffold!.ctx.loader.entries()] as unknown as Array<{ id: string; fiber: { restart(): Promise<void> } }>
  const hostEntry = entriesOf().find(entry => entry.id.includes('contexera-agent-team-host'))
  expect(hostEntry).toBeDefined()
  const controllerEntry = entriesOf().find(entry => entry.id.includes('session-controller'))
  expect(controllerEntry).toBeDefined()
  const hostLedger = (): unknown =>
    Object.getOwnPropertyDescriptor(scaffold!.ctx.get('agentTeam') as object, 'ledger')?.value
  const ledgerBefore = hostLedger()
  expect(ledgerBefore).toBeDefined()
  expect(hostLedger()).toBe(ledgerBefore)
  const controllerFiber = controllerEntry!.fiber
  await hostEntry!.fiber.restart()
  await expect.poll(() => {
    const ledger = hostLedger()
    return ledger !== undefined && ledger !== ledgerBefore
  }, { timeout: 20_000 }).toBe(true)
  expect(entriesOf().find(entry => entry.id.includes('session-controller'))?.fiber === controllerFiber).toBe(true)
  const cold = await readProfile()
  expect(cold.profile.headVersion).toBe(2)
  expect(cold.profile.headRevisionId).toBe(v2.revisionId)
  expect(cold.revisions.map(row => row.version)).toStrictEqual([1, 2])
  expect(cold.revisions.find(row => row.revisionId === v1.revisionId)).toStrictEqual(v1)
  expect(cold.revisions.find(row => row.revisionId === v2.revisionId)).toStrictEqual(v2)

  const trigger = (dialog: Locator, label: string) => dialog.getByRole('button', { name: label, exact: true })
  const chooseRow = async (dialog: Locator, label: string, row: string): Promise<void> => {
    const field = trigger(dialog, label)
    await expect.poll(async () => await field.isDisabled()).toBe(false)
    await field.click()
    await page.getByRole('menuitem', { name: row, exact: true }).click()
  }
  const triggerStyle = async (locator: Locator): Promise<string> => locator.evaluate(element => {
    const style = getComputedStyle(element)
    return [style.borderRadius, style.fontSize, style.minHeight, style.padding, style.backgroundColor].join('|')
  })
  let createSourceClass: string | null = null
  let createSourceStyle: string | null = null
  const createFromTemplate = async (handle: string): Promise<void> => {
    await backToTeam()
    await page.getByRole('button', { name: '添加 Agent' }).click()
    const dialog = page.getByRole('dialog', { name: '添加 Agent' })
    expect(await dialog.locator('select').count()).toBe(0)
    const source = trigger(dialog, '初始配置')
    await source.focus()
    await page.keyboard.press('Enter')
    await page.getByRole('menuitem', { name: '使用 Profile revision', exact: true }).waitFor({ timeout: 20_000 })
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await source.textContent())?.includes('使用 Profile revision') ?? false).toBe(true)
    await chooseRow(dialog, '共享 Profile', 'journey-template')
    await chooseRow(dialog, 'Profile revision', 'v1 journey-template')
    expect(await trigger(dialog, '模型').isDisabled()).toBe(true)
    await dialog.getByLabel('名称', { exact: true }).fill(handle)
    await settleLayout(page)
    if (handle === 'profile-a') {
      createSourceClass = await source.getAttribute('class')
      createSourceStyle = await triggerStyle(source)
      await page.screenshot({ path: join(UI05_SHOTS, 'profile-create-dialog-desktop.png'), fullPage: true })
      // The expanded card is its own reading: the portaled list, not the closed trigger, is what the human compares.
      await trigger(dialog, '共享 Profile').click()
      await page.getByRole('menuitem', { name: 'journey-template', exact: true }).waitFor({ timeout: 20_000 })
      await settleLayout(page)
      await page.screenshot({ path: join(UI05_SHOTS, 'profile-create-menu-desktop.png'), fullPage: true })
      await page.keyboard.press('Escape')
      await expect.poll(() => page.getByRole('menuitem').count()).toBe(0)
      expect(await page.getByRole('dialog').count()).toBe(1)
      await expect.poll(async () => await trigger(dialog, '共享 Profile').evaluate(element => document.activeElement === element)).toBe(true)
    }
    await dialog.getByRole('button', { name: '创建 Agent' }).click()
    await page.locator('[data-agent-row]').filter({ hasText: handle }).first().waitFor({ timeout: 30_000 })
  }

  const personalRevisions: string[] = []
  for (const [handle, marker, reply] of [['profile-a', A_INPUT, A_REPLY], ['profile-b', B_INPUT, B_REPLY]] as const) {
    await createFromTemplate(handle)
    await openRowSession(handle)
    const started = adapter.requests.length
    await turn(marker, reply)
    const member = ctx.agentTeam.membersForClient({ workspaceId }).find(entry => entry.member.handle === handle)!
    const sessionId = member.sessions.find(session => session.workspaceId === String(workspaceId))!.sessionId
    const agent = ctx.agents.get(sessionId)!
    await agent.whenIdle()
    const asked = adapter.requests.slice(started).filter(request => String(request.sessionId) === String(agent.session.id))
    expect(asked.length).toBeGreaterThan(0)
    expect(asked.every(request => request.model === JOURNEY_MODEL)).toBe(true)
    expect(JSON.stringify(asked)).toContain(marker)
    expect(JSON.stringify(agent.session.ownEvents())).toContain(reply)
    const lastUsed = ctx.sessionProjections.snapshot(agent.session).values.modelSelection?.lastUsed as { provider?: string; model?: string } | undefined
    expect({ provider: lastUsed?.provider, model: lastUsed?.model }).toStrictEqual({ provider: JOURNEY_PROVIDER, model: JOURNEY_MODEL })
    const desired = await ownerInvoke('memberDesiredProfile', { memberId: member.member.memberId }) as { source: string; revisionId: string }
    const actual = await ownerInvoke('memberProfileActual', { memberId: member.member.memberId, workspaceId }) as { desired: { revisionId: string }; application: { kind: string } }
    expect(desired.source).toBe('durable')
    expect(desired.revisionId).not.toBe(chosenRevision)
    expect(actual.desired.revisionId).toBe(desired.revisionId)
    expect(actual.application.kind).toBe('applied')
    const personal = await ownerInvoke('agentProfileRevisions', { profileId: `profile:${member.member.memberId}` }) as {
      kind: string
      revisions?: readonly { revisionId: string; config: unknown; origin: { kind: string; sourceRevisionId?: string } }[]
    }
    expect(personal.kind).toBe('found')
    const own = personal.revisions!.find(revision => revision.revisionId === desired.revisionId)!
    expect(own.config).toStrictEqual(templateConfig)
    expect(own.origin.kind).toBe('member-local')
    expect(own.origin.sourceRevisionId).toBe(chosenRevision)
    personalRevisions.push(desired.revisionId)
  }
  expect(personalRevisions[0]).not.toBe(personalRevisions[1])

  // The edit dialog renders the same control: its model field is the shared trigger, and its list is the same card.
  await backToTeam()
  const profileRow = page.locator('[class*="agentRow"]').filter({ hasText: 'profile-a' }).first()
  await profileRow.hover()
  await profileRow.getByRole('button', { name: 'profile-a 的操作' }).click()
  await page.getByRole('menuitem', { name: '编辑 Agent', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '编辑 Agent' })
  await editor.waitFor({ timeout: 20_000 })
  const editorModel = trigger(editor, '模型')
  await expect.poll(async () => editorModel.getAttribute('aria-haspopup')).toBe('menu')
  // Compared across the two dialogs, not a trigger against itself: class and computed box must both carry over.
  expect(await editorModel.getAttribute('class')).toBe(createSourceClass)
  expect(await triggerStyle(editorModel)).toBe(createSourceStyle)
  await editorModel.click()
  await page.getByRole('menuitem', { name: '跟随全局默认', exact: true }).waitFor({ timeout: 20_000 })
  await settleLayout(page)
  await page.screenshot({ path: join(UI05_SHOTS, 'profile-edit-menu-desktop.png'), fullPage: true })
  await page.keyboard.press('Escape')
  await expect.poll(() => page.getByRole('menuitem').count()).toBe(0)
  expect(await page.getByRole('dialog', { name: '编辑 Agent' }).count()).toBe(1)
  await expect.poll(async () => await editorModel.evaluate(element => document.activeElement === element)).toBe(true)
  await editor.getByRole('button', { name: '取消' }).click()
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)

  await backToTeam()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor({ timeout: 20_000 })
  await page.getByRole('button', { name: '打开侧边栏' }).click()
  await page.getByRole('button', { name: '添加 Agent' }).click()
  const narrow = page.getByRole('dialog', { name: '添加 Agent' })
  expect(await narrow.locator('select').count()).toBe(0)
  const narrowSource = trigger(narrow, '初始配置')
  const keyToSource = async (row: string): Promise<void> => {
    await narrowSource.focus()
    await page.keyboard.press('Enter')
    await page.getByRole('menuitem', { name: row, exact: true }).waitFor({ timeout: 20_000 })
    await page.keyboard.press(row === '使用 Profile revision' ? 'End' : 'Home')
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await narrowSource.textContent())?.includes(row) ?? false).toBe(true)
  }
  await keyToSource('使用 Profile revision')
  // The reverse trip is its own reading: back to manual the manual control has to be usable again.
  await keyToSource('手工创建')
  await expect.poll(async () => await trigger(narrow, '模型').isDisabled()).toBe(false)
  await keyToSource('使用 Profile revision')
  await chooseRow(narrow, '共享 Profile', 'journey-template')
  await chooseRow(narrow, 'Profile revision', 'v1 journey-template')
  await settleLayout(page)
  await expect.poll(async () => await trigger(narrow, 'Profile revision').isVisible()).toBe(true)
  await expect.poll(async () => await narrow.getByLabel('名称', { exact: true }).isVisible()).toBe(true)
  const modelTrigger = trigger(narrow, '模型')
  await expect.poll(async () => await modelTrigger.isDisabled()).toBe(true)
  await modelTrigger.focus()
  await expect.poll(async () => await modelTrigger.evaluate(element => document.activeElement === element)).toBe(false)
  // The keyboard leaves the disabled control out of the walk: Tab from the revision field never lands on the model.
  await trigger(narrow, 'Profile revision').focus()
  await page.keyboard.press('Tab')
  expect(await modelTrigger.evaluate(element => document.activeElement === element)).toBe(false)
  await page.screenshot({ path: join(UI05_SHOTS, 'profile-create-dialog-mobile.png'), fullPage: true })
  await trigger(narrow, 'Profile revision').click()
  await page.getByRole('menuitem', { name: 'v1 journey-template', exact: true }).waitFor({ timeout: 20_000 })
  await settleLayout(page)
  const card = await page.getByRole('menu').boundingBox()
  const viewport = page.viewportSize()!
  expect(card).not.toBeNull()
  expect(card!.x).toBeGreaterThanOrEqual(0)
  expect(card!.x + card!.width).toBeLessThanOrEqual(viewport.width)
  expect(card!.y).toBeGreaterThanOrEqual(0)
  expect(card!.y + card!.height).toBeLessThanOrEqual(viewport.height)
  await page.screenshot({ path: join(UI05_SHOTS, 'profile-create-menu-mobile.png'), fullPage: true })
  await page.keyboard.press('Escape')
  await expect.poll(() => page.getByRole('menuitem').count()).toBe(0)
  await narrow.getByRole('button', { name: '取消' }).click()
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
  await expect.poll(async () => await page.getByRole('button', { name: '添加 Agent' }).evaluate(element => document.activeElement === element)).toBe(true)

  const narrowRow = page.locator('[class*="agentRow"]').filter({ hasText: 'profile-a' }).first()
  await narrowRow.hover()
  await narrowRow.getByRole('button', { name: 'profile-a 的操作' }).click()
  await page.getByRole('menuitem', { name: '编辑 Agent', exact: true }).click()
  const narrowEditor = page.getByRole('dialog', { name: '编辑 Agent' })
  await narrowEditor.waitFor({ timeout: 20_000 })
  await trigger(narrowEditor, '模型').click()
  await page.getByRole('menuitem', { name: '跟随全局默认', exact: true }).waitFor({ timeout: 20_000 })
  await settleLayout(page)
  await page.screenshot({ path: join(UI05_SHOTS, 'profile-edit-menu-mobile.png'), fullPage: true })
  await page.keyboard.press('Escape')
  await expect.poll(() => page.getByRole('menuitem').count()).toBe(0)
  await narrowEditor.getByRole('button', { name: '取消' }).click()
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)

  expect(adapter.requests.every(request => request.model === JOURNEY_MODEL)).toBe(true)
  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
})
