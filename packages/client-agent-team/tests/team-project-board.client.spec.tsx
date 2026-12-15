// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.setConfig({ testTimeout: 30_000 })
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import type { AgentTeamMemberId, AgentTeamTaskBoard, AgentTeamTaskBoardItem } from '@contexera/dsh-agent-team/types'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

describe('Team Project board', () => {
  it('switches feed and board through the header tabs and opens a Task card on the Thread level', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'todo', seededMessages: [
      { body: '实现 API 网关\n细节在 Thread 里', occurredAt: '2026-10-14T09:00:00.000Z' },
    ] })
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    expect(await b.view.findByRole('heading', { name: '# engineering' })).toBeTruthy()
    expect(b.view.container.querySelector('[data-team-project]')).toBeTruthy()
    // The feed is the default reading: its tab is selected, and both the
    // timeline entry and the composer stand in the content seat.
    const feedTab = b.view.getByRole('tab', { name: '主对话' })
    const boardTab = b.view.getByRole('tab', { name: '看板' })
    expect(feedTab.getAttribute('aria-selected')).toBe('true')
    expect(boardTab.getAttribute('aria-selected')).toBe('false')
    // The switch is a composite control: one tab stop for the group, and each
    // tab names the panel it controls.
    expect(feedTab.getAttribute('tabindex')).toBe('0')
    expect(boardTab.getAttribute('tabindex')).toBe('-1')
    expect(b.view.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(feedTab.id)
    expect(b.view.getByRole('button', { name: /^打开 Task #1：/ })).toBeTruthy()
    expect(b.view.getByRole('textbox', { name: '消息内容' })).toBeTruthy()

    fireEvent.click(boardTab)
    expect(boardTab.getAttribute('aria-selected')).toBe('true')
    expect(feedTab.getAttribute('aria-selected')).toBe('false')
    expect(boardTab.getAttribute('tabindex')).toBe('0')
    expect(feedTab.getAttribute('tabindex')).toBe('-1')
    expect(b.view.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(boardTab.id)
    // The board is a full-content switch: the composer leaves with the feed.
    expect(b.view.queryByRole('textbox', { name: '消息内容' })).toBeNull()
    for (const column of ['待处理', '进行中', '待验收', '已完成']) expect(b.view.getByText(column)).toBeTruthy()
    // The seeded Task sits in its state column with the entry row's facts
    // re-dealt for scanning: number, the opener's first line, nobody on it.
    const card = b.view.getByRole('button', { name: '打开 Task #1' })
    expect(card.textContent).toContain('Task #1')
    expect(card.textContent).toContain('实现 API 网关')
    expect(card.textContent).not.toContain('细节在 Thread 里')
    expect(card.textContent).toContain('还没人接手')
    // The card names who owns the Task's outcome; the Human sees itself.
    expect(card.textContent).toContain('你负责')
    expect(card.querySelector('time')?.getAttribute('dateTime')).toBe('2026-10-14T09:00:00.000Z')
    // An empty column still states its heading and its own zero; it does not
    // print a second placeholder row inside a column the count already closed.
    const columns = b.view.getAllByText(/^(待处理|进行中|待验收|已完成)$/).map(head => head.parentElement)
    expect(columns).toHaveLength(4)
    expect(within(columns[1]!).queryByRole('button')).toBeNull()

    // A card opens the existing Thread level — the same place the feed's
    // entry row goes, not a new surface.
    fireEvent.click(card)
    expect(await b.view.findByRole('heading', { name: 'Task #1' })).toBeTruthy()
    fireEvent.click(b.view.getByRole('button', { name: '返回项目' }))
    expect(await b.view.findByRole('heading', { name: '# engineering' })).toBeTruthy()
    // Returning remounts the page on its default reading; switching back to
    // the feed restores the timeline and the composer.
    expect(b.view.getByRole('tab', { name: '主对话' }).getAttribute('aria-selected')).toBe('true')
    expect(b.view.getByRole('button', { name: /^打开 Task #1：/ })).toBeTruthy()
    expect(b.view.getByRole('textbox', { name: '消息内容' })).toBeTruthy()
    await b.runtime.dispose()
  })

  it('discloses a suspended accountable owner instead of presenting the Task as normally staffed', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true,
      seededMessages: [{ sender: 'human', body: '实现 API 网关', occurredAt: '2026-10-14T09:00:00.000Z' }] })
    b.loadTaskBoard.mockImplementation(async () => ({ ok: true, value: { humanMemberId: 'member:human', open: [{
      workspaceId: 'w1', projectRef: 'project:engineering', projectName: 'engineering',
      task: { taskRef: 'task:1', projectRef: 'project:engineering', threadRef: 'thread:1', status: 'in_progress', resolution: 'open', accountable: 'member:iris', sourceThreadRefs: [] },
      taskNumber: 1, threadRef: 'thread:1', subject: '实现 API 网关', liveClaimOwners: [],
      accountableOwner: { memberId: 'member:iris', name: 'Iris', state: 'suspended' },
      lastActivitySequence: 1, lastActivityAt: '2026-10-14T09:00:00.000Z', relation: 'project-owner', needsAcceptance: false,
    }], finished: [], finishedTruncated: false } }))
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    fireEvent.click(await b.view.findByRole('tab', { name: '看板' }))
    await waitFor(() => expect(b.view.getByText('负责人已暂停')).toBeTruthy())
    await b.runtime.dispose()
  })

  it('moves the selection with the arrow keys and reaches every tab from the keyboard', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'todo', seededMessages: [
      { body: '实现 API 网关', occurredAt: '2026-10-14T09:00:00.000Z' },
    ] })
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    const feedTab = await b.view.findByRole('tab', { name: '主对话' })
    const boardTab = b.view.getByRole('tab', { name: '看板' })
    const latestTab = b.view.getByRole('tab', { name: '最新' })
    feedTab.focus()
    // Right moves the selection and the focus together, so the reader never has
    // to press a key on a tab that is not the one they are standing on.
    fireEvent.keyDown(b.view.getByRole('tablist'), { key: 'ArrowRight' })
    expect(boardTab.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(boardTab)
    // The strip's cycle now runs through all three tabs; the Latest spec walks
    // its full cycle, and here it only matters that the wrap keeps going.
    fireEvent.keyDown(b.view.getByRole('tablist'), { key: 'ArrowRight' })
    expect(latestTab.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(b.view.getByRole('tablist'), { key: 'ArrowRight' })
    expect(feedTab.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(feedTab)
    // Home and End reach the ends of the strip without stepping through it.
    fireEvent.keyDown(b.view.getByRole('tablist'), { key: 'End' })
    expect(latestTab.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(b.view.getByRole('tablist'), { key: 'Home' })
    expect(feedTab.getAttribute('aria-selected')).toBe('true')
    // An unrelated key is left alone: it must not steal typing or scrolling.
    fireEvent.keyDown(b.view.getByRole('tablist'), { key: 'ArrowDown' })
    expect(feedTab.getAttribute('aria-selected')).toBe('true')
    await b.runtime.dispose()
  })

  // The board is a Task view, not a second reading of the loaded Message window:
  // the ticket's regression is that it once inherited the feed's paging and its
  // counters only described whatever Messages happened to be loaded.
  it('shows every Task of the project and never inherits the feed\'s paging', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'in_progress', seededMessages: [
      { body: '实现 API 网关', occurredAt: '2026-10-14T09:00:00.000Z' },
    ] })
    b.viewProjects.mockImplementation(async () => ({
      ok: true,
      value: {
        humanMemberId: 'member:human',
        projects: [{ projectRef: 'project:engineering', workspaceId: 'w1', name: 'engineering', description: 'Engineering work', createdAtSequence: 1 }],
        members: [],
        owners: [], rulesVersion: 2,
        // `task:2` sits in no loaded Message: only the Host board can surface it,
        // which is what pins the board's coverage to the Project rather than the feed.
        tasks: [
          { taskRef: 'task:1', projectRef: 'project:engineering', threadRef: 'thread:1', status: 'in_progress', resolution: 'open' },
          { taskRef: 'task:2', projectRef: 'project:engineering', threadRef: 'thread:2', status: 'todo', resolution: 'open' },
        ],
        threads: [{ threadRef: 'thread:1', taskRef: 'task:1', revision: 2 }, { threadRef: 'thread:2', taskRef: 'task:2', revision: 1 }],
        taskNumbers: [{ taskRef: 'task:1', taskNumber: 1 }, { taskRef: 'task:2', taskNumber: 2 }],
        items: [{
          message: { messageRef: 'message:seed-0', projectRef: 'project:engineering', threadRef: 'thread:1', taskRef: 'task:1', sender: 'member:human', body: '实现 API 网关', topLevel: true, sequence: 1, occurredAt: '2026-10-14T09:00:00.000Z' },
          mentions: [],
          task: { taskRef: 'task:1', projectRef: 'project:engineering', threadRef: 'thread:1', status: 'in_progress', resolution: 'open' },
          taskNumber: 1,
          thread: { threadRef: 'thread:1', taskRef: 'task:1', revision: 2 },
          liveClaimOwners: [],
          messageCount: 1,
          lastActivityAt: '2026-10-14T09:00:00.000Z',
        }],
        claims: [], activities: [], cursor: 1,
        // Older Messages exist beyond this window. The board must ignore that
        // entirely: no paging control, and no read issued to fill its columns.
        hasMore: true,
      },
    }))
    b.loadTaskBoard.mockImplementation(async () => ({
      ok: true,
      value: {
        humanMemberId: 'member:human',
        open: [
          { workspaceId: 'w1', projectRef: 'project:engineering', projectName: 'engineering', threadRef: 'thread:2',
            task: { taskRef: 'task:2', projectRef: 'project:engineering', threadRef: 'thread:2', status: 'todo', resolution: 'open' },
            taskNumber: 2, subject: '接入计费', liveClaimOwners: [], accountableOwner: { memberId: 'member:human', name: 'human' },
            lastActivitySequence: 2, lastActivityAt: '2026-10-14T10:00:00.000Z', relation: 'project-owner', needsAcceptance: false },
          { workspaceId: 'w1', projectRef: 'project:engineering', projectName: 'engineering', threadRef: 'thread:1',
            task: { taskRef: 'task:1', projectRef: 'project:engineering', threadRef: 'thread:1', status: 'in_progress', resolution: 'open' },
            taskNumber: 1, subject: '实现 API 网关', liveClaimOwners: [], accountableOwner: { memberId: 'member:human', name: 'human' },
            lastActivitySequence: 1, lastActivityAt: '2026-10-14T09:00:00.000Z', relation: 'project-owner', needsAcceptance: false },
        ],
        finished: [],
        finishedTruncated: false,
      },
    }))
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    fireEvent.click(await b.view.getByRole('tab', { name: '看板' }))
    // (a) The board carries no Message-paging control of its own.
    await waitFor(() => expect(b.view.getByText('实现 API 网关')).toBeTruthy())
    expect(b.view.queryByRole('button', { name: '加载更早消息' })).toBeNull()
    // (b) A Task absent from the loaded window still reaches its column.
    expect(b.view.getByText('接入计费')).toBeTruthy()
    // Switching tabs issues no read of the Project: the board is not a reason to
    // page the feed, so its content cannot drift with the feed's window.
    const before = b.viewProjects.mock.calls.length
    fireEvent.click(b.view.getByRole('tab', { name: '主对话' }))
    fireEvent.click(b.view.getByRole('tab', { name: '看板' }))
    await Promise.resolve()
    expect(b.viewProjects.mock.calls.length).toBe(before)
    await b.runtime.dispose()
  })

  it('expands the finished column to the whole resolved history on demand', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'done', seededMessages: [
      { body: '完成旧任务', occurredAt: '2026-10-14T09:00:00.000Z' },
    ] })
    // Seven resolved Tasks: more than the Host's default page of five.
    const finished = Array.from({ length: 7 }, (_unused, index) => ({
      workspaceId: 'w1', projectRef: 'project:engineering', projectName: 'engineering', threadRef: `thread:${index + 1}`,
      task: { taskRef: `task:${index + 1}`, projectRef: 'project:engineering', threadRef: `thread:${index + 1}`, status: 'done', resolution: 'open' },
      taskNumber: index + 1, subject: `已完成 ${index + 1}`, liveClaimOwners: [], accountableOwner: { memberId: 'member:human', name: 'human' },
      lastActivitySequence: index + 1, lastActivityAt: '2026-10-14T09:00:00.000Z', relation: 'project-owner', needsAcceptance: false,
    }))
    const page = (finishedLimit: number | undefined) => ({
      ok: true as const,
      value: { humanMemberId: 'member:human', open: [], finished: finishedLimit === undefined ? finished.slice(-5) : finished.slice(-finishedLimit),
        finishedTruncated: finished.length > (finishedLimit ?? 5) },
    })
    b.loadTaskBoard.mockImplementation(async (request: { finishedLimit?: number }) => page(request.finishedLimit))
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    fireEvent.click(await b.view.getByRole('tab', { name: '看板' }))
    // The column opens on the Host's page, so the oldest work is still hidden.
    expect(await b.view.findByText('已完成 7')).toBeTruthy()
    expect(b.view.queryByText('已完成 1')).toBeNull()
    fireEvent.click(b.view.getByRole('button', { name: '展开全部已完成' }))
    // Expanding asks for a deeper slice rather than re-deriving the old one.
    await waitFor(() => expect(b.view.getByText('已完成 1')).toBeTruthy())
    expect(b.loadTaskBoard.mock.calls.at(-1)?.[0]).toMatchObject({ finishedLimit: 100 })
    // The control retires once the column shows everything.
    expect(b.view.queryByRole('button', { name: '展开全部已完成' })).toBeNull()
    // A change event refreshes the board with whatever the reader had asked for:
    // the expanded page must survive it, or the column silently collapses under them.
    b.publishProjectUpdate()
    await waitFor(() => expect(b.loadTaskBoard.mock.calls.length).toBeGreaterThan(1))
    await waitFor(() => expect(b.loadTaskBoard.mock.calls.at(-1)?.[0]).toMatchObject({ finishedLimit: 100 }))
    expect(b.view.getByText('已完成 1')).toBeTruthy()
    await b.runtime.dispose()
  })

  // A full page is not proof of an older one. This case and the next pin the two
  // edges where counting rows instead of reading the Host's truncation signal
  // offered a control that changed nothing.
  it('offers no expand control when the page is full but nothing was cut', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'done', seededMessages: [
      { body: '完成旧任务', occurredAt: '2026-10-14T09:00:00.000Z' },
    ] })
    // Exactly the Host's default page: a full column with no older work behind it.
    const finished = Array.from({ length: 5 }, (_unused, index) => ({
      workspaceId: 'w1', projectRef: 'project:engineering', projectName: 'engineering', threadRef: `thread:${index + 1}`,
      task: { taskRef: `task:${index + 1}`, projectRef: 'project:engineering', threadRef: `thread:${index + 1}`, status: 'done', resolution: 'open' },
      taskNumber: index + 1, subject: `已完成 ${index + 1}`, liveClaimOwners: [], accountableOwner: { memberId: 'member:human', name: 'human' },
      lastActivitySequence: index + 1, lastActivityAt: '2026-10-14T09:00:00.000Z', relation: 'project-owner', needsAcceptance: false,
    }))
    b.loadTaskBoard.mockImplementation(async () => ({
      ok: true as const,
      value: { humanMemberId: 'member:human', open: [], finished, finishedTruncated: false },
    }))
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    fireEvent.click(await b.view.getByRole('tab', { name: '看板' }))
    expect(await b.view.findByText('已完成 5')).toBeTruthy()
    expect(b.view.queryByRole('button', { name: '展开全部已完成' })).toBeNull()
    await b.runtime.dispose()
  })

  it('retires the expand control at the deepest page the Host accepts', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'done', seededMessages: [
      { body: '完成旧任务', occurredAt: '2026-10-14T09:00:00.000Z' },
    ] })
    // More resolved work than any page can show: the Host stays truncated at its
    // own maximum, and a control that could only repeat the same request retires.
    const finished = Array.from({ length: 101 }, (_unused, index) => ({
      workspaceId: 'w1', projectRef: 'project:engineering', projectName: 'engineering', threadRef: `thread:${index + 1}`,
      task: { taskRef: `task:${index + 1}`, projectRef: 'project:engineering', threadRef: `thread:${index + 1}`, status: 'done', resolution: 'open' },
      taskNumber: index + 1, subject: `已完成 ${index + 1}`, liveClaimOwners: [], accountableOwner: { memberId: 'member:human', name: 'human' },
      lastActivitySequence: index + 1, lastActivityAt: '2026-10-14T09:00:00.000Z', relation: 'project-owner', needsAcceptance: false,
    }))
    b.loadTaskBoard.mockImplementation(async (request: { finishedLimit?: number }) => ({
      ok: true as const,
      value: { humanMemberId: 'member:human', open: [], finished: finished.slice(-(request.finishedLimit ?? 5)), finishedTruncated: true },
    }))
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    fireEvent.click(await b.view.getByRole('tab', { name: '看板' }))
    expect(await b.view.findByText('已完成 101')).toBeTruthy()
    fireEvent.click(b.view.getByRole('button', { name: '展开全部已完成' }))
    await waitFor(() => expect(b.view.getByText('已完成 2')).toBeTruthy())
    expect(b.loadTaskBoard.mock.calls.at(-1)?.[0]).toMatchObject({ finishedLimit: 100 })
    // Still truncated, but there is no deeper page to ask for.
    expect(b.view.queryByRole('button', { name: '展开全部已完成' })).toBeNull()
    await b.runtime.dispose()
  })
})

type ProjectBoardAnswer = (request: { workspaceId: string; projectRef?: string; finishedLimit?: number }) =>
  Promise<{ ok: true; value: AgentTeamTaskBoard } | { ok: false; error: { message: string } }>

const openProjectBoard = async (b: Awaited<ReturnType<typeof runtimeWithTeam>>): Promise<HTMLElement> => {
  fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
  fireEvent.click(await b.view.getByRole('tab', { name: '看板' }))
  return await waitFor(() => {
    const panel = b.view.container.querySelector('[role="tabpanel"]')
    expect(panel).toBeTruthy()
    return panel as HTMLElement
  })
}

/** Answer the next project board read with a different accountable owner, keeping every other projected fact. */
const setProjectAccountable = (b: Awaited<ReturnType<typeof runtimeWithTeam>>, memberId: AgentTeamMemberId): void => {
  const base = b.loadTaskBoard.getMockImplementation()! as ProjectBoardAnswer
  b.loadTaskBoard.mockImplementation((async (request: { workspaceId: string; projectRef?: string; finishedLimit?: number }) => {
    const result = await base(request)
    if (!result.ok) return result
    const owned = (item: AgentTeamTaskBoardItem): AgentTeamTaskBoardItem => ({ ...item, task: { ...item.task, accountable: memberId } })
    return { ok: true as const, value: { ...result.value, open: result.value.open.map(owned), finished: result.value.finished.map(owned) } }
  }) as never)
}

describe('the Project board wears the same Task commands as the Task board', () => {
  it('offers dispatch and nudge on a Human-owned card and no reminder', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'todo', seededMessages: [
      { body: '派给谁', occurredAt: '2026-10-14T09:00:00.000Z' },
    ] })
    const panel = await openProjectBoard(b)
    await within(panel).findByRole('button', { name: /打开 Task #1/ })
    expect(within(panel).getByRole('button', { name: '派发' })).toBeTruthy()
    expect(within(panel).getByRole('button', { name: '催一下' })).toBeTruthy()
    // The Human's own Task must not offer to remind itself; the other two are the positive control.
    expect(within(panel).queryByRole('button', { name: '提醒' })).toBeNull()
    await b.runtime.dispose()
  })

  it('shows the reminder for an Agent-owned card and dispatches to the picked Member', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'todo', seededMessages: [
      { body: '派给谁', occurredAt: '2026-10-14T09:00:00.000Z' },
    ] })
    setProjectAccountable(b, 'member:builder' as AgentTeamMemberId)
    const panel = await openProjectBoard(b)
    await within(panel).findByRole('button', { name: /打开 Task #1/ })
    expect(within(panel).getByRole('button', { name: '提醒' })).toBeTruthy()

    fireEvent.click(within(panel).getByRole('button', { name: '派发' }))
    const picker = await within(document.body).findByRole('group', { name: '派给谁' })
    fireEvent.click(await within(picker).findByRole('button', { name: 'builder' }))
    // Picking holds the choice; nothing goes out until the Human confirms.
    expect(b.reply).not.toHaveBeenCalled()
    // A real commit marks the handle the body names; the shared default carries no markers.
    b.reply.mockImplementation((async (request: { body: string }) => ({ ok: true as const, value: { kind: 'committed', receipt: {}, message: { body: request.body }, thread: { threadRef: 'thread:1', revision: 5 }, attention: [], directMarkers: [{ memberId: 'member:builder', threadRef: 'thread:1', messageRef: 'message:1' }] } })) as never)
    fireEvent.click(within(picker).getByRole('button', { name: '确认派发' }))
    await waitFor(() => { expect(b.reply).toHaveBeenCalledTimes(1) })
    const request = b.reply.mock.calls[0]![0] as { threadRef?: string; body?: string }
    expect(request.threadRef).toBe('thread:1')
    expect(request.body).toContain('@builder')
    expect(request.body).toContain('还没人接手')
    // The committed dispatch already opened the Task's Thread level; the next command starts a fresh visit.
    fireEvent.click(await b.view.findByRole('button', { name: '返回项目' }))
    const panel2 = await openProjectBoard(b)
    fireEvent.click(within(panel2).getByRole('button', { name: '催一下' }))
    await waitFor(() => { expect(b.reply).toHaveBeenCalledTimes(2) })
    // The Thread has no mention to address, but the Task does have an accountable, so the sentence names
    // it: the name follows the Task rather than the Thread. Same rule on this mount point as the Task board.
    expect((b.reply.mock.calls[1]![0] as { body?: string }).body).toBe('@builder 这个任务等你推进：现在到哪一步？卡在哪就直说。')
    await b.runtime.dispose()
  })

  it('opens the Task Thread once the Host commits the dispatch', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'todo', seededMessages: [
      { body: '派给谁', occurredAt: '2026-10-14T09:00:00.000Z' },
    ] })
    setProjectAccountable(b, 'member:builder' as AgentTeamMemberId)
    const panel = await openProjectBoard(b)
    await within(panel).findByRole('button', { name: /打开 Task #1/ })
    fireEvent.click(within(panel).getByRole('button', { name: '派发' }))
    const picker = await within(document.body).findByRole('group', { name: '派给谁' })
    fireEvent.click(await within(picker).findByRole('button', { name: 'builder' }))
    // A real commit marks the handle the body names; the shared default carries no markers.
    b.reply.mockImplementation((async (request: { body: string }) => ({ ok: true as const, value: { kind: 'committed', receipt: {}, message: { body: request.body }, thread: { threadRef: 'thread:1', revision: 5 }, attention: [], directMarkers: [{ memberId: 'member:builder', threadRef: 'thread:1', messageRef: 'message:1' }] } })) as never)
    fireEvent.click(within(picker).getByRole('button', { name: '确认派发' }))
    // One committed answer closes the picker and lands the Human on the Task's Thread level.
    expect(await b.view.findByRole('heading', { name: /Task #1/ })).toBeTruthy()
    expect(b.view.container.querySelector('[data-team-project]')).toBeNull()
    await b.runtime.dispose()
  })

  it('keeps the picker and the chosen Member when the Host refuses the dispatch', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'todo', seededMessages: [
      { body: '派给谁', occurredAt: '2026-10-14T09:00:00.000Z' },
    ] })
    setProjectAccountable(b, 'member:builder' as AgentTeamMemberId)
    const panel = await openProjectBoard(b)
    await within(panel).findByRole('button', { name: /打开 Task #1/ })
    fireEvent.click(within(panel).getByRole('button', { name: '派发' }))
    const picker = await within(document.body).findByRole('group', { name: '派给谁' })
    b.reply.mockImplementation((async () => ({ ok: true as const, value: { kind: 'stale_revision', threadRef: 'thread:1', expectedRevision: 2, revision: 4 } })) as never)
    fireEvent.click(await within(picker).findByRole('button', { name: 'builder' }))
    fireEvent.click(within(picker).getByRole('button', { name: '确认派发' }))
    expect((await within(panel).findByRole('alert')).textContent).toContain('任务刚更新过')
    expect(within(document.body).getByRole('group', { name: '派给谁' })).toBeTruthy()
    expect(within(picker).getByRole('button', { name: 'builder' }).getAttribute('aria-pressed')).toBe('true')
    // A refusal is not a navigation: the Human stays on the board they were reading.
    expect(b.view.queryByRole('heading', { name: /Task #1/ })).toBeNull()
    await b.runtime.dispose()
  })

  it('names the Member the receipt left without a marker on this mount, where the Human confirmed', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'todo', seededMessages: [
      { body: '派给谁', occurredAt: '2026-10-14T09:00:00.000Z' },
    ] })
    const panel = await openProjectBoard(b)
    await within(panel).findByRole('button', { name: /打开 Task #1/ })
    fireEvent.click(within(panel).getByRole('button', { name: '派发' }))
    const picker = await within(document.body).findByRole('group', { name: '派给谁' })
    fireEvent.click(within(picker).getByRole('button', { name: 'builder' }))
    fireEvent.click(within(picker).getByRole('button', { name: 'worker' }))
    // He loses the candidate state between the pick and the confirm; the frozen pick still carries him.
    await b.archiveMember({ requestId: 'unreached-project-454', memberId: 'member:worker' })
    // A member archive is a workspace commit: it wakes this page's roster subscription, not the scope-less one.
    b.publishWorkspaceUpdate()
    await waitFor(() => { expect(within(picker).queryByRole('button', { name: 'worker' })).toBeNull() })
    b.reply.mockImplementation((async (request: { body: string }) => ({ ok: true as const, value: { kind: 'committed', receipt: {}, message: { body: request.body }, thread: { threadRef: 'thread:1', revision: 5 }, attention: [], directMarkers: [{ memberId: 'member:builder', threadRef: 'thread:1', messageRef: 'message:1' }] } })) as never)
    fireEvent.click(within(picker).getByRole('button', { name: '确认派发' }))
    // This mount point runs the same hook as the Task board but reads the line itself, so the sentence
    // is asserted here on its own instead of standing on the strength of that other page's cell.
    await waitFor(() => { expect(within(panel).getByRole('alert')).toBeTruthy() })
    expect(within(panel).getByRole('alert').textContent).toBe('这条已经发出，但这几位没收到：worker。')
    // Nothing was revealed: the Human reads the line where the dispatch was confirmed.
    expect(within(panel).getByRole('button', { name: /打开 Task #1/ })).toBeTruthy()
    await b.runtime.dispose()
  })
})

describe('the same state filter holds on the Project board mount', () => {
  it('drops an archived Member from the menu here too', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'todo', seededMessages: [
      { body: '派给谁', occurredAt: '2026-10-14T09:00:00.000Z' },
    ] })
    await b.archiveMember({ requestId: 'archive-451-project', memberId: 'member:worker' })
    const panel = await openProjectBoard(b)
    fireEvent.click(within(panel).getByRole('button', { name: '派发' }))
    const picker = await within(document.body).findByRole('group', { name: '派给谁' })
    const rows = [...picker.querySelectorAll('button')].map(row => row.textContent ?? '')
    // Two mount points, two call sites: this one is asserted on its own so a filter applied to
    // only the Task board cannot pass on the strength of that cell.
    expect(rows).toContain('builder')
    expect(rows).not.toContain('worker')
    await b.runtime.dispose()
  })
})
