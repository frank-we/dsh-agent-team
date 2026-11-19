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