// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.setConfig({ testTimeout: 30_000 })
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

const seedRows = () => [
  // A Task Thread whose card's newest instant was moved later by an Activity: the
  // row must still show the latest Message's own time, not the Activity's.
  { threadRef: 'thread:1', title: '实现 API 网关', occurredAt: '2026-10-20T10:00:00.000Z', sequence: 12, taskRef: 'task:1', taskNumber: 1, taskStatus: 'in_progress' as const, replyCount: 3, newestOccurredAt: '2026-10-21T09:00:00.000Z' },
  { threadRef: 'thread:2', title: '同步口径', occurredAt: '2026-10-19T08:00:00.000Z', sequence: 9 },
]

describe('Team Project latest threads tab', () => {
  it('adds the third tab with its own panel and cycles all three from the keyboard', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    b.seedLatestThreads(seedRows())
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    const mainTab = b.view.getByRole('tab', { name: '主对话' })
    const boardTab = b.view.getByRole('tab', { name: '看板' })
    const latestTab = b.view.getByRole('tab', { name: '最新' })
    // Exactly one selected tab and one tab stop before any interaction.
    expect(mainTab.getAttribute('aria-selected')).toBe('true')
    expect(boardTab.getAttribute('aria-selected')).toBe('false')
    expect(latestTab.getAttribute('aria-selected')).toBe('false')
    expect(mainTab.getAttribute('tabindex')).toBe('0')
    expect(boardTab.getAttribute('tabindex')).toBe('-1')
    expect(latestTab.getAttribute('tabindex')).toBe('-1')
    const ids = [mainTab, boardTab, latestTab].map(tab => tab.id)
    expect(new Set(ids).size).toBe(3)
    const controls = [mainTab, boardTab, latestTab].map(tab => tab.getAttribute('aria-controls'))
    expect(new Set(controls).size).toBe(3)
    expect(b.view.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(mainTab.id)

    fireEvent.click(latestTab)
    expect(latestTab.getAttribute('aria-selected')).toBe('true')
    expect(mainTab.getAttribute('aria-selected')).toBe('false')
    expect(latestTab.getAttribute('tabindex')).toBe('0')
    expect(mainTab.getAttribute('tabindex')).toBe('-1')
    const panel = b.view.getByRole('tabpanel')
    expect(panel.getAttribute('aria-labelledby')).toBe(latestTab.id)
    expect(panel.hasAttribute('data-team-latest')).toBe(true)

    // The roving cycle covers all three tabs in both directions, with the focus
    // riding the selection.
    fireEvent.click(mainTab)
    mainTab.focus()
    fireEvent.keyDown(b.view.getByRole('tablist'), { key: 'ArrowRight' })
    expect(boardTab.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(boardTab)
    fireEvent.keyDown(b.view.getByRole('tablist'), { key: 'ArrowRight' })
    expect(latestTab.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(latestTab)
    fireEvent.keyDown(b.view.getByRole('tablist'), { key: 'ArrowRight' })
    expect(mainTab.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(mainTab)
    fireEvent.keyDown(b.view.getByRole('tablist'), { key: 'ArrowLeft' })
    expect(latestTab.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(latestTab)
    fireEvent.keyDown(b.view.getByRole('tablist'), { key: 'Home' })
    expect(mainTab.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(mainTab)
    fireEvent.keyDown(b.view.getByRole('tablist'), { key: 'End' })
    expect(latestTab.getAttribute('aria-selected')).toBe('true')
    // An unrelated key is left alone.
    fireEvent.keyDown(b.view.getByRole('tablist'), { key: 'ArrowDown' })
    expect(latestTab.getAttribute('aria-selected')).toBe('true')
    await b.runtime.dispose()
  })

  it('reads the first page from the Host projection and shows the latest Message time on each row', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    b.seedLatestThreads(seedRows())
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    fireEvent.click(b.view.getByRole('tab', { name: '最新' }))
    await waitFor(() => expect(b.view.container.querySelectorAll('[data-main-card]')).toHaveLength(2))
    // The first page is a fresh snapshot: no cursor rides the first request.
    expect(b.projectLatestThreads).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', projectRef: 'project:engineering' }))
    expect(b.projectLatestThreads.mock.calls.at(-1)?.[0]).not.toHaveProperty('cursor')
    // The rows render in the Host's own order; the Client does not re-sort.
    const rows = b.view.container.querySelectorAll('[data-main-card]')
    expect(rows[0]!.textContent).toContain('实现 API 网关')
    expect(rows[1]!.textContent).toContain('同步口径')
    // The row's time is the latest Message's, not the card's Activity-moved instant.
    expect(rows[0]!.querySelector('time')?.getAttribute('dateTime')).toBe('2026-10-20T10:00:00.000Z')
    expect(rows[1]!.querySelector('time')?.getAttribute('dateTime')).toBe('2026-10-19T08:00:00.000Z')
    await b.runtime.dispose()
  })

  it('routes a card through the original reading paths', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seededMessages: [
      { body: '实现 API 网关', occurredAt: '2026-10-14T09:00:00.000Z' },
    ] })
    b.seedLatestThreads(seedRows())
    // The Host answers each Thread's read for that Thread alone; the double
    // mirrors that so the discussion panel shows the discussion that was opened.
    const baseRead = b.readThread.getMockImplementation()!
    b.readThread.mockImplementation(async (request: { threadRef?: string }) => {
      const result = await baseRead(request)
      if (!result.ok) return result
      const threadRef = request.threadRef ?? 'thread:1'
      if (threadRef !== 'thread:2') return result
      return { ok: true as const, value: {
        ...result.value,
        anchor: { messageRef: 'message:thread-2-anchor', projectRef: 'project:engineering', threadRef: 'thread:2', sender: 'member:human', body: '同步口径', topLevel: true, sequence: 2, occurredAt: '2026-10-19T08:00:00.000Z' },
        thread: { threadRef: 'thread:2', revision: 2 },
        facts: [],
      } }
    })
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    fireEvent.click(b.view.getByRole('tab', { name: '最新' }))
    const rows = await waitFor(() => {
      const rows = b.view.container.querySelectorAll<HTMLButtonElement>('[data-main-card]')
      expect(rows.length).toBe(2)
      return rows
    })
    // A Task card opens the existing Thread level, the same place the board goes.
    fireEvent.click(rows[0]!)
    expect(await b.view.findByRole('heading', { name: 'Task #1' })).toBeTruthy()
    fireEvent.click(b.view.getByRole('button', { name: '返回项目' }))
    await b.view.findByRole('heading', { name: '# engineering' })
    // A discussion card must land on the main face with its panel open: the panel
    // only renders there, so a click that only selected would look dead.
    fireEvent.click(b.view.getByRole('tab', { name: '最新' }))
    const discussionRow = await waitFor(() => {
      const rows = b.view.container.querySelectorAll<HTMLButtonElement>('[data-main-card="discussion"]')
      expect(rows.length).toBe(1)
      return rows[0]!
    })
    fireEvent.click(discussionRow)
    const panel = await b.view.findByRole('complementary', { name: '讨论' })
    expect(await within(panel).findByText('同步口径')).toBeTruthy()
    expect(b.view.getByRole('tab', { name: '主对话' }).getAttribute('aria-selected')).toBe('true')
    await b.runtime.dispose()
  })

  it('keeps loading, error, and empty apart and recovers through retry', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    b.seedLatestThreads(seedRows())
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    // A pending first page shows loading, never the empty state.
    b.projectLatestThreads.mockImplementation(() => new Promise(() => {}))
    fireEvent.click(b.view.getByRole('tab', { name: '最新' }))
    await b.view.findByText('正在加载最新讨论…')
    expect(b.view.queryByText('还没有讨论')).toBeNull()

    // A failed first page shows the failure with its retry, never a quiet empty.
    b.projectLatestThreads.mockImplementation(async () => ({ ok: false as const, error: { message: 'latest down (spec)' } }))
    fireEvent.click(b.view.getByRole('tab', { name: '主对话' }))
    fireEvent.click(b.view.getByRole('tab', { name: '最新' }))
    await b.view.findByText('latest down (spec)')
    expect(b.view.queryByText('还没有讨论')).toBeNull()
    // The failure stays inside the Latest panel: the board keeps its own states.
    fireEvent.click(b.view.getByRole('tab', { name: '看板' }))
    expect(b.view.queryByText('latest down (spec)')).toBeNull()
    expect(b.view.getByText('还没有 Task')).toBeTruthy()
    // Retry rebuilds a fresh first page once the Host answers again.
    fireEvent.click(b.view.getByRole('tab', { name: '最新' }))
    await b.view.findByText('latest down (spec)')
    b.projectLatestThreads.mockRestore()
    fireEvent.click(b.view.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(b.view.container.querySelectorAll('[data-main-card]')).toHaveLength(2))
    expect(b.view.queryByText('latest down (spec)')).toBeNull()
    await b.runtime.dispose()
  })

  it('shows the empty state only for a successful page without visible threads', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    b.seedLatestThreads([])
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    fireEvent.click(b.view.getByRole('tab', { name: '最新' }))
    await b.view.findByText('还没有讨论')
    expect(b.view.queryByRole('alert')).toBeNull()
    await b.runtime.dispose()
  })

  it('browses the list without reading the Main stream or any Thread', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    b.seedLatestThreads(seedRows())
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    await b.view.findByRole('textbox', { name: '消息内容' })
    const mainReads = b.readMainStream.mock.calls.length
    const threadReads = b.readThread.mock.calls.length
    fireEvent.click(b.view.getByRole('tab', { name: '最新' }))
    await waitFor(() => expect(b.view.container.querySelectorAll('[data-main-card]')).toHaveLength(2))
    // Opening and reading the navigation list issues only the Latest queries.
    expect(b.readMainStream.mock.calls.length).toBe(mainReads)
    expect(b.readThread.mock.calls.length).toBe(threadReads)
    expect(b.projectLatestThreadsState).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })
})
