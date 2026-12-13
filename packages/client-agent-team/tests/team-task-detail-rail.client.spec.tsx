// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, waitFor } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import type { AgentTeamResearchCheckpoint } from '@contexera/dsh-agent-team/types'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

async function openTask(options?: { readonly seedTaskStatus?: 'todo' | 'in_progress' | 'in_review'; readonly attachments?: readonly (readonly string[])[]; readonly checkpoints?: readonly AgentTeamResearchCheckpoint[]; readonly claimedFirst?: boolean }) {
  const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, ...(options?.seedTaskStatus === undefined ? {} : { seedTaskStatus: options.seedTaskStatus }), ...(options?.checkpoints === undefined ? {} : { taskCheckpoints: options.checkpoints }), seededMessages: [
    { body: '任务详情右栏', occurredAt: '2026-10-14T09:00:00.000Z' },
    ...(options?.attachments ?? []).map((ids, index) => ({ body: `提交 ${index + 1}`, occurredAt: `2026-10-14T09:0${index + 1}:00.000Z`, sender: 'agent' as const, attachments: ids })),
  ] })
  // A Claim recorded before the page opens arrives on its first read, the way a reader joining later sees it.
  if (options?.claimedFirst === true) b.publishAgentReply()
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
    // One Message is one row however many files it carries: the first row names both of its attachments.
    expect(rows[0]!.textContent).toContain('report.png')
    expect(rows[0]!.textContent).toContain('diff.png')
    expect(rows[1]!.textContent).toContain('index.png')
    expect(rows[1]!.textContent).not.toContain('report.png')
    expect(rail.textContent).not.toContain('候选 #')

    // The quote carries that Message's own identity: its body is the excerpt the composer shows.
    const reviewed = rows[0]!.getAttribute('data-task-candidate-message')
    fireEvent.click(b.view.getAllByRole('button', { name: '复核' })[0]!)
    const banner = await waitFor(() => {
      const element = b.view.container.querySelector('[class*="replyBanner"]')
      expect(element).not.toBeNull()
      return element as HTMLElement
    })
    expect(banner.textContent).toContain('提交 2')
    expect(banner.getAttribute('data-reply-to')).toBe(reviewed)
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

  it('labels each whiteboard block with its own data source and UI state', async () => {
    const b = await openTask()
    const rail = b.view.getByTestId('task-detail-rail')
    expect(rail.querySelector('[data-task-board-sources]')?.textContent).toContain('既有来源')
    // One generic sentence for the whole page would leave every block reading as the same claim.
    expect(rail.querySelector('[data-task-block-source="status"]')?.textContent).toBe('数据来源：Task／Claim／Activity 投影；本次 UI 状态：照现有')
    expect(rail.querySelector('[data-task-block-source="recent"]')?.textContent).toBe('数据来源：Task Context 检查点 ＋ Thread 时间线；本次 UI 状态：新增')
    expect(rail.querySelector('[data-task-block-source="candidates"]')?.textContent).toBe('数据来源：本 Task 的 Thread 里带附件的消息；本次 UI 状态：改现有')
    await b.runtime.dispose()
  })

  it('lists the Host checkpoint and the timeline claim activity it was handed', async () => {
    const b = await openTask({
      seedTaskStatus: 'in_progress',
      checkpoints: [{ checkpointId: 'checkpoint:1', revision: 2, goal: '把右栏做成白板。再补一句。', acceptanceContract: '三块可读', facts: [] }],
      claimedFirst: true,
    })
    const rail = b.view.getByTestId('task-detail-rail')
    await waitFor(() => expect(rail.querySelector('[data-task-activity-row]')).not.toBeNull())
    // The row shows the sentence, not the checkpoint's whole contract.
    expect(rail.querySelector('[data-task-checkpoint="checkpoint:1"]')?.textContent).toBe('检查点 #2：把右栏做成白板。')
    expect(rail.querySelector('[data-task-activity-row]')?.textContent).toContain('@builder 认领了「Implement API」')
    expect(rail.querySelector('[data-task-activity-empty]')).toBeNull()
    await b.runtime.dispose()
  })

  it('says there is no activity or checkpoint yet instead of drawing an empty table', async () => {
    const b = await openTask()
    const rail = b.view.getByTestId('task-detail-rail')
    await waitFor(() => expect(rail.querySelector('[data-task-activity-empty]')).not.toBeNull())
    expect(rail.querySelector('[data-task-activity-empty]')?.textContent).toContain('还没有活动或检查点')
    expect(rail.querySelector('[data-task-activity-row]')).toBeNull()
    expect(rail.querySelector('[data-task-checkpoint]')).toBeNull()
    expect(rail.querySelector('[data-task-activity-block] table')).toBeNull()
    await b.runtime.dispose()
  })

  it('writes the three write slots as unwired words instead of fake values or fake buttons', async () => {
    const b = await openTask({ seedTaskStatus: 'in_progress' })
    const rail = b.view.getByTestId('task-detail-rail')
    const slots = [...rail.querySelectorAll('[data-task-write-slot]')]
    expect(slots.map(slot => slot.getAttribute('data-task-write-slot'))).toEqual(['goal', 'gate', 'attempts'])
    for (const slot of slots) {
      // The words are text on screen: a disabled attribute alone would tell a reader nothing.
      expect(slot.textContent).toContain('未接通 · 要新写口')
      expect(slot.getAttribute('title')).toBeNull()
      expect(slot.getAttribute('data-task-write-state')).toBe('unwired')
      expect(slot.getAttribute('aria-disabled')).toBe('true')
      expect(slot.querySelector('button, a, input, textarea, [role="button"]')).toBeNull()
      expect(slot.hasAttribute('tabindex')).toBe(false)
    }
    expect(rail.querySelector('[data-task-write-block] button, [data-task-write-block] [role="button"]')).toBeNull()
    fireEvent.click(slots[0]!)
    // Nothing is wired: a click must not quote a message, open a form, or replace the composer.
    expect(b.view.container.querySelector('[class*="replyBanner"]')).toBeNull()
    expect(b.view.container.querySelector('[data-team-composer]')).toBeTruthy()
    await b.runtime.dispose()
  })
})
