// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.setConfig({ testTimeout: 30_000 })
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import type { AgentTeamClientMemberStatus, AgentTeamMemberId, AgentTeamTaskBoard, AgentTeamTaskBoardItem } from '@contexera/dsh-agent-team/types'
import { mentionedMemberIds } from '../src/client/team-formatters.ts'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

type Bench = Awaited<ReturnType<typeof runtimeWithTeam>>
type BoardAnswer = (request: { workspaceId: string; projectRef?: string; finishedLimit?: number }) =>
  Promise<{ ok: true; value: AgentTeamTaskBoard } | { ok: false; error: { message: string } }>

const boardSeed = { mode: 'team' as const, workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'todo' as const, seededMessages: [
  { body: '这个谁接', occurredAt: '2026-10-14T09:00:00.000Z' },
] }

const openTheBoard = async (b: Bench): Promise<HTMLElement> => {
  fireEvent.click(await b.view.findByRole('button', { name: '任务看板' }))
  return await waitFor(() => {
    const surface = b.view.container.querySelector('[data-team-task-board]')
    expect(surface).toBeTruthy()
    return surface as HTMLElement
  })
}

/** Answer the next board read with a different accountable owner, keeping every other projected fact. */
const setAccountable = (b: Bench, base: BoardAnswer, memberId: AgentTeamMemberId): void => {
  b.loadTaskBoard.mockImplementation((async (request: { workspaceId: string; projectRef?: string; finishedLimit?: number }) => {
    const result = await base(request)
    if (!result.ok) return result
    const owned = (item: AgentTeamTaskBoardItem): AgentTeamTaskBoardItem => ({ ...item, task: { ...item.task, accountable: memberId } })
    const value: AgentTeamTaskBoard = { ...result.value, open: result.value.open.map(owned), finished: result.value.finished.map(owned) }
    return { ok: true as const, value }
  }) as never)
}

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

  it('offers dispatch, nudge and remind on an Agent-owned card, and each one sends its message', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'todo', seededMessages: [
      { body: '这个谁接', occurredAt: '2026-10-14T09:00:00.000Z', mentions: ['member:builder'] },
    ] })
    setAccountable(b, b.loadTaskBoard.getMockImplementation()! as BoardAnswer, 'member:builder' as AgentTeamMemberId)
    const mentionFact = { kind: 'message' as const, sequence: 1, occurredAt: '2026-10-14T09:00:00.000Z', mentions: ['member:builder'],
      message: { messageRef: 'message:1', projectRef: 'project:1', threadRef: 'thread:1', sender: 'member:human', body: '这个谁接', topLevel: true, sequence: 1, occurredAt: '2026-10-14T09:00:00.000Z' } }
    const answerWithMention = b.loadThreadHistory.getMockImplementation()!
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

    // A nudge is a Message now, not a draft the Human still has to send.
    fireEvent.click(within(surface).getByRole('button', { name: '催一下' }))
    await waitFor(() => { expect(b.reply).toHaveBeenCalledTimes(1) })
    expect(b.reply.mock.calls[0]![0]).toMatchObject({ threadRef: 'thread:1', body: '@builder 这个任务等你推进：现在到哪一步？卡在哪就直说。' })
    expect(b.runtime.ctx.teamDrafts.getSnapshot('thread:thread:1' as never)).toEqual({ draft: '' })

    // A committed command opens the Task's Thread level, so the second command starts from a fresh visit.
    fireEvent.click(await b.view.findByRole('button', { name: '任务看板' }))
    const surface2 = await waitFor(() => {
      const element = b.view.container.querySelector('[data-team-task-board]')
      expect(element).toBeTruthy()
      return element as HTMLElement
    })
    fireEvent.click(within(surface2).getByRole('button', { name: '提醒' }))
    await waitFor(() => { expect(b.reply).toHaveBeenCalledTimes(2) })
    expect(b.reply.mock.calls[1]![0]).toMatchObject({ body: '@builder 提醒一下：这条任务还挂在「待处理」，该接手了。' })
  })
})

describe('a nudge names the Task accountable, whoever the Thread last mentioned', () => {
  // The Thread's last mention stays on builder for every card below, so a draft that reads the Thread
  // instead of the Task disagrees with the Task by exactly one name — which is the defect being pinned.
  const seeded = async (accountable: string) => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'todo', seededMessages: [
      { body: '这个谁接', occurredAt: '2026-10-14T09:00:00.000Z', mentions: ['member:builder'] },
    ] })
    setAccountable(b, b.loadTaskBoard.getMockImplementation()! as BoardAnswer, accountable as AgentTeamMemberId)
    const mentionFact = { kind: 'message' as const, sequence: 1, occurredAt: '2026-10-14T09:00:00.000Z', mentions: ['member:builder'],
      message: { messageRef: 'message:1', projectRef: 'project:1', threadRef: 'thread:1', sender: 'member:human', body: '这个谁接', topLevel: true, sequence: 1, occurredAt: '2026-10-14T09:00:00.000Z' } }
    const answerWithMention = b.loadThreadHistory.getMockImplementation()!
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
    return { b, surface }
  }

  it('names the accountable, not the Member the Thread last mentioned', async () => {
    const { b, surface } = await seeded('member:worker')
    fireEvent.click(within(surface).getByRole('button', { name: '催一下' }))
    await waitFor(() => { expect(b.reply).toHaveBeenCalledTimes(1) })
    expect((b.reply.mock.calls[0]![0] as { body?: string }).body).toBe('@worker 这个任务等你推进：现在到哪一步？卡在哪就直说。')
  })

  it('leaves the name off when the Human is accountable', async () => {
    const { b, surface } = await seeded('member:human')
    fireEvent.click(within(surface).getByRole('button', { name: '催一下' }))
    await waitFor(() => { expect(b.reply).toHaveBeenCalledTimes(1) })
    const body = (b.reply.mock.calls[0]![0] as { body?: string }).body
    // Naming the owner of the Task at their own Task has no meaning, and @human resolves to the sender,
    // whom the Host then drops — so the sentence carries no call rather than a call that cannot land.
    expect(body).toBe('这个任务等你推进：现在到哪一步？卡在哪就直说。')
    expect(body).not.toContain('@')
  })

  it('leaves the name off when the accountable has no handle to write', async () => {
    const { b, surface } = await seeded('member:ghost')
    fireEvent.click(within(surface).getByRole('button', { name: '催一下' }))
    await waitFor(() => { expect(b.reply).toHaveBeenCalledTimes(1) })
    const body = (b.reply.mock.calls[0]![0] as { body?: string }).body
    // nameOf falls back to the memberId itself; pasting that would address nobody, so it is not written.
    expect(body).toBe('这个任务等你推进：现在到哪一步？卡在哪就直说。')
    expect(body).not.toContain('member:ghost')
  })
})

describe('the board card dispatches a Task to a Member', () => {
  const seed = { mode: 'team' as const, workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'todo' as const, seededMessages: [
    { body: '实现 API 网关', occurredAt: '2026-10-14T09:00:00.000Z' },
  ] }
  const openTheBoard = async (b: Awaited<ReturnType<typeof runtimeWithTeam>>) => {
    fireEvent.click(await b.view.findByRole('button', { name: '任务看板' }))
    return await waitFor(() => {
      const element = b.view.container.querySelector('[data-team-task-board]')
      expect(element).toBeTruthy()
      return element as HTMLElement
    })
  }
  const dispatchBody = '@builder 这条任务还没人接手：请接手，并在 Thread 里认领一条方向。'

  it('opens a Member picker instead of the Task, then sends one dispatch naming the picked Member', async () => {
    const b = await runtimeWithTeam(seed)
    const surface = await openTheBoard(b)

    // `open(item)` was the whole implementation: the board left and no Member was ever asked for.
    fireEvent.click(await within(surface).findByRole('button', { name: '派发' }))
    expect(b.view.container.querySelector('[data-team-task-board]')).toBe(surface)
    expect(b.view.queryByRole('heading', { name: /Task #1/ })).toBeNull()

    const picker = await within(document.body).findByRole('group', { name: '派给谁' })
    const choice = within(picker).getByRole('button', { name: 'builder' })
    fireEvent.click(choice)
    // A pick is not a send: nothing leaves the board until the Human confirms what they picked.
    expect(b.reply).not.toHaveBeenCalled()
    expect(choice.getAttribute('aria-pressed')).toBe('true')

    // A real commit marks the handle the body names; the shared default carries no markers.
    b.reply.mockImplementation((async (request: { body: string }) => ({ ok: true as const, value: { kind: 'committed', receipt: {}, message: { body: request.body }, thread: { threadRef: 'thread:1', revision: 5 }, attention: [], directMarkers: (request.body.match(/@[A-Za-z][\w-]*/g) ?? []).map((name: string) => ({ memberId: 'member:' + name.slice(1), threadRef: 'thread:1', messageRef: 'message:1' })) } })) as never)
    fireEvent.click(within(picker).getByRole('button', { name: '确认派发' }))
    await waitFor(() => { expect(b.reply).toHaveBeenCalledTimes(1) })
    const request = b.reply.mock.calls[0]![0] as { threadRef?: string; body?: string }
    expect(request.threadRef).toBe('thread:1')
    expect(request.body).toBe(dispatchBody)
    expect(b.runtime.ctx.teamDrafts.getSnapshot('thread:thread:1' as never)).toEqual({ draft: '' })
    // The Human ruled the state line out: the Message is the record, not a chip on the card.
    expect(within(surface).queryByText(/已派给/)).toBeNull()
    // The committed answer is the whole contract: the picker is gone and the Task's Thread level is open.
    expect(await b.view.findByRole('heading', { name: /Task #1/ })).toBeTruthy()
    expect(b.view.container.querySelector('[data-team-task-board]')).toBeNull()
  })

  it('names every picked Member in one Message, in roster order rather than click order', async () => {
    const b = await runtimeWithTeam(seed)
    const surface = await openTheBoard(b)
    fireEvent.click(within(surface).getByRole('button', { name: '派发' }))
    const picker = await within(document.body).findByRole('group', { name: '派给谁' })

    // Clicked worker first on purpose: two Humans picking the same pair must produce the same sentence.
    fireEvent.click(within(picker).getByRole('button', { name: 'worker' }))
    fireEvent.click(within(picker).getByRole('button', { name: 'builder' }))
    expect(within(picker).getByRole('button', { name: 'worker' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(picker).getByRole('button', { name: 'builder' }).getAttribute('aria-pressed')).toBe('true')
    expect(b.reply).not.toHaveBeenCalled()

    fireEvent.click(within(picker).getByRole('button', { name: '确认派发' }))
    await waitFor(() => { expect(b.reply).toHaveBeenCalledTimes(1) })
    // Two names, one Message: the roster decides the order. The Host resolves recipients from the body
    // alone, and this send adds nothing beside it — no reply target, no `@all` — so these two names are
    // the whole recipient set. That resolution is the Host suite's to assert; the sender is dropped
    // there, and a non-workspace name never becomes a recipient at all.
    const body = (b.reply.mock.calls[0]![0] as { body?: string }).body
    expect(body).toBe('@builder @worker 这条任务还没人接手：请接手，并在 Thread 里认领一条方向。')
    // A proxy for that resolution, never a replacement: `mentionedMemberIds` reads the body with the
    // same scan and the same candidate scope — the Workspace the picker was itself built from — so
    // reading my sentence back is the Client-side half of "the written handle is the Member": exactly
    // the two rows pressed, no substitute. The Host additionally drops inactive and archived Members,
    // which the roster below may still list. Feeding one name narrows the result, which is what makes
    // the pair above a reading rather than a constant.
    // The fixture's member rows predate `capabilityState`, so the cast bridges that gap rather than
    // declaring a second roster of my own that could drift from the one the board actually reads.
    const roster = ((await b.members({ workspaceId: 'w1' })) as unknown as { value: readonly AgentTeamClientMemberStatus[] }).value
    expect(mentionedMemberIds(body!, roster)).toEqual(['member:builder', 'member:worker'])
    expect(mentionedMemberIds('@builder 这条任务还没人接手：请接手，并在 Thread 里认领一条方向。', roster)).toEqual(['member:builder'])
  })

  it('sends nothing with no Member picked, and keeps the confirm button honest about it', async () => {
    const b = await runtimeWithTeam(seed)
    const surface = await openTheBoard(b)
    fireEvent.click(within(surface).getByRole('button', { name: '派发' }))
    const picker = await within(document.body).findByRole('group', { name: '派给谁' })
    const confirm = within(picker).getByRole('button', { name: '确认派发' }) as HTMLButtonElement

    expect(confirm.disabled).toBe(true)
    expect(within(picker).getByText('先勾至少一位成员，再确认派发。')).toBeTruthy()
    fireEvent.click(confirm)
    expect(b.reply).not.toHaveBeenCalled()

    // Positive control, then the same button refuses again once the last pick is taken back.
    fireEvent.click(within(picker).getByRole('button', { name: 'builder' }))
    expect(confirm.disabled).toBe(false)
    fireEvent.click(within(picker).getByRole('button', { name: 'builder' }))
    expect(confirm.disabled).toBe(true)
    fireEvent.click(within(picker).getByRole('button', { name: 'builder' }))
    fireEvent.click(confirm)
    await waitFor(() => { expect(b.reply).toHaveBeenCalledTimes(1) })
  })

  it('closes on Escape and on an outside pointer, drops the picks, and hands focus back to the trigger', async () => {
    const b = await runtimeWithTeam(seed)
    const surface = await openTheBoard(b)
    const trigger = within(surface).getByRole('button', { name: '派发' })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    for (const dismissal of ['escape', 'outside'] as const) {
      fireEvent.click(trigger)
      const picker = await within(document.body).findByRole('group', { name: '派给谁' })
      fireEvent.click(within(picker).getByRole('button', { name: 'builder' }))
      expect(within(picker).getByRole('button', { name: 'builder' }).getAttribute('aria-pressed')).toBe('true')
      expect(trigger.getAttribute('aria-expanded')).toBe('true')

      if (dismissal === 'escape') fireEvent.keyDown(document, { key: 'Escape' })
      else fireEvent.pointerDown(document.body)
      await waitFor(() => { expect(within(document.body).queryByRole('group', { name: '派给谁' })).toBeNull() })
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      // The trigger keeps the keyboard: Escape does not drop the reader onto the page body.
      expect(document.activeElement).toBe(trigger)

      // Closing drops the intent, so the next visit starts empty instead of sending the last visit's picks.
      fireEvent.click(trigger)
      const reopened = await within(document.body).findByRole('group', { name: '派给谁' })
      expect(within(reopened).getByRole('button', { name: 'builder' }).getAttribute('aria-pressed')).toBe('false')
      expect((within(reopened).getByRole('button', { name: '确认派发' }) as HTMLButtonElement).disabled).toBe(true)
      fireEvent.keyDown(document, { key: 'Escape' })
    }
    expect(b.reply).not.toHaveBeenCalled()
    expect(b.view.container.querySelector('[data-team-task-board]')).toBe(surface)
  })

  it('keeps every picker row a real button, so Tab and Space come from the platform', async () => {
    const b = await runtimeWithTeam(seed)
    const surface = await openTheBoard(b)
    fireEvent.click(within(surface).getByRole('button', { name: '派发' }))
    const picker = await within(document.body).findByRole('group', { name: '派给谁' })

    const rows = [...picker.querySelectorAll('button')]
    // Four Members plus the confirm control, all native buttons: Tab and Space come from the platform, not from a key handler.
    expect(rows.length).toBe(5)
    expect(rows.every(row => row.type === 'button')).toBe(true)
    expect(rows.slice(0, 4).every(row => row.disabled === false)).toBe(true)
    const row = within(picker).getByRole('button', { name: 'builder' })
    row.focus()
    expect(document.activeElement).toBe(row)
  })

  it('takes the keyboard in the commit that places the panel, so no browser drops the focus', async () => {
    const b = await runtimeWithTeam(seed)
    const surface = await openTheBoard(b)
    const trigger = within(surface).getByRole('button', { name: '派发' })
    // The panel mounts wearing `visibility: hidden` and a layout effect places it, so the whole question is
    // which commit the focus lands in: a browser rejects `focus()` aimed at a hidden element and never
    // retries, while jsdom focuses it anyway — the assertion that used to sit here passed either way. Reading
    // the panel's style when the focus event fires makes that difference observable without a timer.
    const arrivals: string[] = []
    const record = (event: Event): void => {
      const row = (event.target as HTMLElement).closest('[data-board-dispatch-picker]') as HTMLElement | null
      if (row === null) return
      arrivals.push(`${(event.target as HTMLElement).textContent ?? ''} while ${row.style.visibility === 'hidden' ? 'unplaced' : 'placed'}`)
    }
    document.addEventListener('focus', record, true)
    try { fireEvent.click(trigger) } finally { document.removeEventListener('focus', record, true) }
    expect(within(document.body).getByRole('group', { name: '派给谁' })).toBeTruthy()
    expect(arrivals).toEqual(['builder while placed'])
    expect(document.activeElement).toBe(within(document.body).getByRole('button', { name: 'builder' }))
  })

  it('hangs the picker off the page as a layer instead of growing the card', async () => {
    const b = await runtimeWithTeam(seed)
    const surface = await openTheBoard(b)
    const trigger = within(surface).getByRole('button', { name: '派发' })

    fireEvent.click(trigger)
    const picker = await within(document.body).findByRole('group', { name: '派给谁' })
    // The board scrolls (and its columns scroll sideways when narrow), so a picker laid out inside the
    // card is clipped by those ancestors and pushes the card taller — the 203x168 -> 203x378 baseline.
    // Living directly under body is what makes the clipping impossible rather than merely unmeasured;
    // the pixel delta itself is a real-layout reading and belongs to the browser lane.
    expect(picker.parentElement).toBe(document.body)
    expect(surface.contains(picker)).toBe(false)
    // A portaled panel is the last thing in body, so Tab from the trigger would walk the rest of the page
    // before reaching it — order alone proves nothing here. Opening hands the keyboard to the first row
    // instead, which is what makes the rows reachable by Tab and Space without a key handler of my own.
    expect(document.activeElement).toBe(within(picker).getByRole('button', { name: 'builder' }))
  })
})

describe('the board card always tells the Human what the Host decided', () => {
  const openBoard = async (b: Awaited<ReturnType<typeof runtimeWithTeam>>) => {
    fireEvent.click(await b.view.findByRole('button', { name: '任务看板' }))
    return await waitFor(() => {
      const surface = b.view.container.querySelector('[data-team-task-board]')
      expect(surface).toBeTruthy()
      return surface as HTMLElement
    })
  }
  const seed = { mode: 'team' as const, workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'todo' as const, seededMessages: [
    { body: '这个谁接', occurredAt: '2026-10-14T09:00:00.000Z' },
  ] }

  it('sends the second message with the revision the first one returned', async () => {
    const b = await runtimeWithTeam(seed)
    const surface = await openBoard(b)
    let expected = 2
    const history = b.loadThreadHistory.getMockImplementation()!
    b.loadThreadHistory.mockImplementation((async (request: { taskRef?: string; threadRef?: string }) => {
      const result = await history(request)
      if (!result.ok) return result
      // The fixture's thread is the one the board opened; only its revision has to move.
      const thread = result.value.thread as { readonly threadRef: string; readonly revision: number }
      return { ok: true as const, value: { ...result.value, thread: { threadRef: thread.threadRef, revision: expected } } }
    }) as never)
    b.reply.mockImplementation((async (request: { baseRevision: number; body: string }) => {
      if (request.baseRevision !== expected) {
        return { ok: true as const, value: { kind: 'stale_revision', threadRef: 'thread:1', expectedRevision: expected, revision: expected } }
      }
      expected += 1
      return { ok: true as const, value: { kind: 'committed', receipt: {}, message: { body: request.body }, thread: { threadRef: 'thread:1', revision: expected }, attention: [], directMarkers: [] } }
    }) as never)

    fireEvent.click(within(surface).getByRole('button', { name: '催一下' }))
    await waitFor(() => { expect(b.reply).toHaveBeenCalledTimes(1) })
    fireEvent.click(await b.view.findByRole('button', { name: '任务看板' }))
    const surface2 = await waitFor(() => {
      const element = b.view.container.querySelector('[data-team-task-board]')
      expect(element).toBeTruthy()
      return element as HTMLElement
    })
    fireEvent.click(within(surface2).getByRole('button', { name: '催一下' }))
    await waitFor(() => { expect(b.reply).toHaveBeenCalledTimes(2) })
    const revisions = b.reply.mock.calls.map(call => (call[0] as { baseRevision: number }).baseRevision)
    expect(revisions).toEqual([2, 3])
    expect(within(surface2).queryByRole('alert')).toBeNull()
  })

  it('shows the Host sentence for a stale revision and never reports the send as done', async () => {
    const b = await runtimeWithTeam(seed)
    const surface = await openBoard(b)
    b.reply.mockImplementation((async () => ({ ok: true as const, value: { kind: 'stale_revision', threadRef: 'thread:1', expectedRevision: 2, revision: 5 } })) as never)
    fireEvent.click(within(surface).getByRole('button', { name: '催一下' }))
    const alert = await within(surface).findByRole('alert')
    expect(alert.textContent).toContain('任务刚更新过')
    expect(b.runtime.ctx.teamDrafts.getSnapshot('thread:thread:1' as never)).toEqual({ draft: '' })
    expect(b.view.queryByText('已发出')).toBeNull()
  })

  it('shows the unread sentence and the transport failure, each in its own words', async () => {
    const b = await runtimeWithTeam(seed)
    const surface = await openBoard(b)
    b.reply.mockImplementation((async () => ({ ok: true as const, value: { kind: 'unread_required', threadRef: 'thread:1', revision: 4, unreadCount: 2, directCount: 1 } })) as never)
    fireEvent.click(within(surface).getByRole('button', { name: '催一下' }))
    expect((await within(surface).findByRole('alert')).textContent).toContain('先读这个任务最新的 2 条更新')

    b.reply.mockImplementation((async () => { throw new Error('carrier closed') }) as never)
    fireEvent.click(within(surface).getByRole('button', { name: '催一下' }))
    await waitFor(async () => { expect((await within(surface).findByRole('alert')).textContent).toContain('没连上 Host') })
  })
})

describe('a refused dispatch keeps the chosen Member', () => {
  it('keeps the picker and the selection across stale, unread and transport refusals, then sends on retry', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, seedTaskStatus: 'todo', seededMessages: [
      { body: '派给谁', occurredAt: '2026-10-14T09:00:00.000Z' },
    ] })
    fireEvent.click(await b.view.findByRole('button', { name: '任务看板' }))
    const surface = await waitFor(() => {
      const element = b.view.container.querySelector('[data-team-task-board]')
      expect(element).toBeTruthy()
      return element as HTMLElement
    })
    fireEvent.click(within(surface).getByRole('button', { name: '派发' }))
    const picker = await within(document.body).findByRole('group', { name: '派给谁' })
    const choice = within(picker).getByRole('button', { name: 'builder' })
    const confirm = within(picker).getByRole('button', { name: '确认派发' })
    fireEvent.click(choice)
    expect(choice.getAttribute('aria-pressed')).toBe('true')

    const refusals = [
      { value: { kind: 'stale_revision', threadRef: 'thread:1', expectedRevision: 2, revision: 4 }, says: '任务刚更新过' },
      { value: { kind: 'unread_required', threadRef: 'thread:1', revision: 4, unreadCount: 3, directCount: 0 }, says: '先读这个任务最新的 3 条更新' },
    ] as const
    for (const refusal of refusals) {
      b.reply.mockImplementation((async () => ({ ok: true as const, value: refusal.value })) as never)
      fireEvent.click(confirm)
      await waitFor(() => { expect(within(surface).getByRole('alert')).toBeTruthy() })
      // A refusal names its own reason and leaves the Human where they were: same board, popover open, picks kept.
      expect(within(surface).getByRole('alert').textContent).toContain(refusal.says)
      expect(within(document.body).getByRole('group', { name: '派给谁' })).toBeTruthy()
      expect(within(picker).getByRole('button', { name: 'builder' }).getAttribute('aria-pressed')).toBe('true')
      expect(b.view.queryByRole('heading', { name: /Task #1/ })).toBeNull()
    }

    b.reply.mockImplementation((async () => { throw new Error('carrier closed') }) as never)
    fireEvent.click(confirm)
    await waitFor(() => { expect(within(surface).getByRole('alert').textContent).toContain('没连上 Host') })
    expect(within(document.body).getByRole('group', { name: '派给谁' })).toBeTruthy()
    expect(within(picker).getByRole('button', { name: 'builder' }).getAttribute('aria-pressed')).toBe('true')

    b.reply.mockImplementation((async (request: { body: string }) => ({ ok: true as const, value: { kind: 'committed', receipt: {}, message: { body: request.body }, thread: { threadRef: 'thread:1', revision: 5 }, attention: [], directMarkers: [{ memberId: 'member:builder', threadRef: 'thread:1', messageRef: 'message:1' }] } })) as never)
    fireEvent.click(confirm)
    await waitFor(() => { expect(b.view.queryByRole('heading', { name: /Task #1/ })).toBeTruthy() })
  })
})

describe('the remind control follows who is accountable', () => {
  it('hides the remind control when the Human is accountable', async () => {
    const b = await runtimeWithTeam(boardSeed)
    const surface = await openTheBoard(b)
    await within(surface).findByRole('button', { name: /Task #1/ })
    expect(within(surface).queryByRole('button', { name: '提醒' })).toBeNull()
    // Positive control: the other two commands remain, so the zero is the reminder alone.
    expect(within(surface).getByRole('button', { name: '派发' })).toBeTruthy()
    expect(within(surface).getByRole('button', { name: '催一下' })).toBeTruthy()
  })

  it('offers the remind control when an Agent is accountable', async () => {
    const b = await runtimeWithTeam(boardSeed)
    setAccountable(b, b.loadTaskBoard.getMockImplementation()! as BoardAnswer, 'member:builder' as AgentTeamMemberId)
    const surface = await openTheBoard(b)
    await within(surface).findByRole('button', { name: /Task #1/ })
    expect(within(surface).getByRole('button', { name: '提醒' })).toBeTruthy()
  })

  it('follows the accountable on the next refresh instead of only at creation', async () => {
    const b = await runtimeWithTeam(boardSeed)
    const base = b.loadTaskBoard.getMockImplementation()! as BoardAnswer
    const surface = await openTheBoard(b)
    await within(surface).findByRole('button', { name: /Task #1/ })
    expect(within(surface).queryByRole('button', { name: '提醒' })).toBeNull()

    // A transfer commits in the Host; the next projection read says so and the control follows it.
    setAccountable(b, base, 'member:builder' as AgentTeamMemberId)
    b.publishGlobalUpdate()
    await waitFor(() => { expect(within(surface).getByRole('button', { name: '提醒' })).toBeTruthy() })

    setAccountable(b, base, 'member:human' as AgentTeamMemberId)
    b.publishGlobalUpdate()
    await waitFor(() => { expect(within(surface).queryByRole('button', { name: '提醒' })).toBeNull() })
  })
})

describe('the dispatch menu lists only Members a Message can still reach', () => {
  const openPicker = async (b: Bench): Promise<HTMLElement> => {
    fireEvent.click(within(await openTheBoard(b)).getByRole('button', { name: '派发' }))
    return await within(document.body).findByRole('group', { name: '派给谁' })
  }
  const rowsOf = (picker: HTMLElement): readonly string[] =>
    [...picker.querySelectorAll('button')].map(row => row.textContent ?? '')

  it('leaves an archived Member out of the menu and keeps everyone else in it', async () => {
    const b = await runtimeWithTeam(boardSeed)
    await b.archiveMember({ requestId: 'archive-451', memberId: 'member:worker' })
    const rows = rowsOf(await openPicker(b))
    // Positive control first: the menu still holds the others, so the zero below is one row
    // leaving rather than the whole surface failing to render.
    expect(rows).toContain('builder')
    expect(rows).not.toContain('worker')
  })

  it('leaves an inactive Member out of the menu, not only an archived one', async () => {
    const b = await runtimeWithTeam(boardSeed)
    const base = b.members.getMockImplementation()!
    b.members.mockImplementation((async (request: { workspaceId?: string }) => {
      const result = await base(request)
      if (!result.ok) return result
      const idle = b.status('member:idle', 'w1', 'idle', 'unavailable')
      return { ok: true as const, value: [...result.value, { ...idle, member: { ...idle.member, state: 'inactive' as const }, availability: 'inactive' as const }] }
    }) as never)
    const rows = rowsOf(await openPicker(b))
    expect(rows).toContain('builder')
    expect(rows).not.toContain('idle')
  })

  it('offers exactly the Members whose state can still take a Message', async () => {
    const b = await runtimeWithTeam(boardSeed)
    await b.archiveMember({ requestId: 'archive-451-b', memberId: 'member:worker' })
    const offered = rowsOf(await openPicker(b)).filter(label => label !== '确认派发').sort()
    // The expected set is read from the roster itself under the Host's own rule, not restated
    // as a literal list: a row the Host would drop from its candidates is a row this menu may not offer.
    const reachable = ((await b.members({ workspaceId: 'w1' })) as unknown as { value: readonly AgentTeamClientMemberStatus[] }).value
      .filter(status => status.member.state !== 'inactive' && status.member.state !== 'archived')
      .map(status => status.member.handle).sort()
    expect(offered).toStrictEqual(reachable)
    expect(reachable).not.toContain('worker')
  })
  it('takes the keyboard itself when no Member can still be addressed', async () => {
    const b = await runtimeWithTeam(boardSeed)
    const base = b.members.getMockImplementation()!
    b.members.mockImplementation((async (request: { workspaceId?: string }) => {
      const result = await base(request)
      if (!result.ok) return result
      return { ok: true as const, value: result.value.map(status => ({ ...status, member: { ...status.member, state: 'archived' as const }, availability: 'archived' as const })) }
    }) as never)
    const picker = await openPicker(b)
    // Filtering inactive and archived Members makes zero rows reachable, and the only button left is a
    // disabled confirm. A browser refuses focus() on a disabled control, so without the fallback the panel
    // never takes the keyboard and Tab walks the card behind the layer; jsdom focuses the disabled button,
    // so the assertion that matters is who holds focus, not whether the disabled row was asked.
    expect(rowsOf(picker)).toStrictEqual(['确认派发'])
    expect([...picker.querySelectorAll('button')].every(row => row.disabled)).toBe(true)
    expect(picker.getAttribute('tabindex')).toBe('-1')
    expect(picker.getAttribute('aria-label')).toBe('派给谁')
    expect(document.activeElement).toBe(picker)
  })

  it('still writes the archived accountable handle, because filtering the menu is not filtering names', async () => {
    const b = await runtimeWithTeam(boardSeed)
    const base = b.loadTaskBoard.getMockImplementation()! as BoardAnswer
    await b.archiveMember({ requestId: 'archive-451-c', memberId: 'member:worker' })
    setAccountable(b, base, 'member:worker' as AgentTeamMemberId)
    const surface = await openTheBoard(b)
    fireEvent.click(within(surface).getByRole('button', { name: '催一下' }))
    await waitFor(() => { expect(b.reply).toHaveBeenCalledTimes(1) })
    // He is gone from the menu but he still owns this outcome, so the sentence keeps naming him by
    // handle. Only his presence is asserted here: the exact wording belongs to the nudge cells, so a
    // regression in the name guard cannot make this cell red for another cell's reason.
    expect((b.reply.mock.calls[0]![0] as { body?: string }).body).toContain('@worker')
  })

  it('names the Members a dispatch did not reach, and stops the reveal so the line is readable', async () => {
    const b = await runtimeWithTeam(boardSeed)
    const surface = await openTheBoard(b)
    fireEvent.click(within(surface).getByRole('button', { name: '派发' }))
    const picker = await within(document.body).findByRole('group', { name: '派给谁' })
    fireEvent.click(within(picker).getByRole('button', { name: 'builder' }))
    fireEvent.click(within(picker).getByRole('button', { name: 'worker' }))
    b.reply.mockImplementation((async (request: { body: string }) => ({ ok: true as const, value: { kind: 'committed', receipt: {}, message: { body: request.body }, thread: { threadRef: 'thread:1', revision: 5 }, attention: [], directMarkers: [{ memberId: 'member:builder', threadRef: 'thread:1', messageRef: 'message:1' }] } })) as never)
    fireEvent.click(within(picker).getByRole('button', { name: '确认派发' }))
    await waitFor(() => { expect(within(surface).getByRole('alert')).toBeTruthy() })
    expect(within(surface).getByRole('alert').textContent).toContain('worker')
    expect(within(surface).getByRole('alert').textContent).not.toContain('builder')
    expect(b.view.queryByRole('heading', { name: /Task #1/ })).toBeNull()
    // The line is this board's own state, not a fact the Host keeps: leaving and coming back says nothing.
    fireEvent.click(await b.view.findByRole('button', { name: '收件箱' }))
    expect(within(await openTheBoard(b)).queryByRole('alert')).toBeNull()
  })

  it('names every Member the receipt left without a marker, not just the first', async () => {
    const b = await runtimeWithTeam(boardSeed)
    const surface = await openTheBoard(b)
    fireEvent.click(within(surface).getByRole('button', { name: '派发' }))
    const picker = await within(document.body).findByRole('group', { name: '派给谁' })
    for (const handle of ['builder', 'worker', 'failed']) fireEvent.click(within(picker).getByRole('button', { name: handle }))
    b.reply.mockImplementation((async (request: { body: string }) => ({ ok: true as const, value: { kind: 'committed', receipt: {}, message: { body: request.body }, thread: { threadRef: 'thread:1', revision: 5 }, attention: [], directMarkers: [{ memberId: 'member:builder', threadRef: 'thread:1', messageRef: 'message:1' }] } })) as never)
    fireEvent.click(within(picker).getByRole('button', { name: '确认派发' }))
    await waitFor(() => { expect(within(surface).getByRole('alert')).toBeTruthy() })
    const line = within(surface).getByRole('alert').textContent ?? ''
    expect(line).toContain('worker')
    expect(line).toContain('failed')
    expect(line).not.toContain('builder')
  })

  it('names a Member who stopped being a candidate between the roster read and the confirm', async () => {
    const b = await runtimeWithTeam(boardSeed)
    const surface = await openTheBoard(b)
    fireEvent.click(within(surface).getByRole('button', { name: '派发' }))
    const picker = await within(document.body).findByRole('group', { name: '派给谁' })
    fireEvent.click(within(picker).getByRole('button', { name: 'builder' }))
    fireEvent.click(within(picker).getByRole('button', { name: 'worker' }))
    await b.archiveMember({ requestId: 'race-454', memberId: 'member:worker' })
    // The Host publishes the change, the board re-reads the roster, and the row he was picked from
    // is gone before the confirm. The pick is already frozen, so the result line must still name him.
    b.publishGlobalUpdate()
    await waitFor(() => { expect(within(picker).queryByRole('button', { name: 'worker' })).toBeNull() })
    b.reply.mockImplementation((async (request: { body: string }) => ({ ok: true as const, value: { kind: 'committed', receipt: {}, message: { body: request.body }, thread: { threadRef: 'thread:1', revision: 5 }, attention: [], directMarkers: [{ memberId: 'member:builder', threadRef: 'thread:1', messageRef: 'message:1' }] } })) as never)
    fireEvent.click(within(picker).getByRole('button', { name: '确认派发' }))
    await waitFor(() => { expect(within(surface).getByRole('alert')).toBeTruthy() })
    expect(within(surface).getByRole('alert').textContent).toContain('worker')
    expect(within(surface).getByRole('alert').textContent).not.toContain('builder')
  })
})
