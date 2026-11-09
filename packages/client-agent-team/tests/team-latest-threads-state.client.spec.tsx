// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.setConfig({ testTimeout: 30_000 })
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

const rowCount = (count: number) => Array.from({ length: count }, (_unused, index) => ({
  threadRef: `thread:${index + 1}`,
  title: `讨论 ${index + 1}`,
  occurredAt: `2026-10-20T10:00:${String(index % 60).padStart(2, '0')}.000Z`,
  sequence: index + 1,
}))

/** A manually resolved read answer, so a spec can land page responses out of order. */
const deferred = <T,>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(target => { resolve = target })
  return { promise, resolve }
}

const openLatest = async (b: Awaited<ReturnType<typeof runtimeWithTeam>>): Promise<void> => {
  fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
  fireEvent.click(b.view.getByRole('tab', { name: '最新' }))
}

const latestRows = (b: Awaited<ReturnType<typeof runtimeWithTeam>>): HTMLButtonElement[] =>
  [...b.view.container.querySelectorAll<HTMLButtonElement>('[data-main-card]')]

describe('Team Project latest threads paging and updates', () => {
  it('pages through one snapshot on its own cursor, each row once', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    b.seedLatestThreads(rowCount(45))
    await openLatest(b)
    await waitFor(() => expect(latestRows(b)).toHaveLength(20))
    expect(b.projectLatestThreads.mock.calls.at(-1)?.[0]).not.toHaveProperty('cursor')
    const firstCursor = 'latest-cursor:1:20'
    await b.view.findByRole('button', { name: '加载更多' }).then(button => fireEvent.click(button))
    await waitFor(() => expect(latestRows(b)).toHaveLength(40))
    expect(b.projectLatestThreads.mock.calls.at(-1)?.[0]).toMatchObject({ cursor: firstCursor })
    await b.view.findByRole('button', { name: '加载更多' }).then(button => fireEvent.click(button))
    await waitFor(() => expect(latestRows(b)).toHaveLength(45))
    // The tail retires the control: hasMore is the Host's answer, not a row count.
    expect(b.view.queryByRole('button', { name: '加载更多' })).toBeNull()
    // Every row of the snapshot is on screen exactly once, in the Host's order.
    const titles = latestRows(b).map(row => row.textContent?.includes('讨论') ? row.textContent : '')
    expect(new Set(titles).size).toBe(45)
    await b.runtime.dispose()
  })

  it('serializes continuations: one page read in flight, so a snapshot page joins once', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    b.seedLatestThreads(rowCount(45))
    const base = b.projectLatestThreads.getMockImplementation()!
    const held: Array<ReturnType<typeof deferred<Awaited<ReturnType<typeof base>>>>> = []
    // The first page answers immediately; every continuation hands its response to
    // the spec, so the reader's second click during the in-flight read is observable.
    b.projectLatestThreads.mockImplementation(async (request) => {
      const answer = await base(request)
      if (!answer.ok || request.cursor === undefined) return answer
      const gate = deferred<Awaited<ReturnType<typeof base>>>()
      held.push(gate)
      return gate.promise
    })
    await openLatest(b)
    await waitFor(() => expect(latestRows(b)).toHaveLength(20))
    fireEvent.click(b.view.getByRole('button', { name: '加载更多' }))
    await waitFor(() => expect(held).toHaveLength(1))
    // A second click while a page is in flight must not race it with a same-cursor twin.
    fireEvent.click(b.view.getByRole('button', { name: '加载更多' }))
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(held).toHaveLength(1)
    expect(b.projectLatestThreads.mock.calls.length).toBe(2)
    held[0]!.resolve(await base({ workspaceId: 'w1', projectRef: 'project:engineering', cursor: 'latest-cursor:1:20' } as never))
    await waitFor(() => expect(latestRows(b)).toHaveLength(40))
    // One page joined: every row of the snapshot is on screen exactly once.
    expect(new Set(latestRows(b).map(row => row.getAttribute('aria-label'))).size).toBe(40)
    await b.runtime.dispose()
  })

  it('replaces the whole list with a refreshed snapshot and lets the old page no backfill', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    b.seedLatestThreads(rowCount(45))
    await openLatest(b)
    await waitFor(() => expect(latestRows(b)).toHaveLength(20))
    // A continuation is in flight when the refresh opens a new snapshot.
    const base = b.projectLatestThreads.getMockImplementation()!
    let held: ReturnType<typeof deferred<Awaited<ReturnType<typeof base>>>> | undefined
    b.projectLatestThreads.mockImplementation(async (request) => {
      const answer = await base(request)
      if (!answer.ok || request.cursor === undefined) return answer
      const gate = deferred<Awaited<ReturnType<typeof base>>>()
      held = gate
      return gate.promise
    })
    fireEvent.click(b.view.getByRole('button', { name: '加载更多' }))
    await waitFor(() => expect(held).not.toBeUndefined())
    fireEvent.click(b.view.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(b.projectLatestThreads.mock.calls.at(-1)?.[0]).not.toHaveProperty('cursor'))
    const pending = held!
    // The late page answer of the retired snapshot must not append behind the new one.
    held = undefined
    pending.resolve(await base({ workspaceId: 'w1', projectRef: 'project:engineering', cursor: 'latest-cursor:1:20' } as never))
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(latestRows(b)).toHaveLength(20)
    expect(latestRows(b)[0]!.textContent).toContain('讨论 1')
    // The update count resets with the snapshot; the new one's wake counts again.
    b.seedLatestNewThreads(['thread:2', 'thread:3'])
    await b.changeSubscriptionsReady()
    b.publishProjectUpdate()
    await b.view.findByText('2 个讨论有新消息')
    expect(b.projectLatestThreadsState).toHaveBeenCalledWith(expect.objectContaining({ snapshot: 'latest-snapshot:2' }))
    await b.runtime.dispose()
  })

  it('counts the update hint by distinct Threads and never sums it across batches', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    // Three state batches: the count is the Project's, so it answers the same on each.
    b.seedLatestThreads(rowCount(250))
    await openLatest(b)
    await waitFor(() => expect(latestRows(b)).toHaveLength(20))
    for (let click = 0; click < 20; click += 1) {
      const more = b.view.queryByRole('button', { name: '加载更多' })
      if (more === null) break
      fireEvent.click(more)
      await waitFor(() => expect(latestRows(b).length).toBeGreaterThan(20 * (click + 1)))
    }
    await waitFor(() => expect(latestRows(b)).toHaveLength(250))
    // The opening baseline already ran its own settled re-check; the count below
    // is this wake's three batches only.
    b.projectLatestThreadsState.mockClear()
    b.seedLatestNewThreads(['thread:2', 'thread:3', 'thread:4'])
    await b.changeSubscriptionsReady()
    b.publishProjectUpdate()
    await b.view.findByText('3 个讨论有新消息')
    // The hint is a live status region, so a screen reader hears the count change.
    expect(within(b.view.getByRole('tabpanel', { name: '最新' })).getByRole('status').textContent).toContain('3 个讨论有新消息')
    expect(b.projectLatestThreadsState.mock.calls.length).toBe(3)
    for (const call of b.projectLatestThreadsState.mock.calls) {
      expect(call[0].knownThreadRefs.length).toBeLessThanOrEqual(100)
    }
    // The hint is a refresh: clicking it opens the next snapshot.
    fireEvent.click(b.view.getByRole('button', { name: '刷新以查看 3 个讨论的新消息' }))
    await waitFor(() => expect(latestRows(b)).toHaveLength(20))
    expect(b.view.queryByText('3 个讨论有新消息')).toBeNull()
    await b.runtime.dispose()
  })

  it('leaves a plain update to the count alone: no new snapshot, no reordering', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    b.seedLatestThreads(rowCount(45))
    await openLatest(b)
    await waitFor(() => expect(latestRows(b)).toHaveLength(20))
    await b.view.findByRole('button', { name: '加载更多' }).then(button => fireEvent.click(button))
    await waitFor(() => expect(latestRows(b)).toHaveLength(40))
    const pageCalls = b.projectLatestThreads.mock.calls.length
    const before = latestRows(b).map(row => row.getAttribute('aria-label'))
    // The reader is mid-list when the update lands: rows keyed in place keep the
    // viewport anchored, and only the hint above the list changes.
    const list = b.view.container.querySelector('[class*="latestList"]') as HTMLElement
    list.scrollTop = 300
    b.seedLatestNewThreads(['thread:1'])
    await b.changeSubscriptionsReady()
    b.publishProjectUpdate()
    await b.view.findByText('1 个讨论有新消息')
    // One coalesced re-check: no second snapshot, and the rows keep their places.
    expect(b.projectLatestThreads.mock.calls.length).toBe(pageCalls)
    expect(latestRows(b).map(row => row.getAttribute('aria-label'))).toEqual(before)
    expect(list.scrollTop).toBe(300)
    await b.runtime.dispose()
  })

  it('discards a late page answer after the tab is left and re-enters on a fresh snapshot', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    b.seedLatestThreads(rowCount(45))
    await openLatest(b)
    await waitFor(() => expect(latestRows(b)).toHaveLength(20))
    // Hold the continuation, then leave the tab while it is in flight.
    const base = b.projectLatestThreads.getMockImplementation()!
    const gate = deferred<Awaited<ReturnType<typeof base>>>()
    let holding = false
    b.projectLatestThreads.mockImplementation(async request => {
      const answer = await base(request)
      if (!holding || !answer.ok || request.cursor === undefined) return answer
      return gate.promise
    })
    holding = true
    fireEvent.click(b.view.getByRole('button', { name: '加载更多' }))
    await new Promise(resolve => setTimeout(resolve, 10))
    fireEvent.click(b.view.getByRole('tab', { name: '主对话' }))
    holding = false
    // The answer of the abandoned read must not fill a list nobody is reading.
    gate.resolve(await base({ workspaceId: 'w1', projectRef: 'project:engineering', cursor: 'latest-cursor:1:20' } as never))
    await new Promise(resolve => setTimeout(resolve, 10))
    // Coming back opens its own snapshot: a fresh first page, not the stale page.
    fireEvent.click(b.view.getByRole('tab', { name: '最新' }))
    await waitFor(() => expect(latestRows(b)).toHaveLength(20))
    expect(b.projectLatestThreads.mock.calls.at(-1)?.[0]).not.toHaveProperty('cursor')
    expect(b.view.queryByRole('button', { name: '加载更多' })).not.toBeNull()
    await b.runtime.dispose()
  })

  it('drops a Thread the Host no longer returns as visible, keeping the rest', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    b.seedLatestThreads(rowCount(3))
    await openLatest(b)
    await waitFor(() => expect(latestRows(b)).toHaveLength(3))
    b.seedLatestRemovedThreads(['thread:2'])
    b.seedLatestNewThreads(['thread:1'])
    await b.changeSubscriptionsReady()
    b.publishProjectUpdate()
    await waitFor(() => expect(latestRows(b)).toHaveLength(2))
    expect(latestRows(b)[0]!.textContent).toContain('讨论 1')
    expect(latestRows(b)[1]!.textContent).toContain('讨论 3')
    await b.runtime.dispose()
  })

  it('refuses lost access with its own face instead of an authorized empty', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    b.seedLatestThreads(rowCount(3))
    b.rejectLatestThreads('team/latest-access-denied')
    await openLatest(b)
    await b.view.findByText('你已没有访问该项目的权限')
    expect(latestRows(b)).toHaveLength(0)
    expect(b.view.queryByText('还没有讨论')).toBeNull()
    expect(b.view.queryByRole('button', { name: '刷新' })).not.toBeNull()
    await b.runtime.dispose()
  })

  it('isolates the page set when the Host refuses the snapshot and rebuilds on the next page', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    b.seedLatestThreads(rowCount(45))
    await openLatest(b)
    await waitFor(() => expect(latestRows(b)).toHaveLength(20))
    // The Host dies under a live snapshot: the next continuation is refused, and the
    // old rows may not stay as if nothing happened.
    b.rejectLatestThreads('team/latest-snapshot-invalid')
    fireEvent.click(b.view.getByRole('button', { name: '加载更多' }))
    await b.view.findByText('快照已失效，请重新加载')
    expect(latestRows(b)).toHaveLength(0)
    // The rebuild is a fresh first page, not a Main fallback.
    b.rejectLatestThreads(undefined)
    fireEvent.click(b.view.getByRole('button', { name: '重新加载' }))
    await waitFor(() => expect(latestRows(b)).toHaveLength(20))
    await b.runtime.dispose()
  })

  it('rebuilds through retry after a refusal lands on a continuation or a re-check', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    b.seedLatestThreads(rowCount(45))
    await openLatest(b)
    await waitFor(() => expect(latestRows(b)).toHaveLength(20))
    // The refusal arrives on the continuation path, where retry used to read a
    // retired cursor and do nothing: the escape hatch must stay the rebuild.
    b.rejectLatestThreads('team/latest-access-denied')
    fireEvent.click(b.view.getByRole('button', { name: '加载更多' }))
    await b.view.findByText('你已没有访问该项目的权限')
    b.rejectLatestThreads(undefined)
    const firstCalls = b.projectLatestThreads.mock.calls.length
    fireEvent.click(b.view.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(b.projectLatestThreads.mock.calls.length).toBeGreaterThan(firstCalls))
    expect(b.projectLatestThreads.mock.calls.at(-1)?.[0]).not.toHaveProperty('cursor')
    await waitFor(() => expect(latestRows(b)).toHaveLength(20))
    await b.runtime.dispose()
  })

  it('answers a mid-check update with one trailing check, not a stale count', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    b.seedLatestThreads(rowCount(3))
    await openLatest(b)
    await waitFor(() => expect(latestRows(b)).toHaveLength(3))
    // Let the subscription's opening baseline finish its own re-check first, so the
    // count below starts from a settled state.
    await b.changeSubscriptionsReady()
    await new Promise(resolve => setTimeout(resolve, 10))
    b.projectLatestThreadsState.mockClear()
    const base = b.projectLatestThreadsState.getMockImplementation()!
    const stale = await base({ workspaceId: 'w1', projectRef: 'project:engineering', snapshot: 'latest-snapshot:1', knownThreadRefs: [] } as never)
    const held: Array<ReturnType<typeof deferred<typeof stale>>> = []
    let holding = false
    b.projectLatestThreadsState.mockImplementation(async request => {
      const answer = await base(request)
      if (holding) {
        const gate = deferred<typeof stale>()
        held.push(gate)
        return gate.promise
      }
      return answer
    })
    holding = true
    b.publishProjectUpdate()
    await waitFor(() => expect(held).toHaveLength(1))
    // An update landing inside the held check coalesces into one trailing run
    // instead of competing with it.
    b.seedLatestNewThreads(['thread:1', 'thread:2'])
    b.publishProjectUpdate()
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(b.projectLatestThreadsState).toHaveBeenCalledTimes(1)
    // Releasing the stale answer (its seeds predate the update) must not land its
    // count: the trailing run's fresh answer is what reaches the hint.
    holding = false
    held[0]!.resolve(stale)
    await waitFor(() => expect(b.projectLatestThreadsState).toHaveBeenCalledTimes(2))
    await b.view.findByText('2 个讨论有新消息')
    await b.runtime.dispose()
  })

  it('re-checks the current state on the reconnect baseline', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true })
    b.seedLatestThreads(rowCount(3))
    await openLatest(b)
    await waitFor(() => expect(latestRows(b)).toHaveLength(3))
    await b.changeSubscriptionsReady()
    b.failChanges()
    // A dropped stream proves nothing about access: the notice says the check
    // could not confirm, and the last answer stays on screen. The Main feed and
    // the board show their own outage notices, so the query stays on this panel.
    const panel = b.view.getByRole('tabpanel', { name: '最新' })
    await within(panel).findByText('transport down')
    expect(latestRows(b)).toHaveLength(3)
    b.seedLatestNewThreads(['thread:3'])
    b.recoverChanges()
    await b.changeSubscriptionsReady()
    await waitFor(() => expect(b.projectLatestThreadsState.mock.calls.length).toBeGreaterThanOrEqual(1))
    await within(panel).findByText('1 个讨论有新消息')
    // A confirmed answer replaces the "could not confirm" notice.
    expect(within(panel).queryByText('transport down')).toBeNull()
    await b.runtime.dispose()
  })
})
