// @vitest-environment jsdom
/**
 * The edit-Agent dialog's model target path: one narrow submission, non-optimistic feedback, and the three facts
 * (target saved, echo onto the current Session binding, application) rendered as three.
 *
 * The seam is the DOM the Human reads — the copy a state resolves to, the payload the narrow Remote received, and
 * whether the dialog stayed open on a refused target — never an internal hook.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

type Bench = Awaited<ReturnType<typeof runtimeWithTeam>>

async function openEditor(b: Bench): Promise<HTMLElement> {
  await b.view.findByText('builder')
  fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
  fireEvent.click(await within(document.body).findByRole('menuitem', { name: '编辑 Agent' }))
  return await b.view.findByRole('dialog', { name: '编辑 Agent' }) as HTMLElement
}

async function pickModel(dialog: HTMLElement, name: string): Promise<void> {
  fireEvent.click(await within(dialog).findByRole('button', { name: '模型' }))
  fireEvent.click(await within(document.body).findByRole('menuitem', { name }))
}

const targetRegion = (dialog: HTMLElement): HTMLElement => dialog.querySelector('[data-team-model-target]') as HTMLElement
const saveButton = (dialog: HTMLElement): HTMLElement => within(dialog).getByRole('button', { name: '保存' }) as HTMLElement

describe('edit-Agent model target', () => {
  it('reads the projection on open and renders the echo and application states as their own facts', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedModelProjection({ echo: 'pending', application: 'idle' })
    const dialog = await openEditor(b)
    await waitFor(() => { expect(b.memberModelTarget).toHaveBeenCalledWith({ memberId: 'member:builder', workspaceId: 'w1' }) })
    await waitFor(() => { expect(targetRegion(dialog).textContent).toContain('尚未实际应用') })
    expect(targetRegion(dialog).textContent).toContain('会话回显待确认')
    await b.runtime.dispose()
  })

  it('says what the projection read is doing instead of rendering a silent blank', async () => {
    // The loading face is transient, so this holds it open: a read that has not landed yet must name itself while it
    // runs, and the state region must not present a target that no read has answered for.
    let release!: (result: Awaited<ReturnType<Bench['memberModelTarget']>>) => void
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.memberModelTarget.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const dialog = await openEditor(b)
    await waitFor(() => { expect(targetRegion(dialog).textContent).toContain('正在读取模型目标…') })
    expect(targetRegion(dialog).textContent).not.toContain('尚未实际应用')
    release({ ok: true, value: {
      target: null, targetVersion: 0, echo: { kind: 'pending' }, application: { kind: 'idle' }, lastActual: null,
    } } as never)
    await waitFor(() => { expect(targetRegion(dialog).textContent).toContain('尚未实际应用') })
    await b.runtime.dispose()
  })

  it('shows a retryable read failure and withholds a model save that has no version to fence with', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.failModelTarget('projection read lost')
    const dialog = await openEditor(b)
    expect((await within(dialog).findByRole('alert')).textContent).toContain('projection read lost')
    await pickModel(dialog, 'DeepSeek Chat')
    await waitFor(() => { expect(saveButton(dialog).hasAttribute('disabled')).toBe(true) })
    // A read that was rejected outright (a transport that died mid-call) reaches the same face and the same retry.
    b.memberModelTarget.mockRejectedValueOnce(new Error('transport died mid-call'))
    fireEvent.click(within(dialog).getByRole('button', { name: '重试' }))
    expect((await within(dialog).findByRole('alert')).textContent).toContain('transport died mid-call')
    await waitFor(() => { expect(saveButton(dialog).hasAttribute('disabled')).toBe(true) })
    await b.runtime.dispose()
  })

  it('submits the target through the narrow interface only, and keeps the dialog on the accepted states', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)
    await waitFor(() => { expect(targetRegion(dialog).textContent).toContain('尚未实际应用') })
    await pickModel(dialog, 'DeepSeek Chat')
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberModelTarget).toHaveBeenCalledTimes(1) })
    const request = b.submitMemberModelTarget.mock.calls[0]![0] as Record<string, unknown>
    expect(request.memberId).toBe('member:builder')
    expect(request.model).toEqual({ provider: 'deepseek-official', model: 'deepseek-chat' })
    expect(request.expectedTargetVersion).toBe(0)
    expect(Object.keys(request).sort()).toEqual(['expectedTargetVersion', 'memberId', 'model', 'requestId'])
    // The member write is untouched: the target never travels beside a handle or a description override.
    expect(b.updateMember).not.toHaveBeenCalled()
    expect(b.view.getByRole('dialog', { name: '编辑 Agent' })).toBeTruthy()
    await waitFor(() => { expect(targetRegion(dialog).textContent).toContain('目标已保存') })
    expect(targetRegion(dialog).textContent).toContain('已保存，尚未实际应用')
    expect(targetRegion(dialog).textContent).toContain('会话回显已确认')
    await b.runtime.dispose()
  })

  it('answers a version fence with the currently accepted target instead of claiming the save', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)
    await waitFor(() => { expect(targetRegion(dialog).textContent).toContain('尚未实际应用') })
    await pickModel(dialog, 'DeepSeek Chat')
    // Another save landed after this dialog read the version: the Host answers conflict with what the target is now.
    b.seedModelProjection({ target: { provider: 'deepseek-official', model: 'deepseek-reasoner' } })
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(targetRegion(dialog).textContent).toContain('目标已被另一次保存改动') })
    expect(targetRegion(dialog).textContent).toContain('deepseek-official / deepseek-reasoner')
    expect(targetRegion(dialog).textContent).not.toContain('目标已保存')
    expect(b.updateMember).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('renders a closed business refusal as its own sentence, never as a saved target', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)
    await waitFor(() => { expect(targetRegion(dialog).textContent).toContain('尚未实际应用') })
    await pickModel(dialog, 'DeepSeek Chat')
    b.rejectModelSubmit('unauthorized')
    fireEvent.click(saveButton(dialog))
    const alert = await within(targetRegion(dialog)).findByRole('alert')
    expect(alert.textContent).toContain('没有权限完成这次保存')
    expect(targetRegion(dialog).textContent).not.toContain('目标已保存')
    await b.runtime.dispose()
  })

  it('holds the other fields back when a target save was refused or fenced, even when they were edited too', async () => {
    // This exercises the outcome gate directly: the existing conflict and refusal cases leave the fields untouched, so
    // their "updateMember was not called" outcome could also come from the no-fields shortcut. Editing the name first
    // forces the submission past the gate, and a refused target must still be the reason no member write follows.
    for (const outcome of ['reject', 'conflict'] as const) {
      const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
      const dialog = await openEditor(b)
      await waitFor(() => { expect(targetRegion(dialog).textContent).toContain('尚未实际应用') })
      fireEvent.change(within(dialog).getByLabelText('名称'), { target: { value: `builder-${outcome}` } })
      await pickModel(dialog, 'DeepSeek Chat')
      if (outcome === 'reject') b.rejectModelSubmit('unauthorized')
      else b.seedModelProjection({ target: { provider: 'deepseek-official', model: 'deepseek-reasoner' } })
      fireEvent.click(saveButton(dialog))
      await waitFor(() => { expect(b.submitMemberModelTarget).toHaveBeenCalledTimes(1) })
      await waitFor(() => { expect(targetRegion(dialog).textContent).toContain(outcome === 'reject' ? '没有权限完成这次保存' : '目标已被另一次保存改动') })
      expect(targetRegion(dialog).textContent).not.toContain('目标已保存')
      // The refused target holds the whole submission: no member write rides behind it, and the dialog stays open.
      expect(b.updateMember).not.toHaveBeenCalled()
      expect(b.view.getByRole('dialog', { name: '编辑 Agent' })).toBeTruthy()
      await b.runtime.dispose()
    }
  })

  it('re-reads the projection on a Workspace wake, so a pending echo turns confirmed without a new save', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedModelProjection({ echo: 'pending', application: 'pending' })
    const dialog = await openEditor(b)
    await waitFor(() => { expect(targetRegion(dialog).textContent).toContain('会话回显待确认') })
    await b.changeSubscriptionsReady()
    b.seedModelProjection({ echo: 'confirmed' })
    b.publishWorkspaceUpdate()
    await waitFor(() => { expect(targetRegion(dialog).textContent).toContain('会话回显已确认') })
    expect(b.submitMemberModelTarget).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('keeps the member fields on their own path: a field-only edit never submits a target', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)
    await waitFor(() => { expect(targetRegion(dialog).textContent).toContain('尚未实际应用') })
    fireEvent.change(within(dialog).getByLabelText('名称'), { target: { value: 'builder-two' } })
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.updateMember).toHaveBeenCalledTimes(1) })
    expect(b.submitMemberModelTarget).not.toHaveBeenCalled()
    const request = b.updateMember.mock.calls[0]![0] as Record<string, unknown>
    expect('model' in request).toBe(false)
    await b.runtime.dispose()
  })

  it('renders the defensive application keys when the Host reports a state M04 cannot reach', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedModelProjection({ application: 'paused', appCode: 'preparation-failed' })
    const dialog = await openEditor(b)
    await waitFor(() => { expect(targetRegion(dialog).textContent).toContain('应用已暂停，等待人工恢复') })
    await b.runtime.dispose()
  })
})
