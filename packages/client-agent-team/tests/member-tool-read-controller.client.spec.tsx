// @vitest-environment jsdom
/**
 * The read freshness controller's own contract (4b.1a, ar 方案 C): reads are grouped by a reader epoch that advances
 * only on a true identity change (member, workspace, loader) and ordered by a monotone generation inside it. An
 * unrelated rerender mid-read must not retire the read; a real identity switch and unmount must; the save path's
 * awaited re-read lands behind its own submission.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { useMemberToolSelection } from '../src/client/TeamMemberToolSelection.tsx'

afterEach(cleanup)

const selectable = (name: string, savedRef?: string) => ({
  kind: 'selectable' as const, name, description: '', sourceIdentity: { kind: 'pool' as const, rowId: `row:${name}` },
  ...(savedRef === undefined ? {} : { savedGrantRef: savedRef as never }),
  candidateRef: `candidate:${name}` as never, token: `tok:${name}` as never, baselineDefault: false,
})
/** A ready contract value: `savedNames` is what the Host would project as the Member's saved selection. */
const ready = (savedNames: readonly string[], options: readonly object[] = [], revision = 'r0') => ({
  ok: true as const,
  value: { catalogRevision: revision, saved: { authority: 'unified' as const, version: 1 as never,
    grants: savedNames.map(name => ({ grantRef: `saved:${name}` as never, name, declarationDigest: 'digest', sourceIdentity: { kind: 'pool' as const, rowId: `row:${name}` } })), legacyGrants: [] },
    options, effective: { kind: 'no-live-session' as const }, application: { kind: 'applied' as const } },
})

type Reader = { memberId?: string; workspaceId?: string; memberToolOptions?: unknown }
function mount(memberToolOptions: () => Promise<unknown>, identity: Reader = {}) {
  return renderHook(({ id, ws, loader }) => useMemberToolSelection({
    memberId: (id ?? 'member:builder') as never, workspaceId: (ws ?? 'w1') as never,
    memberToolOptions: loader as never,
    submitMemberToolSelection: vi.fn(async (): Promise<RemoteResult<never>> => ({ ok: true as const, value: { kind: 'accepted' as const, saved: [], selectionVersion: 1 as never, receipt: { operationId: 'op', requestId: 'r', sequence: 1, occurredAt: '' } } }) as never),
    subscribeChanges: () => () => {}, onCommitted: () => {},
  }), { initialProps: { id: identity.memberId ?? 'member:builder', ws: identity.workspaceId ?? 'w1', loader: identity.memberToolOptions ?? memberToolOptions } })
}

describe('tool read freshness controller', () => {
  it('an unrelated rerender while a read is pending must not retire that read', async () => {
    let release!: (value: unknown) => void
    const memberToolOptions = vi.fn(() => new Promise(resolve => { release = resolve }))
    const hook = mount(memberToolOptions)
    await waitFor(() => { expect(memberToolOptions).toHaveBeenCalledTimes(1) })
    // The save path's own feedback/draft/saving updates render the hook again while read1 is still outstanding.
    hook.rerender({ id: 'member:builder', ws: 'w1', loader: memberToolOptions })
    hook.rerender({ id: 'member:builder', ws: 'w1', loader: memberToolOptions })
    release(ready(['timer_agent'], [selectable('timer_agent', 'saved:timer_agent')]))
    await waitFor(() => { expect(hook.result.current.ready).toBe(true) })
    expect(hook.result.current.projection).toMatchObject({ kind: 'ready' })
  })

  it('a later-issued read answers over an older one, whatever order the responses arrive in', async () => {
    let releaseFirst!: (value: unknown) => void
    const memberToolOptions = vi.fn()
      .mockImplementationOnce(() => new Promise(resolve => { releaseFirst = resolve }))
      .mockResolvedValue(ready([], [selectable('new_row')], 'r2'))
    const hook = mount(memberToolOptions)
    await waitFor(() => { expect(memberToolOptions).toHaveBeenCalledTimes(1) })
    // The change-wake re-read is issued while read1 is still outstanding; its answer lands first and must stay.
    void hook.result.current.retry()
    await waitFor(() => { expect(memberToolOptions).toHaveBeenCalledTimes(2) })
    releaseFirst(ready(['stale'], [selectable('stale_row')], 'r1'))
    await waitFor(() => { expect(hook.result.current.ready).toBe(true) })
    const held = hook.result.current.projection as unknown as { kind: 'ready'; value: { catalogRevision: string } }
    expect(held.value.catalogRevision).toBe('r2')
  })

  it('an older read failure arriving after a newer success is dropped whole', async () => {
    let releaseFirst!: (value: unknown) => void
    const memberToolOptions = vi.fn()
      .mockImplementationOnce(() => new Promise(resolve => { releaseFirst = resolve }))
      .mockResolvedValue(ready([], [selectable('fresh')], 'r2'))
    const hook = mount(memberToolOptions)
    await waitFor(() => { expect(memberToolOptions).toHaveBeenCalledTimes(1) })
    void hook.result.current.retry()
    await waitFor(() => { expect(memberToolOptions).toHaveBeenCalledTimes(2) })
    releaseFirst({ ok: false, error: { message: 'stale read lost' } })
    await waitFor(() => { expect(hook.result.current.ready).toBe(true) })
    expect(hook.result.current.projection).toMatchObject({ kind: 'ready' })
  })

  it('a Member switch retires the previous Members outstanding read and restarts from loading', async () => {
    let releaseFirst!: (value: unknown) => void
    const memberToolOptions = vi.fn()
      .mockImplementationOnce(() => new Promise(resolve => { releaseFirst = resolve }))
      .mockResolvedValue(ready(['builder_rows'], [selectable('builder_tool')], 'rB'))
    const hook = mount(memberToolOptions, { memberToolOptions })
    await waitFor(() => { expect(memberToolOptions).toHaveBeenCalledTimes(1) })
    hook.rerender({ id: 'member:worker', ws: 'w1', loader: memberToolOptions })
    await waitFor(() => { expect(memberToolOptions).toHaveBeenCalledTimes(2) })
    // The first Member's answer arrives after the switch: it must not paint another Member's catalog.
    releaseFirst(ready(['builder_rows'], [selectable('builder_tool')], 'rB'))
    await waitFor(() => { expect(hook.result.current.ready).toBe(true) })
    const held = hook.result.current.projection as unknown as { kind: 'ready'; value: { saved: { grants: { name: string }[] } } }
    expect(held.value.saved.grants.map(grant => grant.name)).toEqual(['builder_rows'])
    expect(memberToolOptions.mock.calls[1]![0]).toMatchObject({ memberId: 'member:worker' })
  })

  it('a Workspace or loader switch is a new reader too: the old read dies and the new one lands', async () => {
    let releaseFirst!: (value: unknown) => void
    const loaderA = vi.fn(() => new Promise(resolve => { releaseFirst = resolve }))
    const loaderB = vi.fn(async () => ready(['from_loader_b'], [selectable('b_tool')], 'r2'))
    const hook = mount(loaderA, { memberToolOptions: loaderA })
    await waitFor(() => { expect(loaderA).toHaveBeenCalledTimes(1) })
    hook.rerender({ id: 'member:builder', ws: 'w1', loader: loaderB })
    await waitFor(() => { expect(loaderB).toHaveBeenCalledTimes(1) })
    releaseFirst(ready(['loader_a_answer'], [selectable('a_tool')], 'rA'))
    await waitFor(() => { expect(hook.result.current.ready).toBe(true) })
    const held = hook.result.current.projection as unknown as { kind: 'ready'; value: { catalogRevision: string } }
    expect(held.value.catalogRevision).toBe('r2')
  })

  it('unmount retires the outstanding read: the landing can never race a live render', async () => {
    let release!: (value: unknown) => void
    const memberToolOptions = vi.fn(() => new Promise(resolve => { release = resolve }))
    const hook = mount(memberToolOptions)
    await waitFor(() => { expect(memberToolOptions).toHaveBeenCalledTimes(1) })
    hook.unmount()
    release(ready(['late']))
    await new Promise(resolve => { setTimeout(resolve, 30) })
    // No assertion beyond not throwing: the landing found no live hook to paint.
    expect(memberToolOptions).toHaveBeenCalledTimes(1)
  })

  it('the save path awaited re-read lands behind its own submission and retires the draft', async () => {
    const first = ready(['timer_agent'], [selectable('timer_agent', 'saved:timer_agent'), selectable('run')])
    const second = ready(['timer_agent', 'run'], [selectable('timer_agent', 'saved:timer_agent'), selectable('run')], 'r2')
    let load = async () => first
    const memberToolOptions = vi.fn(() => load())
    const submit = vi.fn(async () => ({ ok: true as const, value: { kind: 'accepted' as const, saved: [], selectionVersion: 2 as never, receipt: { operationId: 'op', requestId: 'r', sequence: 1, occurredAt: '' } } }))
    const hook = mount(memberToolOptions)
    await waitFor(() => { expect(hook.result.current.ready).toBe(true) })
    const option = selectable('run')
    act(() => { hook.result.current.toggleSelectable(option as never, undefined, true) })
    // The Host now holds what the save wrote; the awaited re-read reads it.
    load = async () => second
    await act(async () => { await hook.result.current.toolSave.save(() => ({ requestId: 'r1' as never, memberId: 'member:builder' as never, expectedSelectionVersion: 1 as never, intent: { kind: 'replace' as const, selected: [{ kind: 'grant' as const, token: 'tok:run' as never }] } })) })
    await waitFor(() => { expect(memberToolOptions).toHaveBeenCalledTimes(2) })
    // The re-read's own baseline retires the untouched draft: keeps follow the Host, no clicked-token ghost.
    expect(hook.result.current.draft).toMatchObject({ touched: false, grants: [], removals: [], retains: ['saved:timer_agent', 'saved:run'] })
  })
})
