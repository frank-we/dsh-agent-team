// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, waitFor } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

async function openTask(options?: { readonly seedTaskStatus?: 'todo' | 'in_progress' | 'in_review'; readonly attachments?: readonly (readonly string[])[] }) {
  const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, ...(options?.seedTaskStatus === undefined ? {} : { seedTaskStatus: options.seedTaskStatus }), seededMessages: [
    { body: '任务详情右栏', occurredAt: '2026-10-14T09:00:00.000Z' },
    ...(options?.attachments ?? []).map((ids, index) => ({ body: `提交 ${index + 1}`, occurredAt: `2026-10-14T09:0${index + 1}:00.000Z`, sender: 'agent' as const, attachments: ids })),
  ] })
  fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
  fireEvent.click(await b.view.findByRole('button', { name: /任务详情右栏/ }))
  await b.view.findByRole('heading', { name: 'Task #1' })
  return b
}

describe('Task detail status rail', () => {
  it('keeps status, accountable Member, and active executor visible on an open Task', async () => {
    const b = await openTask({ seedTaskStatus: 'in_progress' })
    b.publishAgentReply()
    await waitFor(() => expect(b.view.getByTestId('task-detail-rail')).toBeTruthy())
    const rail = b.view.getByTestId('task-detail-rail')
    expect(rail.querySelector('[data-task-detail-status]')?.textContent).toContain('进行中')
    expect(rail.querySelector('[data-task-detail-accountable]')?.textContent).toContain('human')
    expect(rail.querySelector('[data-task-detail-executor]')?.textContent).toContain('builder')
    expect(rail.querySelector('[data-task-detail-review-list]')).toBeNull()
    await b.runtime.dispose()
  })

  it('lists the Thread messages that carry attachments and quotes the reviewed message', async () => {
    const b = await openTask({ attachments: [['index'], ['report', 'diff']] })
    const rail = b.view.getByTestId('task-detail-rail')
    const rows = [...rail.querySelectorAll('[data-task-candidate-message]')]
    expect(rows).toHaveLength(2)
    expect(rows[0]!.textContent).toContain('report.png')
    expect(rows[1]!.textContent).toContain('index.png')
    expect(rail.textContent).not.toContain('候选 #')

    fireEvent.click(b.view.getAllByRole('button', { name: '复核' })[0]!)
    await waitFor(() => expect(b.view.container.querySelector('[class*="replyBanner"]')).not.toBeNull())
    expect((b.view.getByLabelText('消息内容') as HTMLTextAreaElement).value).toBe('')
    await b.runtime.dispose()
  })

  it('says nobody has submitted an attachment instead of drawing an empty table', async () => {
    const b = await openTask()
    const rail = b.view.getByTestId('task-detail-rail')
    expect(rail.querySelector('[data-task-candidate-message]')).toBeNull()
    expect(rail.querySelector('[data-task-candidates-empty]')?.textContent).toBe('还没有人提交附件')
    expect(rail.querySelector('[data-task-detail-review-list]')).toBeNull()
    await b.runtime.dispose()
  })

  it('keeps the rail and timeline after close while the composer is absent', async () => {
    const b = await openTask()
    fireEvent.click(await b.view.findByRole('button', { name: '关闭任务' }))
    await b.view.findByText('任务已关闭，重新打开后可继续讨论')
    expect(b.view.getByTestId('task-detail-rail')).toBeTruthy()
    expect(b.view.container.querySelector('[aria-label="消息时间线"]')).toBeTruthy()
    expect(b.view.container.querySelector('[data-team-composer]')).toBeNull()
    await b.runtime.dispose()
  })
})
