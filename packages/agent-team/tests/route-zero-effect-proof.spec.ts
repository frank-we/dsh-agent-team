import { describe, expect, it } from 'vitest'
import { zeroEffectProven, type MemberRouteAttemptView, type RouteTransactionSource } from '../src/member-route-admission.ts'

/** One stored medium read: dense from seq 0, holding the events a test names. */
function source(events: readonly { readonly type: string; readonly seq: number; readonly data: unknown }[], sessionId = 'session-1'): RouteTransactionSource {
  return { sessionId, header: {} as never, inheritedEventCount: 0 as never, events: events as never, projections: [] } as unknown as RouteTransactionSource
}

/** One prepared attempt that cut the log at `cutoff`. */
function view(overrides: Partial<MemberRouteAttemptView> = {}): MemberRouteAttemptView {
  return {
    attempt: { attemptId: 'attempt-1', sessionId: 'session-1', targetVersion: 0,
      route: { provider: 'p', model: 'm' }, intent: null },
    status: 'prepared', phase: 'first', sessionCutoffSeq: 2, turn: 1, step: 1,
    ...overrides,
  } as MemberRouteAttemptView
}

const opened = { type: 'turn/start', seq: 0, data: { turn: 1 } }
const stepped = { type: 'step/start', seq: 1, data: {} }
const ended = { type: 'turn/end', seq: 2, data: { turn: 1, reason: { kind: 'error' } } }

describe('zeroEffectProven', () => {
  it('proves a failed-but-ended turn that never reached the adapter', () => {
    expect(zeroEffectProven(source([opened, stepped, ended]), view())).toBe(true)
  })

  it('refuses a turn that never ended: silence is not proof of zero effect', () => {
    expect(zeroEffectProven(source([opened, stepped]), view())).toBe(false)
  })

  it('refuses an attempt whose request opened a stream', () => {
    const streamed = { type: 'assistant/attempt', seq: 2, data: { turn: 1, step: 1 } }
    expect(zeroEffectProven(source([opened, stepped, streamed, { ...ended, seq: 3 }]), view())).toBe(false)
  })

  it('refuses an attempt whose request yielded a message', () => {
    const message = { type: 'assistant/message', seq: 2, data: { turn: 1, step: 1, message: { source: { kind: 'model', provider: 'p', model: 'm' } } } }
    expect(zeroEffectProven(source([opened, stepped, message, { ...ended, seq: 3 }]), view())).toBe(false)
  })

  it('refuses a compaction that started after the cut', () => {
    const compaction = { type: 'compaction/start', seq: 2, data: {} }
    expect(zeroEffectProven(source([opened, stepped, compaction, { ...ended, seq: 3 }]), view())).toBe(false)
  })

  it('refuses a source that is another Session', () => {
    expect(zeroEffectProven(source([opened, stepped, ended], 'session-2'), view())).toBe(false)
  })

  it('refuses a log that is not dense from seq 0', () => {
    expect(zeroEffectProven(source([opened, { ...stepped, seq: 5 }, ended]), view())).toBe(false)
  })

  it('refuses a missing read: an absent medium proves nothing', () => {
    expect(zeroEffectProven(undefined, view())).toBe(false)
  })
})
