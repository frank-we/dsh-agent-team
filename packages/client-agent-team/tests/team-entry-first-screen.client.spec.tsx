// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

/** The three entries E2 pins, in order: the first screen owns exactly these and nothing from the editors. */
const ENTRY_VALUES = ['new-project', 'my-tasks', 'acceptance-queue'] as const

function home(container: HTMLElement): HTMLElement {
  const surface = container.querySelector<HTMLElement>('[data-team-home]')
  if (surface === null) throw new Error('the Team first screen is not mounted')
  return surface
}

function entries(container: HTMLElement): HTMLElement[] {
  return [...home(container).querySelectorAll<HTMLElement>('[data-team-entry]')]
}

function entry(container: HTMLElement, value: typeof ENTRY_VALUES[number]): HTMLElement {
  const found = entries(container).find(node => node.dataset.teamEntry === value)
  if (found === undefined) throw new Error(`entry ${value} is not on the first screen`)
  return found
}

/** A count of exactly this number: 「1 项」 must not also match 「11 项」. */
function countOf(node: HTMLElement): string {
  return node.querySelector('span:last-child')?.textContent?.trim().replace(/\s+/gu, ' ') ?? ''
}

describe('Team first screen', () => {
  it('shows exactly the three entries and none of the editors', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    await waitFor(() => expect(entries(b.view.container).length).toBe(3))
    expect(entries(b.view.container).map(node => node.dataset.teamEntry)).toEqual([...ENTRY_VALUES])
    // The editors live one layer down: no dialog, no tool selection surface, no Profile block on this face.
    const surface = home(b.view.container)
    expect(within(surface).queryByRole('dialog')).toBeNull()
    expect(surface.querySelector('[data-team-tool-selection]')).toBeNull()
    expect(within(surface).queryByText(/Profile/u)).toBeNull()
    // E5's keyboard path starts here: the three entries are the face's first three focusable controls.
    const buttons = [...surface.querySelectorAll('button')]
    expect(buttons.slice(0, 3).map(node => node.dataset.teamEntry)).toEqual([...ENTRY_VALUES])
    await b.runtime.dispose()
  })

  it('reads both queue counts from the board projection and opens the list in place', async () => {
    const b = await runtimeWithTeam({
      mode: 'team', workspaceId: 'w1', initialProjects: true,
      seededMessages: [{ sender: 'human', body: '做一个演示页', occurredAt: '2026-12-10T18:00:00.000Z' }],
      seedTaskStatus: 'in_review',
    })
    // 「1 个项目」「1 项」「1 项」: every number is the read's answer, not a placeholder.
    await waitFor(() => expect(countOf(entry(b.view.container, 'my-tasks'))).toBe('1项'))
    expect(countOf(entry(b.view.container, 'acceptance-queue'))).toBe('1项')
    expect(countOf(entry(b.view.container, 'new-project'))).toBe('1个项目')

    // My Tasks: the same item the count came from, openable in place.
    fireEvent.click(entry(b.view.container, 'my-tasks'))
    const list = await b.view.findByRole('region', { name: '我的任务' })
    const row = within(list).getByRole('button', { name: /做一个演示页/u })
    fireEvent.click(row)
    await waitFor(() => expect(b.runtime.ctx.teamNavigation.getSnapshot().threadRef).toBe('thread:1'))
    // The entry stays counted after navigation; the count is the Task's standing, not the page's.
    await b.runtime.dispose()
  })

  it('says what to do when a queue is empty and never invents a zero for a failed read', async () => {
    const empty = await runtimeWithTeam({
      mode: 'team', workspaceId: 'w1', initialProjects: true,
      seededMessages: [{ sender: 'human', body: '还没到验收', occurredAt: '2026-12-10T18:00:00.000Z' }],
    })
    await waitFor(() => expect(countOf(entry(empty.view.container, 'acceptance-queue'))).toBe('0项'))
    fireEvent.click(entry(empty.view.container, 'acceptance-queue'))
    expect(await empty.view.findByText(/没有等你验收的任务/u)).toBeTruthy()
    await empty.runtime.dispose()

    const failed = await runtimeWithTeam({
      mode: 'team', workspaceId: 'w1', initialProjects: true,
      seededMessages: [{ sender: 'human', body: '一个任务', occurredAt: '2026-12-10T18:00:00.000Z' }],
    })
    failed.failTaskBoard('board unavailable')
    failed.publishWorkspaceUpdate()
    expect(await failed.view.findByText(/工作区数据暂时读不到/u)).toBeTruthy()
    // E3's red line: a failed read is 「—」 plus the sentence, never 0.
    expect(countOf(entry(failed.view.container, 'my-tasks'))).toBe('—')
    expect(countOf(entry(failed.view.container, 'acceptance-queue'))).toBe('—')
    failed.failTaskBoard(undefined)
    fireEvent.click(failed.view.getByRole('button', { name: '重新读取' }))
    await waitFor(() => expect(countOf(entry(failed.view.container, 'my-tasks'))).toBe('1项'))
    await failed.runtime.dispose()
  })

  it('creates the first Project from the entry and tells a roster-less reader why it is not a blocker', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    // A Host that answers with no roster: the form must explain, not read as 「你还没有 Agent」… 的硬前置.
    // The sidebar's own roster read settles first; the dialog's read is then the one this spec answers.
    await b.view.findByText('builder')
    b.members.mockImplementation(async () => ({ ok: true, value: [] }))
    fireEvent.click(entry(b.view.container, 'new-project'))
    const dialog = await b.view.findByRole('dialog', { name: '新建项目' })
    expect(within(dialog).getByText(/还没有 Agent 也能先建项目/u)).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText('名称'), { target: { value: '第一款' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '创建项目' }))
    await waitFor(() => expect(b.createProject).toHaveBeenCalledTimes(1))
    // The created Project lands on this face through the same read, so the count and the row agree.
    await waitFor(() => expect(countOf(entry(b.view.container, 'new-project'))).toBe('1个项目'))
    expect(await b.view.findByRole('button', { name: '打开项目：第一款' })).toBeTruthy()
    await b.runtime.dispose()
  })

  it('states the current Workspace on the first screen and rewrites it on a switch', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    expect(await b.view.findByText('当前工作区：Alpha')).toBeTruthy()
    fireEvent.click(await b.view.findByRole('button', { name: '工作区，Alpha' }))
    fireEvent.click(await b.view.findByRole('menuitem', { name: 'Beta' }))
    expect(await b.view.findByText('当前工作区：Beta')).toBeTruthy()
    await b.runtime.dispose()
  })

  it('keeps the editors one layer down and still reachable: the add-Agent dialog names where tools live', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    fireEvent.click(await b.view.findByRole('button', { name: '添加 Agent' }))
    const dialog = await b.view.findByRole('dialog', { name: '添加 Agent' })
    // E7: the dialog must not read as "configure tools before you can create".
    expect(within(dialog).getByText(/工具不在这里配/u)).toBeTruthy()
    await b.runtime.dispose()
  })

  it('gives the empty task board a next step instead of a dead end', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    fireEvent.click(await b.view.findByRole('button', { name: '任务看板' }))
    expect(await b.view.findByText(/第一条任务在项目里开/u)).toBeTruthy()
    await b.runtime.dispose()
  })
})
