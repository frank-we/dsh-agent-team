// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

async function openTask(options?: { readonly seedTaskStatus?: 'todo' | 'in_progress' | 'in_review'; readonly claimedFirst?: boolean; readonly whiteboard?: { readonly goal?: string; readonly gates?: readonly string[]; readonly signed?: readonly number[] } }) {
  const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true,
    ...(options?.seedTaskStatus === undefined ? {} : { seedTaskStatus: options.seedTaskStatus }),
    ...(options?.whiteboard === undefined ? {} : { seedWhiteboard: options.whiteboard }),
    seededMessages: [{ body: '白板写口', occurredAt: '2026-10-14T09:00:00.000Z' }] })
  if (options?.claimedFirst === true) b.publishAgentReply()
  fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
  fireEvent.click(await b.view.findByRole('button', { name: /白板写口/ }))
  await b.view.findByRole('heading', { name: 'Task #1' })
  return b
}

const goalSlot = (b: Awaited<ReturnType<typeof openTask>>): HTMLElement => b.view.getByTestId('task-detail-rail').querySelector('[data-task-write-slot="goal"]')!
const gateSlot = (b: Awaited<ReturnType<typeof openTask>>): HTMLElement => b.view.getByTestId('task-detail-rail').querySelector('[data-task-write-slot="gate"]')!

describe('Task whiteboard writes', () => {
  it('writes the goal and the gate rows in one save, and rewrites the draft while nobody has claimed it', async () => {
    const b = await openTask()
    expect(goalSlot(b).textContent).toContain('还没有。')
    fireEvent.click(within(goalSlot(b).closest('section') as HTMLElement).getByRole('button', { name: '编辑目标与门禁' }))
    fireEvent.change(b.view.getByLabelText('目标内容'), { target: { value: '把白板写进去' } })
    fireEvent.change(b.view.getByLabelText('门禁条目（一行一条）'), { target: { value: '目标能写\n门禁能勾' } })
    fireEvent.click(b.view.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(goalSlot(b).querySelector('[data-whiteboard-goal]')?.textContent).toBe('把白板写进去'))
    expect([...gateSlot(b).querySelectorAll('[data-whiteboard-gate]')].map(row => row.firstElementChild?.textContent)).toEqual(['目标能写', '门禁能勾'])
    // Slice 1 has no version rewrite: nothing on the page may claim a v2 path exists.
    expect(b.view.getByTestId('task-detail-rail').textContent).not.toContain('目标 v2')
    // Positive control: while nobody has claimed it, a second draft is not blocked either.
    fireEvent.click(within(goalSlot(b).closest('section') as HTMLElement).getByRole('button', { name: '编辑目标与门禁' }))
    fireEvent.change(b.view.getByLabelText('目标内容'), { target: { value: '把白板写进去（改一版草稿）' } })
    fireEvent.click(b.view.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(goalSlot(b).querySelector('[data-whiteboard-goal]')?.textContent).toBe('把白板写进去（改一版草稿）'))
    expect(b.view.getByTestId('task-detail-rail').textContent).not.toContain('目标 v2')
  })

  it('offers no draft entry once someone has claimed the Task', async () => {
    const b = await openTask({ seedTaskStatus: 'in_progress', claimedFirst: true })
    // The claim is visible as the executor chip; the draft entry must be absent, not disabled.
    expect(b.view.getByTestId('task-detail-rail').querySelector('[data-task-detail-executor]')?.textContent).toContain('builder')
    expect(within(goalSlot(b).closest('section') as HTMLElement).queryByRole('button', { name: '编辑目标与门禁' })).toBeNull()
    expect(goalSlot(b).querySelector('button, input, textarea, [role="button"]')).toBeNull()
  })

  it('signs a gate with who and when, and lets the signer withdraw it', async () => {
    const b = await openTask({ seedTaskStatus: 'in_review', whiteboard: { goal: '把白板写进去', gates: ['目标能写', '门禁能勾'], signed: [1] } })
    const rail = b.view.getByTestId('task-detail-rail')
    // A signature is a name and an instant: the header row shows both.
    expect(rail.querySelector('[data-whiteboard-gate="gate-1"] [data-whiteboard-signature]')?.textContent).toContain('human 核过')
    const second = rail.querySelector('[data-whiteboard-gate="gate-2"]') as HTMLElement
    fireEvent.click(within(second).getByRole('button', { name: '核过 · 签名' }))
    await waitFor(() => expect(rail.querySelector('[data-whiteboard-gate="gate-2"] [data-whiteboard-signature]')?.textContent).toContain('human 核过'))
    fireEvent.click(within(rail.querySelector('[data-whiteboard-gate="gate-2"]') as HTMLElement).getByRole('button', { name: '撤回我的签名' }))
    await waitFor(() => expect(rail.querySelector('[data-whiteboard-gate="gate-2"] [data-whiteboard-signature]')).toBeNull())
  })

  it('reads the ticks in the accept dialog instead of forcing a tick there', async () => {
    const b = await openTask({ seedTaskStatus: 'in_progress', claimedFirst: true, whiteboard: { goal: '把白板写进去', gates: ['目标能写', '门禁能勾'], signed: [1] } })
    fireEvent.click(b.view.getByRole('button', { name: '验收' }))
    // The dialog is a reader: it lists what is signed and what is not, and asks nobody to fill it in.
    await b.view.findByText('门禁已核 1 条，未核 1 条。')
    expect(b.view.getByText('已核 · 目标能写')).toBeTruthy()
    expect(b.view.getByText('未核 · 门禁能勾')).toBeTruthy()
  })

  it('prints a different sentence for a refused write, a stale revision and an unconfirmed one, keeping the old value', async () => {
    const b = await openTask({ seedTaskStatus: 'in_review', whiteboard: { goal: '旧目标', gates: ['门禁能勾'], signed: [1] } })
    fireEvent.click(within(goalSlot(b).closest('section') as HTMLElement).getByRole('button', { name: '编辑目标与门禁' }))
    const save = async (goal: string): Promise<void> => {
      fireEvent.change(b.view.getByLabelText('目标内容'), { target: { value: goal } })
      fireEvent.click(b.view.getByRole('button', { name: '保存' }))
    }
    b.seedWhiteboardOutcome('rejected-writer')
    await save('不该写进去')
    await waitFor(() => expect(b.view.getByTestId('task-detail-rail').querySelector('[data-whiteboard-notice]')?.textContent).toContain('没写进去'))
    b.seedWhiteboardOutcome('stale')
    await save('也不该写进去')
    await waitFor(() => expect(b.view.getByTestId('task-detail-rail').querySelector('[data-whiteboard-notice]')?.textContent).toContain('刚被别人改过'))
    b.seedWhiteboardOutcome('failure')
    await save('还是不该写进去')
    await waitFor(() => expect(b.view.getByTestId('task-detail-rail').querySelector('[data-whiteboard-notice]')?.textContent).toContain('还没确认'))
    // Every branch kept the cell's old value: a failed write never blanks or pre-saves it.
    expect(goalSlot(b).querySelector('[data-whiteboard-goal]')?.textContent).toBe('旧目标')
  })
})
