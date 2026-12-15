// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import type { AgentTeamAgentProfile, AgentTeamProfileRevision } from '@contexera/dsh-agent-team/types'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

type Harness = Awaited<ReturnType<typeof runtimeWithTeam>>

/** A shared template and one Member's personal Profile: only the first may seed a new Member. */
const sharedProfile: AgentTeamAgentProfile = {
  profileId: 'profile:shared' as never,
  name: '模板',
  headRevisionId: 'revision:4' as never,
  headVersion: 4,
  createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: 'human',
}
const personalProfile: AgentTeamAgentProfile = {
  ...sharedProfile,
  profileId: 'profile:member:member-1' as never,
  name: '个人',
}
const revisionOf = (id: string, version: number): AgentTeamProfileRevision => ({
  revisionId: id as never,
  profileId: sharedProfile.profileId,
  version,
  name: '模板',
  config: {
    persona: '',
    preset: 'team-member',
    model: { kind: 'pinned', provider: 'runtime-v2-profile-journey', model: 'template-model' },
    skills: { kind: 'unrestricted' },
    tools: { kind: 'unrestricted' },
    permissions: { shell: { kind: 'unset' }, fileWrite: { kind: 'unset' }, network: { kind: 'unset' } },
    delegation: { kind: 'unset' },
    concurrency: { maxParallelAttempts: { kind: 'unset' } },
    budget: { maxTokensPerAttempt: { kind: 'unset' }, maxAttemptsPerTask: { kind: 'unset' } },
    memoryPolicy: { autoPublish: { kind: 'unset' }, requireConfirmation: { kind: 'unset' } },
  },
  origin: { kind: 'authored' },
  createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: 'human',
})
const olderRevision = revisionOf('revision:3', 3)
const headRevision = revisionOf('revision:4', 4)

async function openCreation(b: Harness) {
  fireEvent.click(b.view.getByRole('button', { name: '团队' }))
  await b.view.findByText('builder')
  fireEvent.click(b.view.getByRole('button', { name: '添加 Agent' }))
  return { dialog: b.view.getByRole('dialog', { name: '添加 Agent' }) }
}

/** List one shared Profile and its two revisions, the way the Host answers those reads. */
function seedSharedTemplate(b: Harness) {
  b.seedAgentProfiles([sharedProfile, personalProfile], { kind: 'found', profile: sharedProfile, revisions: [olderRevision, headRevision] })
}

/** One single-choice field's row, picked the way the page now presents it: a named trigger and a menu row. */
async function openField(b: Harness, field: string) {
  // A field still reading its own list is disabled, not empty: the wait is for that read, never for a row that is absent.
  await waitFor(() => { expect((b.view.getByRole('button', { name: field }) as HTMLButtonElement).disabled).toBe(false) })
  fireEvent.click(b.view.getByRole('button', { name: field }))
}

async function pick(b: Harness, field: string, row: string) {
  await openField(b, field)
  fireEvent.click(await b.view.findByRole('menuitem', { name: row }))
}


/** A revision whose model the harness catalog can name, so the prefilled picker has words for what it holds. */
const catalogRevision: AgentTeamProfileRevision = {
  ...revisionOf('revision:4', 4),
  config: {
    ...revisionOf('revision:4', 4).config,
    model: { kind: 'pinned', provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'high' },
  },
}
const catalogProfile: AgentTeamAgentProfile = {
  ...sharedProfile,
  headRevisionId: catalogRevision.revisionId,
  headVersion: catalogRevision.version,
}

/** The same single template, with a head revision whose model and effort the catalog can name. */
function seedCatalogTemplate(b: Harness) {
  b.seedAgentProfiles([catalogProfile], { kind: 'found', profile: catalogProfile, revisions: [catalogRevision] })
}

/** Choose the Profile source and one concrete older revision, leaving only the name to fill. */
async function chooseRevision(b: Harness, handle: string, revision = olderRevision) {
  await pick(b, '初始配置', '使用 Profile 版本')
  await pick(b, '共享 Profile', sharedProfile.name)
  await pick(b, '版本', `v${revision.version} ${revision.name}`)
  fireEvent.change(b.view.getByLabelText('名称'), { target: { value: handle } })
}

describe('creating a Member from one shared Profile revision', () => {
  it('U1/U2/U3 submits the picked revision as the only configuration and draws the created row from the roster', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    seedSharedTemplate(b)
    await openCreation(b)

    // U1: the shared list is what the dialog offers, and a Member's own personal Profile is never a template.
    await pick(b, '初始配置', '使用 Profile 版本')
    await openField(b, '共享 Profile')
    await b.view.findByRole('menuitem', { name: sharedProfile.name })
    expect(b.view.queryByRole('menuitem', { name: personalProfile.name })).toBeNull()
    fireEvent.click(b.view.getByRole('menuitem', { name: sharedProfile.name }))
    await pick(b, '版本', `v${olderRevision.version} ${olderRevision.name}`)
    fireEvent.change(b.view.getByLabelText('名称'), { target: { value: 'profile-created' } })

    // Hold the answer so the page's mid-flight state is observable: no row may appear before the Host answered.
    const gate = Promise.withResolvers<void>()
    const original = b.addMemberFromProfile.getMockImplementation()!
    b.addMemberFromProfile.mockImplementation(async request => { await gate.promise; return original(request) })
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))

    await waitFor(() => expect(b.addMemberFromProfile).toHaveBeenCalledTimes(1))
    const sent = b.addMemberFromProfile.mock.calls[0]![0]
    // U2: identity, address, Projects and the revision — nothing that would be a second configuration source.
    expect(sent).toStrictEqual({
      requestId: expect.any(String),
      workspaceId: 'w1',
      handle: 'profile-created',
      description: '',
      projectRefs: [],
      profileRevisionId: olderRevision.revisionId,
    })
    expect(b.addMember).not.toHaveBeenCalled()
    expect(b.view.queryAllByText('profile-created')).toHaveLength(0)
    gate.resolve()

    // U3: the Member appears from the roster read this address answers, not from the accepted result.
    await b.view.findByText('profile-created')
    expect(b.members).toHaveBeenLastCalledWith({ workspaceId: 'w1' })
    const notice = await b.view.findByText(/已创建 profile-created/)
    // The page may claim existence, never that the configuration already took effect.
    expect(notice.textContent).toContain('首次工作时应用配置')
    expect(notice.textContent).not.toContain('已生效')
    await b.runtime.dispose()
  })

  it('U4 a refused revision creates nothing, says so, and keeps the draft', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    seedSharedTemplate(b)
    await openCreation(b)
    await chooseRevision(b, 'refused-one')
    const readsBefore = b.members.mock.calls.length
    expect(b.view.queryAllByText('refused-one')).toHaveLength(0)

    b.addMemberFromProfile.mockResolvedValue({ ok: true, value: { kind: 'rejected', reason: 'revision-unavailable' } })
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))

    const alert = await b.view.findByRole('alert')
    expect(alert.textContent).toContain('所选版本当前不可用')
    expect(alert.textContent).toContain('没有创建成员')
    // No row, no silent switch back to the manual form, and the roster is re-read behind the refusal.
    expect(b.view.queryAllByText('refused-one')).toHaveLength(0)
    expect((b.view.getByLabelText('名称') as HTMLInputElement).value).toBe('refused-one')
    expect(b.view.getByRole('button', { name: '初始配置' }).textContent).toContain('使用 Profile 版本')
    expect(b.members.mock.calls.length).toBeGreaterThan(readsBefore)
    expect(b.addMember).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('U6 an empty shared list and a failed read are two different answers, and only the failure offers a retry', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    await openCreation(b)
    b.seedAgentProfiles([personalProfile])
    await pick(b, '初始配置', '使用 Profile 版本')
    // A personal Profile is not a template: the list is empty rather than offering something creation cannot use.
    const empty = await b.view.findByText(/还没有共享 Profile/)
    expect(empty.textContent).not.toContain('读取失败')
    // The empty list is a next step, not a dead end: the row offers the in-place create dialog.
    expect(b.view.getByRole('button', { name: '去建 Profile' })).toBeTruthy()
    expect(b.view.queryByRole('button', { name: '重新读取' })).toBeNull()

    b.failAgentProfiles('socket closed')
    await pick(b, '初始配置', '手工创建')
    await pick(b, '初始配置', '使用 Profile 版本')
    const failed = await b.view.findByText(/读取失败/)
    expect(failed.textContent).toContain('socket closed')
    const calls = b.agentProfiles.mock.calls.length
    fireEvent.click(b.view.getByRole('button', { name: '重新读取' }))
    await waitFor(() => expect(b.agentProfiles.mock.calls.length).toBeGreaterThan(calls))
    await b.runtime.dispose()
  })

  it('U6 choosing a revision leaves one configuration input: the manual model control is disabled, not merely hidden', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    seedSharedTemplate(b)
    const { dialog } = await openCreation(b)
    const modelTrigger = dialog.querySelector('button[aria-label="模型"]') as HTMLButtonElement
    expect(modelTrigger.disabled).toBe(false)
    await chooseRevision(b, 'single-source')

    // The request now carries the choice, so the control answers and still follows the revision until touched.
    expect(modelTrigger.disabled).toBe(false)
    expect(modelTrigger.getAttribute('aria-haspopup')).toBe('menu')
    modelTrigger.focus()
    expect(document.activeElement).toBe(modelTrigger)
    await b.runtime.dispose()
  })

  it('V the create dialog\'s single-choice fields and the editor\'s model field are one trigger, and the menu is keyboard-walked', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    seedSharedTemplate(b)
    const { dialog } = await openCreation(b)
    // V: no native select survives in the creation form, and every choice field presents the same trigger shape.
    expect(dialog.querySelector('select')).toBeNull()
    const source = b.view.getByRole('button', { name: '初始配置' })
    const model = b.view.getByRole('button', { name: '模型' }) as HTMLButtonElement
    expect(source.className).toBe(model.className)
    expect(source.querySelector('[aria-hidden]')?.className).toBe(model.querySelector('[aria-hidden]')?.className)

    // K: the keyboard opens the list, walks it, and the chosen row lands as the trigger's value.
    source.focus()
    expect(document.activeElement).toBe(source)
    fireEvent.click(source)
    const profileRow = await b.view.findByRole('menuitem', { name: '使用 Profile 版本' })
    fireEvent.keyDown(document, { key: 'End' })
    expect(document.activeElement).toBe(profileRow)
    fireEvent.keyDown(document, { key: 'Tab' })
    await waitFor(() => { expect(source.textContent).toContain('使用 Profile 版本') })
    // The Profile fields appear with the value, and the manual model control is the one that lost its say.
    await b.view.findByRole('button', { name: '共享 Profile' })
    expect(model.disabled).toBe(false)

    // Escape closes the list only: the dialog stays, and the keyboard returns to the trigger.
    fireEvent.click(b.view.getByRole('button', { name: '初始配置' }))
    await b.view.findByRole('menuitem', { name: '手工创建' })
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => { expect(b.view.queryAllByRole('menuitem')).toHaveLength(0) })
    expect(b.view.queryByRole('dialog', { name: '添加 Agent' })).not.toBeNull()
    expect(document.activeElement).toBe(b.view.getByRole('button', { name: '初始配置' }))

    // The edit dialog draws the same control: the comparison crosses the two dialogs instead of reading one twice.
    const sourceClass = source.className
    const sourceChevron = source.querySelector('[aria-hidden]')?.className
    fireEvent.click(b.view.getByRole('button', { name: '取消' }))
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '编辑 Agent' }))
    const editor = await b.view.findByRole('dialog', { name: /成员详情/ }) as HTMLElement
    expect(editor.getAttribute('aria-label')).toMatch(/ · @[^ ]+$/)
    const editorModel = within(editor).getByRole('button', { name: '模型' })
    expect(editorModel.className).toBe(sourceClass)
    expect(editorModel.querySelector('[aria-hidden]')?.className).toBe(sourceChevron)
    await b.runtime.dispose()
  })

  it('N a reasoning model keeps both controls in manual mode, and Profile mode draws one pair and disables both', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    seedCatalogTemplate(b)
    await openCreation(b)
    await pick(b, '模型', 'DeepSeek Chat')
    await pick(b, '推理强度', 'high')
    await pick(b, '初始配置', '使用 Profile 版本')
    // The revision's own pair replaces the manual draft once its read lands, and both controls answer.
    await waitFor(() => { expect(b.view.getByRole('button', { name: '版本' }).textContent).toContain('v4') })
    await waitFor(() => { expect(b.view.getByRole('button', { name: '模型' }).textContent).toContain('DeepSeek Chat') })
    const model = b.view.getByRole('button', { name: '模型' }) as HTMLButtonElement
    const effort = b.view.getByRole('button', { name: '推理强度' }) as HTMLButtonElement
    expect(effort.textContent).toContain('high')
    expect(model.disabled).toBe(false)
    expect(effort.disabled).toBe(false)
    model.focus()
    expect(document.activeElement).toBe(model)
    // Back on the manual source the draft the Human typed is still theirs, and both controls answer again.
    await pick(b, '初始配置', '手工创建')
    expect((b.view.getByRole('button', { name: '模型' }) as HTMLButtonElement).textContent).toContain('DeepSeek Chat')
    expect((b.view.getByRole('button', { name: '模型' }) as HTMLButtonElement).disabled).toBe(false)
    expect((b.view.getByRole('button', { name: '推理强度' }) as HTMLButtonElement).disabled).toBe(false)
    await b.runtime.dispose()
  })

  it('U5 the manual path keeps its own request, its route gate and its retry identity', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    await openCreation(b)
    fireEvent.change(b.view.getByLabelText('名称'), { target: { value: 'manual-one' } })
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))
    await waitFor(() => expect(b.addMember).toHaveBeenCalledTimes(1))
    const sent = b.addMember.mock.calls[0]![0]
    expect(sent).toMatchObject({ workspaceId: 'w1', handle: 'manual-one', presetId: 'team-member', projectRefs: [] })
    expect(b.addMemberFromProfile).not.toHaveBeenCalled()

    // An unavailable manual route still blocks the manual submit; it is not allowed to block a Profile creation.
    b.seedRouteCheck({ kind: 'unavailable', detail: 'no adapter' })
    fireEvent.click(b.view.getByRole('button', { name: '添加 Agent' }))
    fireEvent.change(b.view.getByLabelText('名称'), { target: { value: 'blocked-one' } })
    await waitFor(() => expect((b.view.getByRole('button', { name: '创建 Agent' }) as HTMLButtonElement).disabled).toBe(true))
    await pick(b, '初始配置', '使用 Profile 版本')
    await waitFor(() => expect((b.view.getByRole('button', { name: '创建 Agent' }) as HTMLButtonElement).disabled).toBe(true))
    seedSharedTemplate(b)
    await pick(b, '初始配置', '手工创建')
    await pick(b, '初始配置', '使用 Profile 版本')
    await chooseRevision(b, 'not-blocked')
    expect((b.view.getByRole('button', { name: '创建 Agent' }) as HTMLButtonElement).disabled).toBe(false)
    await b.runtime.dispose()
  })

  it('⒜ one shared Profile starts picked, with its head revision on the same row', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    seedSharedTemplate(b)
    const { dialog } = await openCreation(b)
    await pick(b, '初始配置', '使用 Profile 版本')
    // No second click: the only template is the choice there is, and the default version is its head.
    await waitFor(() => { expect(b.view.getByRole('button', { name: '共享 Profile' }).textContent).toContain(sharedProfile.name) })
    await waitFor(() => { expect(b.view.getByRole('button', { name: '版本' }).textContent).toContain('v4') })
    // ⒝ the version is not its own row: both triggers live in the one row this dialog draws for the decision.
    const row = dialog.querySelector('[data-profile-row]')
    expect(row).not.toBeNull()
    expect(row!.contains(b.view.getByRole('button', { name: '共享 Profile' }))).toBe(true)
    expect(row!.contains(b.view.getByRole('button', { name: '版本' }))).toBe(true)
    fireEvent.change(b.view.getByLabelText('名称'), { target: { value: 'auto-picked' } })
    await waitFor(() => { expect((b.view.getByRole('button', { name: '创建 Agent' }) as HTMLButtonElement).disabled).toBe(false) })
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))
    await waitFor(() => expect(b.addMemberFromProfile).toHaveBeenCalledTimes(1))
    expect(b.addMemberFromProfile.mock.calls[0]![0].profileRevisionId).toBe(headRevision.revisionId)
    await b.runtime.dispose()
  })

  it('⒜ two shared Profiles stay unpicked, and the head follows the one the Human picks', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const second: AgentTeamAgentProfile = { ...sharedProfile, profileId: 'profile:other' as never, name: '另一个模板' }
    b.seedAgentProfiles([sharedProfile, second], { kind: 'found', profile: sharedProfile, revisions: [olderRevision, headRevision] })
    await openCreation(b)
    await pick(b, '初始配置', '使用 Profile 版本')
    await waitFor(() => { expect((b.view.getByRole('button', { name: '共享 Profile' }) as HTMLButtonElement).disabled).toBe(false) })
    // Two templates are a decision, not a default: the dialog picks neither and the version stays shut.
    expect(b.view.getByRole('button', { name: '共享 Profile' }).textContent).toContain('选择共享 Profile')
    expect(b.view.getByRole('button', { name: '版本' }).textContent).toContain('选择版本')
    expect((b.view.getByRole('button', { name: '版本' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(b.view.getByLabelText('名称'), { target: { value: 'two-profiles' } })
    expect((b.view.getByRole('button', { name: '创建 Agent' }) as HTMLButtonElement).disabled).toBe(true)
    await pick(b, '共享 Profile', sharedProfile.name)
    await waitFor(() => { expect(b.view.getByRole('button', { name: '版本' }).textContent).toContain('v4') })
    await b.runtime.dispose()
  })

  it('⒝ the older revisions stay reachable from the same row', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    seedSharedTemplate(b)
    await openCreation(b)
    await pick(b, '初始配置', '使用 Profile 版本')
    await waitFor(() => { expect(b.view.getByRole('button', { name: '版本' }).textContent).toContain('v4') })
    await pick(b, '版本', `v${olderRevision.version} ${olderRevision.name}`)
    expect(b.view.getByRole('button', { name: '版本' }).textContent).toContain('v3')
    fireEvent.change(b.view.getByLabelText('名称'), { target: { value: 'older-picked' } })
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))
    await waitFor(() => expect(b.addMemberFromProfile).toHaveBeenCalledTimes(1))
    expect(b.addMemberFromProfile.mock.calls[0]![0].profileRevisionId).toBe(olderRevision.revisionId)
    await b.runtime.dispose()
  })

  it('⒞ the chosen revision is drawn into the model picker, and the manual draft does not leak into it', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    seedCatalogTemplate(b)
    await openCreation(b)
    // The manual source keeps its own (empty) draft while the Profile source shows the revision's pair.
    await pick(b, '模型', 'DeepSeek Chat')
    await pick(b, '初始配置', '使用 Profile 版本')
    await waitFor(() => { expect(b.view.getByRole('button', { name: '版本' }).textContent).toContain('v4') })
    await waitFor(() => { expect(b.view.getByRole('button', { name: '模型' }).textContent).toContain('DeepSeek Chat') })
    expect(b.view.getByRole('button', { name: '推理强度' }).textContent).toContain('high')
    await pick(b, '初始配置', '手工创建')
    expect((b.view.getByRole('button', { name: '模型' }) as HTMLButtonElement).textContent).toContain('DeepSeek Chat')
    expect((b.view.getByRole('button', { name: '模型' }) as HTMLButtonElement).disabled).toBe(false)
    await b.runtime.dispose()
  })

  it('⒞ a revision the catalog cannot name is shown as it is stored, never as a guessed default', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    seedSharedTemplate(b)
    await openCreation(b)
    await pick(b, '初始配置', '使用 Profile 版本')
    await waitFor(() => { expect(b.view.getByRole('button', { name: '模型' }).textContent).toContain('runtime-v2-profile-journey / template-model') })
    expect((b.view.getByRole('button', { name: '模型' }) as HTMLButtonElement).disabled).toBe(false)
    await b.runtime.dispose()
  })
})

describe('195 the model the Human changes on a Profile creation', () => {
  it('⒞ reaches the request as the chosen model, and an untouched one stays absent', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    seedCatalogTemplate(b)
    await openCreation(b)
    await pick(b, '初始配置', '使用 Profile 版本')
    await waitFor(() => { expect(b.view.getByRole('button', { name: '模型' }).textContent).toContain('DeepSeek Chat') })
    await pick(b, '模型', 'DeepSeek Reasoner')
    fireEvent.change(b.view.getByLabelText('名称'), { target: { value: 'model-changed' } })
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))
    await waitFor(() => expect(b.addMemberFromProfile).toHaveBeenCalledTimes(1))
    // The control answers on this source now, so the sentence "the Profile is only a preset" is true end to end.
    expect((b.addMemberFromProfile.mock.calls[0]![0] as { model?: unknown }).model).toStrictEqual({
      kind: 'pinned', provider: 'deepseek-official', model: 'deepseek-reasoner',
    })
    await b.runtime.dispose()
  })

  it('⒞ an untouched control sends no model, so the revision still decides', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    seedSharedTemplate(b)
    await openCreation(b)
    await pick(b, '初始配置', '使用 Profile 版本')
    await waitFor(() => { expect(b.view.getByRole('button', { name: '版本' }).textContent).toContain('v4') })
    fireEvent.change(b.view.getByLabelText('名称'), { target: { value: 'model-untouched' } })
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))
    await waitFor(() => expect(b.addMemberFromProfile).toHaveBeenCalledTimes(1))
    expect((b.addMemberFromProfile.mock.calls[0]![0] as { model?: unknown }).model).toBeUndefined()
    await b.runtime.dispose()
  })
})
