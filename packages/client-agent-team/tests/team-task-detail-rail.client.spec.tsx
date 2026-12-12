// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, waitFor } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

async function openTask(options?: { readonly seedTaskStatus?: 'todo' | 'in_progress' | 'in_review'; readonly artifacts?: readonly { readonly artifactId: string; readonly attemptId: string; readonly candidateRevision: number; readonly kind: 'code' | 'report' | 'data' | 'diff'; readonly ref: string }[] }) {
  const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, ...(options?.artifacts === undefined ? {} : { taskArtifacts: options.artifacts }), ...(options?.seedTaskStatus === undefined ? {} : { seedTaskStatus: options.seedTaskStatus }), seededMessages: [
    { body: '任务详情右栏', occurredAt: '2026-10-14T09:00:00.000Z' },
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

  it('shows Host-ordered candidates by candidateRevision and quotes the selected candidate in the composer', async () => {
    const b = await openTask({ artifacts: [
      { artifactId: 'artifact:zeta', attemptId: 'attempt:zeta', candidateRevision: 7, kind: 'code', ref: 'index.html' },
      { artifactId: 'artifact:alpha', attemptId: 'attempt:alpha', candidateRevision: 3, kind: 'report', ref: 'review.md' },
    ] })
    const rail = b.view.getByTestId('task-detail-rail')
    const candidates = [...rail.querySelectorAll('[data-task-candidate]')]
    expect(candidates.map(row => row.getAttribute('data-task-candidate'))).toEqual(['7', '3'])
    expect(candidates.map(row => row.textContent)).toEqual(expect.arrayContaining(['候选 #7 · index.html复核', '候选 #3 · review.md复核']))
    fireEvent.click(b.view.getAllByRole('button', { name: '复核' })[0]!)
    await waitFor(() => expect(b.view.getByText('复核 · 候选 #7')).toBeTruthy())
    expect((b.view.getByLabelText('消息内容') as HTMLTextAreaElement).value).toBe('')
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
