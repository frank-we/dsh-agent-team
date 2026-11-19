// @vitest-environment jsdom
/**
 * The archive/withdraw dialog must not be able to trap the page.
 *
 * Nothing under the Client bounds that request: the Remote declares no cancellation `signal`, and the transport
 * settles only on a response, a socket failure, or a mount abort. A request that simply never answers therefore
 * leaves a dialog whose X, Escape, mask click and Cancel are all refused — the only escape is a page reload.
 * Duplicate submission is still refused, so the repair adds an escape without reopening that window.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'
import { ARCHIVE_STALL_MS } from '../src/client/TeamAgentsPanel.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(() => { cleanup(); vi.useRealTimers() })
beforeEach(() => { localStorage.clear() })

type Bench = Awaited<ReturnType<typeof runtimeWithTeam>>

async function openArchive(b: Bench): Promise<HTMLElement> {
  await b.view.findByText('builder')
  fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
  fireEvent.click(await within(document.body).findByRole('menuitem', { name: '归档' }))
  return await b.view.findByRole('dialog', { name: '归档 Agent：builder' }) as HTMLElement
}

const confirmOf = (dialog: HTMLElement): HTMLElement => within(dialog).getByRole('button', { name: '归档' }) as HTMLElement

async function openWithdraw(b: Bench): Promise<HTMLElement> {
  await b.view.findByText('worker')
  fireEvent.click(b.view.getByRole('button', { name: 'worker 的操作' }))
  fireEvent.click(await within(document.body).findByRole('menuitem', { name: '从此 Workspace 撤回' }))
  return await b.view.findByRole('dialog', { name: '撤回 worker？' }) as HTMLElement
}

describe('archive dialog recoverability', () => {
  it('refuses dismissal only while the request is plausibly alive', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openArchive(b)
    // A request that never settles: no rejection, no timeout from below.
    b.archiveMember.mockReturnValue(new Promise(() => {}) as never)
    fireEvent.click(confirmOf(dialog))

    // Duplicate submission stays refused, and so does every dismissal — for now.
    expect(confirmOf(dialog).hasAttribute('disabled')).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(b.view.getByRole('dialog', { name: '归档 Agent：builder' })).toBeTruthy()

    // Past the stall window the dialog admits the request is stuck and lets the reader leave.
    vi.advanceTimersByTime(ARCHIVE_STALL_MS)
    await waitFor(() => { expect(within(dialog).getByRole('button', { name: '取消' }).hasAttribute('disabled')).toBe(false) })
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(b.view.queryByRole('dialog', { name: '归档 Agent：builder' })).toBeNull())
    // The escape costs no extra write: one submission, one request id.
    expect(b.archiveMember).toHaveBeenCalledTimes(1)
    await b.runtime.dispose()
  })

  it('keeps a settled failure on the old path: dialog stays, notice shows, retry reuses the request id', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openArchive(b)
    b.archiveMember.mockResolvedValueOnce({ ok: false, error: { message: 'archive offline' } } as never)
    fireEvent.click(confirmOf(dialog))
    expect((await within(dialog).findByRole('alert')).textContent).toContain('archive offline')
    // A rejected request unlocks the dialog immediately: recovery never waits for the stall window.
    expect(within(dialog).getByRole('button', { name: '取消' }).hasAttribute('disabled')).toBe(false)
    fireEvent.click(confirmOf(dialog))
    await waitFor(() => expect(b.archiveMember).toHaveBeenCalledTimes(2))
    expect(b.archiveMember.mock.calls[0]![0]).toEqual(b.archiveMember.mock.calls[1]![0])
    await b.runtime.dispose()
  })
})

describe('a departure outlives the row that submitted it', () => {
  /** Switch Workspaces through the selector, so the keyed panel really remounts. */
  async function switchTo(b: Bench, title: string, workspaceId: string): Promise<void> {
    await waitFor(() => {
      fireEvent.click(b.view.getByRole('button', { name: /^工作区，/ }))
      fireEvent.click(within(document.body).getByRole('menuitem', { name: title }))
      expect(b.runtime.ctx.teamNavigation.getSnapshot().workspaceId).toBe(workspaceId)
    })
    await b.view.findByRole('button', { name: `工作区，${title}` })
  }

  it('joins the one in-flight archive after a Workspace round trip instead of writing twice', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openArchive(b)
    const held = Promise.withResolvers<{ readonly ok: true; readonly value: object }>()
    b.archiveMember.mockReturnValue(held.promise as never)
    fireEvent.click(confirmOf(dialog))
    expect(b.archiveMember).toHaveBeenCalledTimes(1)
    const submitted = b.archiveMember.mock.calls[0]![0]

    // Leave the page entirely: the panel remounts on the way back, losing every row-local state.
    vi.advanceTimersByTime(ARCHIVE_STALL_MS)
    await waitFor(() => { expect(within(dialog).getByRole('button', { name: '取消' }).hasAttribute('disabled')).toBe(false) })
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(b.view.queryByRole('dialog', { name: '归档 Agent：builder' })).toBeNull())
    await switchTo(b, 'Beta', 'w2')
    await switchTo(b, 'Alpha', 'w1')

    // The remounted row has no local state, so this is exactly where ar's counterexample reached a second write:
    // confirming again must join the one flight instead of minting another request for the same Member.
    const reopened = await openArchive(b)
    fireEvent.click(confirmOf(reopened))
    expect(b.archiveMember).toHaveBeenCalledTimes(1)
    expect(b.archiveMember.mock.calls[0]![0]).toEqual(submitted)
    // And the row says so: it adopted a flight that has already outlived the stall window, so the dialog shows
    // the notice and refuses the submission while the operation is still running.
    expect(within(reopened).getByRole('status').textContent).toContain('请求还没有返回')
    expect(confirmOf(reopened).hasAttribute('disabled')).toBe(true)

    // The original call keeps settling, and its outcome reaches the row that is looking at it now — closing
    // the dialog was never a cancellation.
    held.resolve({ ok: true, value: {} })
    await waitFor(() => expect(b.view.queryByRole('dialog', { name: '归档 Agent：builder' })).toBeNull())
    expect(b.archiveMember).toHaveBeenCalledTimes(1)
    await b.runtime.dispose()
  })

  it('keeps the withdraw flight through a real Workspace roundtrip, not a same-row reopen', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w2' })
    await b.joinWorkspace({ memberId: 'member:worker', workspaceId: 'w2' })
    const held = Promise.withResolvers<{ readonly ok: true; readonly value: object }>()
    b.leaveWorkspace.mockReturnValue(held.promise as never)
    await b.view.findByText('worker')
    fireEvent.click(b.view.getByRole('button', { name: 'worker 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '从此 Workspace 撤回' }))
    const dialog = await b.view.findByRole('dialog', { name: '撤回 worker？' })
    fireEvent.click(within(dialog).getByRole('button', { name: '从此 Workspace 撤回' }))
    expect(b.leaveWorkspace).toHaveBeenCalledTimes(1)
    const submitted = b.leaveWorkspace.mock.calls[0]![0]

    // The same stall window governs this entry: it releases the dialog, not the submission.
    expect(within(dialog).getByRole('button', { name: '取消' }).hasAttribute('disabled')).toBe(true)
    vi.advanceTimersByTime(ARCHIVE_STALL_MS)
    await waitFor(() => { expect(within(dialog).getByRole('button', { name: '取消' }).hasAttribute('disabled')).toBe(false) })
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(b.view.queryByRole('dialog', { name: '撤回 worker？' })).toBeNull())
    // A real roundtrip: the keyed panel unmounts, so the row that comes back has no local state at all.
    await switchTo(b, 'Alpha', 'w1')
    await switchTo(b, 'Beta', 'w2')
    const reopened = await openWithdraw(b)
    // The remounted row adopted the flight: the submission is refused while it lives (the stall window has
    // already elapsed for this one, so only the dismissal is free) and still exactly one write happened.
    expect(within(reopened).getByRole('button', { name: '从此 Workspace 撤回' }).hasAttribute('disabled')).toBe(true)
    expect(within(reopened).getByRole('status').textContent).toContain('请求还没有返回')
    fireEvent.click(within(reopened).getByRole('button', { name: '从此 Workspace 撤回' }))
    expect(b.leaveWorkspace).toHaveBeenCalledTimes(1)
    expect(b.leaveWorkspace.mock.calls[0]![0]).toEqual(submitted)

    held.resolve({ ok: true, value: {} })
    await waitFor(() => expect(b.view.queryByRole('dialog', { name: '撤回 worker？' })).toBeNull())
    expect(b.archiveMember).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })
})

describe('confirmation window versus running flight', () => {
  it('replays the window identity on a retry but mints a new one for a new confirmation', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openArchive(b)
    b.archiveMember.mockResolvedValueOnce({ ok: false, error: { message: 'reply lost' } } as never)
    fireEvent.click(confirmOf(dialog))
    await within(dialog).findByRole('alert')
    const first = b.archiveMember.mock.calls[0]![0]

    // Same window: the retry replays the identity the window owns.
    b.archiveMember.mockResolvedValueOnce({ ok: false, error: { message: 'still offline' } } as never)
    fireEvent.click(confirmOf(dialog))
    await waitFor(() => expect(b.archiveMember).toHaveBeenCalledTimes(2))
    expect(b.archiveMember.mock.calls[1]![0]).toEqual(first)
    await within(dialog).findByText('still offline')
    await waitFor(() => { expect(within(dialog).getByRole('button', { name: '取消' }).hasAttribute('disabled')).toBe(false) })

    // A reopened window is a new intent: it must not inherit the settled failure's identity.
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(b.view.queryByRole('dialog')).toBeNull())
    const next = await openArchive(b)
    b.archiveMember.mockResolvedValueOnce({ ok: true, value: {} } as never)
    fireEvent.click(confirmOf(next))
    await waitFor(() => expect(b.archiveMember).toHaveBeenCalledTimes(3))
    expect(b.archiveMember.mock.calls[2]![0].requestId).not.toBe(first.requestId)
    await b.runtime.dispose()
  })

  it('counts the stall window from the request start, not from the row that mounts later', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openArchive(b)
    b.archiveMember.mockReturnValue(new Promise(() => {}) as never)
    fireEvent.click(confirmOf(dialog))
    vi.advanceTimersByTime(10_000)
    // Collapsing the sidebar unmounts the row without touching the request.
    fireEvent.click(b.view.getByRole('button', { name: 'Toggle fixture sidebar' }))
    await waitFor(() => expect(document.body.contains(dialog)).toBe(false))
    fireEvent.click(b.view.getByRole('button', { name: 'Toggle fixture sidebar' }))
    const reopened = await openArchive(b)
    expect(confirmOf(reopened).hasAttribute('disabled')).toBe(true)
    // The remaining 10s, not a fresh 20s, releases the dialog.
    vi.advanceTimersByTime(10_000)
    await waitFor(() => { expect(within(reopened).getByRole('button', { name: '取消' }).hasAttribute('disabled')).toBe(false) })
    expect(b.archiveMember).toHaveBeenCalledTimes(1)
    await b.runtime.dispose()
  })

  it('turns a Remote that throws before returning its promise into an immediate, retryable failure', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openArchive(b)
    b.archiveMember.mockImplementationOnce(() => { throw new Error('client api: transport died') })
    fireEvent.click(confirmOf(dialog))
    expect((await within(dialog).findByRole('alert')).textContent).toContain('transport died')
    // The lock is released at once: this never entered a flight to stall on.
    expect(within(dialog).getByRole('button', { name: '取消' }).hasAttribute('disabled')).toBe(false)
    b.archiveMember.mockResolvedValueOnce({ ok: true, value: {} } as never)
    fireEvent.click(confirmOf(dialog))
    await waitFor(() => expect(b.archiveMember).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(b.view.queryByRole('dialog')).toBeNull())
    await b.runtime.dispose()
  })
})

describe('a successor window never inherits a stale lock', () => {
  it('lets a new confirmation submit after a settled success whose roster refresh is still pending', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openArchive(b)
    await b.changeSubscriptionsReady()
    // The archive itself commits; the follow-up roster read is what stalls, then fails.
    const refresh = Promise.withResolvers<{ readonly ok: false; readonly error: { readonly message: string } }>()
    b.members.mockReturnValue(refresh.promise as never)
    fireEvent.click(confirmOf(dialog))
    await waitFor(() => expect(document.body.contains(dialog)).toBe(false))
    // The row is still on screen because its refresh never landed, so the window can be opened again.
    const next = await openArchive(b)
    const first = b.archiveMember.mock.calls[0]![0]
    refresh.resolve({ ok: false, error: { message: 'roster read offline' } })
    await waitFor(() => expect(b.view.getByRole('alert').textContent).toContain('roster read offline'))
    expect(document.body.contains(next)).toBe(true)
    // No request is pending any more, so the successor must be submittable — and under its own identity.
    await waitFor(() => expect(confirmOf(next).hasAttribute('disabled')).toBe(false))
    b.archiveMember.mockResolvedValueOnce({ ok: false, error: { message: 'already archived' } } as never)
    fireEvent.click(confirmOf(next))
    await waitFor(() => expect(b.archiveMember).toHaveBeenCalledTimes(2))
    expect(b.archiveMember.mock.calls[1]![0].requestId).not.toBe(first.requestId)
    await b.runtime.dispose()
  })
})

describe('late outcomes stay with their own object', () => {
  /** Move to another Workspace through the selector, so the keyed panel really remounts. */
  async function gotoWorkspace(b: Bench, title: string, workspaceId: string): Promise<void> {
    await waitFor(() => {
      fireEvent.click(b.view.getByRole('button', { name: /^工作区，/ }))
      fireEvent.click(within(document.body).getByRole('menuitem', { name: title }))
      expect(b.runtime.ctx.teamNavigation.getSnapshot().workspaceId).toBe(workspaceId)
    })
    await b.view.findByRole('button', { name: `工作区，${title}` })
  }

  it('does not close, unlock or alert the Beta dialog when the Alpha archive settles late', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    type Answer = { readonly ok: true; readonly value: object } | { readonly ok: false; readonly error: { readonly message: string } }
    const alpha = Promise.withResolvers<Answer>()
    const beta = Promise.withResolvers<Answer>()
    b.archiveMember.mockReturnValueOnce(alpha.promise as never).mockReturnValueOnce(beta.promise as never)
    // Two different Members, one per Workspace: each confirmation owns its own flight.
    const alphaDialog = await openArchive(b)
    fireEvent.click(confirmOf(alphaDialog))
    // The Alpha flight stays pending; the stall window is what lets its dialog close without settling it.
    vi.advanceTimersByTime(ARCHIVE_STALL_MS)
    await waitFor(() => { expect(within(alphaDialog).getByRole('button', { name: '取消' }).hasAttribute('disabled')).toBe(false) })
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(b.view.queryByRole('dialog')).toBeNull())
    await gotoWorkspace(b, 'Beta', 'w2')
    await b.view.findByText('builder')
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '归档' }))
    const betaDialog = await b.view.findByRole('dialog', { name: '归档 Agent：builder' }) as HTMLElement
    fireEvent.click(confirmOf(betaDialog))
    expect(b.archiveMember).toHaveBeenCalledTimes(2)
    expect(b.archiveMember.mock.calls[0]![0].memberId).toBe('member:builder')
    expect(b.archiveMember.mock.calls[1]![0].memberId).toBe('member:builder-beta')

    // Alpha's failure lands while Beta is still pending: Beta must be untouched by it.
    alpha.resolve({ ok: false, error: { message: 'belongs to Alpha only' } })
    await waitFor(() => expect(b.view.queryByRole('alert')).toBeNull())
    expect(document.body.contains(betaDialog)).toBe(true)
    expect(confirmOf(betaDialog).hasAttribute('disabled')).toBe(true)
    expect(within(betaDialog).queryByRole('alert')).toBeNull()

    // Beta's own answer is the only one that may close its dialog.
    beta.resolve({ ok: true, value: {} })
    await waitFor(() => expect(document.body.contains(betaDialog)).toBe(false))
    await b.runtime.dispose()
  })
})
