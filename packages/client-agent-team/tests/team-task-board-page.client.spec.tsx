// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.setConfig({ testTimeout: 30_000 })
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

describe('Team task board page', () => {
  it('groups every Workspace\'s open Tasks by state, marks itself current, and opens a card at the Thread level', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'todo', seededMessages: [
      { body: '实现 API 网关\n细节在 Thread 里', occurredAt: '2026-10-14T09:00:00.000Z' },
    ] })
    // The board is a global face: its sidebar row sits beside the Inbox and,
    // while the page stands, it — not the Workspace selector — carries
    // aria-current, because no Workspace overview is open underneath.
    const boardButton = await b.view.findByRole('button', { name: '任务看板' })
    fireEvent.click(boardButton)
    const surface = await waitFor(() => {
      const element = b.view.container.querySelector('[data-team-task-board]')
      expect(element).toBeTruthy()
      return element as HTMLElement
    })
    expect(within(surface).getByRole('heading', { name: '任务看板' })).toBeTruthy()
    expect(within(surface).getByText('所有项目中待处理、进行中和待验收的任务')).toBeTruthy()
    await waitFor(() => { expect(boardButton.getAttribute('aria-current')).toBe('page') })
    expect(b.view.getByRole('button', { name: '收件箱' }).getAttribute('aria-current')).toBeNull()
    const trigger = b.view.container.querySelector<HTMLButtonElement>('[data-team-workspace-trigger]')
    expect(trigger?.getAttribute('aria-current')).toBeNull()

    // The seeded Task lands in its state column; the entry names its Project,
    // its opener line, the accountable owner, and nobody executing it. The
    // bounded subject drops the body: the detail lives in the Thread.
    const card = await within(surface).findByRole('button', { name: /Task #1/ })
    expect(card.textContent).toContain('engineering')
    expect(card.textContent).toContain('实现 API 网关')
    expect(card.textContent).not.toContain('细节在 Thread 里')
    expect(card.textContent).toContain('你负责')
    expect(card.textContent).toContain('还没人接手')
    expect(card.querySelector('time')?.getAttribute('dateTime')).toBe('2026-10-14T09:00:00.000Z')

    // A card opens the Task's own Thread level and leaves the global face,
    // so the sidebar marker moves off the board row.
    fireEvent.click(card)
    expect(await b.view.findByRole('heading', { name: /Task #1/ })).toBeTruthy()
    await waitFor(() => { expect(boardButton.getAttribute('aria-current')).toBeNull() })
    expect(b.view.container.querySelector('[data-team-task-board]')).toBeNull()
  })

  it('states the empty board alone: no column heads stand beside the empty message', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    fireEvent.click(await b.view.findByRole('button', { name: '任务看板' }))
    const surface = await waitFor(() => {
      const element = b.view.container.querySelector('[data-team-task-board]')
      expect(element).toBeTruthy()
      return element as HTMLElement
    })
    expect(await within(surface).findByText('还没有待处理的任务')).toBeTruthy()
    // The empty state is the whole story: the Project board hides its columns
    // when every one of them is empty, and this page answers to the same rule.
    expect(within(surface).queryByText('待处理')).toBeNull()
    expect(within(surface).queryByText('进行中')).toBeNull()
    expect(within(surface).queryByText('待验收')).toBeNull()
  })

  it('reports a failed board load through the Host error and keeps the page alive', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    b.failTaskBoard('看板不可用')
    fireEvent.click(await b.view.findByRole('button', { name: '任务看板' }))
    const surface = await waitFor(() => {
      const element = b.view.container.querySelector('[data-team-task-board]')
      expect(element).toBeTruthy()
      return element as HTMLElement
    })
    expect(await within(surface).findByRole('alert')).toBeTruthy()
    expect(within(surface).getByText('看板不可用')).toBeTruthy()
  })

  it('names the last mention on the card and times it by that message', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'todo', seededMessages: [
      { body: '这个谁接', occurredAt: '2026-10-14T09:00:00.000Z', mentions: ['member:builder'] },
    ] })
    // The board asks with a wider window; the fixture answers with the one Message that names a Member.
    const mentionFact = { kind: 'message' as const, sequence: 1, occurredAt: '2026-10-14T09:00:00.000Z', mentions: ['member:builder'],
      message: { messageRef: 'message:1', projectRef: 'project:1', threadRef: 'thread:1', sender: 'member:human', body: '这个谁接', topLevel: true, sequence: 1, occurredAt: '2026-10-14T09:00:00.000Z' } }
    const answerWithMention = b.loadThreadHistory.getMockImplementation()!
    // The fixture's own history carries no facts, so widen it only for this cell.
    b.loadThreadHistory.mockImplementation((async (request: { taskRef?: string; threadRef?: string }) => {
      const result = await answerWithMention(request)
      return result.ok ? { ok: true as const, value: { ...result.value, facts: [mentionFact] } } : result
    }) as never)
    fireEvent.click(await b.view.findByRole('button', { name: '任务看板' }))
    const surface = await waitFor(() => {
      const element = b.view.container.querySelector('[data-team-task-board]')
      expect(element).toBeTruthy()
      return element as HTMLElement
    })
    const card = await within(surface).findByRole('button', { name: /Task #1/ })
    const line = await waitFor(() => {
      const found = card.querySelector('[data-last-mention]')
      expect(found?.textContent).toContain('最近一次点名')
      return found as HTMLElement
    })
    expect(line.textContent).toContain('@builder')
    expect(line.querySelector('time')?.getAttribute('dateTime'), 'the time is that message\'s own instant').toBe('2026-10-14T09:00:00.000Z')
  })

  it('says the last mention is unavailable when the Thread read fails, rather than staying silent', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'todo', seededMessages: [
      { body: '这个谁接', occurredAt: '2026-10-14T09:00:00.000Z', mentions: ['member:builder'] },
    ] })
    b.failThreadHistory('读不到（spec）')
    fireEvent.click(await b.view.findByRole('button', { name: '任务看板' }))
    const surface = await waitFor(() => {
      const element = b.view.container.querySelector('[data-team-task-board]')
      expect(element).toBeTruthy()
      return element as HTMLElement
    })
    const card = await within(surface).findByRole('button', { name: /Task #1/ })
    expect(await within(card).findByText('最近一次点名：取不到')).toBeTruthy()
  })

  it('offers dispatch, nudge and remind per card, and a nudge only fills the composer', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'todo', seededMessages: [
      { body: '这个谁接', occurredAt: '2026-10-14T09:00:00.000Z', mentions: ['member:builder'] },
    ] })
    // The board asks with a wider window; the fixture answers with the one Message that names a Member.
    const mentionFact = { kind: 'message' as const, sequence: 1, occurredAt: '2026-10-14T09:00:00.000Z', mentions: ['member:builder'],
      message: { messageRef: 'message:1', projectRef: 'project:1', threadRef: 'thread:1', sender: 'member:human', body: '这个谁接', topLevel: true, sequence: 1, occurredAt: '2026-10-14T09:00:00.000Z' } }
    const answerWithMention = b.loadThreadHistory.getMockImplementation()!
    // The fixture's own history carries no facts, so widen it only for this cell.
    b.loadThreadHistory.mockImplementation((async (request: { taskRef?: string; threadRef?: string }) => {
      const result = await answerWithMention(request)
      return result.ok ? { ok: true as const, value: { ...result.value, facts: [mentionFact] } } : result
    }) as never)
    fireEvent.click(await b.view.findByRole('button', { name: '任务看板' }))
    const surface = await waitFor(() => {
      const element = b.view.container.querySelector('[data-team-task-board]')
      expect(element).toBeTruthy()
      return element as HTMLElement
    })
    expect(await within(surface).findByRole('button', { name: '派发' })).toBeTruthy()
    expect(within(surface).getByRole('button', { name: '提醒' })).toBeTruthy()
    fireEvent.click(within(surface).getByRole('button', { name: '催一下' }))
    const composer = await b.view.findByPlaceholderText('回复此 Thread…')
    expect((composer as HTMLTextAreaElement).value, 'the draft names the last-mentioned member and says nothing was sent')
      .toBe('@builder 这个任务等你推进：现在到哪一步？卡在哪就直说。')
  })
})
