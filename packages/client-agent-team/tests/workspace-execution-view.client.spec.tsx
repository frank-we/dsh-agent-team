// @vitest-environment jsdom
/**
 * The page a reader is in decides what a row may say. Both cases hand the Client a legacy origin aggregate that
 * disagrees with the address on screen, and each case is measured on a cell that flips: with the aggregate in charge the
 * row disables (or enables) an action the address does not support, so the same spec reds on the base commit.
 *
 * The third case is a guard, not a discriminating cell: "no Session, no open action" already held before this change.
 * It is kept because the projection must not break it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'
import { zh } from '../src/client/locales.ts'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

describe('the Member row speaks for the Workspace it is drawn in', () => {
  it('draws this address as running although the origin aggregate reports it unavailable and failing', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w2' })
    b.members.mockImplementation(async () => ({
      ok: true,
      value: [{
        ...b.status('member:builder', 'w1', 'builder', 'error', { class: 'runtime', detail: 'origin failure' }),
        // The legacy origin aggregate says the Member is down and failing; the address on screen says it runs.
        availability: 'unavailable' as const,
        workspaceIds: ['w1', 'w2'],
        execution: { workspaceId: 'w2', started: true, availability: 'active' as const, presence: 'available' as const },
        sessions: [
          { workspaceId: 'w1', sessionId: 'session:builder-in-alpha', state: 'active' as const, started: true },
          { workspaceId: 'w2', sessionId: 'session:builder-in-beta', state: 'active' as const, started: true },
        ],
      }],
    }))
    const row = await b.view.findByRole('button', { name: '打开 builder 的会话' })
    expect(row.hasAttribute('disabled')).toBe(false)
    // The failure belongs to another address, so this row's dot must not borrow it.
    expect(b.view.queryByRole('img', { name: /origin failure/ })).toBeNull()
    fireEvent.click(row)
    // The Session opened is the one this Workspace holds, not the origin one the aggregate names.
    await waitFor(() => { expect(b.openSession).toHaveBeenCalledWith('session:builder-in-beta') })
    await b.runtime.dispose()
  })

  it('refuses to open a Session whose address has a Binding but no live execution', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w2' })
    const member = {
      ...b.status('member:builder', 'w1', 'builder', 'available'),
      workspaceIds: ['w1', 'w2'],
      // A Binding exists here, so a Session row does too; the address still reports no actual execution, which is the
      // window where the row must not offer a page that cannot open.
      execution: { workspaceId: 'w2', started: true, availability: 'unavailable' as const, presence: 'unavailable' as const },
      sessions: [
        { workspaceId: 'w1', sessionId: 'session:builder-in-alpha', state: 'active' as const, started: true },
        { workspaceId: 'w2', sessionId: 'session:builder-in-beta', state: 'active' as const, started: true },
      ],
    }
    b.members.mockImplementation(async () => ({ ok: true, value: [member] }))
    // A refreshed read re-renders the row, so every assertion re-queries the live node: a handle captured before the
    // re-render would answer from the row that is gone.
    await waitFor(() => { expect(b.view.getByRole('button', { name: '打开 builder 的会话' }).hasAttribute('disabled')).toBe(true) })
    fireEvent.click(b.view.getByRole('button', { name: '打开 builder 的会话' }))
    expect(b.openSession).not.toHaveBeenCalled()
    // The other direction on the same cell: flip only this address's projection to a live execution and the same row
    // offers the same Session. One field changes, so the disabled state above cannot be an artefact of the fixture.
    b.members.mockImplementation(async () => ({
      ok: true,
      value: [{
        ...member,
        execution: { workspaceId: 'w2', started: true, availability: 'active' as const, presence: 'available' as const },
      }],
    }))
    b.publishPresence()
    await waitFor(() => { expect(b.view.getByRole('button', { name: '打开 builder 的会话' }).hasAttribute('disabled')).toBe(false) })
    fireEvent.click(b.view.getByRole('button', { name: '打开 builder 的会话' }))
    await waitFor(() => { expect(b.openSession).toHaveBeenCalledWith('session:builder-in-beta') })
    await b.runtime.dispose()
  })

  it('judges a recovery by this address after the refresh, not by the result\u2019s aggregate', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w2' })
    const broken = {
      ...b.status('member:builder', 'w1', 'builder', 'unavailable', { class: 'preset-composition', detail: 'preset missing' }),
      workspaceIds: ['w1', 'w2'],
      execution: {
        workspaceId: 'w2' as const, started: true, availability: 'unavailable' as const, presence: 'unavailable' as const,
        diagnostic: { class: 'preset-composition' as const, detail: 'preset missing' },
        // Reachable only while the handle and the Binding disagree on the generation: the row can still name a lost
        // composition there while the projection names no failure and offers the retry. The fixture carries that shape
        // so this cell measures the recovery flow rather than the absence of an entry a real Host would have offered.
        strategy: 'resume' as const,
      },
    }
    b.members.mockImplementation(async () => ({ ok: true, value: [broken] }))
    // The Host's recovery answer names the Member's origin state, which is healthy; only the refreshed address says
    // otherwise. A row that judged by the result would stay silent while this address is still down.
    b.recoverMember.mockResolvedValueOnce({
      ok: true,
      value: { status: { ...b.status('member:builder', 'w1', 'builder', 'available'), availability: 'active' as const } },
    } as never)
    await b.view.findByText('builder')
    // The block is the only door to the remote now: the row menu carries no recovery entry.
    const block = b.view.container.querySelector('[data-execution-recovery]') as HTMLElement
    // By name: the block also carries each reason's technical-detail disclosure, which is not an action.
    fireEvent.click(within(block).getByRole('button', { name: zh.executionRetry }))
    const alert = await b.view.findByRole('alert')
    expect(alert.textContent).toContain('已重试，成员仍不可用')
    await b.runtime.dispose()
  })

  it('clears the alert when the refreshed address really recovered', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w2' })
    const down = {
      ...b.status('member:builder', 'w1', 'builder', 'unavailable', { class: 'preset-composition', detail: 'preset missing' }),
      workspaceIds: ['w1', 'w2'],
      sessions: [{ workspaceId: 'w2', sessionId: 'session:builder-in-beta', state: 'active' as const, started: true }],
      execution: {
        workspaceId: 'w2' as const, started: true, availability: 'unavailable' as const, presence: 'unavailable' as const,
        diagnostic: { class: 'preset-composition' as const, detail: 'preset missing' },
        // The same shape as above: the row's reason outlives the generation that named it, so the entry is still there.
        strategy: 'resume' as const,
      },
    }
    const healed = { ...down, execution: { workspaceId: 'w2' as const, started: true, availability: 'active' as const, presence: 'available' as const } }
    // The row starts down; the refresh that follows the recovery installs the healed address. Reading the row's
    // pre-recovery snapshot would keep the alert and keep the action refused, which is this cell's other direction.
    let refreshed = false
    b.members.mockImplementation(async () => ({ ok: true, value: [refreshed ? healed : down] as never }))
    b.recoverMember.mockImplementationOnce(async () => {
      refreshed = true
      return { ok: true, value: { status: b.status('member:builder', 'w1', 'builder', 'available') } } as never
    })
    await b.view.findByText('builder')
    // The block is the only door to the remote now: the row menu carries no recovery entry.
    const block = b.view.container.querySelector('[data-execution-recovery]') as HTMLElement
    fireEvent.click(within(block).getByRole('button', { name: zh.executionRetry }))
    await waitFor(() => { expect(b.view.getByRole('button', { name: '打开 builder 的会话' }).hasAttribute('disabled')).toBe(false) })
    expect(b.view.queryByRole('alert'), 'a recovered address owes no alert').toBeNull()
    await b.runtime.dispose()
  })

  it('keeps the not-started shape: no Session, no open action, still readable', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w2' })
    b.members.mockImplementation(async () => ({
      ok: true,
      value: [{
        ...b.status('member:builder', 'w1', 'builder', 'available'),
        workspaceIds: ['w1', 'w2'],
        execution: { workspaceId: 'w2' as const, started: false, availability: 'not-started' as const, presence: 'unavailable' as const },
        sessions: [{ workspaceId: 'w1', sessionId: 'session:builder-in-alpha', state: 'active' as const, started: true }],
      }] as never,
    }))
    expect(await b.view.findByText('尚未在此 Workspace 开始')).toBeTruthy()
    expect(b.view.queryByRole('button', { name: '打开 builder 的会话' })).toBeNull()
    expect(b.view.getByRole('button', { name: 'builder 的操作' })).toBeTruthy()
    await b.runtime.dispose()
  })
})
