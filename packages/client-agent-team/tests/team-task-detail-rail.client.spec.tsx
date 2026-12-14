// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, waitFor } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import type { AgentTeamResearchCheckpoint } from '@contexera/dsh-agent-team/types'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

async function openTask(options?: { readonly seedTaskStatus?: 'todo' | 'in_progress' | 'in_review'; readonly attachments?: readonly (readonly string[])[]; readonly checkpoints?: readonly AgentTeamResearchCheckpoint[]; readonly claimedFirst?: boolean; readonly whiteboard?: { readonly goal?: string; readonly gates?: readonly string[]; readonly signed?: readonly number[]; readonly attempts?: readonly { readonly text: string; readonly author?: string; readonly at?: string }[] } }) {
  const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, ...(options?.seedTaskStatus === undefined ? {} : { seedTaskStatus: options.seedTaskStatus }), ...(options?.checkpoints === undefined ? {} : { taskCheckpoints: options.checkpoints }), ...(options?.whiteboard === undefined ? {} : { seedWhiteboard: options.whiteboard }), seededMessages: [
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
  it('keeps accountable and executor in one participants block without repeating the Task status', async () => {
    const b = await openTask({ seedTaskStatus: 'in_progress' })
    b.publishAgentReply()
    await waitFor(() => expect(b.view.getByTestId('task-detail-rail')).toBeTruthy())
    const rail = b.view.getByTestId('task-detail-rail')
    // The header Pill already states the status; the rail must not say it twice.
    expect(rail.querySelector('[data-task-detail-status]')).toBeNull()
    expect(rail.querySelector('[data-task-participants] h2')?.textContent).toBe('参与人')
    expect(rail.querySelector('[data-task-detail-accountable]')?.textContent).toContain('human')
    const executor = rail.querySelector('[data-task-detail-executor]')!
    expect(executor.textContent).toContain('builder')
    // B3: the executor is the message-stream mention chip, and one click writes that token into the
    // composer. A second click must not append a second chip of the same name.
    const chip = executor.querySelector('button')!
    fireEvent.click(chip)
    await waitFor(() => expect((b.view.getByLabelText('消息内容') as HTMLTextAreaElement).value).toContain('@builder'))
    fireEvent.click(chip)
    expect(((b.view.getByLabelText('消息内容') as HTMLTextAreaElement).value.match(/@builder/g) ?? [])).toHaveLength(1)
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

  it('keeps one page-level source line and drops every per-block caption', async () => {
    const b = await openTask()
    const rail = b.view.getByTestId('task-detail-rail')
    // B6: the per-block 「数据来源」 captions were dev-facing noise on every block; one page-level
    // line still says where the rail's content comes from.
    expect(rail.querySelector('[data-task-board-sources]')?.textContent).toContain('既有来源')
    expect(rail.querySelector('[data-task-block-source]')).toBeNull()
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

  it('puts the three whiteboard cells on top as independent blocks, with attempts read-only', async () => {
    const b = await openTask({ seedTaskStatus: 'in_progress' })
    const rail = b.view.getByTestId('task-detail-rail')
    const slots = [...rail.querySelectorAll('[data-task-write-slot]')]
    expect(slots.map(slot => slot.getAttribute('data-task-write-slot'))).toEqual(['goal', 'gate', 'attempts'])
    // B4/B5: the three cells sit at the participants' level, and the activity log is last.
    const order = [...rail.querySelectorAll('section')].map(section => section.getAttribute('aria-label'))
    expect(order[0]).toBe('参与人')
    expect(order.slice(1, 4)).toEqual(['任务目标', '完成门禁', '执行人尝试'])
    expect(order.at(-1)).toBe('最近活动与检查点')
    for (const slot of slots.slice(0, 2)) {
      // Goal and gate are wired, but an empty cell still says who fills it and when; it must not
      // pretend a value exists or hide the fact that nobody has written it.
      expect(slot.textContent).toContain('还没有。')
      expect(slot.getAttribute('data-task-write-state')).toBe('empty')
    }
    const attempts = slots[2]!
    // The executor attains its line from its own turn, never from this screen: readers get the
    // rule that says so, an empty-state sentence, and no entry of any kind.
    expect(attempts.textContent).toContain('还没有。接手的人每回合收尾写一行。')
    expect(attempts.getAttribute('data-task-write-state')).toBe('empty')
    expect(rail.querySelector('[data-task-attempt-rule]')?.textContent).toContain('当前接手的人')
    expect(attempts.querySelector('button, a, input, textarea, [role="button"]')).toBeNull()
    expect(rail.querySelector('[aria-label="执行人尝试"] button')).toBeNull()
    expect(rail.textContent).not.toContain('未接通')
    await b.runtime.dispose()
  })

  it('lists written attempts newest first with who and when, and offers no way to change one', async () => {
    const b = await openTask({ seedTaskStatus: 'in_progress', whiteboard: { attempts: [
      { text: '第一行：rail 接通', at: '2026-10-14T09:10:00.000Z' },
      { text: '更正：上一行漏了 390 那一屏', at: '2026-10-14T09:20:00.000Z' },
    ] } })
    const rail = b.view.getByTestId('task-detail-rail')
    const slot = rail.querySelector('[data-task-write-slot="attempts"]')!
    await waitFor(() => expect(slot.getAttribute('data-task-write-state')).toBe('written'))
    const lines = [...slot.querySelectorAll('[data-whiteboard-attempt]')]
    // The newest line comes first: 「where it got to」 is what a reader needs on the first screen.
    expect(lines.map(line => line.querySelector('p')?.textContent)).toEqual(['更正：上一行漏了 390 那一屏', '第一行：rail 接通'])
    expect(lines[1]?.textContent).toContain('写于')
    expect(slot.querySelector('button, a, input, textarea, [role="button"]')).toBeNull()
    expect(rail.textContent).not.toContain('未接通')
    await b.runtime.dispose()
  })
})