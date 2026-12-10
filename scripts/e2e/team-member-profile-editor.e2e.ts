import { afterEach, it, expect } from 'vitest'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { LlmAdapter, ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { TokenMeasurement } from '@deepseek-ai/dsh-token-meter'
import type { Locator } from 'playwright'
import type { AgentTeamAgentProfile, AgentTeamAgentProfileRevisionsResult, AgentTeamProfileActual, AgentTeamProfileRevision } from '@contexera/dsh-agent-team/types'
import { STAGED_BUNDLE, UI05_SHOTS, closeScenario, openSettings, openTeamPage, scaffold, settleLayout } from './__external-agent-team-support.ts'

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
const AFTER_MODEL_130 = 'template-model-selected'
const MIGRATION_SUMMARY_130 = 'PROFILE_MIGRATION_SUMMARY_130'

const replyFor = (messages: GenerateOptions['messages']): string => {
  const asked = messages.filter(message => message.role === 'user')
    .map(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n'))
    .join('\n')
  const marker = asked.match(/PROFILE_[A-Z0-9_]+/g)?.at(-1)
  if (marker === undefined) return 'acknowledged'
  if (marker === A_INPUT) return A_REPLY
  if (marker === B_INPUT) return B_REPLY
  return `acknowledged ${marker}`
}

class JourneyAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  override providerInfo(provider: string): LlmProviderInfo { return { id: provider, name: 'profile journey deterministic' } }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: JOURNEY_MODEL, name: 'template model' },
      { provider, id: AFTER_MODEL_130, name: 'selected template model' }])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 128_000 } })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const body = options.purpose === 'compaction' ? MIGRATION_SUMMARY_130 : replyFor(options.messages)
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
  readonly agents: {
    get(sessionId: unknown): {
      readonly session: { readonly id: unknown; ownEvents(): readonly { readonly type?: string }[] }
      whenIdle(): Promise<void>
      readonly ctx: { readonly tools: { restrict(filter: { readonly deny: readonly string[] }): () => void } }
    } | undefined
  }
  readonly tools: {
    schemas(scope?: unknown): readonly { readonly name: string }[]
    execute(input: {
      readonly agent?: unknown
      readonly name: string
      readonly arguments: unknown
      readonly callId: unknown
      readonly signal: AbortSignal
    }): Promise<{ readonly isError?: boolean }>
  }
  readonly on: {
    (event: 'tools/execute', handler: (exec: { readonly agent?: unknown; readonly callId?: unknown }, next: () => Promise<unknown>) => Promise<unknown>): () => void
    (event: 'agent/error', handler: (payload: { readonly agent?: unknown; readonly error?: unknown }) => void): () => void
  }
  readonly sessionProjections: { snapshot(session: unknown): { readonly values: { readonly modelSelection?: { readonly lastUsed?: unknown } } } }
  readonly llm: { registerAdapter(providers: readonly string[], adapter: unknown): void }
  readonly agentTeam: {
    membersForClient(request: { readonly workspaceId: unknown }): readonly {
      member: { memberId: string; handle: string }
      sessions: readonly { workspaceId: string; sessionId: string }[]
      execution?: { readonly availability?: string }
    }[]
    drainRouteWriters(): Promise<void>
    executionBinding(memberId: unknown, workspaceId: unknown): { readonly currentSessionId: unknown; readonly state?: string } | undefined
  }
  readonly tokenMeter: { measure(session: Agent['session'], header?: unknown): TokenMeasurement }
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
  await settings.getByRole('button', { name: '团队', exact: true }).click()
  await settings.getByRole('tab', { name: 'Profile', exact: true }).click()
  const authoring = settings.locator('section[aria-label="Profile"]')
  await authoring.waitFor({ timeout: 20_000 })
  await authoring.getByRole('button', { name: '新建 Profile' }).click()
  await authoring.getByLabel('名称', { exact: true }).fill('journey-template')
  await authoring.getByLabel('预设（Preset）').fill('team-member')
  const catalog = await ctx.typertGateway.invoke({
    peer: ctx.connection.browserPeer, namespace: 'session', method: 'modelCatalog', args: {},
  }) as { groups: readonly { id: string; name: string; models: readonly { id: string; name: string }[] }[] }
  const journeyGroup = catalog.groups.find(group => group.id === JOURNEY_PROVIDER)
  if (journeyGroup === undefined) throw new Error(`the model catalog no longer lists ${JOURNEY_PROVIDER}`)
  const journeyEntry = journeyGroup.models.find(entry => entry.id === JOURNEY_MODEL)
  if (journeyEntry === undefined) throw new Error(`the ${JOURNEY_PROVIDER} provider no longer lists ${JOURNEY_MODEL}`)
  await authoring.getByLabel('模型提供方（留空则沿用默认）').click()
  await page.getByRole('menuitem', { name: journeyGroup.name, exact: true }).click()
  await authoring.getByLabel('模型名称').click()
  await page.getByRole('menuitem', { name: journeyEntry.name, exact: true }).click()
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
      .filter({ has: page.getByRole('button', { name: '设为目标版本', exact: true }) })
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

  const afterModel = AFTER_MODEL_130
  await page.setViewportSize({ width: 1440, height: 960 })
  await settleLayout(page)
  await backToTeam()
  const readDesired = async (memberId: string) => await ownerInvoke('memberDesiredProfile', { memberId }) as {
    revisionId: string
    version?: number
    source: string
  }
  const readActual = async (memberId: string) => await ownerInvoke('memberProfileActual', { memberId, workspaceId }) as {
    desired: { revisionId: string }
    application: { kind: string; revisionId: string }
  }
  const captureMember = async (memberId: string) => {
    const desired = await readDesired(memberId)
    const personal = await ownerInvoke('agentProfileRevisions', { profileId: `profile:${memberId}` }) as {
      kind: string
      revisions: readonly AgentTeamProfileRevision[]
    }
    expect(personal.kind).toBe('found')
    const revision = personal.revisions.find(row => row.revisionId === desired.revisionId)
    expect(revision).toBeDefined()
    return structuredClone({ desired, revision })
  }
  const addressOf = (handle: string) => {
    const entry = ctx.agentTeam.membersForClient({ workspaceId }).find(row => row.member.handle === handle)
    expect(entry).toBeDefined()
    const session = entry!.sessions.find(row => row.workspaceId === String(workspaceId))
    expect(session).toBeDefined()
    return { memberId: entry!.member.memberId, sessionId: session!.sessionId }
  }
  const addressA = addressOf('profile-a')
  const addressB = addressOf('profile-b')
  const sessionA = String(addressA.sessionId)
  const sessionB = String(addressB.sessionId)
  const agentA = ctx.agents.get(addressA.sessionId) as unknown as Agent
  const agentB = ctx.agents.get(addressB.sessionId) as unknown as Agent
  expect(agentA).toBeDefined()
  expect(agentB).toBeDefined()
  const beforeA = await captureMember(addressA.memberId)
  const beforeB = await captureMember(addressB.memberId)
  expect(beforeA.desired.revisionId).toBe(personalRevisions[0])
  expect(beforeB.desired.revisionId).toBe(personalRevisions[1])
  const beforeAVersion = beforeA.desired.version
  expect(beforeAVersion).toBeDefined()
  const drain = (): Promise<void> => ctx.agentTeam.drainRouteWriters()
  const normalsAt = (id: string, from: number): GenerateOptions[] => adapter.requests.slice(from)
    .filter(request => String(request.sessionId) === id && request.purpose === undefined)
  const asksAt = (id: string, from: number): GenerateOptions[] => adapter.requests.slice(from)
    .filter(request => String(request.sessionId) === id)

  await agentA.whenIdle()
  await agentB.whenIdle()
  await drain()
  for (let index = 1; index <= 4; index += 1) {
    agentA.followup(createUserMessage({ source: { kind: 'user' },
      content: [{ type: 'text', text: `PROFILE_SEED_130_${index} ${'e'.repeat(24_000)}` }] }))
    await agentA.whenIdle()
    await drain()
  }
  const migrationModule = await import(pathToFileURL(join(STAGED_BUNDLE,
    'packages/agent-team/lib/member-route-admission.js')).href) as {
    ROUTE_MIGRATION_RETAIN_TOKENS: number
    selectRouteMigrationRange: (session: Agent['session'], measurement: TokenMeasurement) => unknown
  }
  const measured = ctx.tokenMeter.measure(agentA.session, agentA.session.requestHeader())
  const migrationRange = migrationModule.selectRouteMigrationRange(agentA.session, measured)
  expect(measured.surfaceTokens).toBeGreaterThan(migrationModule.ROUTE_MIGRATION_RETAIN_TOKENS)
  expect(migrationRange).not.toBeNull()
  console.log('130 H', JSON.stringify({ surfaceTokens: measured.surfaceTokens,
    retain: migrationModule.ROUTE_MIGRATION_RETAIN_TOKENS, range: migrationRange }))

  const openProfileSettings = async (): Promise<void> => {
    await backToTeam()
    await openSettings(page)
    await settings.getByRole('button', { name: '团队', exact: true }).click()
    await settings.getByRole('tab', { name: 'Profile', exact: true }).click()
    await authoring.waitFor({ timeout: 20_000 })
  }
  const closeProfileSettings = async (): Promise<void> => {
    await settings.getByRole('button', { name: '关闭', exact: true }).first().click()
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
  }
  const profileRowFor = (version: number) => authoring.getByRole('listitem')
    .filter({ hasText: 'journey-template' })
    .filter({ has: page.getByText(`v${version}`, { exact: true }) })
    .filter({ has: page.getByRole('button', { name: '编辑', exact: true }) })
  await openProfileSettings()
  await expect.poll(() => profileRowFor(2).count()).toBe(1)
  await profileRowFor(2).getByRole('button', { name: '编辑', exact: true }).click()
  await authoring.getByRole('heading', { name: '版本历史', exact: true }).waitFor({ timeout: 20_000 })
  await settleLayout(page)
  await expect.poll(async () => await persona.inputValue()).toBe(editedPersona)
  await persona.fill('')
  const afterEntry = journeyGroup.models.find(entry => entry.id === afterModel)!
  const modelName = authoring.getByLabel('模型名称')
  await modelName.click()
  await page.getByRole('menuitem', { name: afterEntry.name, exact: true }).click()
  await expect.poll(async () => await modelName.textContent()).toContain(afterEntry.name)
  await authoring.getByRole('button', { name: '保存为新版本', exact: true }).click()
  await expect.poll(() => profileRowFor(3).count()).toBe(1)
  expect(await profileRowFor(3).textContent()).toContain('journey-template')
  await closeProfileSettings()
  const next = await readProfile()
  expect(next.profile.headVersion).toBe(3)
  const v3 = structuredClone(next.revisions.find(row => row.revisionId === next.profile.headRevisionId)!)
  expect(v3.version).toBe(3)
  expect(v3.revisionId).not.toBe(v2.revisionId)
  expect(v3.config).toStrictEqual({ ...v1.config,
    model: { kind: 'pinned', provider: JOURNEY_PROVIDER, model: afterModel } })

  await backToTeam()
  await openRowSession('profile-a')
  const stillAStart = adapter.requests.length
  await turn('PROFILE_STILL_V1_A_130', 'acknowledged PROFILE_STILL_V1_A_130')
  await agentA.whenIdle()
  await drain()
  const stillA = normalsAt(sessionA, stillAStart)
  expect(stillA.length).toBeGreaterThan(0)
  expect(stillA.every(request => request.model === JOURNEY_MODEL)).toBe(true)
  await backToTeam()
  await openRowSession('profile-b')
  const stillBStart = adapter.requests.length
  await turn('PROFILE_STILL_V1_B_130', 'acknowledged PROFILE_STILL_V1_B_130')
  await agentB.whenIdle()
  await drain()
  const stillB = normalsAt(sessionB, stillBStart)
  expect(stillB.length).toBeGreaterThan(0)
  expect(stillB.every(request => request.model === JOURNEY_MODEL)).toBe(true)
  expect(await captureMember(addressA.memberId)).toStrictEqual(beforeA)
  expect(await captureMember(addressB.memberId)).toStrictEqual(beforeB)

  await openProfileSettings()
  await expect.poll(() => profileRowFor(3).count()).toBe(1)
  await profileRowFor(3).getByRole('button', { name: '编辑', exact: true }).click()
  await authoring.getByRole('heading', { name: '版本历史', exact: true }).waitFor({ timeout: 20_000 })
  const chooseA = authoring.getByRole('button', { name: 'profile-a', exact: true })
  await chooseA.click()
  await expect.poll(async () => await chooseA.getAttribute('aria-pressed')).toBe('true')
  await expect.poll(async () => (await authoring.textContent())?.includes(`目标版本: 版本 v${beforeAVersion ?? 0}`) ?? false)
    .toBe(true)
  const historyV3 = authoring.getByRole('listitem')
    .filter({ hasText: 'journey-template' })
    .filter({ has: page.getByText('v3', { exact: true }) })
    .filter({ has: page.getByRole('button', { name: '设为目标版本', exact: true }) })
  await expect.poll(() => historyV3.count()).toBe(1)
  const selectV3 = historyV3.getByRole('button', { name: '设为目标版本', exact: true })
  await expect.poll(async () => await selectV3.isEnabled()).toBe(true)
  await selectV3.click()
  await expect.poll(async () => (await authoring.textContent())?.includes('已按 Host 的答复更新目标版本') ?? false).toBe(true)
  await expect.poll(async () => (await authoring.textContent())?.includes(`目标版本: 版本 v${(beforeAVersion ?? 0) + 1}`) ?? false).toBe(true)
  expect(await readDesired(addressA.memberId))
    .toMatchObject({ revisionId: v3.revisionId, version: (beforeAVersion ?? 0) + 1 })
  expect(await readDesired(addressB.memberId)).toStrictEqual(beforeB.desired)
  await closeProfileSettings()

  await backToTeam()
  await openRowSession('profile-a')
  const input = page.locator('[data-composer-input][contenteditable="true"]').first()
  const eventCut = agentA.session.ownEvents().length
  const migrationStart = adapter.requests.length
  await input.fill('PROFILE_MIGRATE_A_130')
  await input.press('Enter')
  await expect.poll(() => agentA.session.ownEvents().slice(eventCut)
    .some(event => event.type === 'turn/start'), { timeout: 20_000 }).toBe(true)
  await agentA.whenIdle()
  await drain()
  const migrationAsks = asksAt(sessionA, migrationStart)
  expect(migrationAsks.filter(request => request.purpose === 'compaction').length).toBeGreaterThan(0)
  expect(normalsAt(sessionA, migrationStart)).toHaveLength(0)

  await backToTeam()
  await openRowSession('profile-a')
  const applyStart = adapter.requests.length
  const applyEventCut = agentA.session.ownEvents().length
  await turn('PROFILE_APPLY_A_130', 'acknowledged PROFILE_APPLY_A_130')
  await agentA.whenIdle()
  await drain()
  const applied = normalsAt(sessionA, applyStart)
  expect(applied.length).toBeGreaterThan(0)
  expect(applied.every(request => request.model === afterModel)).toBe(true)

  await backToTeam()
  await openRowSession('profile-b')
  const afterBStart = adapter.requests.length
  await turn('PROFILE_B_AFTER_130', 'acknowledged PROFILE_B_AFTER_130')
  await agentB.whenIdle()
  await drain()
  const afterB = normalsAt(sessionB, afterBStart)
  expect(afterB.length).toBeGreaterThan(0)
  expect(afterB.every(request => request.model === JOURNEY_MODEL)).toBe(true)

  expect(await readActual(addressA.memberId)).toMatchObject({ desired: { revisionId: v3.revisionId },
    application: { kind: 'applied', revisionId: v3.revisionId } })
  expect(await readActual(addressB.memberId)).toMatchObject({ desired: { revisionId: beforeB.desired.revisionId },
    application: { kind: 'applied', revisionId: beforeB.desired.revisionId } })
  console.log('130 readings', JSON.stringify({
    surfaceTokens: measured.surfaceTokens,
    nodes: measured.nodes.length,
    retain: migrationModule.ROUTE_MIGRATION_RETAIN_TOKENS,
    range: migrationRange,
    migration: migrationAsks.map(request => `${request.purpose ?? 'normal'}:${request.model}`),
    applied: applied.map(request => `${request.purpose ?? 'normal'}:${request.model}`),
    appliedEvents: agentA.session.ownEvents().slice(applyEventCut).map(event => event.type),
    appliedDetail: applied.map(request => ({ model: request.model, messages: request.messages.length,
      last: request.messages.filter(message => message.role === 'user').at(-1)?.content
        .flatMap(block => block.type === 'text' ? [block.text] : []).join(' ').slice(0, 32) })),
    bAfter: afterB.map(request => `${request.purpose ?? 'normal'}:${request.model}`),
    desiredA: await readDesired(addressA.memberId),
    desiredB: await readDesired(addressB.memberId),
    actualA: await readActual(addressA.memberId),
    actualB: await readActual(addressB.memberId),
    consoleWatch,
  }))

  const memberId = addressA.memberId
  const expectedDesired = await readDesired(memberId)
  expect(expectedDesired.revisionId).toBe(v3.revisionId)
  const actualAt = async (at: unknown): Promise<AgentTeamProfileActual> =>
    await ownerInvoke('memberProfileActual', { memberId, workspaceId: at }) as AgentTeamProfileActual
  const memberAt = (at: unknown) => ctx.agentTeam.membersForClient({ workspaceId: at }).find(row => row.member.memberId === memberId)
  const noBetaExecution = (): void => {
    const row = memberAt(beta.id)
    expect(row).toBeDefined()
    expect(row!.execution?.availability).toBe('not-started')
    expect(row!.sessions.some(session => session.workspaceId === String(beta.id))).toBe(false)
    expect(ctx.agentTeam.executionBinding(memberId, beta.id)).toBeUndefined()
  }
  const betaName = 'profile-unstarted-131'
  const directory = join(scaffold!.workspaceCwd, betaName)
  await mkdir(directory, { recursive: true })
  const beta = await scaffold!.ctx.workspaceRegistry.create(directory, betaName)
  expect(beta.title).toBe(betaName)
  const sourceName = scaffold!.ctx.workspaceRegistry.list().find(row => row.id === workspaceId)!.title
  const switchWorkspace = async (name: string): Promise<void> => {
    await backToTeam()
    const selector = page.locator('[data-team-workspace-trigger]').first()
    if (await selector.getAttribute('aria-label') !== `工作区，${name}`) {
      await selector.click()
      await page.getByRole('menuitem', { name, exact: true }).click()
    }
    await page.getByRole('button', { name: `工作区，${name}`, exact: true }).waitFor({ timeout: 20_000 })
  }
  await switchWorkspace(beta.title)
  await page.getByRole('button', { name: '添加 Agent', exact: true }).click()
  const add = page.getByRole('dialog', { name: '添加 Agent' })
  await add.getByRole('button', { name: '从其他 Workspace 引入', exact: true }).click()
  const importRow = add.locator('[data-team-member-row]')
    .filter({ has: page.getByText('@profile-a', { exact: true }) })
  await expect.poll(() => importRow.count()).toBe(1)
  await importRow.getByRole('button', { name: '引入', exact: true }).click()
  await expect.poll(() => memberAt(beta.id) !== undefined, { timeout: 30_000 }).toBe(true)
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
  noBetaExecution()

  const actualA = await actualAt(workspaceId)
  const actualB = await actualAt(beta.id)
  expect(actualA.key).toMatchObject({ memberId, workspaceId })
  expect(actualA.desired.revisionId).toBe(expectedDesired.revisionId)
  expect(actualA.application).toMatchObject({ kind: 'applied', revisionId: v3.revisionId })
  expect(actualA.fields.find(field => field.field === 'model')?.state).toBe('applied')
  expect(actualB.key).toMatchObject({ memberId, workspaceId: beta.id })
  expect(actualB.desired.revisionId).toBe(expectedDesired.revisionId)
  expect(actualB.application).toMatchObject({ kind: 'pending', reason: 'no-live-execution', revisionId: v3.revisionId })
  expect(actualB.fields).toHaveLength(0)

  const pageReadings: Record<string, unknown>[] = []
  const openEditor = async (desiredRevision: string = expectedDesired.revisionId) => {
    const row = page.locator('[data-agent-row]').filter({ hasText: 'profile-a' }).first()
    await row.waitFor({ timeout: 20_000 })
    await row.hover()
    const menu = row.locator('button[aria-haspopup="menu"]')
    await menu.click()
    await page.getByRole('menuitem', { name: '编辑 Agent', exact: true }).click()
    const editor = page.getByRole('dialog', { name: '编辑 Agent' })
    const region = editor.locator('[data-team-profile-authoring]')
    await expect.poll(() => region.getAttribute('data-member-profile')).toBe(memberId)
    await expect.poll(async () => await editor.getByLabel('名称', { exact: true })
      .evaluate(node => document.activeElement === node)).toBe(true)
    const desiredRow = region.locator('[data-desired-revision]')
    await expect.poll(() => desiredRow.getAttribute('data-desired-revision')).toBe(desiredRevision)
    return { row, menu, editor, region, desiredRow }
  }
  const assertSurface = async (region: Locator, actual: AgentTeamProfileActual) => {
    const surface = region.locator('[data-address="this"]')
    await surface.waitFor({ timeout: 20_000 })
    const axes = surface.locator('[data-axis]')
    const states = await axes.evaluateAll(rows => rows.map(element => element.getAttribute('data-axis')))
    expect(states).toStrictEqual(actual.fields.length === 0 ? ['unreported'] : actual.fields.map(field => field.state))
    if (actual.fields.length === 0) {
      expect(await surface.getByText('这个工作区还没回报', { exact: true }).isVisible()).toBe(true)
      expect(await surface.locator('[data-axis="applied"]').count()).toBe(0)
      expect(await surface.getByText('本工作区已应用目标版本', { exact: true }).count()).toBe(0)
      expect(await surface.getByText('目标已保存，但本工作区未完全应用', { exact: true }).count()).toBe(0)
    } else {
      const modelIndex = actual.fields.findIndex(field => field.field === 'model')
      expect(modelIndex).toBeGreaterThanOrEqual(0)
      expect(await axes.nth(modelIndex).textContent()).toBe('已生效')
      expect(await surface.locator('[data-axis="unreported"]').count()).toBe(0)
    }
    return { surface, states }
  }
  const focusOf = async (menu: Locator): Promise<Record<string, unknown>> => {
    const facts = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null
      return { tag: element?.tagName ?? null, label: element?.getAttribute('aria-label') ?? null,
        text: (element?.textContent ?? '').slice(0, 24), inRow: element?.closest('[data-agent-row]') !== null }
    })
    const onMenu = await menu.evaluate(node => document.activeElement === node).catch(() => false)
    const box = await menu.evaluate(node => {
      const rect = node.getBoundingClientRect()
      return { width: rect.width, height: rect.height, visibility: getComputedStyle(node).visibility }
    }).catch(() => ({ width: 0, height: 0, visibility: 'missing' }))
    return { ...facts, onMenu, box, isVisible: await menu.isVisible().catch(() => false) }
  }
  const returnToMenu = async (at: string, menu: Locator): Promise<Record<string, unknown>> => {
    const reading = await focusOf(menu)
    const shown = JSON.stringify(reading)
    expect(reading.onMenu, `${at}: focus returns to the row menu — ${shown}`).toBe(true)
    const box = reading.box as { width: number; height: number; visibility: string }
    expect(box.width, `${at}: menu width — ${shown}`).toBeGreaterThan(0)
    expect(box.height, `${at}: menu height — ${shown}`).toBeGreaterThan(0)
    expect(box.visibility, `${at}: menu visibility — ${shown}`).not.toBe('hidden')
    expect(reading.isVisible, `${at}: menu isVisible — ${shown}`).toBe(true)
    return reading
  }
  // The participating-address overview, read at the editor: one row per address the Host reports, no row borrowed
  // from another, and the whole-set sentence only when a row is known to miss the target.
  const readOverview = async (at: string, region: Locator, expected: {
    readonly rows: readonly { readonly workspaceId: string; readonly contains: readonly string[] }[]
    readonly partial: boolean
  }): Promise<Record<string, unknown>> => {
    const overview = region.locator('[data-profile-overview]')
    await expect.poll(() => overview.count(), { timeout: 20_000 }).toBe(1)
    await expect.poll(() => overview.locator('[data-profile-workspace]').count()).toBe(expected.rows.length)
    const ids = await overview.locator('[data-profile-workspace]')
      .evaluateAll(list => list.map(row => row.getAttribute('data-profile-workspace')))
    expect([...ids].sort(), `${at}: the overview lists exactly the participating addresses`)
      .toEqual(expected.rows.map(row => row.workspaceId).sort())
    const texts: string[] = []
    for (const row of expected.rows) {
      const text = (await overview.locator(`[data-profile-workspace="${row.workspaceId}"]`).textContent()) ?? ''
      for (const word of row.contains) expect(text, `${at}: row ${row.workspaceId} says "${word}"`).toContain(word)
      // This dialog never loaded a revision list, so no record can be mapped to a version: a number here would be
      // guessed rather than read, and the id itself must never appear either.
      expect(text, `${at}: row ${row.workspaceId} names no version while the list is unread`).not.toMatch(/版本 v\d/)
      texts.push(text)
    }
    // A row names its revision by version, and only when the loaded revision list maps it; the raw id never renders.
    expect(await overview.textContent(), `${at}: the overview never shows a raw revision id`).not.toContain('profile-revision:')
    const partial = await overview.getByText('目标已保存，但部分工作区未应用', { exact: true }).count()
    expect(partial, `${at}: the partial sentence appears exactly when a row misses the target`)
      .toBe(expected.partial ? 1 : 0)
    expect(await overview.getByText('全局已应用', { exact: false }).count(),
      `${at}: the overview never claims a global success`).toBe(0)
    return { ids, texts, partial }
  }
  const readEditor = async (name: string, label: string, actual: AgentTeamProfileActual): Promise<void> => {
    await switchWorkspace(name)
    await page.setViewportSize({ width: 1440, height: 960 })
    await settleLayout(page)
    const wide = await openEditor()
    const wideSeen = await assertSurface(wide.region, actual)
    const wideOverview = await readOverview(`${label}/wide-131`, wide.region, {
      rows: [
        { workspaceId: String(workspaceId), contains: ['本工作区实际在用'] },
        { workspaceId: String(beta.id), contains: ['还没回报'] },
      ],
      partial: false,
    })
    await wideSeen.surface.scrollIntoViewIfNeeded()
    const wideGeometry = await wide.region.evaluate(element => ({ scroll: element.scrollWidth, client: element.clientWidth }))
    expect(wideGeometry.scroll).toBeLessThanOrEqual(wideGeometry.client + 1)
    const wideRecordLine = await wide.region.locator('[data-profile-application]').textContent() ?? ''
    expect(wideRecordLine, `${label}/wide-131: the record line never shows a raw revision id`).not.toContain('profile-revision:')
    expect(wideRecordLine, `${label}/wide-131: the record line names no version while the list is unread`).not.toMatch(/版本 v\d/)
    await wide.region.screenshot({ path: join(UI05_SHOTS, `profile-state-131-${label}-1440.png`) })
    const wideReading = { desired: await wide.desiredRow.getAttribute('data-desired-revision'),
      address: await wideSeen.surface.getAttribute('data-address'), states: wideSeen.states, geometry: wideGeometry,
      overview: wideOverview }
    await page.mouse.move(1420, 940)
    const cancelWide = wide.editor.getByRole('button', { name: '取消', exact: true })
    await cancelWide.focus()
    expect(await cancelWide.evaluate(element => document.activeElement === element)).toBe(true)
    await page.keyboard.press('Enter')
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
    const wideFocus = await returnToMenu(`${label}/wide`, wide.menu)

    await page.keyboard.press('Enter')
    await expect.poll(() => wide.menu.getAttribute('aria-expanded')).toBe('true')
    await page.getByRole('menuitem', { name: '编辑 Agent', exact: true }).waitFor({ timeout: 20_000 })
    await page.keyboard.press('Escape')
    await expect.poll(() => wide.menu.getAttribute('aria-expanded')).toBe('false')
    const wideMenuEscape = await returnToMenu(`${label}/wide-menu-escape`, wide.menu)
    await page.keyboard.press('Enter')
    await expect.poll(() => wide.menu.getAttribute('aria-expanded')).toBe('true')
    await page.getByRole('menuitem', { name: '编辑 Agent', exact: true }).waitFor({ timeout: 20_000 })
    await page.keyboard.press('Home')
    await page.keyboard.press('Enter')
    const keyboardEditor = page.getByRole('dialog', { name: '编辑 Agent' })
    await keyboardEditor.waitFor({ timeout: 20_000 })
    await expect.poll(async () => await keyboardEditor.getByLabel('名称', { exact: true })
      .evaluate(node => document.activeElement === node)).toBe(true)
    await page.keyboard.press('Escape')
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
    const wideKeyboard = await returnToMenu(`${label}/wide-keyboard`, wide.menu)

    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('[data-sidebar-collapsed="true"]').waitFor({ timeout: 20_000 })
    await page.getByRole('button', { name: '打开侧边栏' }).click()
    const narrow = await openEditor()
    const narrowSeen = await assertSurface(narrow.region, actual)
    const narrowOverview = await readOverview(`${label}/narrow-131`, narrow.region, {
      rows: [
        { workspaceId: String(workspaceId), contains: ['本工作区实际在用'] },
        { workspaceId: String(beta.id), contains: ['还没回报'] },
      ],
      partial: false,
    })
    await narrowSeen.surface.scrollIntoViewIfNeeded()
    const narrowGeometry = await narrow.region.evaluate(element => ({ scroll: element.scrollWidth, client: element.clientWidth }))
    expect(narrowGeometry.scroll).toBeLessThanOrEqual(narrowGeometry.client + 1)
    const narrowRecordLine = await narrow.region.locator('[data-profile-application]').textContent() ?? ''
    expect(narrowRecordLine, `${label}/narrow-131: the record line never shows a raw revision id`).not.toContain('profile-revision:')
    expect(narrowRecordLine, `${label}/narrow-131: the record line names no version while the list is unread`).not.toMatch(/版本 v\d/)
    await narrow.region.screenshot({ path: join(UI05_SHOTS, `profile-state-131-${label}-390.png`) })
    const narrowReading = { desired: await narrow.desiredRow.getAttribute('data-desired-revision'),
      address: await narrowSeen.surface.getAttribute('data-address'), states: narrowSeen.states, geometry: narrowGeometry,
      overview: narrowOverview }
    await page.mouse.move(380, 820)
    const cancelNarrow = narrow.editor.getByRole('button', { name: '取消', exact: true })
    await cancelNarrow.focus()
    await page.keyboard.press('Enter')
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
    const narrowFocus = await returnToMenu(`${label}/narrow`, narrow.menu)
    pageReadings.push({ label, workspace: name, wide: wideReading, narrow: narrowReading,
      closeFocus: wideFocus, closeMenuEscape: wideMenuEscape, closeKeyboard: wideKeyboard, closeNarrow: narrowFocus })
    await page.setViewportSize({ width: 1440, height: 960 })
    await settleLayout(page)
  }
  await readEditor(beta.title, 'b', actualB)
  noBetaExecution()
  await readEditor(sourceName, 'a', actualA)
  noBetaExecution()
  expect(await readDesired(memberId)).toStrictEqual(expectedDesired)
  expect((await actualAt(workspaceId)).application).toStrictEqual(actualA.application)
  expect((await actualAt(beta.id)).application).toStrictEqual(actualB.application)
  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
  console.log('131 readings', JSON.stringify({
    addresses: { memberId, workspaceA: workspaceId, workspaceB: beta.id, nameA: sourceName, nameB: beta.title },
    desiredA: await readDesired(memberId),
    actualA, actualB,
    fieldsA: actualA.fields.map(field => `${field.field}:${field.state}`),
    pageReadings,
    betaExecution: memberAt(beta.id)?.execution,
    betaSessions: memberAt(beta.id)?.sessions,
    betaBinding: ctx.agentTeam.executionBinding(memberId, beta.id) ?? null,
    consoleWatch,
  }))
  for (const reading of pageReadings) {
    expect((reading.closeFocus as { onMenu: boolean }).onMenu, `${String(reading.label)}: cancel returns focus to the row menu`).toBe(true)
  }

  await switchWorkspace(beta.title)
  const betaRow134 = page.locator('[data-agent-row]').filter({ hasText: 'profile-a' }).first()
  await betaRow134.waitFor({ timeout: 20_000 })
  await betaRow134.hover()
  await betaRow134.locator('button[aria-haspopup="menu"]').click()
  await page.getByRole('menuitem', { name: '在此 Workspace 启动', exact: true }).click()
  await expect.poll(() => memberAt(beta.id)?.execution?.availability, { timeout: 60_000 }).toBe('active')
  const bindingB = ctx.agentTeam.executionBinding(memberId, beta.id)
  expect(bindingB?.state, 'the second address holds a Binding of its own').toBe('active')
  expect(String(bindingB!.currentSessionId), 'and a Session of its own').not.toBe(String(agentA.session.id))
  const liveB = ctx.agents.get(bindingB!.currentSessionId) as unknown as Agent
  expect(liveB, 'the second address runs a live Agent').toBeDefined()
  await openRowSession('profile-a')
  await turn('PROFILE_BASE_B_134', 'acknowledged PROFILE_BASE_B_134')
  await liveB.whenIdle()
  await drain()
  const baseB = await actualAt(beta.id)
  expect(baseB.key, 'the base reading is keyed to the second address').toEqual({ memberId, workspaceId: beta.id })
  expect(baseB.application, 'and the second address applied the revision it inherited')
    .toMatchObject({ kind: 'applied', revisionId: v3.revisionId })
  const beforeBindings = structuredClone({ a: ctx.agentTeam.executionBinding(memberId, workspaceId), b: bindingB })
  const release = liveB.ctx.tools.restrict({ deny: ['team_view'] })
  try {
    expect(ctx.tools.schemas(agentA).map(tool => tool.name), 'the deny did not touch the first address').toContain('team_view')
    expect(ctx.tools.schemas(liveB).map(tool => tool.name), 'the second address no longer sees the required tool')
      .not.toContain('team_view')

    const { agentTeamHumanActor } = await import(pathToFileURL(join(STAGED_BUNDLE,
      'packages/agent-team/lib/ledger.js')).href) as { agentTeamHumanActor(): unknown }
    const ledger = hostLedger() as {
      submitAgentProfile(request: {
        requestId: string
        actor: unknown
        profileId: string
        expectedVersion: number
        name: string
        config: unknown
      }): Promise<{ value: { kind: string } }>
    }
    const config = v3.config
    const model = config.model
    if (model.kind !== 'pinned') throw new Error('the original v3 fixture no longer pins a model')
    const seeded = await ledger.submitAgentProfile({
      requestId: '134-template-r4',
      actor: agentTeamHumanActor(),
      profileId: v3.profileId,
      expectedVersion: v3.version,
      name: v3.name,
      config: {
        persona: config.persona,
        preset: config.preset,
        model: { provider: model.provider, model: model.model,
          ...(model.reasoningEffort === undefined ? {} : { reasoningEffort: model.reasoningEffort }) },
        ...(config.skills.kind === 'unrestricted' ? {} : { skills: config.skills.allow }),
        tools: ['team_view'],
        permissions: config.permissions,
        delegation: config.delegation,
        concurrency: config.concurrency,
        budget: config.budget,
        memoryPolicy: config.memoryPolicy,
      },
    })
    if (seeded.value.kind !== 'accepted') throw new Error(`R4 fixture writer refused: ${seeded.value.kind}`)
    const r4Read = await readProfile()
    expect(r4Read.profile.headVersion, 'the template writer moved the shared profile to v4').toBe(4)
    const r4 = r4Read.revisions.find(row => row.version === 4)!
    expect(r4, 'and the fourth revision is readable').toBeDefined()
    expect(r4.config.tools, 'only the tools axis differs from v3').toStrictEqual({ kind: 'limited', allow: ['team_view'] })
    expect({ ...r4.config, tools: v3.config.tools }, 'the rest of the v3 config carried over').toStrictEqual(v3.config)

    await switchWorkspace(sourceName)
    await page.setViewportSize({ width: 1440, height: 960 })
    await settleLayout(page)
    const selectView = await openEditor()
    const templateRow = selectView.region.getByRole('listitem')
      .filter({ hasText: 'journey-template' })
      .filter({ has: page.getByRole('button', { name: '编辑', exact: true }) })
      .filter({ has: page.getByText('v4', { exact: true }) })
    await expect.poll(() => templateRow.count()).toBe(1)
    await templateRow.getByRole('button', { name: '编辑', exact: true }).click()
    // Expanding that row is what loads the revision list, so this dialog can name each record by version: a wrong
    // number or a bare id reds here. The reads that open without that list assert the opposite (no number at all).
    for (const at of [String(workspaceId), String(beta.id)]) {
      const row = selectView.region.locator(`[data-profile-overview] [data-profile-workspace="${at}"]`)
      await expect.poll(async () => (await row.textContent()) ?? '', { timeout: 20_000 })
        .toContain(`· 版本 v${v3.version}`)
    }
    const r4Row = templateRow.locator('ul').first().getByRole('listitem')
      .filter({ has: page.getByText('v4', { exact: true }) })
      .filter({ has: page.getByRole('button', { name: '设为目标版本', exact: true }) })
    await expect.poll(() => r4Row.count()).toBe(1)
    const selectR4 = r4Row.getByRole('button', { name: '设为目标版本', exact: true })
    await expect.poll(async () => await selectR4.isEnabled()).toBe(true)
    const desiredBeforeR4 = await readDesired(memberId)
    await selectR4.click()
    await expect.poll(() => selectView.desiredRow.getAttribute('data-desired-revision')).toBe(r4.revisionId)
    const desiredAfterR4 = await readDesired(memberId)
    expect(desiredAfterR4).toMatchObject({ revisionId: r4.revisionId, version: (desiredBeforeR4.version ?? 0) + 1 })
    const selectionCopy = (await selectView.region.textContent()) ?? ''
    await page.mouse.move(1420, 940)
    const cancelSelect = selectView.editor.getByRole('button', { name: '取消', exact: true })
    await cancelSelect.focus()
    await page.keyboard.press('Enter')
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
    const selectFocus = await returnToMenu('a/134-select', selectView.menu)

    await backToTeam()
    await openRowSession('profile-a')
    const applyAStart = adapter.requests.length
    await turn('PROFILE_APPLY_A_134', 'acknowledged PROFILE_APPLY_A_134')
    await agentA.whenIdle()
    await drain()
    const appliedA134 = normalsAt(sessionA, applyAStart)
    expect(appliedA134.length, 'the first address really asked its model again').toBeGreaterThan(0)
    await expect.poll(() => page.getByText('PROFILE_APPLY_A_134', { exact: true }).count(),
      { timeout: 20_000 }).toBe(1)

    await backToTeam()
    await switchWorkspace(beta.title)
    await openRowSession('profile-a')
    const guardErrors: unknown[] = []
    const offError = ctx.on('agent/error', payload => {
      if (payload.agent !== liveB) return
      const error = payload.error as { name?: string; message?: string } | undefined
      guardErrors.push({ name: error?.name ?? null, message: error?.message ?? String(payload.error) })
    })
    const betaTurnEnds = (): number => liveB.session.ownEvents().filter(event => event.type === 'turn/end').length
    const question145 = 'PROFILE_BUSINESS_B_145 请调用 team_view，查询当前 Workspace 的 Team 目录并列出可见 Project；未取得工具结果不得宣称查询完成。'
    const betaEventCut = liveB.session.ownEvents().length
    const beforeBetaTurn = betaTurnEnds()
    let betaTurnEvents: ReturnType<typeof liveB.session.ownEvents> = []
    try {
      const betaInput = page.locator('[data-composer-input][contenteditable="true"]').first()
      await betaInput.fill(question145)
      await betaInput.press('Enter')
      await expect.poll(() => betaTurnEnds() > beforeBetaTurn, { timeout: 60_000 }).toBe(true)
      betaTurnEvents = liveB.session.ownEvents().slice(betaEventCut)
      expect(betaTurnEvents.some(event => event.type === 'turn/end'
        && event.data.reason.kind === 'error'
        && event.data.reason.error.message.startsWith('Team Member tool replaced: team_view')),
      'the exact B turn ended with the existing Team preflight guard').toBe(true)
      const failedQuestion = page.getByText(question145, { exact: true })
      await expect.poll(() => failedQuestion.count(), { timeout: 20_000 }).toBe(1)
      const betaErrorRow = page.locator('[data-chat-flow-kind="turn-error"]')
      await expect.poll(() => betaErrorRow.count(), { timeout: 20_000 }).toBeGreaterThan(0)
      expect(guardErrors.some(error => JSON.stringify(error).includes('Team Member tool replaced: team_view')),
        'the current B Session error names the refused tool').toBe(true)
      expect(await betaErrorRow.last().isVisible(), 'the existing turn-error row remains visible').toBe(true)
      expect(betaTurnEvents.filter(event => event.type === 'assistant/message'), 'B produced no successful answer for this request').toHaveLength(0)
      await settleLayout(page)
      await page.screenshot({ path: join(UI05_SHOTS, 'profile-business-error-145-1440.png') })
      await page.setViewportSize({ width: 390, height: 844 })
      await settleLayout(page)
      await expect.poll(() => failedQuestion.count(), { timeout: 20_000 }).toBe(1)
      expect(await betaErrorRow.last().isVisible(), 'the existing turn-error row remains visible').toBe(true)
      await page.screenshot({ path: join(UI05_SHOTS, 'profile-business-error-145-390.png') })
      const errorFocusableCount = await betaErrorRow.last().locator('button, input, textarea, select, [tabindex]:not([tabindex="-1"])').count()
      expect(errorFocusableCount, 'the passive failure row does not capture keyboard focus').toBe(0)
      const composer145 = page.locator('[data-composer-input][contenteditable="true"]').first()
      await composer145.focus()
      expect(await composer145.evaluate(element => document.activeElement === element), 'the original composer remains keyboard reachable').toBe(true)
      expect(await composer145.inputValue().catch(() => ''), 'the submitted question is not left in the composer').toBe('')
      await page.reload()
      await page.setViewportSize({ width: 1440, height: 960 })
      await settleLayout(page)
      await page.locator('[data-team-workspace-trigger]').waitFor({ timeout: 20_000 })
      await switchWorkspace(beta.title)
      await openRowSession('profile-a')
      await expect.poll(() => failedQuestion.count(), { timeout: 20_000 }).toBe(1)
      expect(await betaErrorRow.last().isVisible(), 'the existing turn-error row remains visible after reload').toBe(true)
      expect(adapter.requests.filter(request => String(request.sessionId) === String(liveB.session.id)
        && request.purpose === undefined).some(request => JSON.stringify(request.messages).includes('PROFILE_BUSINESS_B_145')),
      'the failed input did not become an assistant success after cold reopen').toBe(false)
      await page.setViewportSize({ width: 1440, height: 960 })
      await settleLayout(page)
      await liveB.whenIdle()
      await drain()
    } finally { offError() }
    const betaTurnEnd = betaTurnEvents.filter(event => event.type === 'turn/end').at(-1) as
      { readonly data?: { readonly reason?: unknown } } | undefined

    const betaInputSplice = betaTurnEvents.find(event => event.type === 'agent/inbox/spliced'
      && event.data.inserted.some(message => message.content.some(block => block.type === 'text' && block.text === question145)))
    expect(betaInputSplice, 'the original question entered B’s durable Inbox').toBeDefined()
    expect(betaTurnEvents.filter(event => event.type === 'assistant/message'), 'B produced no successful answer for this request').toHaveLength(0)
    const actualA4 = await actualAt(workspaceId)
    const actualB4 = await actualAt(beta.id)
    expect(actualA4.desired, 'the first address reads the one new Desired').toMatchObject({ revisionId: r4.revisionId })
    expect(actualB4.desired, 'the second address reads the same new Desired').toMatchObject({ revisionId: r4.revisionId })
    expect(actualA4.application, 'the first address applied R4').toMatchObject({ kind: 'applied', revisionId: r4.revisionId })
    expect(actualA4.fields.find(field => field.field === 'tools'), 'its tools axis is applied').toMatchObject({ state: 'applied' })
    expect(actualB4.application, 'the second address failed its own R4 application')
      .toMatchObject({ kind: 'failed', revisionId: r4.revisionId, code: 'capability-apply-failed' })
    const betaTools = actualB4.fields.find(field => field.field === 'tools')
    expect(betaTools, 'the second address reports the tools axis as the failed one').toMatchObject({ state: 'failed' })
    expect(betaTools?.detail ?? '', 'and names the tool it could not apply').toContain('team_view')

    const readings134: Record<string, unknown>[] = []
    // 135: what the page says about this address's own application record, read from the rendered words at one width.
    const readExpression = async (
      at: string, surface: Locator, application: AgentTeamProfileActual['application'],
    ): Promise<Record<string, unknown>> => {
      const applicationLine = await surface.locator('[data-profile-application]').textContent().catch(() => null)
      const appliedSentence = await surface.getByText('本工作区已应用目标版本', { exact: true }).count()
      const incompleteSentence = await surface.getByText('目标已保存，但本工作区未完全应用', { exact: true }).count()
      const fieldNames = await surface.locator('li > span:not([data-axis])').allTextContents()
      const states = await surface.locator('li > span[data-axis]').allTextContents()
      expect(await surface.locator('[data-profile-application]').count(), `${at}: one application record line`).toBe(1)
      // This panel opened without a revision list, so the record line states the record: no id, and no number.
      expect(applicationLine, `${at}: the record line never shows a raw revision id`).not.toContain('profile-revision:')
      expect(applicationLine, `${at}: the record line names no version while the list is unread`).not.toMatch(/版本 v\d/)
      if (application.kind === 'applied') {
        expect(appliedSentence, `${at}: the record is this target, so it says applied here`).toBe(1)
        expect(incompleteSentence, `${at}: and the same record is not also called incomplete`).toBe(0)
        expect(applicationLine, `${at}: the record line names the applied record, not the desired row`)
          .toBe('本工作区实际在用')
      } else {
        expect(appliedSentence, `${at}: a failed record never says the target was applied`).toBe(0)
        expect(incompleteSentence, `${at}: a failed record says saved but not fully applied here`).toBe(1)
        expect(applicationLine, `${at}: the record line names the failed record`)
          .toBe('应用失败的版本')
        expect(await surface.locator('[data-axis="unreported"]').count(), `${at}: a failed address did report its fields`).toBe(0)
        expect(fieldNames, `${at}: the failed axis names its field`).toContain('工具')
        expect(states, `${at}: the failed axis keeps its own state word`).toContain('应用失败')
      }
      return { applicationLine, appliedSentence, incompleteSentence, fieldNames, states }
    }
    // The absence assertions are only worth something if the read point really held the page: record what it saw.
    const pageTextOf = (text: string): Record<string, unknown> => ({
      length: text.length,
      sentences: {
        applied: text.includes('本工作区已应用目标版本'),
        incomplete: text.includes('目标已保存，但本工作区未完全应用'),
        unreported: text.includes('这个工作区还没回报'),
        partial: text.includes('目标已保存，但部分工作区未应用'),
      },
    })
    // Both addresses are participants of this one Member: the first applied the template, the second failed its own.
    const overviewRows134 = {
      rows: [
        { workspaceId: String(workspaceId), contains: ['本工作区实际在用'] },
        { workspaceId: String(beta.id), contains: ['应用失败的版本', '工具'] },
      ],
      partial: true,
    } as const
    const readPage134 = async (name: string, label: string, actual: AgentTeamProfileActual): Promise<void> => {
      await switchWorkspace(name)
      await page.setViewportSize({ width: 1440, height: 960 })
      await settleLayout(page)
      const wide = await openEditor(r4.revisionId)
      const wideSeen = await assertSurface(wide.region, actual)
      const wideExpression = await readExpression(`${label}/wide`, wideSeen.surface, actual.application)
      const wideOverview = await readOverview(`${label}/wide-134`, wide.region, overviewRows134)
      // §4 reads the whole page, not just the editor: a neighbouring surface must not claim overall effect either.
      const wideText = await page.evaluate(() => document.body.innerText)
      for (const claim of ['已实际生效', '全部现场', '全局已应用']) {
        expect(wideText, `${label}/wide: the page makes no "${claim}" claim`).not.toContain(claim)
      }
      const widePage = pageTextOf(wideText)
      expect(widePage.sentences, `${label}/wide: the whole-page read held the dialog`).toMatchObject({ partial: true })
      const wideGeometry = await wide.region.evaluate(element => ({ scroll: element.scrollWidth, client: element.clientWidth }))
      expect(wideGeometry.scroll).toBeLessThanOrEqual(wideGeometry.client + 1)
      await wide.region.screenshot({ path: join(UI05_SHOTS, `profile-state-134-${label}-1440.png`) })
      const wideReading = { desired: await wide.desiredRow.getAttribute('data-desired-revision'),
        address: await wideSeen.surface.getAttribute('data-address'), states: wideSeen.states,
        text: (await wide.region.textContent()) ?? '', geometry: wideGeometry, expression: wideExpression,
        overview: wideOverview, pageText: widePage }
      await page.mouse.move(1420, 940)
      const cancelWide = wide.editor.getByRole('button', { name: '取消', exact: true })
      await cancelWide.focus()
      await page.keyboard.press('Enter')
      await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
      const wideFocus = await returnToMenu(`${label}/134-wide`, wide.menu)

      await page.setViewportSize({ width: 390, height: 844 })
      await page.locator('[data-sidebar-collapsed="true"]').waitFor({ timeout: 20_000 })
      await page.getByRole('button', { name: '打开侧边栏' }).click()
      const narrow = await openEditor(r4.revisionId)
      const narrowSeen = await assertSurface(narrow.region, actual)
      const narrowExpression = await readExpression(`${label}/narrow`, narrowSeen.surface, actual.application)
      const narrowOverview = await readOverview(`${label}/narrow-134`, narrow.region, overviewRows134)
      const narrowText = await page.evaluate(() => document.body.innerText)
      for (const claim of ['已实际生效', '全部现场', '全局已应用']) {
        expect(narrowText, `${label}/narrow: the page makes no "${claim}" claim`).not.toContain(claim)
      }
      const narrowPage = pageTextOf(narrowText)
      expect(narrowPage.sentences, `${label}/narrow: the whole-page read held the dialog`).toMatchObject({ partial: true })
      const narrowGeometry = await narrow.region.evaluate(element => ({ scroll: element.scrollWidth, client: element.clientWidth }))
      expect(narrowGeometry.scroll).toBeLessThanOrEqual(narrowGeometry.client + 1)
      await narrow.region.screenshot({ path: join(UI05_SHOTS, `profile-state-134-${label}-390.png`) })
      const narrowReading = { desired: await narrow.desiredRow.getAttribute('data-desired-revision'),
        address: await narrowSeen.surface.getAttribute('data-address'), states: narrowSeen.states,
        text: (await narrow.region.textContent()) ?? '', geometry: narrowGeometry, expression: narrowExpression,
        overview: narrowOverview, pageText: narrowPage }
      await page.mouse.move(380, 820)
      const cancelNarrow = narrow.editor.getByRole('button', { name: '取消', exact: true })
      await cancelNarrow.focus()
      await page.keyboard.press('Enter')
      await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
      const narrowFocus = await returnToMenu(`${label}/134-narrow`, narrow.menu)
      readings134.push({ label, workspace: name, wide: wideReading, narrow: narrowReading,
        closeFocus: wideFocus, closeNarrow: narrowFocus })
      await page.setViewportSize({ width: 1440, height: 960 })
      await settleLayout(page)
    }
    await readPage134(beta.title, 'b', actualB4)
    await readPage134(sourceName, 'a', actualA4)

    // ⒝: the record line with a revision list loaded — applied and failed branches each once. Read last on purpose:
    // loading that list is a page-lifetime fact, so every read above had to happen first to keep its unloaded half.
    for (const [name, record] of [[beta.title, actualB4.application], [sourceName, actualA4.application]] as const) {
      await switchWorkspace(name)
      await page.setViewportSize({ width: 1440, height: 960 })
      await settleLayout(page)
      const wide = await openEditor(r4.revisionId)
      await wide.region.getByRole('button', { name: '编辑', exact: true }).first().click()
      const version = String(record.revisionId) === String(r4.revisionId) ? r4.version : v3.version
      const expected = `${record.kind === 'applied' ? '本工作区实际在用' : '应用失败的版本'} · 版本 v${version}`
      await expect.poll(async () => (await wide.region.locator('[data-profile-application]').textContent()) ?? '',
        { timeout: 20_000 }).toBe(expected)
      await page.keyboard.press('Escape')
      await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
    }

    const dispatched: string[] = []
    const offDispatch = ctx.on('tools/execute', async (exec, next) => {
      const callId = String(exec.callId)
      if (callId === '134-effect-a' || callId === '134-effect-b') dispatched.push(callId)
      return next()
    })
    let effectA: { readonly isError?: boolean } | undefined
    let effectB: { readonly isError?: boolean } | undefined
    try {
      effectA = await ctx.tools.execute({ agent: agentA, name: 'team_view', arguments: { workspace: workspaceId },
        callId: ToolCallId('134-effect-a'), signal: new AbortController().signal })
      effectB = await ctx.tools.execute({ agent: liveB, name: 'team_view', arguments: { workspace: beta.id },
        callId: ToolCallId('134-effect-b'), signal: new AbortController().signal })
      expect(effectA.isError, 'the first address executes the same tool as the success control').toBe(false)
      expect(effectB.isError, 'the second address is refused after its own failed application').toBe(true)
      expect(dispatched, 'the refused call never reached dispatch').toEqual(['134-effect-a'])
    } finally { offDispatch() }

    expect(ctx.agentTeam.executionBinding(memberId, workspaceId), 'the first address keeps its Binding').toEqual(beforeBindings.a)
    expect(ctx.agentTeam.executionBinding(memberId, beta.id), 'the second address keeps its own').toEqual(beforeBindings.b)
    expect(ctx.agents.get(bindingB!.currentSessionId), 'and its Agent is still the one it started').toBe(liveB)
    expect(memberAt(beta.id)?.execution?.availability, 'the second address is still live after the failed application').toBe('active')

    const copyOf = (text: string): Record<string, boolean> => ({
      savedSentence: text.includes('已保存'),
      partialSentence: text.includes('部分') && text.includes('未应用'),
      appliedRevisionLabel: /已应用|应用版本|实际版本/.test(text),
    })
    console.log('134 readings', JSON.stringify({
      addresses: { memberId, workspaceA: workspaceId, workspaceB: beta.id, nameA: sourceName, nameB: beta.title },
      v3Tools: v3.config.tools,
      r4: { revisionId: r4.revisionId, version: r4.version, tools: r4.config.tools },
      desiredBeforeR4, desiredAfterR4, selectionCopy, selectFocus,
      baseB, actualA4, actualB4,
      fieldsA: actualA4.fields.map(field => `${field.field}:${field.state}`),
      fieldsB: actualB4.fields.map(field => `${field.field}:${field.state}`),
      pageReadings: readings134,
      pageCopy: readings134.map(reading => ({ label: reading.label,
        wide: copyOf((reading.wide as { text: string }).text),
        narrow: copyOf((reading.narrow as { text: string }).text) })),
      guardErrors, betaTurnEnd, dispatched, effectA, effectB,
      bindings: { a: ctx.agentTeam.executionBinding(memberId, workspaceId), b: ctx.agentTeam.executionBinding(memberId, beta.id) },
      consoleWatch,
    }))
    expect(consoleWatch.pageErrors, 'no uncaught page error on the failed-application journey').toEqual([])
  } finally { release() }
})
