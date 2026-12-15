// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'
import { memberCatalogView, memberExecutionView } from '../src/client/memberExecution.ts'
import { en, zh } from '../src/client/locales.ts'

/** 0.1.7 selection read: the conversation follows the session holding the workspace service's `mainView` reference. */
function mainViewSessionId(b: Awaited<ReturnType<typeof runtimeWithTeam>>): string | undefined {
  return Object.values(b.runtime.sessions.list.getSnapshot().byId).find(session => (session.retainedBy.mainView ?? 0) > 0)?.id
}

const recoveryMembers = (view: { container: HTMLElement }): string[] =>
  [...view.container.querySelectorAll('[data-execution-recovery]')].map(block => block.getAttribute('data-recovery-member') ?? '')
const blockOf = (view: { container: HTMLElement }, memberId: string): HTMLElement => {
  const block = [...view.container.querySelectorAll('[data-execution-recovery]')]
    .find(element => element.getAttribute('data-recovery-member') === memberId) as HTMLElement | undefined
  if (block === undefined) throw new Error(`no recovery block for ${memberId}`)
  return block
}
// The block also carries each reason's technical-detail disclosure, so the actions are addressed as their own set.
const actionsOf = (block: HTMLElement): HTMLElement => block.querySelector('[data-recovery-actions]') as HTMLElement
const retryButton = (block: HTMLElement): HTMLElement => actionsOf(block).querySelectorAll('button')[0] as HTMLElement

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

describe('Team agent surfaces', () => {
  it('imports a global Member without copying it, retries the same join, and withdraws only here', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w2' })
    await b.view.findByText('builder')
    const trigger = b.view.getByRole('button', { name: '添加 Agent' })
    fireEvent.click(trigger)
    fireEvent.click(b.view.getByRole('button', { name: '从其他 Workspace 引入' }))
    const dialog = await b.view.findByRole('dialog', { name: '添加 Agent' })
    const worker = (await within(dialog).findByText('@worker')).closest('[data-team-member-row]') as HTMLElement
    expect(within(dialog).getAllByRole('button', { name: '引入' })).toHaveLength(4)
    const held = Promise.withResolvers<Awaited<ReturnType<typeof b.joinWorkspace>>>()
    b.joinWorkspace.mockReturnValueOnce(held.promise)
    fireEvent.click(within(worker).getByRole('button', { name: '引入' }))
    expect(within(worker).getByRole('button', { name: '引入中…' }).hasAttribute('disabled')).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(b.view.getByRole('dialog', { name: '添加 Agent' })).toBeTruthy()
    held.resolve({ ok: false, error: { message: 'join connection lost' } } as never)
    expect((await within(dialog).findByRole('alert')).textContent).toContain('join connection lost')
    fireEvent.click(within(worker).getByRole('button', { name: '引入' }))
    await waitFor(() => expect(b.view.queryByRole('dialog')).toBeNull())
    expect(await b.view.findByText('worker')).toBeTruthy()
    expect(b.joinWorkspace).toHaveBeenLastCalledWith(expect.objectContaining({ memberId: 'member:worker', workspaceId: 'w2' }))
    expect(b.joinWorkspace.mock.calls[0]![0]).toEqual(b.joinWorkspace.mock.calls[1]![0])
    expect(b.addMember).not.toHaveBeenCalled()
    await waitFor(() => expect(document.activeElement).toBe(trigger))
    fireEvent.click(b.view.getByRole('button', { name: 'worker 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '从此 Workspace 撤回' }))
    const confirmation = await b.view.findByRole('dialog', { name: '撤回 worker？' })
    expect(confirmation.textContent).toContain('其他 Workspace 的工作')
    expect(b.leaveWorkspace).not.toHaveBeenCalled()
    fireEvent.click(within(confirmation).getByRole('button', { name: '从此 Workspace 撤回' }))
    await waitFor(() => expect(b.view.queryByText('worker')).toBeNull())
    expect(b.leaveWorkspace).toHaveBeenCalledWith(expect.objectContaining({ memberId: 'member:worker', workspaceId: 'w2' }))
    expect(b.archiveMember).not.toHaveBeenCalled()
    expect((await b.members({ workspaceId: 'w1' })).value.some(row => row.member.memberId === 'member:worker')).toBe(true)
    await b.runtime.dispose()
  })

  it('shows import loading, read failure with retry, and a truthful empty state', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    await b.view.findByText('builder')
    // Suspended Members are importable too: joining does not depend on
    // availability. The import roster shows them with their paused state.
    fireEvent.click(b.view.getByRole('button', { name: '添加 Agent' }))
    const suspended = { ...b.status('member:paused', 'w2', 'paused', 'unavailable'), workspaceIds: ['w2'] }
    Object.assign(suspended.member, { state: 'suspended' })
    b.members.mockResolvedValueOnce({ ok: true, value: [suspended] } as never)
    fireEvent.click(b.view.getByRole('button', { name: '从其他 Workspace 引入' }))
    const dialog = b.view.getByRole('dialog', { name: '添加 Agent' })
    expect(await within(dialog).findByText('@paused')).toBeTruthy()
    // The failure line replaces the roster without masquerading as empty.
    const held = Promise.withResolvers<Awaited<ReturnType<typeof b.members>>>()
    b.members.mockReturnValueOnce(held.promise)
    fireEvent.click(within(dialog).getByRole('button', { name: '创建 Agent' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '从其他 Workspace 引入' }))
    held.resolve({ ok: false, error: { message: 'catalog offline' } } as never)
    expect((await within(dialog).findByRole('alert')).textContent).toContain('catalog offline')
    expect(within(dialog).queryByText('没有可引入的 Agent。')).toBeNull()
    // Retry issues a fresh read: an empty catalog renders the true empty state.
    b.members.mockResolvedValueOnce({ ok: true, value: [] })
    fireEvent.click(within(dialog).getByRole('button', { name: '重试' }))
    expect(await within(dialog).findByText('没有可引入的 Agent。')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(b.view.queryByRole('dialog')).toBeNull())
    await b.runtime.dispose()
  })

  it('warns about other participations before global archive and preserves the dialog on failure', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    await b.joinWorkspace({ memberId: 'member:worker', workspaceId: 'w2' })
    await b.view.findByText('worker')
    fireEvent.click(b.view.getByRole('button', { name: 'worker 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '归档' }))
    const dialog = await b.view.findByRole('dialog', { name: '归档 Agent：worker' })
    expect(dialog.textContent).toContain('其他 1 个 Workspace')
    b.archiveMember.mockResolvedValueOnce({ ok: false, error: { message: 'archive offline' } } as never)
    fireEvent.click(within(dialog).getByRole('button', { name: '归档' }))
    expect((await within(dialog).findByRole('alert')).textContent).toContain('archive offline')
    fireEvent.click(within(dialog).getByRole('button', { name: '归档' }))
    await waitFor(() => expect(b.view.queryByText('worker')).toBeNull())
    expect(b.archiveMember.mock.calls[0]![0]).toEqual(b.archiveMember.mock.calls[1]![0])
    expect(b.leaveWorkspace).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('renders agent rows draggable with the saved personal order folded in', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    await waitFor(() => expect(b.view.container.querySelectorAll('[draggable="true"]').length).toBeGreaterThanOrEqual(4))
    const rows = b.view.container.querySelectorAll('[draggable="true"]')
    for (const row of rows) expect(row.querySelector('[class*="agentSelect"]')).not.toBeNull()
    await b.runtime.dispose()
  })

  it('enters Team with existing Workspaces and restores the shipped seats', async () => {
    const b = await runtimeWithTeam()
    expect(b.view.getByText('普通工作区')).toBeTruthy()
    // The conversation seat carries the shipped ConversationRoot; its
    // resident [data-composer-seat] node stands in for the old baseline text.
    expect(b.view.container.querySelector('[data-composer-seat]')).toBeTruthy()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await waitFor(() => expect(document.documentElement.dataset.agentTeamMode).toBe('team'))
    expect(mainViewSessionId(b)).toBe('ordinary-session')
    expect(await b.view.findByRole('heading', { name: '团队' })).toBeTruthy()
    // The Workspace name now stands on the first screen's own band as a sentence.
    expect(b.view.getByText('当前工作区：Alpha')).toBeTruthy()
    // The mode shadows the browser seat only: the shipped Settings row keeps the
    // footer in both modes, and the Team's own exit rides the browser seat.
    expect(b.view.getByText('设置')).toBeTruthy()
    const leaveTrigger = b.view.getByRole('button', { name: '对话' })
    expect(leaveTrigger.getAttribute('data-team-action')).toBe('leave')
    // The exit stands above the Inbox card, first in the browsing region.
    const browser = b.view.container.querySelector('[data-slot="sidebar.workspaces"]')!
    const browserRows = [...browser.querySelectorAll('button')]
    expect(browserRows.indexOf(leaveTrigger as HTMLButtonElement))
      .toBeLessThan(browserRows.findIndex(row => row.className.includes('inboxCard')))

    fireEvent.click(leaveTrigger)
    await waitFor(() => expect(document.documentElement.dataset.agentTeamMode).toBeUndefined())
    expect(await b.view.findByText('普通工作区')).toBeTruthy()
    expect(b.view.container.querySelector('[data-composer-seat]')).toBeTruthy()
    expect(await b.view.findByText('设置')).toBeTruthy()
    expect(mainViewSessionId(b)).toBe('ordinary-session')
    await b.runtime.dispose()
  })

  it('loads Workspace Agents and creates a durable Member without optimistic rows', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    expect(await b.view.findByRole('button', { name: /新建团队项目/ })).toBeTruthy()

    expect(await b.view.findByText('builder')).toBeTruthy()
    expect(b.view.getByRole('img', { name: '可用' })).toBeTruthy()
    expect(b.view.getByRole('img', { name: '工作中' })).toBeTruthy()
    expect(b.view.getByRole('img', { name: `错误: ${zh.blockerRuntime}` })).toBeTruthy()
    // The row's phrase is the class's own words, never the Host's mechanism detail.
    expect(b.view.getByRole('img', { name: `不可用: ${zh.blockerPresetTitle}` })).toBeTruthy()
    expect(b.members).toHaveBeenCalledWith({ workspaceId: 'w1' })

    const addAgentTrigger = b.view.getByRole('button', { name: '添加 Agent' })
    fireEvent.click(addAgentTrigger)
    expect(b.view.getByRole('dialog', { name: '添加 Agent' })).toBeTruthy()
    const agentName = b.view.getByLabelText('名称')
    await waitFor(() => expect(document.activeElement).toBe(agentName))
    fireEvent.change(agentName, { target: { value: 'reviewer' } })
    fireEvent.change(b.view.getByLabelText(/人设（可选）/), { target: { value: 'Reviews changes' } })
    expect(b.view.queryByRole('button', { name: /初始项目/ })).toBeNull()
    b.addMember.mockResolvedValueOnce({ ok: false, error: { message: 'connection lost' } } as never)
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))
    expect((await b.view.findByRole('alert')).textContent).toContain('connection lost')
    expect((b.view.getByLabelText('名称') as HTMLInputElement).value).toBe('reviewer')
    expect(b.view.queryByText('reviewer')).toBeNull()
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))

    expect(await b.view.findByText('reviewer')).toBeTruthy()
    expect(b.addMember).toHaveBeenLastCalledWith(expect.objectContaining({
      workspaceId: 'w1', projectRefs: [], handle: 'reviewer', description: 'Reviews changes', presetId: 'team-member',
    }))
    expect(b.addMember.mock.calls[0]![0].requestId).toBe(b.addMember.mock.calls[1]![0].requestId)
    await waitFor(() => expect(document.activeElement).toBe(addAgentTrigger))
    fireEvent.click(addAgentTrigger)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(b.view.queryByRole('dialog', { name: '添加 Agent' })).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(addAgentTrigger))
    await b.runtime.dispose()
  })

  it('creates an Agent with empty description, no Projects, and an optional model', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')
    fireEvent.click(b.view.getByRole('button', { name: '添加 Agent' }))
    fireEvent.change(b.view.getByLabelText('名称'), { target: { value: 'bare' } })
    // Description stays optional; the hint shows an example instead of saying so.
    expect(b.view.getByPlaceholderText('例如：负责后端接口与数据模型')).toBeTruthy()
    // Pick a model through the capped menu; pinning reveals the effort row.
    fireEvent.click(await b.view.findByRole('button', { name: '模型' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: 'DeepSeek Chat' }))
    fireEvent.click(b.view.getByRole('button', { name: /推理强度/ }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: 'high' }))
    // No Project picker exists at creation; Projects join later from the Project side.
    expect(b.view.queryByText('选择初始项目')).toBeNull()
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))
    expect(await b.view.findByText('bare')).toBeTruthy()
    expect(b.addMember).toHaveBeenLastCalledWith(expect.objectContaining({
      workspaceId: 'w1', handle: 'bare', description: '', presetId: 'team-member', projectRefs: [],
      model: { provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'high' },
    }))
    await b.runtime.dispose()
  })

  it('creates a Project atomically with selected available Members and manages committed membership', async () => {
    const b = await runtimeWithTeam()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    expect(await b.view.findByText('还没有项目')).toBeTruthy()
    fireEvent.click(b.view.getByRole('button', { name: '新建项目' }))
    fireEvent.change(b.view.getByLabelText('名称'), { target: { value: 'backend' } })
    fireEvent.change(b.view.getByLabelText(/说明/), { target: { value: 'API implementation' } })
    fireEvent.click(b.view.getByRole('button', { name: /初始成员/ }))
    const unavailable = await within(document.body).findByRole('menuitem', { name: /offline/ }) as HTMLButtonElement
    expect(unavailable.disabled).toBe(true)
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: /builder/ }))
    b.createProject.mockResolvedValueOnce({ ok: false, error: { message: 'connection lost' } } as never)
    fireEvent.click(b.view.getByRole('button', { name: '创建项目' }))
    expect((await b.view.findByRole('alert')).textContent).toContain('connection lost')
    fireEvent.click(b.view.getByRole('button', { name: '创建项目' }))

    expect(await b.view.findByText('# backend')).toBeTruthy()
    expect(b.createProject).toHaveBeenLastCalledWith(expect.objectContaining({
      workspaceId: 'w1', name: 'backend', description: 'API implementation', memberIds: ['member:builder'],
    }))
    expect(b.createProject.mock.calls[0]![0].requestId).toBe(b.createProject.mock.calls[1]![0].requestId)
    // Membership is derived from participation now, so a created Project has
    // no membership controls to drive.
    fireEvent.click(b.view.getByRole('button', { name: '# backend' }))
    expect(b.view.queryByRole('button', { name: '管理成员' })).toBeNull()
    await b.runtime.dispose()
  })

  it('renames Project display facts from the editor and refreshes the row', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    expect(await b.view.findByText('# engineering')).toBeTruthy()

    fireEvent.click(b.view.getByRole('button', { name: 'engineering 的操作' }))
    fireEvent.click(await b.view.findByRole('menuitem', { name: '编辑项目' }))
    const editor = b.view.getByRole('dialog', { name: '编辑项目' })
    // Save stays disabled until something actually changes.
    expect(((within(editor).getByRole('button', { name: '保存' }) as HTMLButtonElement)).disabled).toBe(true)
    fireEvent.change(within(editor).getByLabelText('名称'), { target: { value: 'platform' } })
    fireEvent.change(within(editor).getByLabelText(/说明/), { target: { value: 'Infrastructure work' } })
    fireEvent.click(within(editor).getByRole('button', { name: '保存' }))
    await waitFor(() => { expect(b.updateProject).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'w1', projectRef: 'project:engineering', name: 'platform', description: 'Infrastructure work',
    })) })
    // The committed rename rides the projection refresh, not an optimistic row edit.
    expect(await b.view.findByText('# platform')).toBeTruthy()
    expect(b.view.queryByText('# engineering')).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    await b.runtime.dispose()
  })

  async function openProjectEditor(b: Awaited<ReturnType<typeof runtimeWithTeam>>): Promise<HTMLElement> {
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    expect(await b.view.findByText('# engineering')).toBeTruthy()
    fireEvent.click(b.view.getByRole('button', { name: 'engineering 的操作' }))
    fireEvent.click(await b.view.findByRole('menuitem', { name: '编辑项目' }))
    return b.view.getByRole('dialog', { name: '编辑项目' })
  }

  it('grants and withdraws Agent owners non-optimistically beside the fixed Human owner', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const editor = await openProjectEditor(b)
    const owners = await within(editor).findByRole('group', { name: '负责人' })
    // The Human always owns the Project: named, marked, and without a remove control.
    expect(within(owners).getByText('human')).toBeTruthy()
    expect(within(owners).getByText('始终是负责人')).toBeTruthy()
    expect(within(owners).queryByRole('button', { name: /移除负责人/ })).toBeNull()
    expect(within(owners).queryByRole('button', { name: '移除负责人 @human' })).toBeNull()

    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const commit = b.addProjectOwner.getMockImplementation()!
    b.addProjectOwner.mockImplementationOnce(async request => { await gate; return commit(request) })
    fireEvent.click(within(owners).getByRole('button', { name: '添加负责人 @builder' }))
    await waitFor(() => { expect(b.addProjectOwner).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'w1', projectRef: 'project:engineering', memberId: 'member:builder', requestId: expect.any(String),
    })) })
    // Pending: every owner control is disabled and nothing has moved yet.
    expect((within(owners).getByRole('button', { name: '添加负责人 @worker' }) as HTMLButtonElement).disabled).toBe(true)
    expect(within(owners).queryByRole('button', { name: '移除负责人 @builder' })).toBeNull()
    release()
    const remove = await within(owners).findByRole('button', { name: '移除负责人 @builder' })
    expect(within(owners).queryByRole('button', { name: '添加负责人 @builder' })).toBeNull()

    fireEvent.click(remove)
    await waitFor(() => { expect(b.removeProjectOwner).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'w1', projectRef: 'project:engineering', memberId: 'member:builder',
    })) })
    expect(await within(owners).findByRole('button', { name: '添加负责人 @builder' })).toBeTruthy()
    expect(b.addProjectOwner.mock.calls[0]![0].requestId).not.toBe(b.removeProjectOwner.mock.calls[0]![0].requestId)
    fireEvent.keyDown(document, { key: 'Escape' })
    await b.runtime.dispose()
  })

  it('keeps a Host owner error visible and leaves the owners unchanged', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const editor = await openProjectEditor(b)
    const owners = await within(editor).findByRole('group', { name: '负责人' })
    b.failProjectOwnerWrite('Project owner write refused')
    fireEvent.click(within(owners).getByRole('button', { name: '添加负责人 @builder' }))
    expect((await within(owners).findByRole('alert')).textContent).toBe('Project owner write refused')
    expect(within(owners).queryByRole('button', { name: '移除负责人 @builder' })).toBeNull()
    expect((within(owners).getByRole('button', { name: '添加负责人 @builder' }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.keyDown(document, { key: 'Escape' })
    await b.runtime.dispose()
  })

  it('offers the same recovery entry on a notification-stopped Member that still reports available or working', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    b.members.mockImplementation(async () => ({ ok: true, value: [
      b.status('member:healthy', 'w1', 'healthy', 'available'),
      // A stopped automatic notification retry with the Member otherwise
      // healthy: the diagnostic rides the row, the presence stays available
      // or working, and the same explicit recovery entry reaches it.
      b.status('member:stopped-flush', 'w1', 'stopped-flush', 'available',
        { class: 'notification-stopped', detail: 'flush: flush confirmed no durability listener: queued notices are not durable' }),
      b.status('member:stopped-read', 'w1', 'stopped-read', 'working',
        { class: 'notification-stopped', detail: 'recovery-read: the stored Session could not be read (corrupt)' }),
    ] }))
    b.publishProjectUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('healthy')

    // The entry is the row's own block, and only the two stopped addresses carry one.
    expect(recoveryMembers(b.view)).toEqual(['member:stopped-flush', 'member:stopped-read'])
    // Both stopped Members — available and working — offer it, and the one
    // button in each routes through the same Host remote the error rows use.
    for (const handle of ['stopped-flush', 'stopped-read']) {
      const block = blockOf(b.view, `member:${handle}`)
      expect(within(actionsOf(block)).getAllByRole('button')).toHaveLength(1)
      fireEvent.click(retryButton(block))
      await waitFor(() => {
        expect(b.recoverMember).toHaveBeenCalledWith(expect.objectContaining({ memberId: `member:${handle}` }))
      })
      b.recoverMember.mockClear()
    }
    await b.runtime.dispose()
  })

  it('offers 恢复 and 重启 in the row menu only where they apply and routes both through the Host remote', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')

    // A healthy Member's menu carries only the editor entry.
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    const healthyMenu = await within(document.body).findByRole('menu')
    expect(within(healthyMenu).getByRole('menuitem', { name: '编辑 Agent' })).toBeTruthy()
    expect(within(healthyMenu).queryAllByRole('menuitem', { name: '在此 Workspace 启动' })).toEqual([])
    // The recovery entry is the row's block, never a menu item: this Member has none.
    expect(recoveryMembers(b.view)).not.toContain('member:builder')
    // One menu at a time, so each read below belongs to a named Member instead of to whichever menu is still mounted.
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => { expect(within(document.body).queryAllByRole('menu')).toEqual([]) })
    // Pin the fixture the recovery menu is read from: `active` availability with an `error` presence is the shape
    // the Host reports for a route-paused Member. That equivalence is a Host fact — this client test cannot prove it.
    const pausedShape = (await b.members({ workspaceId: 'w1' })).value.find(row => row.member.memberId === 'member:failed')
    expect({ availability: pausedShape?.availability, presence: pausedShape?.presence }).toEqual({ availability: 'active', presence: 'error' })
    // The error Member additionally gets the recovery entry, and the row menu no longer carries one: the block is
    // the only door to the same remote. The unavailable Member below is the control where it must also appear.
    expect(recoveryMembers(b.view)).toContain('member:failed')
    fireEvent.click(retryButton(blockOf(b.view, 'member:failed')))
    await waitFor(() => {
      expect(b.recoverMember).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', memberId: 'member:failed' }))
    })
    // The unavailable Member gets the restart entry for a failed activation, and an address that never started here
    // gets its own word: never "restart", which claims a previous run that row never had. Both assertions ride one
    // cell, so the entry cannot drift onto a row it does not describe.
    expect(recoveryMembers(b.view)).toContain('member:offline')
    expect(within(actionsOf(blockOf(b.view, 'member:offline'))).getAllByRole('button')).toHaveLength(1)
    fireEvent.click(retryButton(blockOf(b.view, 'member:offline')))
    await waitFor(() => {
      expect(b.recoverMember).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', memberId: 'member:offline' }))
    })
    // A not-started address is the shape a joined second Workspace reports, and it comes in two forms the shared
    // fixture cannot express: A1 (no failure yet — the entry this card adds) and A2 (an activation already refused —
    // the recovery entry that already exists). Views stay mutable so every refusal shape below comes from the same
    // override; each row clears `sessions` (a row still carrying one would draw the session button and fake the
    // openable premise) and keeps `workspaceIds` (the roster read filters on it).
    type RowView = { availability: string, presence: string, diagnostic?: { class: string, detail: string } }
    let freshView: RowView = { availability: 'not-started', presence: 'unavailable' }
    let offlineView: RowView = { availability: 'unavailable', presence: 'unavailable', diagnostic: { class: 'preset-composition', detail: 'preset missing' } }
    let offlineMissing = false
    const attemptedView: RowView = { availability: 'not-started', presence: 'error', diagnostic: { class: 'activation', detail: 'activation is unavailable: no routable model' } }
    const baseRoster = (await b.members({ workspaceId: 'w1' })).value
    const freshBase = b.status('member:fresh', 'w1', 'fresh', 'unavailable') as (typeof baseRoster)[number]
    const attemptedBase = b.status('member:attempted', 'w1', 'attempted', 'error', { class: 'activation', detail: 'activation is unavailable: no routable model' }) as (typeof baseRoster)[number]
    const offlineBase = baseRoster.find(entry => entry.member.memberId === 'member:offline')!
    const rowFrom = (base: (typeof baseRoster)[number], view: RowView) => ({
      ...base,
      sessions: [] as [],
      availability: view.availability,
      presence: view.presence,
      execution: {
        workspaceId: base.member.workspaceId,
        started: view.availability !== 'not-started',
        availability: view.availability,
        presence: view.presence,
        ...(view.diagnostic === undefined ? {} : { diagnostic: view.diagnostic }),
        // The Host derives the entry from the address's own facts: an address that never started has no Binding and so
        // no strategy, while one that failed keeps the strategy its base row carried. Dropping it here would test a
        // shape the Host never sends.
        ...(view.availability === 'not-started' ? {} : base.execution?.strategy === undefined ? {} : { strategy: base.execution.strategy }),
      },
    })
    b.members.mockImplementation((async ({ workspaceId }: { workspaceId?: string }) => {
      const rows = [
        rowFrom(freshBase, freshView),
        rowFrom(attemptedBase, attemptedView),
        ...baseRoster.filter(entry => entry.member.memberId !== 'member:offline'),
        ...(offlineMissing ? [] : [rowFrom(offlineBase, offlineView)]),
      ]
      return { ok: true as const, value: rows.filter(entry => workspaceId === undefined || entry.workspaceIds.includes(workspaceId)) }
    }) as typeof b.members)
    b.publishWorkspaceUpdate()
    await b.view.findByText('fresh')
    // The premise is asserted before the entry rides on it: A1 and A2 share `availability`, and only `presence`
    // tells them apart.
    expect({ availability: freshView.availability, presence: freshView.presence }).toEqual({ availability: 'not-started', presence: 'unavailable' })
    // A1: the new entry under its own word, with neither operator word on the row.
    fireEvent.click(b.view.getByRole('button', { name: 'fresh 的操作' }))
    const freshMenu = await within(document.body).findByRole('menu')
    expect(within(freshMenu).getByRole('menuitem', { name: '在此 Workspace 启动' })).toBeTruthy()
    expect(within(freshMenu).queryAllByRole('menuitem', { name: '重启' })).toEqual([])
    expect(within(freshMenu).queryAllByRole('menuitem', { name: '恢复' })).toEqual([])
    fireEvent.click(within(freshMenu).getByRole('menuitem', { name: '在此 Workspace 启动' }))
    await waitFor(() => {
      expect(b.recoverMember).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', memberId: 'member:fresh' }))
    })
    // 6a: the start's refusal names the start, in the not-started shape it just landed in.
    await waitFor(() => { expect(b.view.getByText('启动已执行，该址仍不可用：不可用')).toBeTruthy() })
    // A2: the recovery entry this row already had — the new entry must not ride on it.
    fireEvent.click(b.view.getByRole('button', { name: 'attempted 的操作' }))
    const attemptedMenu = await within(document.body).findByRole('menu')
    expect(recoveryMembers(b.view)).toContain('member:attempted')
    expect(within(attemptedMenu).queryAllByRole('menuitem', { name: '在此 Workspace 启动' })).toEqual([])
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => { expect(within(document.body).queryAllByRole('menu')).toEqual([]) })
    // 6b: the operator's word on a row that lands not-started says nothing. That is master's semantic, and it is the
    // half a wide condition would break: an address that ran cannot return to not-started, so "restart ran, still
    // unavailable" describes a failure that only exists if the start's extra shape leaks onto restart. 6a is the
    // positive control — same landing shape, other word, and it speaks.
    b.recoverMember.mockImplementationOnce(async () => {
      offlineView = { availability: 'not-started', presence: 'unavailable' }
      return { ok: true as const, value: { status: rowFrom(offlineBase, offlineView) } } as never
    })
    const readsBefore6b = b.members.mock.calls.length
    fireEvent.click(retryButton(blockOf(b.view, 'member:offline')))
    // The landing is asserted before the silence, so "no alert" cannot be a panel that never re-read: the row has to
    // have become the not-started one (its menu carries the start word and no longer the operator's) first.
    await waitFor(() => { expect(b.members.mock.calls.length).toBeGreaterThan(readsBefore6b) })
    await new Promise(resolve => setTimeout(resolve, 30))
    fireEvent.click(b.view.getByRole('button', { name: 'offline 的操作' }))
    const offlineLanded = await within(document.body).findByRole('menu')
    expect(within(offlineLanded).queryAllByRole('menuitem', { name: '在此 Workspace 启动' })).toHaveLength(1)
    expect(within(offlineLanded).queryAllByRole('menuitem', { name: '重启' })).toEqual([])
    expect(b.view.queryByText('重启已执行，成员仍不可用：不可用')).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => { expect(within(document.body).queryAllByRole('menu')).toEqual([]) })
    // 6c: the other refusal shape — the address ends unavailable under its own Binding — reports the start wording
    // too, so the wide leg cannot go quiet without a red. The row still reads not-started when the entry is clicked;
    // the shape lands with the refresh that click triggers, which is the only order a real refusal can happen in.
    b.recoverMember.mockImplementationOnce(async () => {
      freshView = { availability: 'unavailable', presence: 'unavailable', diagnostic: { class: 'preset-composition', detail: 'preset missing' } }
      return { ok: true as const, value: { status: rowFrom(freshBase, freshView) } } as never
    })
    fireEvent.click(b.view.getByRole('button', { name: 'fresh 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '在此 Workspace 启动' }))
    await waitFor(() => { expect(b.view.getByText(zh.startAgentStillUnavailable.replace('{diagnostic}', zh.blockerPresetTitle))).toBeTruthy() })
    // 6d: a transport rejection under the start word reports the start failure line, not the operator's. The row is
    // put back to its unstarted shape first — the entry only exists there — and the panel re-reads it. That re-read
    // does not clear 6c's notice (a row's alert is replaced by its next attempt, not by a fresh view), so the check
    // that the old wording is gone rides *after* this attempt: it proves replacement instead of assuming a reset.
    freshView = { availability: 'not-started', presence: 'unavailable' }
    const readsBefore = b.members.mock.calls.length
    b.publishWorkspaceUpdate()
    await waitFor(() => { expect(b.members.mock.calls.length).toBeGreaterThan(readsBefore) })
    b.recoverMember.mockRejectedValueOnce(new Error('connection lost'))
    fireEvent.click(b.view.getByRole('button', { name: 'fresh 的操作' }))
    const retryEntry = await within(document.body).findByRole('menuitem', { name: '在此 Workspace 启动' })
    fireEvent.click(retryEntry)
    await waitFor(() => { expect(b.view.getByText('启动执行失败：connection lost')).toBeTruthy() })
    expect(b.view.queryByText(zh.startAgentStillUnavailable.replace('{diagnostic}', zh.blockerPresetTitle))).toBeNull()
    await b.runtime.dispose()
  })

  it('retires the manual clear-context action and follows a Member rollover exactly once', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')

    // The manual clear-context row action is retired: the Host recycles a
    // generation at the wake boundary, and every row menu — available,
    // working, error, unavailable — omits the entry entirely.
    for (const handle of ['builder', 'worker', 'failed', 'offline']) {
      fireEvent.click(b.view.getByRole('button', { name: `${handle} 的操作` }))
      const menu = await within(document.body).findByRole('menu')
      expect(within(menu).queryByRole('menuitem', { name: '从全新上下文开始' })).toBeNull()
      fireEvent.keyDown(document, { key: 'Escape' })
    }

    b.publishProjectUpdate()
    await new Promise(resolve => setTimeout(resolve, 30))
    b.members.mockImplementation(async () => ({ ok: true, value: [
      b.status('member:builder', 'w1', 'builder', 'available'),
    ].map(entry => ({ ...entry, member: { ...entry.member, sessionId: 'session:builder-next' },
      sessions: [{ workspaceId: 'w1', sessionId: 'session:builder-next', state: 'active' as const, started: true }] })) }))
    b.publishProjectUpdate()
    await waitFor(() => { expect(b.view.queryByRole('button', { name: '打开 worker 的会话' })).toBeNull() }, { timeout: 3000 })
    expect(b.openSession.mock.calls.some(([id]) => String(id).includes('builder-next'))).toBe(false)

    await b.runtime.sessions.add({ id: 'session:builder-next' as never, summary: { title: 'builder', cwd: '/work/alpha' } } as never)
    fireEvent.click(b.view.getByRole('button', { name: '打开 builder 的会话' }))
    await waitFor(() => {
      expect(b.view.getByRole('button', { name: '打开 builder 的会话' }).getAttribute('aria-current')).toBe('page')
    })
    const opened = b.openSession.mock.calls.length

    b.members.mockImplementation(async () => ({ ok: true, value: [
      { ...b.status('member:builder', 'w1', 'builder', 'unavailable', { class: 'rollover', detail: 'context rollover in progress' }), member: { ...b.status('member:builder', 'w1', 'builder', 'unavailable').member, sessionId: 'session:builder-next-2' },
        sessions: [{ workspaceId: 'w1', sessionId: 'session:builder-next-2', state: 'active' as const, started: true }] },
    ] }))
    b.publishProjectUpdate()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(b.openSession.mock.calls.length).toBe(opened)

    fireEvent.click(b.view.getByRole('button', { name: '# engineering' }))
    await waitFor(() => { expect(b.view.getByRole('button', { name: '打开 builder 的会话' }).getAttribute('aria-current')).toBe(null) })
    b.members.mockImplementation(async () => ({ ok: true, value: [
      b.status('member:builder', 'w1', 'builder', 'available'),
    ].map(entry => ({ ...entry, member: { ...entry.member, sessionId: 'session:builder-next-2' },
      sessions: [{ workspaceId: 'w1', sessionId: 'session:builder-next-2', state: 'active' as const, started: true }] })) }))
    b.publishProjectUpdate()
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(b.openSession.mock.calls.filter(([id]) => String(id).includes('builder-next-2')).length).toBe(0)

    await b.runtime.sessions.add({ id: 'session:builder-next-2' as never, summary: { title: 'builder', cwd: '/work/alpha' } } as never)
    fireEvent.click(b.view.getByRole('button', { name: '打开 builder 的会话' }))
    await waitFor(() => {
      expect(b.openSession.mock.calls.filter(([id]) => String(id).includes('builder-next-2')).length).toBe(1)
    })
    await b.runtime.dispose()
  })

  it('shows a row without an open action in a Workspace that Member has not started', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w2' })
    // One Member, two participations, one Binding: the Host projects a Session row for the origin Workspace only.
    const inBoth = { ...b.status('member:builder', 'w1', 'builder', 'available'), workspaceIds: ['w1', 'w2'] }
    b.members.mockImplementation(async ({ workspaceId }: { workspaceId?: string }) => ({
      ok: true,
      value: workspaceId === undefined || workspaceId === 'w1' || workspaceId === 'w2' ? [inBoth] : [],
    }))
    expect(await b.view.findByText('builder')).toBeTruthy()
    // The row is still there and still readable, but it offers no action that cannot resolve, and it says why.
    expect(b.view.queryByRole('button', { name: '打开 builder 的会话' })).toBeNull()
    expect(b.view.getByText('尚未在此 Workspace 开始')).toBeTruthy()
    // The row menu keeps working, so the row is not a dead end.
    expect(b.view.getByRole('button', { name: 'builder 的操作' })).toBeTruthy()
    fireEvent.click(b.view.getByText('builder'))
    expect(b.openSession).not.toHaveBeenCalled()
    // The origin Workspace still opens its own Session through the same row.
    b.members.mockImplementation(async ({ workspaceId }: { workspaceId?: string }) => ({
      ok: true, value: workspaceId === undefined || workspaceId === 'w1' ? [b.status('member:builder', 'w1', 'builder', 'available')] : [],
    }))
    fireEvent.click(b.view.getByRole('button', { name: '工作区，Beta' }))
    await waitFor(() => { fireEvent.click(within(document.body).getByRole('menuitem', { name: 'Alpha' })) })
    fireEvent.click(await b.view.findByRole('button', { name: '打开 builder 的会话' }))
    await waitFor(() => { expect(b.openSession).toHaveBeenCalledWith('session:member:builder') })
    await b.runtime.dispose()
  })

  it('shows a genuinely global state in a Workspace with no Session, and never another address\u2019s failure', async () => {
    // The old example leaned on the origin aggregate to paint A's runtime failure onto B. That aggregate is exactly
    // what this card removes, so the case is kept with its two halves separated: a real global state still reaches B,
    // and a failure that belongs to A never does.
    const suspended = (b: Awaited<ReturnType<typeof runtimeWithTeam>>) => ({
      ...b.status('member:builder', 'w1', 'builder', 'unavailable'),
      member: { ...b.status('member:builder', 'w1', 'builder', 'unavailable').member, state: 'suspended' as const },
      availability: 'suspended' as const,
      capabilityState: 'pending' as const,
      workspaceIds: ['w1', 'w2'],
    })
    const beta = await runtimeWithTeam({ mode: 'team', workspaceId: 'w2' })
    beta.members.mockImplementation(async () => ({ ok: true, value: [suspended(beta)] }))
    expect(await beta.view.findByText('builder')).toBeTruthy()
    // The global state is named here, and the row offers no Session it does not have.
    expect(beta.view.getByRole('img', { name: /暂停|不可用/ })).toBeTruthy()
    expect(beta.view.getByText('尚未在此 Workspace 开始')).toBeTruthy()
    // Half one's own knife: the Client has no separate word for a suspended Member, so the state that must survive
    // is the projection's own — `suspended`, not the not-started shape a dropped lifecycle branch would produce.
    expect(memberExecutionView(suspended(beta) as never, 'w2' as never).availability).toBe('suspended')
    await beta.runtime.dispose()

    // A's own runtime failure, read from B: the row must not borrow it, and B must not claim A's Session.
    const failing = (b: Awaited<ReturnType<typeof runtimeWithTeam>>) => ({
      ...b.status('member:builder', 'w1', 'builder', 'error', { class: 'runtime', detail: 'model failed' }),
      workspaceIds: ['w1', 'w2'],
    })
    const elsewhere = await runtimeWithTeam({ mode: 'team', workspaceId: 'w2' })
    elsewhere.members.mockImplementation(async () => ({ ok: true, value: [failing(elsewhere)] }))
    expect(await elsewhere.view.findByText('builder')).toBeTruthy()
    expect(elsewhere.view.queryByRole('img', { name: `错误: ${zh.blockerRuntime}` }), 'B never borrows A\u2019s failure').toBeNull()
    // Half two's own knife: the same read must carry no diagnostic at all, not merely fail to print one.
    expect(memberExecutionView(failing(elsewhere) as never, 'w2' as never).diagnostic).toBeUndefined()
    expect(elsewhere.view.getByText('尚未在此 Workspace 开始')).toBeTruthy()
    await elsewhere.runtime.dispose()
  })

  it('names where a failure happened only when the projection can prove it', async () => {
    // One Member failing in another Workspace's Session; read once where it did not fail, once where it did.
    const elsewhere = (b: Awaited<ReturnType<typeof runtimeWithTeam>>) => ({
      ...b.status('member:builder', 'w1', 'builder', 'error', { class: 'activation', detail: 'session unreadable', sessionId: 'session:builder-in-beta' } as never),
      workspaceIds: ['w1', 'w2'],
      sessions: [
        { workspaceId: 'w1', sessionId: 'session:member:builder', state: 'active' as const, started: true },
        { workspaceId: 'w2', sessionId: 'session:builder-in-beta', state: 'active' as const, started: true },
      ],
    })
    const alpha = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    alpha.members.mockImplementation(async () => ({ ok: true, value: [elsewhere(alpha)] }))
    expect(await alpha.view.findByText('builder')).toBeTruthy()
    // Both links are projected, so the row can place the failure: it says which Workspace's Session failed.
    expect(alpha.view.getByText('错误在另一个 Workspace 的会话里')).toBeTruthy()
    await alpha.runtime.dispose()
    const beta = await runtimeWithTeam({ mode: 'team', workspaceId: 'w2' })
    beta.members.mockImplementation(async () => ({ ok: true, value: [elsewhere(beta)] }))
    expect(await beta.view.findByText('builder')).toBeTruthy()
    // Read where it failed: no qualifier, because the failure is this Workspace's own Session.
    expect(beta.view.queryByText('错误在另一个 Workspace 的会话里')).toBeNull()
    await beta.runtime.dispose()
  })

  it('invents no location for a failure that names none, or names one no Workspace claims', async () => {
    for (const sessionId of [undefined, 'session:nobody-claims-it']) {
      const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
      b.members.mockImplementation(async () => ({ ok: true, value: [{
        ...b.status('member:builder', 'w1', 'builder', 'error', { class: 'runtime', detail: 'model failed', ...(sessionId === undefined ? {} : { sessionId }) } as never),
        workspaceIds: ['w1', 'w2'],
        sessions: [{ workspaceId: 'w1', sessionId: 'session:member:builder', state: 'active' as const, started: true }],
      }] }))
      expect(await b.view.findByText('builder')).toBeTruthy()
      // The failure itself is still shown; only the location stays unsaid.
      expect(b.view.getByRole('img', { name: `错误: ${zh.blockerRuntime}` })).toBeTruthy()
      expect(b.view.queryByText('错误在另一个 Workspace 的会话里')).toBeNull()
      await b.runtime.dispose()
    }
  })

  it('reports what a Session reset discarded from the projection, with the same number after a refresh', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    const reset = (count: number, liveBefore: boolean, switched = true) => ({
      ...b.status('member:builder', 'w1', 'builder', 'available'),
      execution: {
        ...b.status('member:builder', 'w1', 'builder', 'available').execution,
        workspaceId: 'w1',
        lastReset: { sessionId: 'session:builder-next', droppedInputCount: count, liveBefore, switched },
      },
    })
    b.members.mockImplementation(async () => ({ ok: true, value: [reset(2, true)] }))
    expect(await b.view.findByText('已换成新会话，丢弃 2 条没发出的输入')).toBeTruthy()
    const sentence = b.view.container.querySelector('[data-session-reset]') as HTMLElement
    expect(sentence.getAttribute('data-session-reset')).toBe('switched')
    // A refresh installs the same projection: both the sentence and its number survive it.
    b.publishProjectUpdate()
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(b.view.container.querySelector('[data-session-reset-dropped]')?.getAttribute('data-session-reset-dropped')).toBe('2')
    // The number is the projection's: a different one is reported, not a word this row writes for itself.
    b.members.mockImplementation(async () => ({ ok: true, value: [reset(3, true)] }))
    b.publishProjectUpdate()
    await waitFor(() => expect(b.view.container.querySelector('[data-session-reset-dropped]')?.getAttribute('data-session-reset-dropped')).toBe('3'))
    // A recorded switch with nothing dropped keeps its sentence but loses the number: the user still needs to know
    // the Session under this row is a new one, and zero is a count nobody asked for.
    b.members.mockImplementation(async () => ({ ok: true, value: [reset(0, false)] }))
    b.publishProjectUpdate()
    expect(await b.view.findByText('已拉起新会话')).toBeTruthy()
    expect(b.view.container.querySelector('[data-session-reset-dropped]')?.getAttribute('data-session-reset-dropped')).toBe('0')
    b.members.mockImplementation(async () => ({ ok: true, value: [reset(1, false)] }))
    b.publishProjectUpdate()
    expect(await b.view.findByText('已拉起新会话（丢弃 1 条没发出的输入）')).toBeTruthy()
    // A switch that refused still owes the count: the row says the switch did not happen, not that nothing was lost.
    b.members.mockImplementation(async () => ({ ok: true, value: [reset(2, true, false)] }))
    b.publishProjectUpdate()
    expect(await b.view.findByText('这次没能启动新会话，已丢弃 2 条没发出的输入；可以再点一次。')).toBeTruthy()
    expect(b.view.container.querySelector('[data-session-reset]')?.getAttribute('data-session-reset')).toBe('refused')
    await b.runtime.dispose()
  })

  it('follows a Session swap only in the Workspace whose Session the seat shows', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')
    for (const id of ['session:member:builder', 'session:builder-in-beta', 'session:builder-in-beta-next', 'session:builder-in-alpha-next']) {
      await b.runtime.sessions.add({ id: id as never, summary: { title: 'builder', cwd: '/work/alpha' } } as never)
    }
    fireEvent.click(b.view.getByRole('button', { name: '打开 builder 的会话' }))
    await waitFor(() => { expect(b.view.getByRole('button', { name: '打开 builder 的会话' }).getAttribute('aria-current')).toBe('page') })
    const opened = b.openSession.mock.calls.length
    const twoWorkspaces = (alphaSessionId: string, betaSessionId: string) => ({
      ...b.status('member:builder', 'w1', 'builder', 'available'), workspaceIds: ['w1', 'w2'],
      sessions: [
        { workspaceId: 'w1', sessionId: alphaSessionId, state: 'active' as const, started: true },
        { workspaceId: 'w2', sessionId: betaSessionId, state: 'active' as const, started: true },
      ],
    })
    b.members.mockImplementation(async () => ({ ok: true, value: [twoWorkspaces('session:member:builder', 'session:builder-in-beta')] }))
    b.publishProjectUpdate()
    await new Promise(resolve => setTimeout(resolve, 30))
    // The other Workspace's Session moves on: the page the user is reading in this one must not move with it.
    b.members.mockImplementation(async () => ({ ok: true, value: [twoWorkspaces('session:member:builder', 'session:builder-in-beta-next')] }))
    b.publishProjectUpdate()
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(b.openSession.mock.calls.length).toBe(opened)
    // The seat's own Workspace swaps: the page follows that exactly once.
    b.members.mockImplementation(async () => ({ ok: true, value: [twoWorkspaces('session:builder-in-alpha-next', 'session:builder-in-beta-next')] }))
    b.publishProjectUpdate()
    await waitFor(() => { expect(b.openSession.mock.calls.filter(([id]) => String(id) === 'session:builder-in-alpha-next').length).toBe(1) })
    b.publishProjectUpdate()
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(b.openSession.mock.calls.filter(([id]) => String(id) === 'session:builder-in-alpha-next').length).toBe(1)
    await b.runtime.dispose()
  })

  it('edits Agent identity and pins a Member model through the editor', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')

    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await b.view.findByRole('menuitem', { name: '编辑 Agent' }))
    const editor = b.view.getByRole('dialog', { name: /成员详情/ })
    expect(editor.getAttribute('aria-label')).toMatch(/ · @[^ ]+$/)
    // The Host catalog arrives session-independently; the picker rides the
    // shared Menu primitive with the default entry leading each open.
    const modelTrigger = await within(editor).findByRole('button', { name: '模型' })
    await waitFor(() => { expect(modelTrigger.textContent).toContain('跟随全局默认') })
    fireEvent.click(modelTrigger)
    const modelMenu = within(document.body).getByRole('menu')
    expect(within(modelMenu).getByText('DeepSeek')).toBeTruthy()
    fireEvent.click(within(modelMenu).getByRole('menuitem', { name: 'DeepSeek Reasoner' }))
    await waitFor(() => { expect(modelTrigger.textContent).toContain('DeepSeek Reasoner') })
    fireEvent.change(within(editor).getByLabelText('名称'), { target: { value: 'architect' } })
    fireEvent.change(within(editor).getByLabelText(/人设（可选）/), { target: { value: 'System design owner' } })
    fireEvent.click(within(editor).getByRole('button', { name: '保存' }))
    // The target travels on the narrow interface, so the member update that follows carries the identity only.
    await waitFor(() => { expect(b.submitMemberModelTarget).toHaveBeenCalledWith(expect.objectContaining({
      memberId: 'member:builder', model: { provider: 'deepseek-official', model: 'deepseek-reasoner' },
    })) })
    await waitFor(() => { expect(b.updateMember).toHaveBeenCalledWith(expect.objectContaining({
      memberId: 'member:builder', handle: 'architect', description: 'System design owner',
    })) })
    expect('model' in (b.updateMember.mock.calls.at(-1)?.[0] as Record<string, unknown>)).toBe(false)
    // The renamed handle reaches the roster through the refreshed projection.
    expect(await b.view.findByText('architect')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    await b.runtime.dispose()
  })

  it('hands the keyboard back to the row menu when the editor closes', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    await b.view.findByText('builder')
    const menuButton = b.view.getByRole('button', { name: 'builder 的操作' })
    const openEditor = async (): Promise<HTMLElement> => {
      fireEvent.click(menuButton)
      fireEvent.click(await within(document.body).findByRole('menuitem', { name: '编辑 Agent' }))
      const editor = await b.view.findByRole('dialog', { name: /成员详情/ })
      expect(editor.getAttribute('aria-label')).toMatch(/ · @[^ ]+$/)
      await waitFor(() => { expect(document.activeElement).toBe(within(editor).getByLabelText('名称')) })
      return editor
    }
    let editor = await openEditor()
    fireEvent.click(within(editor).getByRole('button', { name: '取消' }))
    await waitFor(() => { expect(b.view.queryByRole('dialog', { name: /成员详情/ })).toBeNull() })
    expect(document.activeElement).toBe(menuButton)
    editor = await openEditor()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => { expect(b.view.queryByRole('dialog', { name: /成员详情/ })).toBeNull() })
    expect(document.activeElement).toBe(menuButton)
    expect(b.updateMember).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('opens the Member Session inside Team mode from the Agent card', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    await b.runtime.sessions.add({ id: 'session:member:builder' as never, summary: { title: 'builder', cwd: '/work/alpha' } } as never)
    await b.view.findByText('builder')
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    expect(await b.view.findByRole('heading', { name: '# engineering' })).toBeTruthy()
    expect(document.documentElement.dataset.agentTeamMode).toBe('team')
    // Team views own the conversation seat before the card click.
    expect(b.view.container.querySelector('[data-phase]')).toBeNull()

    fireEvent.click(b.view.getByRole('button', { name: '打开 builder 的会话' }))
    await waitFor(() => {
      expect(b.openSession).toHaveBeenCalledWith('session:member:builder')
    })
    // The card stays inside Team mode: the chrome remains mounted and the
    // conversation seat yields to the shipped root rendering the Member Session.
    expect(document.documentElement.dataset.agentTeamMode).toBe('team')
    await waitFor(() => { expect(b.view.container.querySelector('[data-phase]')).toBeTruthy() })
    expect(b.view.container.querySelector('[data-team-conversation]')).toBeNull()
    // The single positioning highlight moves to the selected Agent card; the
    // workspace overview row goes quiet.
    const card = b.view.getByRole('button', { name: '打开 builder 的会话' })
    await waitFor(() => { expect(card.getAttribute('aria-current')).toBe('page') })
    for (const row of b.view.container.querySelectorAll('[aria-current="page"]')) {
      expect(row).toBe(card)
    }

    // Explicit Team navigation closes the embedded Member view again.
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    await waitFor(() => { expect(b.view.container.querySelector('[data-team-project]')).toBeTruthy() })
    expect(b.view.container.querySelector('[data-phase]')).toBeNull()
    expect(card.getAttribute('aria-current')).toBeNull()
    await b.runtime.dispose()
  })

  it('lends the Agent card the marker while the Inbox page stands under it', async () => {
    // The Inbox page is a Team face the reader can be standing on when they open
    // an Agent, and the overlay embeds that Session over the page rather than
    // replacing it: the page keeps its place while exactly one row — the Agent
    // card — wears the marker, and the entry takes the marker back on the way out.
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    await b.runtime.sessions.add({ id: 'session:member:builder' as never, summary: { title: 'builder', cwd: '/work/alpha' } } as never)
    await b.view.findByText('builder')
    const entry = b.view.getByRole('button', { name: /^收件箱/ })
    fireEvent.click(entry)
    await waitFor(() => { expect(b.view.container.querySelector('[data-team-inbox]')).toBeTruthy() })
    await waitFor(() => { expect(entry.getAttribute('aria-current')).toBe('page') })

    const card = b.view.getByRole('button', { name: '打开 builder 的会话' })
    fireEvent.click(card)
    await waitFor(() => { expect(b.view.container.querySelector('[data-phase]')).toBeTruthy() })
    expect(b.view.container.querySelector('[data-team-inbox]')).toBeNull()
    await waitFor(() => { expect(card.getAttribute('aria-current')).toBe('page') })
    expect(entry.getAttribute('aria-current')).toBeNull()
    for (const row of b.view.container.querySelectorAll('[aria-current="page"]')) expect(row).toBe(card)

    // Leaving the overlay puts the reader back on the page they were reading,
    // and the marker goes home with them.
    fireEvent.click(entry)
    await waitFor(() => { expect(b.view.container.querySelector('[data-team-inbox]')).toBeTruthy() })
    expect(entry.getAttribute('aria-current')).toBe('page')
    expect(card.getAttribute('aria-current')).toBeNull()
    await b.runtime.dispose()
  })

  it('rebinds the underlying session when leaving an embedded Member view, so an off-seat rollover never blanks the seat', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    // Added without taking the selection: the Human's ordinary session stays
    // the workspace service's `mainView` retention, the way a real Member
    // session exists beside it on the Host.
    await b.runtime.sessions.add({ id: 'session:member:builder' as never, summary: { title: 'builder', cwd: '/work/alpha' } } as never)
    await b.view.findByText('builder')
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))

    // Enter the Member page: the seat embeds the Member session while the
    // underlying DSH current still points at the Human's ordinary session
    // only until open() moves it.
    fireEvent.click(b.view.getByRole('button', { name: '打开 builder 的会话' }))
    await waitFor(() => { expect(mainViewSessionId(b)).toBe('session:member:builder') })

    fireEvent.click(b.view.getByRole('button', { name: '# engineering' }))
    await waitFor(() => { expect(b.view.container.querySelector('[data-team-project]')).toBeTruthy() })
    expect(mainViewSessionId(b)).toBe('ordinary-session')
    expect(b.openSession.mock.calls.filter(([id]) => id === 'ordinary-session')).toHaveLength(1)
    const seat = b.view.container.querySelector('[data-team-project]') as HTMLElement

    await b.runtime.sessions.remove('session:member:builder')
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(mainViewSessionId(b)).toBe('ordinary-session')
    expect(b.view.container.querySelector('[data-team-project]')).toBe(seat)
    expect(b.view.getByRole('heading', { name: '# engineering' })).toBeTruthy()
    await b.runtime.dispose()
  })

  it('keeps the departed Member retention when the return target is gone, without reopening the dead id', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    await b.runtime.sessions.add({ id: 'session:member:builder' as never, summary: { title: 'builder', cwd: '/work/alpha' } } as never)
    await b.view.findByText('builder')
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    fireEvent.click(b.view.getByRole('button', { name: '打开 builder 的会话' }))
    await waitFor(() => { expect(mainViewSessionId(b)).toBe('session:member:builder') })

    // The return target dies while the Member page is embedded (the Host
    // disposed the Human's ordinary session). 0.1.7 exposes no public clear,
    // so leaving the view keeps the departed Member retention behind the Team
    // seat; the member-session exclusion in the next capture keeps it from
    // becoming a false return target.
    await b.runtime.sessions.remove('ordinary-session')
    fireEvent.click(b.view.getByRole('button', { name: '# engineering' }))
    await waitFor(() => { expect(b.view.container.querySelector('[data-team-project]')).toBeTruthy() })
    expect(mainViewSessionId(b)).toBe('session:member:builder')
    // The dead target is never opened: unknown ids fail loud in the service.
    expect(b.openSession).not.toHaveBeenCalledWith('ordinary-session')
    await b.runtime.dispose()
  })

  it('edits Agent facts without a Project membership section', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')

    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await b.view.findByRole('menuitem', { name: '编辑 Agent' }))
    const editor = b.view.getByRole('dialog', { name: /成员详情/ })
    expect(editor.getAttribute('aria-label')).toMatch(/ · @[^ ]+$/)
    // Project membership is managed from the Project side: the editor carries
    // only handle, description, and model.
    expect(within(editor).queryByRole('button', { name: '添加' })).toBeNull()
    expect(within(editor).queryByRole('button', { name: '移除' })).toBeNull()
    expect(within(editor).queryByText(/项目成员/)).toBeNull()
    expect(within(editor).getByLabelText('名称')).toBeTruthy()
    fireEvent.change(within(editor).getByLabelText(/人设（可选）/), { target: { value: 'Edited description' } })
    fireEvent.click(within(editor).getByRole('button', { name: '保存' }))
    await waitFor(() => { expect(b.updateMember).toHaveBeenCalledWith(expect.objectContaining({
      memberId: 'member:builder', handle: 'builder', description: 'Edited description',
    })) })
    await waitFor(() => expect(b.view.queryByRole('dialog', { name: /成员详情/ })).toBeNull())
    await b.runtime.dispose()
  })

})

describe('Team archival surfaces', () => {
  it('archives an Agent from the row menu behind a destructive confirm', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')

    // The danger entry sits in every Member's row menu.
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '归档' }))
    expect(b.view.getByRole('dialog', { name: '归档 Agent：builder' })).toBeTruthy()
    // The notice states the recoverability contract: data kept, no restore
    // entry point yet.
    expect(b.view.getByRole('dialog', { name: '归档 Agent：builder' }).textContent).toContain('暂无恢复入口')
    expect(b.archiveMember).not.toHaveBeenCalled()
    // Cancel closes without routing.
    fireEvent.click(b.view.getByRole('button', { name: '取消' }))
    expect(b.view.queryByRole('dialog', { name: '归档 Agent：builder' })).toBeNull()
    expect(b.archiveMember).not.toHaveBeenCalled()
    // Confirm routes the durable archive; the archived state arrives through
    // the workspace refetch and the row disappears.
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '归档' }))
    fireEvent.click(await b.view.findByRole('button', { name: /^归档$/ }))
    await waitFor(() => {
      expect(b.archiveMember).toHaveBeenCalledWith(expect.objectContaining({ memberId: 'member:builder' }))
    })
    await b.publishProjectUpdate()
    await waitFor(() => expect(b.view.queryByRole('button', { name: 'builder 的操作' })).toBeNull())
    await b.runtime.dispose()
  })

  it('replaces the rail empty claims with one error line when the connection drops', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const readProjects = b.viewProjects.getMockImplementation()!
    const readMembers = b.members.getMockImplementation()!
    await b.view.findByText('还没有项目')
    // The roster refresh the panels read on wake, here with an emptied roster.
    await b.changeSubscriptionsReady()
    b.members.mockResolvedValue({ ok: true, value: [] } as never)
    b.publishProjectUpdate()
    await b.view.findByText('还没有 Agent')

    // The Host connection drops: each Panel reports the failure on the rail,
    // and a failed load must not additionally read as an empty workspace. The
    // reads fail too, exactly as they do when the transport is gone.
    b.viewProjects.mockResolvedValue({ ok: false, error: { message: 'transport down' } } as never)
    b.members.mockResolvedValue({ ok: false, error: { message: 'transport down' } } as never)
    b.failChanges()
    expect((await b.view.findAllByText('transport down')).length).toBeGreaterThanOrEqual(2)
    expect(b.view.queryByText('还没有项目')).toBeNull()
    expect(b.view.queryByText('还没有 Agent')).toBeNull()

    b.seedProject({ projectRef: 'project:recovery', workspaceId: 'w1', name: 'recovery', description: 'created while cut off', createdAtSequence: 2 })
    b.viewProjects.mockImplementation(readProjects)
    b.members.mockImplementation(readMembers)
    b.recoverChanges()
    await b.view.findByRole('button', { name: '# recovery' })
    expect(b.view.queryByText('transport down')).toBeNull()
    await b.runtime.dispose()
  })

  it('archives a Project from the row menu behind a destructive confirm', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('# engineering')

    fireEvent.click(b.view.getByRole('button', { name: 'engineering 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '归档项目' }))
    expect(b.view.getByRole('dialog', { name: '归档项目：engineering' })).toBeTruthy()
    expect(b.view.getByRole('dialog', { name: '归档项目：engineering' }).textContent).toContain('暂无恢复入口')
    expect(b.archiveProject).not.toHaveBeenCalled()
    fireEvent.click(b.view.getByRole('button', { name: '取消' }))
    expect(b.view.queryByRole('dialog', { name: '归档项目：engineering' })).toBeNull()
    fireEvent.click(b.view.getByRole('button', { name: 'engineering 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '归档项目' }))
    fireEvent.click(await b.view.findByRole('button', { name: /^归档项目$/ }))
    await waitFor(() => {
      expect(b.archiveProject).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', projectRef: 'project:engineering' }))
    })
    await b.publishProjectUpdate()
    await waitFor(() => expect(b.view.queryByRole('button', { name: 'engineering 的操作' })).toBeNull())
    await b.runtime.dispose()
  })
})

describe('Team member editor partial update payload', () => {
  it('keeps the model off the member update and leaves capabilities alone', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await b.view.findByRole('menuitem', { name: '编辑 Agent' }))
    const editor = b.view.getByRole('dialog', { name: /成员详情/ })
    expect(editor.getAttribute('aria-label')).toMatch(/ · @[^ ]+$/)
    fireEvent.change(within(editor).getByLabelText('名称'), { target: { value: 'architect' } })
    fireEvent.click(within(editor).getByRole('button', { name: '保存' }))
    await waitFor(() => { expect(b.updateMember).toHaveBeenCalled() })
    const payload = b.updateMember.mock.calls.at(-1)?.[0] as Record<string, unknown>
    // The target now has its own narrow write, so a member update never states a
    // model: an absent field keeps the stored override, and the target path owns
    // clearing it. Capabilities stay out: an absent field no longer clears.
    expect('model' in payload).toBe(false)
    expect('capabilities' in payload).toBe(false)
    expect(b.submitMemberModelTarget).not.toHaveBeenCalled()
  })

  it('names this address\u2019s capability state on the row, and never another address\u2019s', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w2' })
    // One Member, one roster, two reads: origin applied, this Workspace pending — the same roster row as #19's
    // ①pub world, read twice through the Client's composition.
    const applied = () => ({ ...b.status('member:builder', 'w1', 'builder', 'available'), capabilityState: 'applied' as const, execution: { ...b.status('member:builder', 'w1', 'builder', 'available').execution, workspaceId: 'w1' } })
    const pending = () => ({
      ...b.status('member:builder', 'w1', 'builder', 'available'), workspaceIds: ['w1', 'w2'], capabilityState: 'pending' as const,
      execution: { ...b.status('member:builder', 'w1', 'builder', 'available').execution, workspaceId: 'w2' },
    })
    const appliedView = memberExecutionView(applied() as never, 'w1' as never)
    expect(appliedView.capabilityState).toBe('applied')
    // The view may only speak when the read named this address: a foreign projection is this address having no answer.
    const scoped = memberExecutionView(pending() as never, 'w2' as never)
    expect(scoped.capabilityState).toBe('pending')
    // A scoped read answers with this address's own word even when the roster row carries another word: the two reads
    // of one row must not agree by accident, so the same row read at this address answers with this address's value.
    const selfWord = memberExecutionView({ ...pending(), capabilityState: 'applied' } as never, 'w2' as never)
    expect(selfWord.capabilityState).toBe('applied')
    const foreign = memberExecutionView({ ...pending(), execution: { ...pending().execution, workspaceId: 'w1' } } as never, 'w2' as never)
    expect(foreign.capabilityState).toBeUndefined()
    expect(memberCatalogView(applied() as never).capabilityState).toBeUndefined()
    // Both languages carry two words, and the two states never share one in either language.
    for (const table of [zh, en]) {
      expect(table.capabilityAppliedHere).not.toBe(table.capabilityPendingHere)
      expect(table.capabilityAppliedHere.length).toBeGreaterThan(0)
    }
    // The chip rides the row's identity column and states the address's own word, per state.
    b.members.mockImplementation(async () => ({ ok: true, value: [pending()] }))
    b.publishPresence()
    // The refresh remounts the row list, so the chip is waited on in the container and the row read from it.
    const chip = await waitFor(() => {
      const found = b.view.container.querySelector('[data-team-member-capability]')
      expect(found).toBeTruthy()
      return found as HTMLElement
    })
    expect(chip.closest('[data-agent-row]')!.textContent).toContain('builder')
    expect(chip.getAttribute('data-team-member-capability')).toBe('pending')
    // The word is per state, not one sentence both states borrow: each reading names its own.
    expect(chip.textContent).toBe('本址能力记录待更新')
    b.members.mockImplementation(async () => ({ ok: true, value: [{ ...pending(), capabilityState: 'applied' } as never] }))
    b.publishPresence()
    await waitFor(() => {
      const found = b.view.container.querySelector('[data-team-member-capability]')
      expect(found?.getAttribute('data-team-member-capability')).toBe('applied')
    })
    expect(b.view.container.querySelector('[data-team-member-capability]')!.textContent).toBe('本址能力记录已更新')
    await b.runtime.dispose()
  })

  it('leaves the catalog roster silent about a state no address here answered, while the row keeps its facts', async () => {
    // The import dialog reads the Member-wide catalog: the rows it draws are by definition not in this Workspace, so
    // this address holds no projection for them, and the chip must not borrow the origin aggregate's word.
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w2' })
    await b.view.findByText('builder')
    const applied = { ...b.status('member:builder', 'w1', 'builder', 'available'), capabilityState: 'applied' as const }
    b.members.mockImplementation(async () => ({ ok: true, value: [applied] }))
    fireEvent.click(b.view.getByRole('button', { name: '添加 Agent' }))
    fireEvent.click(b.view.getByRole('button', { name: '从其他 Workspace 引入' }))
    const dialog = await b.view.findByRole('dialog', { name: '添加 Agent' })
    const builder = (await within(dialog).findByText('@builder')).closest('[data-team-member-row]') as HTMLElement
    expect(builder.querySelector('[data-team-member-capability]')).toBeNull()
    // The catalog view still carries the facts the row owes its reader: presence and the openability gate.
    const catalog = memberCatalogView(applied as never)
    expect(catalog.presence).toBe('available')
    expect(catalog.openable).toBe(false)
    await b.runtime.dispose()
  })
})

describe('Team create dialog route pre-check', () => {
  it('refuses to create a Member on an unresolvable inherited default, names the reason, and keeps the draft', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedRouteCheck({ kind: 'unavailable', detail: 'pi-ai provider "magpie" has no configured model "group/glm-5.3-flash"' })
    fireEvent.click(await b.view.findByRole('button', { name: '添加 Agent' }))
    const dialog = await b.view.findByRole('dialog', { name: '添加 Agent' })
    // Locate the two fields by position: the description's label carries the optional suffix, so its text is not a
    // stable handle while the name field's is.
    const [nameField, descriptionField] = within(dialog).getAllByRole('textbox') as HTMLInputElement[]
    fireEvent.change(nameField!, { target: { value: 'route-blocked' } })
    fireEvent.change(descriptionField!, { target: { value: 'kept while blocked' } })
    await waitFor(() => { expect(within(dialog).getByRole('status').textContent).toContain('默认路由不可用：pi-ai provider "magpie"') })
    expect(within(dialog).getByRole('status').textContent).toContain('改用具体路由')
    const create = within(dialog).getByRole('button', { name: '创建 Agent' })
    expect(create.hasAttribute('disabled')).toBe(true)
    fireEvent.click(create)
    expect(b.addMember).not.toHaveBeenCalled()
    // The refusal is the deployment's fault, not the Human's input: the draft must survive it.
    const [keptName, keptDescription] = within(dialog).getAllByRole('textbox') as HTMLInputElement[]
    expect(keptName!.value).toBe('route-blocked')
    expect(keptDescription!.value).toBe('kept while blocked')
    await b.runtime.dispose()
  })

  it('says nothing while the route resolves, so a blocked dialog is never the default state', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    fireEvent.click(await b.view.findByRole('button', { name: '添加 Agent' }))
    const dialog = await b.view.findByRole('dialog', { name: '添加 Agent' })
    fireEvent.change(within(dialog).getByLabelText('名称'), { target: { value: 'route-ok' } })
    await waitFor(() => { expect(b.checkMemberModelRoute).toHaveBeenCalled() })
    expect(within(dialog).queryByRole('status')).toBeNull()
    expect(within(dialog).getByRole('button', { name: '创建 Agent' }).hasAttribute('disabled')).toBe(false)
    await b.runtime.dispose()
  })

  it('names the address of a stopped execution and offers the one entry that resets it, never the retry it cannot honour', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const detail = 'the cancelled turn\'s request had already reached the adapter and its outcome cannot be proven'
    b.members.mockImplementation(async () => ({ ok: true, value: [
      b.status('member:paused', 'w1', 'paused', 'error', { class: 'route-admission-paused', detail, occurredAt: '2026-12-11T07:30:00.000Z' }),
    ] }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('paused')

    const block = b.view.container.querySelector('[data-execution-recovery]') as HTMLElement
    expect(block).toBeTruthy()
    // The entry names one execution, not one Member: the address pair is member × workspace, and the workspace half
    // is on screen rather than left to the panel around it.
    expect(block.getAttribute('data-recovery-member')).toBe('member:paused')
    expect(block.getAttribute('data-recovery-workspace')).toBe('w1')
    const address = block.querySelector('[data-recovery-address]')!.textContent ?? ''
    expect(address).toContain('paused')
    const [addressMember, addressWorkspace] = address.split(' · ')
    expect(addressMember).toContain('paused')
    expect(addressWorkspace?.length ?? 0).toBeGreaterThan(0)
    // The read-only half states the reason in the interface's words: class label, its short phrase, and when it saw them.
    const progress = block.querySelector('[data-recovery-progress]')!.textContent ?? ''
    expect(progress).toContain(zh.blockerPaused)
    expect(progress).not.toContain(detail)
    expect(progress).toContain('2026-12-11T07:30:00.000Z')
    expect(progress).toContain(zh.riskClassRouteAdmissionPaused)
    // The retry cannot clear a pause — it answers "still broken" — so the row offers the one entry that does reset this
    // address, and its word says so. The call is the abandon remote: same Member, same Workspace, a fresh session.
    const buttons = within(actionsOf(block)).getAllByRole('button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.textContent).toBe(zh.executionStartNewSession)
    expect(b.recoverMember).not.toHaveBeenCalled()
    fireEvent.click(buttons[0]!)
    await waitFor(() => { expect(b.abandonMemberSession).toHaveBeenCalledTimes(1) })
    expect(b.abandonMemberSession.mock.calls[0]![0]).toMatchObject({ memberId: 'member:paused', workspaceId: 'w1' })
    expect(b.recoverMember).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('keeps the retry off a row that also reports a runtime failure, because the pause it cannot clear still owes', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const runtimeDetail = 'the live runtime could not be composed for this address'
    const pauseDetail = 'the cancelled turn\'s request had already reached the adapter and its outcome cannot be proven'
    b.members.mockImplementation(async () => ({ ok: true, value: [{
      ...b.status('member:double', 'w1', 'double', 'error', { class: 'runtime', detail: runtimeDetail }),
      // Two reasons on one address, the pause second: the row's own diagnostic names the runtime failure, so a guard
      // that reads only that one would draw the retry while the pause it cannot clear still owes.
      // The Host names the strategy for the whole address, so a pause anywhere on the list owns the entry slot even
      // when the row's own first reason is the runtime failure.
      execution: { ...b.status('member:double', 'w1', 'double', 'error', { class: 'runtime', detail: runtimeDetail }).execution, strategy: 'new-session' as const },
      diagnostics: [
        { memberId: 'member:double', workspaceId: 'w1', slot: 'runtime', origin: 'slot', class: 'runtime', detail: runtimeDetail },
        { memberId: 'member:double', workspaceId: 'w1', slot: 'routePause', origin: 'slot', class: 'route-admission-paused', detail: pauseDetail, occurredAt: '2026-12-11T07:30:00.000Z' },
      ],
    }] }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('double')

    const block = b.view.container.querySelector('[data-execution-recovery]') as HTMLElement
    const progress = block.querySelector('[data-recovery-progress]')!.textContent ?? ''
    // The row speaks its first reason first, so reading that one alone would say "a runtime error, retry it" while the
    // pause behind it still owes — the reason this cell exists rather than the plain pause one.
    expect(progress).toContain(zh.blockerRuntime)
    expect(progress).toContain(zh.blockerPaused)
    // Reading the first reason alone would draw the retry; the pause anywhere on the list owns the entry slot, so the
    // row keeps the same-session replacement off this address and offers the reset instead — one entry either way.
    const buttons = within(actionsOf(block)).getAllByRole('button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.textContent).toBe(zh.executionStartNewSession)
    expect(b.recoverMember).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('answers a switch with nothing left to save in one calm sentence, and keeps the mechanism words in its tips', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const base = b.status('member:discarded', 'w1', 'discarded', 'unavailable')
    const discardedRow = {
      ...base,
      execution: { ...base.execution, availability: 'discarded' as const, presence: 'unavailable' as const, strategy: 'new-session' as const },
    }
    // The screen was stale: another click already switched this address, and the refresh that follows the click is
    // what retires the entry — so the sentence stands alone rather than beside a button that can no longer act.
    const healthy = b.status('member:discarded', 'w1', 'discarded', 'available')
    // The roster answers with the entry until the click happened, then with the healthy row the refresh installs.
    b.members.mockImplementation(async () => ({
      ok: true,
      value: [b.abandonMemberSession.mock.calls.length === 0 ? discardedRow : healthy] as never,
    }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('discarded')
    b.abandonMemberSession.mockResolvedValueOnce({ ok: true, value: { kind: 'rejected', reason: 'binding-unavailable' } } as never)
    fireEvent.click(within(actionsOf(b.view.container.querySelector('[data-execution-recovery]') as HTMLElement)).getAllByRole('button')[0]!)
    const notice = await b.view.findByText('这次没能启动新会话，你待处理的输入还在。')
    expect(notice.getAttribute('role'), 'a stale screen is not a failure').toBe('status')
    // The reason token is mechanism text: it belongs in the tips, never on the row.
    expect(notice.getAttribute('title')).toBe('binding-unavailable')
    expect(b.view.queryByRole('alert')).toBeNull()
    expect(b.view.container.querySelector('[data-execution-recovery]'), 'the refresh retired the entry the click could not act on').toBeNull()
    await b.runtime.dispose()
  })

  it('never puts the calm answer beside an entry the user can still click', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const base = b.status('member:discarded', 'w1', 'discarded', 'unavailable')
    b.members.mockImplementation(async () => ({ ok: true, value: [{
      ...base,
      execution: { ...base.execution, availability: 'discarded' as const, presence: 'unavailable' as const, strategy: 'new-session' as const },
    } as never] }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('discarded')
    // The read keeps naming a recovery this Host has nothing to save for: the entry is still on screen, so saying
    // "there is nothing left to save" would contradict the very button the user is looking at.
    b.abandonMemberSession.mockResolvedValueOnce({ ok: true, value: { kind: 'rejected', reason: 'no-open-attempt' } } as never)
    fireEvent.click(within(actionsOf(b.view.container.querySelector('[data-execution-recovery]') as HTMLElement)).getAllByRole('button')[0]!)
    await waitFor(() => { expect(b.abandonMemberSession).toHaveBeenCalledTimes(1) })
    expect(b.view.container.querySelector('[data-session-notice]')).toBeNull()
    expect(within(actionsOf(b.view.container.querySelector('[data-execution-recovery]') as HTMLElement)).getAllByRole('button')).toHaveLength(1)
    await b.runtime.dispose()
  })

  it('answers a refusal that weighed no attempt with the state and the act that changes it', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const base = b.status('member:discarded', 'w1', 'discarded', 'unavailable')
    b.members.mockImplementation(async () => ({ ok: true, value: [{
      ...base,
      execution: { ...base.execution, availability: 'discarded' as const, presence: 'unavailable' as const, strategy: 'new-session' as const },
    } as never] }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('discarded')
    // The two refusals that reach this entry from a screen still offering it — a successor already in flight, and a
    // Member paused or archived in another window — mean the entry had nothing to try. The dropped/kept answer would
    // close on "try again", the one button that cannot succeed while that state holds, so each names the state and
    // the act that changes it, and leaves the entry where it is.
    for (const [reason, sentence] of [
      ['running', zh.executionResetRunning],
      ['member-not-enabled', zh.executionResetMemberNotEnabled],
    ] as const) {
      b.abandonMemberSession.mockResolvedValueOnce({ ok: true, value: { kind: 'rejected', reason } } as never)
      fireEvent.click(within(actionsOf(b.view.container.querySelector('[data-execution-recovery]') as HTMLElement)).getAllByRole('button')[0]!)
      const notice = await b.view.findByText(sentence)
      expect(notice.getAttribute('role'), `${reason} is a state, not a failed attempt`).toBe('status')
      // The reason token carries no count and no verdict: it is mechanism text and belongs in the tips, never on the row.
      expect(notice.getAttribute('title')).toBeNull()
      expect(b.view.queryByRole('alert')).toBeNull()
      expect(within(actionsOf(b.view.container.querySelector('[data-execution-recovery]') as HTMLElement)).getAllByRole('button')).toHaveLength(1)
    }
    // A direction sentence answers what cannot be done now and when it can. The input state is a moving reading that
    // only a result row speaks: asserted here it would fight the row above, which reports "dropped N" for the very
    // click that produced this sentence. The set is derived by convention, not by a hand-kept list, so a new direction
    // sentence is covered the day it is written: everything under this prefix except the four result rows is one.
    // Both dictionaries: an English sentence left behind is the same lie in another language, and it was.
    for (const dict of [zh, en]) {
      const directions = (Object.keys(dict) as Array<keyof typeof zh>)
        .filter(key => String(key).startsWith('executionReset') && !/(Switched|Started|Refused)/.test(String(key)))
      expect(directions.length, 'the direction table is not empty').toBeGreaterThan(2)
      for (const key of directions) {
        expect(dict[key], `${String(key)} never speaks the input state`).not.toMatch(/still there|输入/)
        expect(dict[key], `${String(key)} never offers the button that cannot succeed`).not.toMatch(/try again|再点一次/)
      }
    }
    await b.runtime.dispose()
  })

  it('answers a switch nobody confirmed with the one thing it knows', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const base = b.status('member:discarded', 'w1', 'discarded', 'unavailable')
    b.members.mockImplementation(async () => ({ ok: true, value: [{
      ...base,
      execution: { ...base.execution, availability: 'discarded' as const, presence: 'unavailable' as const, strategy: 'new-session' as const },
    } as never] }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('discarded')
    // Two shapes leave the outcome unknown: a Remote-level failure and a switch that has not finished. Neither may say
    // the Session is unchanged, and neither may say the input is still there — this Client holds no reading for either.
    b.abandonMemberSession.mockResolvedValueOnce({ ok: false, error: { message: 'connection lost' } } as never)
    fireEvent.click(retryButton(blockOf(b.view, 'member:discarded')))
    const unsettled = await b.view.findByText(zh.executionResetUnsettled)
    expect(unsettled.getAttribute('role'), 'an unknown outcome is a state, not a failure').toBe('status')
    expect(unsettled.getAttribute('title')).toBe('connection lost')
    expect(b.view.queryByRole('alert')).toBeNull()
    expect(b.view.queryByText(zh.executionResetRefusedNoDrops), 'the input state is not this Client\'s to claim').toBeNull()
    // The unfinished switch makes the same claim: the successor may be bound while the drop record is still missing.
    b.abandonMemberSession.mockResolvedValueOnce({ ok: true, value: { kind: 'unresolved', status: base } } as never)
    fireEvent.click(retryButton(blockOf(b.view, 'member:discarded')))
    await waitFor(() => { expect(b.abandonMemberSession).toHaveBeenCalledTimes(2) })
    expect(b.view.queryByText(zh.executionResetRefusedNoDrops), 'a half-done switch is not a refusal').toBeNull()
    expect(b.view.getByText(zh.executionResetUnsettled)).toBeTruthy()
    await b.runtime.dispose()
  })

  it('lets the row speak alone when a refusal already wrote its count', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const base = b.status('member:discarded', 'w1', 'discarded', 'unavailable')
    const reached = { ...base, execution: { ...base.execution, availability: 'discarded' as const, presence: 'unavailable' as const, strategy: 'new-session' as const } }
    // A refusal that lands after its own drop was recorded: the row's own line carries the number, so a transient
    // sentence beside it would either repeat the count or deny it. The record appears only as this click's outcome.
    let refusedYet = false
    b.members.mockImplementation(async () => ({ ok: true, value: [refusedYet
      ? { ...reached, execution: { ...reached.execution, lastReset: { switched: false, droppedInputCount: 2, liveBefore: true } } }
      : reached] as never }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('discarded')
    b.abandonMemberSession.mockResolvedValueOnce({ ok: true, value: { kind: 'rejected', reason: 'restart-refused' } } as never)
    refusedYet = true
    fireEvent.click(retryButton(blockOf(b.view, 'member:discarded')))
    const rowLine = await b.view.findByText(zh.executionResetRefused.replace('{count}', '2'))
    expect(rowLine.getAttribute('role')).toBe('status')
    expect(b.view.container.querySelector('[data-session-notice]'), 'one sentence, and it is the row\'s').toBeNull()
    await b.runtime.dispose()
  })

  it('keeps a direction sentence beside a result line an earlier switch left', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const base = b.status('member:discarded', 'w1', 'discarded', 'unavailable')
    // This row already speaks about a switch that settled: its result line stays, and the answer to the click below is a
    // different fact about a different attempt, so both belong on the screen.
    b.members.mockImplementation(async () => ({ ok: true, value: [{
      ...base,
      execution: { ...base.execution, availability: 'discarded' as const, presence: 'unavailable' as const,
        strategy: 'new-session' as const, lastReset: { switched: true, droppedInputCount: 2, liveBefore: true } },
    } as never] }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('discarded')
    for (const [reason, sentence] of [['running', zh.executionResetRunning], ['member-not-enabled', zh.executionResetMemberNotEnabled]] as const) {
      b.abandonMemberSession.mockResolvedValueOnce({ ok: true, value: { kind: 'rejected', reason } } as never)
      fireEvent.click(retryButton(blockOf(b.view, 'member:discarded')))
      expect((await b.view.findByText(sentence)).getAttribute('role'), `${reason} answers this click`).toBe('status')
      expect(b.view.getByText(zh.executionResetSwitched.replace('{count}', '2')), 'the older outcome keeps its line').toBeTruthy()
    }
    await b.runtime.dispose()
  })

  it('answers this attempt even when an earlier switch left its own result line', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const base = b.status('member:discarded', 'w1', 'discarded', 'unavailable')
    b.members.mockImplementation(async () => ({ ok: true, value: [{
      ...base,
      execution: { ...base.execution, availability: 'discarded' as const, presence: 'unavailable' as const,
        strategy: 'new-session' as const, lastReset: { switched: true, droppedInputCount: 2, liveBefore: true } },
    } as never] }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('discarded')
    // A failure before this attempt wrote anything: the older record cannot answer for it, or the screen would announce a
    // success for a click that never reached the Host.
    b.abandonMemberSession.mockRejectedValueOnce(new Error('connection lost') as never)
    fireEvent.click(retryButton(blockOf(b.view, 'member:discarded')))
    const notice = await b.view.findByText(zh.executionResetUnsettled)
    expect(notice.getAttribute('role'), 'an unconfirmed outcome still gets said').toBe('status')
    expect(b.view.getByText(zh.executionResetSwitched.replace('{count}', '2')), 'the earlier line is untouched').toBeTruthy()
    // The same holds for a switch that has not finished: its read installs nothing new, so the record on screen is still
    // the earlier one and cannot answer for this click.
    b.abandonMemberSession.mockResolvedValueOnce({ ok: true, value: { kind: 'unresolved', status: base } } as never)
    fireEvent.click(retryButton(blockOf(b.view, 'member:discarded')))
    await waitFor(() => { expect(b.abandonMemberSession).toHaveBeenCalledTimes(2) })
    expect(b.view.getByText(zh.executionResetUnsettled), 'an unfinished switch is still unconfirmed').toBeTruthy()
    await b.runtime.dispose()
  })

  it('tells two refusals that discarded the same number apart', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const base = b.status('member:discarded', 'w1', 'discarded', 'unavailable')
    const reached = { ...base, execution: { ...base.execution, availability: 'discarded' as const, presence: 'unavailable' as const, strategy: 'new-session' as const } }
    // Two attempts, same numbers, different successors: the count cannot tell them apart, the Session can.
    let refusedYet = false
    b.members.mockImplementation(async () => ({ ok: true, value: [{
      ...reached,
      execution: { ...reached.execution, lastReset: { switched: false, droppedInputCount: 2, liveBefore: true,
        sessionId: refusedYet ? 'session:second-attempt' : 'session:first-attempt' } },
    } as never] }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('discarded')
    b.abandonMemberSession.mockResolvedValueOnce({ ok: true, value: { kind: 'rejected', reason: 'restart-refused' } } as never)
    refusedYet = true
    fireEvent.click(retryButton(blockOf(b.view, 'member:discarded')))
    // This click discarded two as well, so its own line says so; claiming the input is still there would contradict it.
    expect((await b.view.findByText(zh.executionResetRefused.replace('{count}', '2'))).getAttribute('role')).toBe('status')
    expect(b.view.container.querySelector('[data-session-notice]'), 'the row answers for this attempt too').toBeNull()
    await b.runtime.dispose()
  })

  it('lets a landed record replace the sentence that could not confirm it', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const base = b.status('member:discarded', 'w1', 'discarded', 'unavailable')
    // The first read offers the reset; the read after the unfinished switch installs the record that switch landed.
    let clicked = false
    b.members.mockImplementation(async () => ({ ok: true, value: [{
      ...base,
      execution: {
        ...base.execution,
        availability: 'discarded' as const,
        presence: 'unavailable' as const,
        strategy: 'new-session' as const,
        ...(clicked ? { lastReset: { switched: true, droppedInputCount: 2, liveBefore: true } } : {}),
      },
    } as never] }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('discarded')
    b.abandonMemberSession.mockResolvedValueOnce({ ok: true, value: { kind: 'unresolved', status: base } } as never)
    clicked = true
    fireEvent.click(retryButton(blockOf(b.view, 'member:discarded')))
    // "Not confirmed" says we do not know. This read does know: the record is there, with its count. Saying it again
    // would hide a known fact behind an honest sentence.
    const rowLine = await b.view.findByText(zh.executionResetSwitched.replace('{count}', '2'))
    expect(rowLine.getAttribute('data-session-reset')).toBe('switched')
    expect(b.view.queryByText(zh.executionResetUnsettled), 'a known outcome is not an unknown one').toBeNull()
    expect(b.view.container.querySelector('[data-session-notice]'), 'the row speaks alone').toBeNull()
    await b.runtime.dispose()
  })

  it('keeps the calm answer off a screen where the entry turned into a retry', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const base = b.status('member:discarded', 'w1', 'discarded', 'unavailable')
    // The first read offers the reset; the refresh the refusal awaits installs the same address with no strategy, so
    // it draws no entry at all. The block is still on screen — the calm answer may only speak where nothing is offered.
    let refusedYet = false
    b.members.mockImplementation(async () => ({ ok: true, value: [{
      ...base,
      execution: {
        ...base.execution,
        availability: 'discarded' as const,
        presence: 'unavailable' as const,
        ...(refusedYet ? {} : { strategy: 'new-session' as const }),
      },
    } as never] }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('discarded')
    expect(retryButton(blockOf(b.view, 'member:discarded')).textContent).toBe(zh.executionStartNewSession)
    b.abandonMemberSession.mockResolvedValueOnce({ ok: true, value: { kind: 'rejected', reason: 'no-open-attempt' } } as never)
    refusedYet = true
    fireEvent.click(retryButton(blockOf(b.view, 'member:discarded')))
    // The refresh and the block land in one commit, so the missing entry is the point where this decision is already
    // rendered: a suppressed notice here is suppressed, not merely late. The refreshed address carries no strategy, and
    // a state with no proven action draws no button rather than wrapping a no-op in the retry's word.
    await waitFor(() => { expect(actionsOf(blockOf(b.view, 'member:discarded')), 'no proven action, no entry').toBeNull() })
    expect(b.view.container.querySelector('[data-session-notice]')).toBeNull()
    await b.runtime.dispose()
  })

  it('says nothing is left to save only once the entry it refuses has left the screen', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const base = b.status('member:discarded', 'w1', 'discarded', 'unavailable')
    // The healthy row: presence available, no diagnostic, no strategy — the projection this Host installs for an
    // address that has nothing to recover. It is one of the three facts this sentence needs, so it is named.
    const healthy = { ...base, execution: { ...base.execution, availability: 'active' as const, presence: 'available' as const } } as never
    expect(memberExecutionView(healthy, 'w1' as never).strategy, 'no strategy is what leaves the row without an entry').toBeUndefined()
    // The positive control for the cell above: the same refusal, the same await, but the refresh installs that row.
    let refusedYet = false
    b.members.mockImplementation(async () => ({ ok: true, value: [refusedYet
      ? healthy
      : {
        ...base,
        execution: { ...base.execution, availability: 'discarded' as const, presence: 'unavailable' as const, strategy: 'new-session' as const },
      } as never] }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('discarded')
    expect(retryButton(blockOf(b.view, 'member:discarded')).textContent).toBe(zh.executionStartNewSession)
    // The Host's own verdict — no-open-attempt — is what makes this calm: it is the Host's answer that sets the mark,
    // never the Client reading the projection a second way.
    b.abandonMemberSession.mockResolvedValueOnce({ ok: true, value: { kind: 'rejected', reason: 'no-open-attempt' } } as never)
    refusedYet = true
    fireEvent.click(retryButton(blockOf(b.view, 'member:discarded')))
    const notice = await b.view.findByText(zh.executionResetNothingToSave)
    expect(notice.getAttribute('role')).toBe('status')
    expect(notice.getAttribute('title')).toBeNull()
    expect(b.view.queryByRole('alert')).toBeNull()
    expect(b.view.container.querySelector('[data-execution-recovery]'), 'the calm answer never shares a screen with a clickable entry').toBeNull()
    await b.runtime.dispose()
  })

  it('gives a discarded address the same reset entry, because the retry is a no-op there', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const base = b.status('member:discarded', 'w1', 'discarded', 'unavailable')
    b.members.mockImplementation(async () => ({ ok: true, value: [{
      ...base,
      // A discarded binding is a terminal fact about this address: the row reports it, and the only entry that can ever
      // put the Member back to work is a fresh session — the retry answers nothing here.
      execution: { ...base.execution, availability: 'discarded' as const, presence: 'unavailable' as const, strategy: 'new-session' as const },
      // The fixture types one address's availability as the two the healthy rows use; a discarded binding is the third
      // word the projection really sends, so this cell states it rather than widening the shared fixture.
    } as never] }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('discarded')

    const block = b.view.container.querySelector('[data-execution-recovery]') as HTMLElement
    expect(block).toBeTruthy()
    const buttons = within(actionsOf(block)).getAllByRole('button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.textContent).toBe(zh.executionStartNewSession)
    expect(b.recoverMember).not.toHaveBeenCalled()
    fireEvent.click(buttons[0]!)
    await waitFor(() => { expect(b.abandonMemberSession).toHaveBeenCalledTimes(1) })
    await b.runtime.dispose()
  })

  it('keeps the rollover sentence and still offers the reset, because that window may never end by itself', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    b.members.mockImplementation(async () => ({ ok: true, value: [
      b.status('member:rollover', 'w1', 'rollover', 'unavailable', { class: 'rollover', detail: 'context rollover in progress' }),
    ] }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('rollover')

    const block = b.view.container.querySelector('[data-execution-recovery]') as HTMLElement
    expect(block).toBeTruthy()
    // The sentence stays — the row is honest that a context switch is under way — and the entry is the reset, not the
    // retry: a switch that never finishes has no other way out, and its cost is the Session it was replacing anyway.
    expect(block.querySelector('[data-recovery-progress]')!.textContent ?? '').toContain(zh.blockerRollover)
    const buttons = within(actionsOf(block)).getAllByRole('button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.textContent).toBe(zh.executionStartNewSession)
    expect(b.recoverMember).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('keeps the reset when only the Session row is discarded and the address projection still reads active', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const base = b.status('member:half-discarded', 'w1', 'half-discarded', 'unavailable')
    b.members.mockImplementation(async () => ({ ok: true, value: [{
      ...base,
      // Two projections carry the same fact; a row whose Session row is discarded must not fall back to the retry just
      // because the address-level projection has not caught up. The Host names the strategy for that read.
      execution: { ...base.execution, strategy: 'new-session' as const },
      sessions: [{ workspaceId: 'w1', sessionId: 'session:half', state: 'discarded' as const, started: false }],
    } as never] }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('half-discarded')

    const block = b.view.container.querySelector('[data-execution-recovery]') as HTMLElement
    expect(block).toBeTruthy()
    const buttons = within(actionsOf(block)).getAllByRole('button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.textContent).toBe(zh.executionStartNewSession)
    expect(b.recoverMember).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('never takes the reason this address needs from the row aggregate that names another one', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    // The row's single diagnostic folds every address into one word, which is why the view refuses to borrow it. A
    // fallback that reads it here would put another Workspace's failure in this row's block, so this cell holds the
    // refusal: the address is live, the aggregate is not its reason, and no block opens on that word.
    const row = b.status('member:orphan', 'w1', 'orphan', 'available', { class: 'preset-composition', detail: 'preset missing elsewhere' })
    const elsewhere = {
      ...row,
      workspaceIds: ['w1', 'w2'],
      execution: { workspaceId: 'w1', started: true, availability: 'active' as const, presence: 'available' as const },
    } as never
    b.members.mockImplementation(async () => ({ ok: true, value: [elsewhere] }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('orphan')
    expect(b.view.container.querySelector('[data-execution-recovery]'), 'another address failure opens no block here').toBeNull()
    await b.runtime.dispose()
  })

  it('opens the block for an orphaned preset even while the projection still calls this address live', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    // The same failure named by this address projection while the row still reads live: no error presence, no
    // discarded binding, nothing else the older gate tested for. Whether the block opens may not depend on how healthy
    // the address looks when the reason is already on screen — one line owns the reason, the other owns showing it.
    const row = b.status('member:orphan', 'w1', 'orphan', 'available')
    const orphan = {
      ...row,
      execution: {
        workspaceId: 'w1', started: true, availability: 'active' as const, presence: 'available' as const,
        diagnostic: { class: 'preset-composition' as const, detail: 'preset missing' },
      },
    } as never
    b.members.mockImplementation(async () => ({ ok: true, value: [orphan] }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('orphan')
    const block = blockOf(b.view, 'member:orphan')
    expect(block.textContent).toContain(zh.blockerPreset)
    // Negative control, same screen: the healthy row beside it opens no block at all, so this gate is not "any reason".
    expect(recoveryMembers(b.view)).toStrictEqual(['member:orphan'])
    await b.runtime.dispose()
  })

  it('gives every failing address one entry, and never two: the reset where a pause is owed, the retry everywhere else', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const cases = [
      { id: 'member:reset', diagnostic: { class: 'route-admission-paused', detail: 'the cancelled turn cannot be proven', occurredAt: '2026-12-11T07:30:00.000Z' }, entry: zh.executionStartNewSession },
      { id: 'member:activation', diagnostic: { class: 'activation', detail: 'the preset never composed' }, entry: zh.executionRetry },
      { id: 'member:runtime', diagnostic: { class: 'runtime', detail: 'model failed' }, entry: zh.executionRetry },
      { id: 'member:preset', diagnostic: { class: 'preset-composition', detail: 'preset missing' }, entry: zh.executionRetry },
      { id: 'member:stopped', diagnostic: { class: 'notification-stopped', detail: 'notice stopped' }, entry: zh.executionRetry },
    ] as const
    for (const entry of cases) {
      b.members.mockImplementation(async () => ({ ok: true, value: [
        b.status(entry.id, 'w1', entry.id.replace('member:', ''), 'error', entry.diagnostic),
      ] }))
      b.publishWorkspaceUpdate()
      fireEvent.click(b.view.getByRole('button', { name: '团队' }))
      await b.view.findByText(entry.id.replace('member:', ''))
      const block = b.view.container.querySelector('[data-execution-recovery]') as HTMLElement
      const buttons = within(actionsOf(block)).getAllByRole('button')
      expect(buttons, entry.id).toHaveLength(1)
      expect(buttons[0]!.textContent, entry.id).toBe(entry.entry)
    }
    await b.runtime.dispose()
  })

  it('keeps a failed address off the open path, and draws no entry where the Host proved no action', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    // The orphan shape: an address whose execution is active and holds a Session, and whose failure is real. An error is
    // not a licence to jump into that Session, and the Host proved no action for this address — so the block keeps its
    // reason and draws no button, rather than offering a click that changes nothing.
    const failed = b.status('member:failed-here', 'w1', 'failed-here', 'error')
    const healthy = b.status('member:builder', 'w1', 'builder', 'available')
    expect(memberExecutionView(failed as never, 'w1' as never).openable).toBe(false)
    expect(memberExecutionView(healthy as never, 'w1' as never).openable).toBe(true)
    b.members.mockImplementation(async () => ({ ok: true, value: [failed as never, healthy as never] }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('failed-here')
    expect(actionsOf(blockOf(b.view, 'member:failed-here')), 'no proven action, no entry').toBeNull()
    const openButtonOf = (handle: string): HTMLButtonElement =>
      [...b.view.container.querySelectorAll('[data-agent-row]')].find(row => row.textContent?.includes(handle))!.querySelector('button') as HTMLButtonElement
    // The visible row agrees with the projection it draws from: one fact, four surfaces.
    expect(openButtonOf('failed-here').disabled, 'an errored address offers no jump').toBe(true)
    expect(openButtonOf('builder').disabled, 'a healthy address still opens').toBe(false)
    await b.runtime.dispose()
  })

  it('offers no way to discard an address execution, and draws exactly one recovery entry', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    const detail = 'the live runtime could not be composed for this address'
    b.members.mockImplementation(async () => ({ ok: true, value: [
      b.status('member:broken', 'w1', 'broken', 'error', { class: 'runtime', detail }),
    ] }))
    b.publishWorkspaceUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('broken')
    const block = b.view.container.querySelector('[data-execution-recovery]') as HTMLElement
    const actions = within(actionsOf(block))
    const buttons = actions.getAllByRole('button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.textContent).toContain(zh.executionRetry)
    expect(actions.queryByRole('button', { name: '放弃并移除' })).toBeNull()
    await b.runtime.dispose()
  })
})

describe('196 the persona cell and the creation notice', () => {
  it('⒜ the description cell is the only 人设 field', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '编辑 Agent' }))
    const editor = await b.view.findByRole('dialog', { name: /成员详情/ }) as HTMLElement
    expect(editor.getAttribute('aria-label')).toMatch(/ · @[^ ]+$/)
    expect(within(editor).getByLabelText(/人设（可选）/)).toBeTruthy()
    expect(within(editor).queryByLabelText(/说明/)).toBeNull()
    await b.runtime.dispose()
  })

  it('⒟ the creation notice sits inside the Members frame on the warning colour', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    // The notice belongs to a Profile creation: that is the path whose row has a configuration still to apply.
    const profile = { profileId: 'profile:shared' as never, name: '模板', headRevisionId: 'revision:1' as never, headVersion: 1, createdAt: '2026-12-01T00:00:00.000Z', createdBy: 'human' } as never
    const revision = {
      revisionId: 'revision:1' as never, profileId: 'profile:shared' as never, version: 1, name: '模板',
      config: {
        persona: '', preset: 'team-member',
        model: { kind: 'pinned', provider: 'deepseek-official', model: 'deepseek-chat' },
        skills: { kind: 'unrestricted' }, tools: { kind: 'unrestricted' },
        permissions: { shell: { kind: 'unset' }, fileWrite: { kind: 'unset' }, network: { kind: 'unset' } },
        delegation: { kind: 'unset' }, concurrency: { maxParallelAttempts: { kind: 'unset' } },
        budget: { maxTokensPerAttempt: { kind: 'unset' }, maxAttemptsPerTask: { kind: 'unset' } },
        memoryPolicy: { autoPublish: { kind: 'unset' }, requireConfirmation: { kind: 'unset' } },
      },
      origin: { kind: 'authored' }, createdAt: '2026-12-01T00:00:00.000Z', createdBy: 'human',
    } as never
    b.seedAgentProfiles([profile], { kind: 'found', profile, revisions: [revision] } as never)
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')
    fireEvent.click(b.view.getByRole('button', { name: '添加 Agent' }))
    fireEvent.click(b.view.getByRole('button', { name: '初始配置' }))
    fireEvent.click(await b.view.findByRole('menuitem', { name: '使用 Profile 版本' }))
    await waitFor(() => { expect(b.view.getByRole('button', { name: '版本' }).textContent).toContain('v1') })
    fireEvent.change(b.view.getByLabelText('名称'), { target: { value: 'notice-one' } })
    await waitFor(() => { expect((b.view.getByRole('button', { name: '创建 Agent' }) as HTMLButtonElement).disabled).toBe(false) })
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))
    await waitFor(() => expect(b.addMemberFromProfile).toHaveBeenCalledTimes(1), { timeout: 5000 })
    const notice = await b.view.findByText(/已创建 notice-one/)
    // Directly after the member list, inside the same frame: a copy parked anywhere else would fail here.
    const list = notice.previousElementSibling as HTMLElement | null
    expect(list?.getAttribute('data-agent-list')).toBe('')
    expect(list!.querySelectorAll('[data-agent-row]').length).toBeGreaterThan(0)
    expect(notice.className).toContain('createdNotice')
    await b.runtime.dispose()
  })
})
