// @vitest-environment jsdom
/**
 * The edit-Agent dialog's optional-tools path: one narrow Human-only submission, the three facts (saved intent,
 * effective set, application) rendered as three, and a never-optimistic answer to accepted / unchanged / conflict /
 * rejected.
 *
 * The seam is the DOM the Human reads — the checkbox rows with their source labels, the payload the narrow Remote
 * received (retain for saved names, grant tokens for new ones, an empty set restoring defaults), and the sentences the
 * states resolve to — never an internal hook.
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

const toolRegion = (dialog: HTMLElement): HTMLElement => dialog.querySelector('[data-team-tool-selection]') as HTMLElement
const saveButton = (dialog: HTMLElement): HTMLElement => within(dialog).getByRole('button', { name: '保存' }) as HTMLElement
const toolCheckbox = (dialog: HTMLElement, name: string): HTMLElement => within(dialog).getByRole('checkbox', { name }) as HTMLElement

describe('edit-Agent optional tool selection', () => {
  it('renders the directory with its source labels and the three facts as three', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)
    await waitFor(() => { expect(b.memberToolOptions).toHaveBeenCalledWith({ memberId: 'member:builder' }) })
    const region = toolRegion(dialog)
    expect((await within(region).findByRole('checkbox', { name: 'timer_agent' })).getAttribute('checked')).toBeNull()
    expect(region.textContent).toContain('来源未知')
    expect(region.textContent).toContain('未经 Team 验证')
    expect(region.textContent).toContain('未保存任何工具授权')
    expect(region.textContent).toContain('该 Agent 当前无活动会话，已保存的选择待生效')
    expect(region.textContent).not.toContain('当前生效 0 项')
    await b.runtime.dispose()
  })

  it('names a retryable read failure instead of rendering a silent blank or an empty directory', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.failToolOptions('directory read lost')
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    expect((await within(region).findByRole('alert')).textContent).toContain('directory read lost')
    expect(region.textContent).not.toContain('当前没有可分配的全局工具')
    b.failToolOptions(undefined)
    fireEvent.click(within(region).getByRole('button', { name: '重试' }))
    await waitFor(() => { expect(within(region).getByRole('checkbox', { name: 'timer_agent' })).toBeTruthy() })
    await b.runtime.dispose()
  })

  it('submits the narrow interface: saved names retain their grants, new names grant the read tokens', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolState({
      version: 3,
      grants: [{ grantRef: 'tool-grant:saved', name: 'timer_agent', declarationDigest: 'digest' }],
      effective: 'known',
      effectiveGrants: [],
      application: 'pending',
    })
    const dialog = await openEditor(b)
    await waitFor(() => { expect((toolCheckbox(dialog, 'timer_agent') as HTMLInputElement).checked).toBe(true) })
    // One saved grant retained (its grantRef, not a token), one new grant through this read's token.
    fireEvent.click(toolCheckbox(dialog, 'timer_agent_run'))
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    const request = b.submitMemberToolSelection.mock.calls[0]![0] as Record<string, unknown>
    expect(request.memberId).toBe('member:builder')
    expect(request.expectedSelectionVersion).toBe(3)
    expect(request.selected).toEqual([
      { kind: 'retain', grantRef: 'tool-grant:saved' },
      { kind: 'grant', token: 'tool-token:timer_agent_run' },
    ])
    expect(Object.keys(request).sort()).toEqual(['expectedSelectionVersion', 'memberId', 'requestId', 'selected'])
    // The member write is untouched: the tool selection never travels beside a handle or description override.
    expect(b.updateMember).not.toHaveBeenCalled()
    expect(b.view.getByRole('dialog', { name: '编辑 Agent' })).toBeTruthy()
    // The accepted answer is not the applied answer: the re-read brings the projection, and the dialog shows saved.
    await waitFor(() => { expect(toolRegion(dialog).textContent).toContain('工具选择已保存') })
    await waitFor(() => { expect(toolRegion(dialog).textContent).toContain('已保存 2 项工具授权') })
    expect(toolRegion(dialog).textContent).toContain('已保存的选择等待生效')
    await b.runtime.dispose()
  })

  it('answers a version fence with the currently saved selection instead of claiming the save', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)
    await waitFor(() => { expect((toolCheckbox(dialog, 'timer_agent') as HTMLInputElement).checked).toBe(false) })
    fireEvent.click(toolCheckbox(dialog, 'timer_agent_run'))
    // Another save landed after this dialog read the version: the Host answers conflict with what is saved now.
    b.seedToolState({
      version: 4,
      grants: [{ grantRef: 'tool-grant:other', name: 'timer_agent_run', declarationDigest: 'digest' }],
    })
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(toolRegion(dialog).textContent).toContain('工具选择已被另一次保存改动') })
    expect(toolRegion(dialog).textContent).toContain('timer_agent_run')
    expect(toolRegion(dialog).textContent).not.toContain('工具选择已保存')
    expect(b.updateMember).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('renders a closed business refusal as its own sentence, never as a saved selection', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)
    await waitFor(() => { expect((toolCheckbox(dialog, 'timer_agent') as HTMLInputElement).checked).toBe(false) })
    fireEvent.click(toolCheckbox(dialog, 'timer_agent_run'))
    b.rejectToolSubmit('unauthorized')
    fireEvent.click(saveButton(dialog))
    const alert = await within(toolRegion(dialog)).findByRole('alert')
    expect(alert.textContent).toContain('没有权限完成这次工具保存')
    expect(toolRegion(dialog).textContent).not.toContain('工具选择已保存')
    await b.runtime.dispose()
  })

  it('saves the empty set as restoring the tool defaults and keeps unavailable saved rows stated, not hidden', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolState({
      version: 2,
      grants: [{ grantRef: 'tool-grant:vanished', name: 'vanished_tool', declarationDigest: 'digest' }],
      effective: 'unknown',
    })
    b.seedToolOptions([{ name: 'timer_agent', description: '定时任务：查询、创建与管理定时器', available: true }])
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    // The vanished grant keeps its row and its sentence; the effective fact is "unknown", never an empty applied set.
    await waitFor(() => { expect((toolCheckbox(dialog, 'vanished_tool') as HTMLInputElement).checked).toBe(true) })
    expect(region.textContent).toContain('定义已消失')
    expect(region.textContent).toContain('当前生效集合无法确认')
    // Unchecking the only row submits an empty set: restore the tool defaults for this Member.
    fireEvent.click(toolCheckbox(dialog, 'vanished_tool'))
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    const request = b.submitMemberToolSelection.mock.calls[0]![0] as Record<string, unknown>
    expect(request.selected).toEqual([])
    expect(request.expectedSelectionVersion).toBe(2)
    await b.runtime.dispose()
  })

  it('holds the fields back when a tool save was refused or fenced, even when they were edited too', async () => {
    for (const outcome of ['reject', 'conflict'] as const) {
      const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
      const dialog = await openEditor(b)
      fireEvent.change(within(dialog).getByLabelText('名称'), { target: { value: `builder-${outcome}` } })
      await waitFor(() => { expect((toolCheckbox(dialog, 'timer_agent') as HTMLInputElement).checked).toBe(false) })
      fireEvent.click(toolCheckbox(dialog, 'timer_agent_run'))
      if (outcome === 'reject') b.rejectToolSubmit('unauthorized')
      else b.seedToolState({ version: 7, grants: [{ grantRef: 'tool-grant:other', name: 'timer_agent_run', declarationDigest: 'digest' }] })
      fireEvent.click(saveButton(dialog))
      await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
      await waitFor(() => { expect(toolRegion(dialog).textContent).toContain(outcome === 'reject' ? '没有权限完成这次工具保存' : '工具选择已被另一次保存改动') })
      expect(toolRegion(dialog).textContent).not.toContain('工具选择已保存')
      // The refused selection holds the whole submission: no member write rides behind it, and the dialog stays open.
      expect(b.updateMember).not.toHaveBeenCalled()
      expect(b.view.getByRole('dialog', { name: '编辑 Agent' })).toBeTruthy()
      await b.runtime.dispose()
    }
  })

  it('keeps the member fields on their own path: a field-only edit never submits a tool selection', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)
    await waitFor(() => { expect((toolCheckbox(dialog, 'timer_agent') as HTMLInputElement).checked).toBe(false) })
    fireEvent.change(within(dialog).getByLabelText('名称'), { target: { value: 'builder-two' } })
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.updateMember).toHaveBeenCalledTimes(1) })
    expect(b.submitMemberToolSelection).not.toHaveBeenCalled()
    const request = b.updateMember.mock.calls[0]![0] as Record<string, unknown>
    expect('selected' in request).toBe(false)
    await b.runtime.dispose()
  })

  it('re-confirms checked saved tools through the explicit action, without touching the checkboxes', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    // The post-restart shape: saved intent survives, the proof is gone, nothing is effective yet.
    b.seedToolState({
      version: 1,
      grants: [{ grantRef: 'tool-grant:saved', name: 'timer_agent', declarationDigest: 'digest' }],
      effective: 'unknown',
      application: 'confirmation-required',
    })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect((toolCheckbox(dialog, 'timer_agent') as HTMLInputElement).checked).toBe(true) })
    // With the checkbox set unchanged there is nothing to save — until the explicit action is used.
    expect(saveButton(dialog).hasAttribute('disabled')).toBe(true)
    fireEvent.click(await within(region).findByRole('button', { name: '重新确认所选工具' }))
    expect(region.textContent).toContain('已选择重新确认，点击保存授予当前所选工具')
    await waitFor(() => { expect(saveButton(dialog).hasAttribute('disabled')).toBe(false) })
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    const request = b.submitMemberToolSelection.mock.calls[0]![0] as Record<string, unknown>
    // The re-confirmed item grants the token the Human just viewed — not a retain of the old grant.
    expect(request.selected).toEqual([{ kind: 'grant', token: 'tool-token:timer_agent' }])
    expect(request.expectedSelectionVersion).toBe(1)
    expect(b.updateMember).not.toHaveBeenCalled()
    // The accepted answer is not the applied answer: the re-read brings pending, never a faked applied.
    await waitFor(() => { expect(region.textContent).toContain('工具选择已保存') })
    expect(region.textContent).toContain('已保存的选择等待生效')
    expect(region.textContent).not.toContain('已保存的选择已实际生效')
    expect(region.textContent).not.toContain('已选择重新确认')
    await b.runtime.dispose()
  })

  it('batch re-confirms the available saved items and keeps a vanished grant on retain, never granting it', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolState({
      version: 2,
      grants: [
        { grantRef: 'tool-grant:saved-a', name: 'timer_agent', declarationDigest: 'digest' },
        { grantRef: 'tool-grant:saved-b', name: 'timer_agent_run', declarationDigest: 'digest' },
        { grantRef: 'tool-grant:vanished', name: 'vanished_tool', declarationDigest: 'digest' },
      ],
      effective: 'unknown',
      application: 'confirmation-required',
    })
    b.seedToolOptions([
      { name: 'timer_agent', description: '定时任务：查询、创建与管理定时器', available: true },
      { name: 'timer_agent_run', description: '立即运行一个定时任务', available: true },
    ])
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect((toolCheckbox(dialog, 'vanished_tool') as HTMLInputElement).checked).toBe(true) })
    fireEvent.click(within(region).getByRole('button', { name: '重新确认所选工具' }))
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    const request = b.submitMemberToolSelection.mock.calls[0]![0] as Record<string, unknown>
    expect(request.selected).toEqual([
      { kind: 'grant', token: 'tool-token:timer_agent' },
      { kind: 'grant', token: 'tool-token:timer_agent_run' },
      // The vanished grant is only preserved as intent: it cannot be granted again, and it is not silently
      // re-authorized against a current same-named object.
      { kind: 'retain', grantRef: 'tool-grant:vanished' },
    ])
    await b.runtime.dispose()
  })

  it('keeps the draft through a refused save and resubmits it as a fresh request', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolState({
      version: 1,
      grants: [{ grantRef: 'tool-grant:saved', name: 'timer_agent', declarationDigest: 'digest' }],
      effective: 'unknown',
      application: 'confirmation-required',
    })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect((toolCheckbox(dialog, 'timer_agent') as HTMLInputElement).checked).toBe(true) })
    fireEvent.click(within(region).getByRole('button', { name: '重新确认所选工具' }))
    b.rejectToolSubmit('unauthorized')
    fireEvent.click(saveButton(dialog))
    expect((await within(region).findByRole('alert')).textContent).toContain('没有权限完成这次工具保存')
    // The refusal resets nothing: the checkbox and the recorded re-confirmation survive for the retry.
    expect((toolCheckbox(dialog, 'timer_agent') as HTMLInputElement).checked).toBe(true)
    expect(region.textContent).toContain('已选择重新确认，点击保存授予当前所选工具')
    fireEvent.change(within(dialog).getByLabelText('名称'), { target: { value: 'builder-refused' } })
    expect(b.updateMember).not.toHaveBeenCalled()
    // A retry of the same draft goes out as a new request the Human still stands behind.
    b.rejectToolSubmit(null)
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(2) })
    const retried = b.submitMemberToolSelection.mock.calls[1]![0] as Record<string, unknown>
    expect(retried.selected).toEqual([{ kind: 'grant', token: 'tool-token:timer_agent' }])
    await b.runtime.dispose()
  })

  it('keeps the recorded token through a re-read instead of silently swapping it for the new one', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolState({
      version: 1,
      grants: [{ grantRef: 'tool-grant:saved', name: 'timer_agent', declarationDigest: 'digest' }],
      effective: 'unknown',
      application: 'confirmation-required',
    })
    const dialog = await openEditor(b)
    await waitFor(() => { expect((toolCheckbox(dialog, 'timer_agent') as HTMLInputElement).checked).toBe(true) })
    fireEvent.click(within(toolRegion(dialog)).getByRole('button', { name: '重新确认所选工具' }))
    // A definition change minted new tokens and the wake re-read them; the draft still carries what the Human saw.
    const readsBefore = b.memberToolOptions.mock.calls.length
    b.rotateToolTokens()
    b.publishWorkspaceUpdate()
    await waitFor(() => { expect(b.memberToolOptions.mock.calls.length).toBeGreaterThan(readsBefore) })
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    const request = b.submitMemberToolSelection.mock.calls[0]![0] as Record<string, unknown>
    expect(request.selected).toEqual([{ kind: 'grant', token: 'tool-token:timer_agent' }])
    await b.runtime.dispose()
  })

  it('states a checked new tool that vanished from the directory and holds the draft instead of a silent save', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(toolCheckbox(dialog, 'timer_agent')).toBeTruthy() })
    // The Human drafts a new grant, and the directory re-read no longer carries that tool at all.
    fireEvent.click(toolCheckbox(dialog, 'timer_agent_run'))
    b.seedToolOptions([{ name: 'timer_agent', description: '定时任务：查询、创建与管理定时器', available: true }])
    b.publishWorkspaceUpdate()
    await waitFor(() => { expect(b.memberToolOptions.mock.calls.length).toBeGreaterThan(1) })
    // The vanished selection stays a visible, removable draft row with its own sentence — never a silent gate.
    const missing = await within(region).findByText('所选工具当前不在可授目录中，不能授予：timer_agent_run')
    expect(missing).toBeTruthy()
    // The save button is explicitly held back while an ungrantable name is checked.
    expect(saveButton(dialog).hasAttribute('disabled')).toBe(true)
    expect(b.submitMemberToolSelection).not.toHaveBeenCalled()
    // Unchecking the vanished name removes it from the draft and the dialog becomes submittable again.
    fireEvent.click(toolCheckbox(dialog, 'timer_agent_run'))
    await waitFor(() => { expect(within(region).queryByText('所选工具当前不在可授目录中，不能授予：timer_agent_run')).toBeNull() })
    await b.runtime.dispose()
  })

  it('re-reads the directory on a presence wake while the dialog stands open', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(toolCheckbox(dialog, 'timer_agent')).toBeTruthy() })
    // The Host reports tool invalidation on the presence scope (proof failure -> reportChanged), not workspace.
    const readsBefore = b.memberToolOptions.mock.calls.length
    b.seedToolOptions([])
    b.publishPresence()
    await waitFor(() => { expect(b.memberToolOptions.mock.calls.length).toBeGreaterThan(readsBefore) })
    // The re-read carries the new directory: the empty-directory sentence replaces the rows, so an open dialog
    // never keeps showing the uninstalled tool as grantable.
    await waitFor(() => { expect(region.textContent).toContain('当前没有可分配的全局工具') })
    expect(within(region).queryByRole('checkbox', { name: 'timer_agent' })).toBeNull()
    await b.runtime.dispose()
  })
})
