// @vitest-environment jsdom
/**
 * The projection's freshness rule: a Thread snapshot older than the one on screen loses to it, whatever order the
 * answers land in. The Host revision is the durable order, so a read issued before a newer one committed stays out
 * even when it arrives last — rolling claims back to the generation before the Claim is the user-visible defect.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { useTeamThreadController } from '../src/client/thread-controller.ts'

afterEach(cleanup)

const THREAD = 'thread:1'

const message = (sequence: number) => ({ messageRef: `message:${sequence}`, sequence, sender: 'member:builder', body: `m${sequence}`, occurredAt: '2026-12-13T00:00:00.000Z' })
const claim = (ref: string, direction: string) => ({ claimRef: ref, state: 'active', direction, memberId: 'member:builder', taskRef: 'task:1' })
/** A history payload carries bare facts; the bounded read wraps each one with its unread flag. */
const bareFact = (sequence: number) => ({ kind: 'message' as const, sequence, message: message(sequence), mentions: [], occurredAt: '2026-12-13T00:00:00.000Z' })
const fact = (sequence: number) => ({ fact: bareFact(sequence), unread: false })

const readResult = (revision: number, options: { readonly claims?: readonly unknown[]; readonly facts?: readonly unknown[] } = {}) => ({
  ok: true as const,
  value: {
    thread: { threadRef: THREAD, revision },
    claims: options.claims ?? [],
    anchor: message(1),
    anchorMentions: [],
    facts: options.facts ?? [],
    readThroughSequence: 2,
    remainingUnreadCount: 0,
    consumedDirectMarkers: [],
    reminders: [],
  },
})

const historyResult = (revision: number, options: { readonly claims?: readonly unknown[]; readonly facts?: readonly unknown[] } = {}) => ({
  ok: true as const,
  value: { thread: { threadRef: THREAD, revision }, claims: options.claims ?? [], facts: options.facts ?? [], taskCards: [], cursor: undefined, hasMore: false },
})

function mount(overrides: { readonly readThread: unknown; readonly loadThreadHistory?: unknown; readonly reply?: unknown; readonly drafts?: unknown }) {
  return renderHook(() => useTeamThreadController({
    workspaceId: 'w1' as never,
    threadRef: THREAD as never,
    readThread: overrides.readThread as never,
    loadThreadHistory: (overrides.loadThreadHistory ?? (async () => historyResult(12))) as never,
    threadObservations: (async () => ({ ok: true as const, value: { followers: [] } })) as never,
    subscribeChanges: (() => () => {}) as never,
    resolveMessageRefs: (async () => ({ ok: true as const, value: {} })) as never,
    reply: (overrides.reply ?? (async () => ({ ok: false as const, error: { message: 'unused' } }))) as never,
    drafts: (overrides.drafts ?? { getSnapshot: () => ({ draft: '' }), clear: () => {} }) as never,
    putAttachment: (async () => ({ ok: false as const, error: 'unused' })) as never,
    projectMembers: () => [],
    memberName: () => 'builder',
    t: ((key: string) => key) as never,
  }))
}

describe('Thread projection freshness', () => {
  it('paints the newest generation the opening settlement already holds', async () => {
    // The bounded read was issued before the Claim; the history settling beside it is the newer generation.
    const hook = mount({
      readThread: vi.fn(async () => readResult(12, { claims: [], facts: [fact(1)] })),
      loadThreadHistory: vi.fn(async () => historyResult(13, { claims: [claim('claim:1', '实现验收功能')], facts: [bareFact(1), bareFact(2)] })),
    })
    await waitFor(() => { expect(hook.result.current.currentFacts.length).toBeGreaterThan(1) })
    expect(hook.result.current.thread?.revision).toBe(13)
    expect(hook.result.current.projection?.claims).toHaveLength(1)
  })

  it('keeps the read\'s own generation when the history beside it is the older one', async () => {
    const hook = mount({
      readThread: vi.fn(async () => readResult(13, { claims: [claim('claim:1', '实现验收功能')], facts: [fact(1)] })),
      loadThreadHistory: vi.fn(async () => historyResult(12, { claims: [], facts: [bareFact(1)] })),
    })
    await waitFor(() => { expect(hook.result.current.projection?.claims).toHaveLength(1) })
    expect(hook.result.current.thread?.revision).toBe(13)
  })

  it('keeps the delivered Claim when a read issued before it answers after it', async () => {
    const held: { release?: (value: unknown) => void } = {}
    const readThread = vi.fn()
      .mockResolvedValueOnce(readResult(12, { claims: [claim('claim:1', '实现验收功能')], facts: [fact(1)] }))
      .mockImplementation(() => new Promise(resolve => { held.release = resolve }))
    const hook = mount({ readThread, loadThreadHistory: vi.fn(async () => historyResult(12, { claims: [claim('claim:1', '实现验收功能')] })) })
    await waitFor(() => { expect(hook.result.current.projection?.thread.revision).toBe(12) })
    expect(hook.result.current.projection?.claims).toHaveLength(1)
    let pending!: Promise<boolean>
    act(() => { pending = hook.result.current.readCurrent(true) })
    // Issued at revision 11 — the generation before the Claim — and answering only now.
    await act(async () => { held.release?.(readResult(11, { claims: [] })); await pending })
    expect(hook.result.current.thread?.revision).toBe(12)
    expect(hook.result.current.projection?.claims.map(entry => (entry as { direction: string }).direction)).toEqual(['实现验收功能'])
  })

  it('keeps the delivered Claim when a passive history payload is from the older generation', async () => {
    const held: { release?: (value: unknown) => void } = {}
    const loadThreadHistory = vi.fn()
      .mockResolvedValueOnce(historyResult(12, { claims: [claim('claim:1', '实现验收功能')], facts: [bareFact(1)] }))
      .mockImplementation(() => new Promise(resolve => { held.release = resolve }))
    const hook = mount({ readThread: vi.fn(async () => readResult(12, { claims: [claim('claim:1', '实现验收功能')] })), loadThreadHistory })
    await waitFor(() => { expect(hook.result.current.projection?.claims).toHaveLength(1) })
    let pending!: Promise<void>
    act(() => { pending = hook.result.current.refreshPassiveFacts() })
    // A backfill fact rides along; the snapshot itself is the generation before the Claim.
    await act(async () => { held.release?.(historyResult(11, { claims: [], facts: [bareFact(0)] })); await pending })
    expect(hook.result.current.thread?.revision).toBe(12)
    expect(hook.result.current.projection?.claims.map(entry => (entry as { direction: string }).direction)).toEqual(['实现验收功能'])
    // Facts are a union, not a generation: the guard must not swallow the backfill that came with the older payload.
    expect(hook.result.current.currentFacts.map(entry => entry.sequence)).toEqual([0, 1])
  })

  it('lets a read from the newer generation replace the projection', async () => {
    const held: { release?: (value: unknown) => void } = {}
    const readThread = vi.fn()
      .mockResolvedValueOnce(readResult(12, { claims: [claim('claim:1', '实现验收功能')], facts: [fact(1)] }))
      .mockImplementation(() => new Promise(resolve => { held.release = resolve }))
    const hook = mount({ readThread })
    await waitFor(() => { expect(hook.result.current.projection?.thread.revision).toBe(12) })
    let pending!: Promise<boolean>
    act(() => { pending = hook.result.current.readCurrent(true) })
    await act(async () => {
      held.release?.(readResult(13, { claims: [claim('claim:1', '实现验收功能'), claim('claim:2', '复核')], facts: [fact(2)] }))
      await pending
    })
    expect(hook.result.current.thread?.revision).toBe(13)
    expect(hook.result.current.projection?.claims).toHaveLength(2)
  })

  it('lets a passive history payload from the newer generation replace the projection', async () => {
    const held: { release?: (value: unknown) => void } = {}
    const loadThreadHistory = vi.fn()
      .mockResolvedValueOnce(historyResult(12, { claims: [claim('claim:1', '实现验收功能')], facts: [bareFact(1)] }))
      .mockImplementation(() => new Promise(resolve => { held.release = resolve }))
    const hook = mount({ readThread: vi.fn(async () => readResult(12, { claims: [claim('claim:1', '实现验收功能')] })), loadThreadHistory })
    await waitFor(() => { expect(hook.result.current.projection?.claims).toHaveLength(1) })
    let pending!: Promise<void>
    act(() => { pending = hook.result.current.refreshPassiveFacts() })
    await act(async () => { held.release?.(historyResult(13, { claims: [], facts: [] })); await pending })
    expect(hook.result.current.thread?.revision).toBe(13)
    expect(hook.result.current.projection?.claims).toHaveLength(0)
  })

  it('keeps a newer generation that arrives before the first read can be painted', async () => {
    const held: { release?: (value: unknown) => void } = {}
    const readThread = vi.fn(() => new Promise(resolve => { held.release = resolve }))
    const loadThreadHistory = vi.fn(async (request: { limit?: number }) => request.limit === 100
      ? historyResult(13, { claims: [claim('claim:1', '实现验收功能')], facts: [bareFact(1)] })
      : historyResult(12, { facts: [bareFact(1)] }))
    const hook = mount({ readThread, loadThreadHistory })
    // The wake lands while the opening settlement still waits on its bounded read: nothing to paint yet.
    await act(async () => { await hook.result.current.refreshPassiveFacts() })
    // That read answers from the generation before the Claim; the remembered one must still own the projection.
    await act(async () => { held.release?.(readResult(12, { claims: [], facts: [fact(1)] })) })
    await waitFor(() => { expect(hook.result.current.projection?.thread.revision).toBe(13) })
    expect(hook.result.current.projection?.claims).toHaveLength(1)
  })

  it('keeps the newer projection when an older Task commit answers after it', async () => {
    // The commit's own follow-up read fails, so the commit's payload is the last thing that could touch the projection.
    const hook = mount({
      readThread: vi.fn()
        .mockResolvedValueOnce(readResult(13, { claims: [claim('claim:1', '实现验收功能')], facts: [fact(1)] }))
        .mockResolvedValue({ ok: false as const, error: { message: 'offline' } }),
      loadThreadHistory: vi.fn(async () => historyResult(13, { claims: [claim('claim:1', '实现验收功能')], facts: [bareFact(1)] })),
    })
    await waitFor(() => { expect(hook.result.current.projection?.claims).toHaveLength(1) })
    await act(async () => {
      await hook.result.current.applyTaskCommit({
        receipt: { occurredAt: '2026-12-13T00:00:00.000Z' },
        activity: { activityRef: 'activity:1', taskRef: 'task:1', threadRef: THREAD, actor: 'member:builder', kind: 'claim', sequence: 4, claimRef: 'claim:1' },
        task: { taskRef: 'task:1', status: 'in_progress' },
        thread: { threadRef: THREAD, revision: 12 },
        claims: [],
      } as never)
    })
    expect(hook.result.current.thread?.revision).toBe(13)
    expect(hook.result.current.projection?.claims).toHaveLength(1)
  })

  it('keeps the newer projection when an older reply commit answers after it', async () => {
    const reply = vi.fn(async () => ({
      ok: true as const,
      value: {
        kind: 'committed' as const,
        receipt: { occurredAt: '2026-12-13T00:00:00.000Z' },
        message: { messageRef: 'message:9', sequence: 9, sender: 'member:human', body: 'hi', occurredAt: '2026-12-13T00:00:00.000Z' },
        thread: { threadRef: THREAD, revision: 12 },
      },
    }))
    const hook = mount({
      readThread: vi.fn(async () => readResult(13, { claims: [claim('claim:1', '实现验收功能')], facts: [fact(1)] })),
      loadThreadHistory: vi.fn(async () => historyResult(13, { claims: [claim('claim:1', '实现验收功能')] })),
      reply,
      drafts: { getSnapshot: () => ({ draft: 'hi' }), clear: () => {} },
    })
    await waitFor(() => { expect(hook.result.current.projection?.claims).toHaveLength(1) })
    await act(async () => { await hook.result.current.sendReply() })
    expect(hook.result.current.thread?.revision).toBe(13)
    expect(hook.result.current.projection?.claims).toHaveLength(1)
    expect(hook.result.current.currentFacts.some(entry => entry.sequence === 9)).toBe(true)
  })
})
