import { afterEach, it, expect } from 'vitest'
import { join } from 'node:path'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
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
  await settings.getByRole('button', { name: '关闭', exact: true }).first().click()
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
  const authored = await ctx.typertGateway.invoke({
    peer: ctx.connection.browserPeer, namespace: 'agentTeam', method: 'agentProfiles', args: { _request: {} },
  }) as { profiles: readonly { profileId: string; name: string; headRevisionId: string }[] }
  const template = authored.profiles.find(profile => profile.name === 'journey-template')!
  const profileId = template.profileId
  const chosenRevision = template.headRevisionId
  const sourceRevisions = await ownerInvoke('agentProfileRevisions', { profileId }) as {
    kind: string
    revisions?: readonly { revisionId: string; config: unknown }[]
  }
  const templateConfig = sourceRevisions.revisions!.find(revision => revision.revisionId === chosenRevision)!.config

  const createFromTemplate = async (handle: string): Promise<void> => {
    await backToTeam()
    await page.getByRole('button', { name: '添加 Agent' }).click()
    const dialog = page.getByRole('dialog', { name: '添加 Agent' })
    const selects = dialog.locator('select')
    await selects.nth(0).selectOption('profile')
    await dialog.getByRole('option', { name: 'journey-template' }).waitFor({ state: 'attached', timeout: 20_000 })
    await selects.nth(1).selectOption(profileId)
    await dialog.getByRole('option', { name: 'v1 journey-template' }).waitFor({ state: 'attached', timeout: 20_000 })
    await selects.nth(2).selectOption(chosenRevision)
    await dialog.getByLabel('名称', { exact: true }).fill(handle)
    await settleLayout(page)
    if (handle === 'profile-a') await page.screenshot({ path: join(UI05_SHOTS, 'profile-create-dialog-desktop.png'), fullPage: true })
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

  await backToTeam()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor({ timeout: 20_000 })
  await page.getByRole('button', { name: '打开侧边栏' }).click()
  await page.getByRole('button', { name: '添加 Agent' }).click()
  const narrow = page.getByRole('dialog', { name: '添加 Agent' })
  await narrow.locator('select').nth(0).selectOption('profile')
  await narrow.getByRole('option', { name: 'journey-template' }).waitFor({ state: 'attached', timeout: 20_000 })
  await narrow.locator('select').nth(1).selectOption(profileId)
  await narrow.getByRole('option', { name: 'v1 journey-template' }).waitFor({ state: 'attached', timeout: 20_000 })
  await narrow.locator('select').nth(2).selectOption(chosenRevision)
  await settleLayout(page)
  await expect.poll(async () => await narrow.locator('select').nth(2).isVisible()).toBe(true)
  await expect.poll(async () => await narrow.getByLabel('名称', { exact: true }).isVisible()).toBe(true)
  const modelTrigger = narrow.locator('button[aria-label="模型"]')
  await expect.poll(async () => await modelTrigger.isDisabled()).toBe(true)
  await modelTrigger.focus()
  await expect.poll(async () => await modelTrigger.evaluate(element => document.activeElement === element)).toBe(false)
  await page.screenshot({ path: join(UI05_SHOTS, 'profile-create-dialog-mobile.png'), fullPage: true })
  await narrow.getByRole('button', { name: '取消' }).click()
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
  await expect.poll(async () => await page.getByRole('button', { name: '添加 Agent' }).evaluate(element => document.activeElement === element)).toBe(true)

  expect(adapter.requests.every(request => request.model === JOURNEY_MODEL)).toBe(true)
  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
})
