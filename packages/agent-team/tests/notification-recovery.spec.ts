import { describe, expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { AGENT_TEAM_PLUGIN_ID } from '../src/context-source.ts'
import { TEAM_INBOX_NOTICE_SUMMARY } from '../src/context-projection.ts'
import { teamMessageSurface, type NoticeSourceBinding } from '../src/surface-visibility.ts'
import { foldNotificationRecovery, noticeBindingOf, type RecoveryLogEvent } from '../src/notification-recovery.ts'

let seq = 0

function notice(lane: NoticeSourceBinding['lane'], batch: string, text = 'Team Inbox has unread work.'): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: AGENT_TEAM_PLUGIN_ID, form: 'notice', summary: TEAM_INBOX_NOTICE_SUMMARY,
      teamFacts: teamMessageSurface(text, [], [], { lane, batch, hintCutoff: 4, factRefs: ['msg:1'], omissions: [] }),
    },
  })
}

function splice(target: 'next-step' | 'next-turn', start: number, removedCount: number, inserted: readonly UserMessage[],
  time = 1_000, outcome?: 'canceled'): RecoveryLogEvent {
  return {
    type: 'agent/inbox/spliced', seq: seq++, time,
    data: { target, start, ...(removedCount === 0 ? {} : { removedCount }), inserted: [...inserted], ...(outcome === undefined ? {} : { outcome }) },
  }
}

function admission(message: UserMessage, time = 2_000): RecoveryLogEvent {
  return { type: 'user/message', seq: seq++, time, data: message }
}

function assistantEvent(time = 2_500): RecoveryLogEvent {
  return { type: 'assistant/message', seq: seq++, time, data: { turn: 1, step: 1, message: {} } }
}

function turnStart(time = 500): RecoveryLogEvent {
  return { type: 'turn/start', seq: seq++, time, data: { turn: 1 } }
}

function turnEnd(reason: { kind: string; error?: unknown }, time = 3_000): RecoveryLogEvent {
  return { type: 'turn/end', seq: seq++, time, data: { turn: 1, reason } }
}

/** queue → claim → admission → request input → completed turn: the settled presentation journey. */
const settledTimely = (): readonly RecoveryLogEvent[] => {
  const message = notice('timely', 'batch-t1')
  return [
    splice('next-step', 0, 0, [message]),
    splice('next-step', 0, 1, []),
    admission(message),
    assistantEvent(),
    turnEnd({ kind: 'completed' }),
  ]
}

describe('foldNotificationRecovery', () => {
  it('rederives a settled admitted notice: batch, presented, last wake', () => {
    const events = settledTimely()
    const fold = foldNotificationRecovery(events)
    expect(fold.timely.batch).toBe('batch-t1')
    expect(fold.timely.presented).toBe(true)
    expect(fold.timely.settled).toBe(true)
    expect(fold.timely.admitted).toHaveLength(1)
    expect(fold.timely.pending).toHaveLength(0)
    expect(fold.timely.claimed).toHaveLength(0)
    expect(fold.timely.lastWakeMs).toBe(2_000)
    expect(fold.ordinary.batch).toBeUndefined()
  })

  it('treats an admitted notice whose turn failed as the unknown window: no settled coverage', () => {
    const message = notice('timely', 'batch-t1')
    const fold = foldNotificationRecovery([
      splice('next-step', 0, 0, [message]),
      splice('next-step', 0, 1, []),
      admission(message),
      assistantEvent(),
      turnEnd({ kind: 'error', error: { message: 'gateway answered 401', code: 'AUTH' } }),
    ])
    expect(fold.timely.batch).toBe('batch-t1')
    expect(fold.timely.presented).toBe(true)
    expect(fold.timely.settled).toBe(false)
  })

  it('treats a turn that never ended as unsettled for an admitted notice', () => {
    const message = notice('ordinary', 'batch-o1')
    const fold = foldNotificationRecovery([
      splice('next-step', 0, 0, [message]),
      splice('next-step', 0, 1, []),
      admission(message),
      assistantEvent(),
    ])
    expect(fold.ordinary.presented).toBe(true)
    expect(fold.ordinary.settled).toBe(false)
    expect(fold.ordinary.lastWakeMs).toBe(2_000)
  })

  it('keeps a still-queued notice as queue evidence: batch stands, presentation does not', () => {
    const message = notice('timely', 'batch-t2')
    const fold = foldNotificationRecovery([splice('next-turn', 0, 0, [message])])
    expect(fold.timely.batch).toBe('batch-t2')
    expect(fold.timely.presented).toBe(false)
    expect(fold.timely.settled).toBe(true)
    expect(fold.timely.pending).toHaveLength(1)
    expect(fold.timely.claimed).toHaveLength(0)
  })

  it('names claimed-never-admitted notices and leaves no batch to trust', () => {
    const message = notice('ordinary', 'batch-o2')
    const fold = foldNotificationRecovery([
      splice('next-step', 0, 0, [message]),
      splice('next-step', 0, 1, []),
    ])
    expect(fold.ordinary.batch).toBeUndefined()
    expect(fold.ordinary.claimed).toHaveLength(1)
    expect(fold.ordinary.admitted).toHaveLength(0)
    expect(fold.ordinary.pending).toHaveLength(0)
  })

  it('rescues a claim that admission later answers: the notice is presented, not lost', () => {
    const message = notice('timely', 'batch-t3')
    const fold = foldNotificationRecovery([
      splice('next-step', 0, 0, [message]),
      splice('next-step', 0, 1, []),
      admission(message),
      assistantEvent(),
      turnEnd({ kind: 'completed' }),
    ])
    expect(fold.timely.claimed).toHaveLength(0)
    expect(fold.timely.admitted).toHaveLength(1)
    expect(fold.timely.settled).toBe(true)
  })

  it('returns a spliced-back notice to the pending queue instead of the lost-claim list', () => {
    const message = notice('timely', 'batch-t4')
    const fold = foldNotificationRecovery([
      splice('next-step', 0, 0, [message]),
      splice('next-step', 0, 1, []),
      splice('next-step', 0, 0, [message]),
    ])
    expect(fold.timely.claimed).toHaveLength(0)
    expect(fold.timely.pending).toHaveLength(1)
    expect(fold.timely.presented).toBe(false)
    expect(fold.timely.batch).toBe('batch-t4')
  })

  it('treats a canceled splice as queue history: neither claim nor pending evidence', () => {
    const message = notice('ordinary', 'batch-o3')
    const fold = foldNotificationRecovery([
      splice('next-step', 0, 0, [message]),
      splice('next-step', 0, 1, [], 1_000, 'canceled'),
    ])
    expect(fold.ordinary.batch).toBeUndefined()
    expect(fold.ordinary.claimed).toHaveLength(0)
    expect(fold.ordinary.pending).toHaveLength(0)
    expect(fold.ordinary.admitted).toHaveLength(0)
  })

  it('keeps the two lanes independent, newest notice per lane winning', () => {
    const timelyPending = notice('timely', 'batch-t5')
    const ordinaryFirst = notice('ordinary', 'batch-o4')
    const ordinarySecond = notice('ordinary', 'batch-o5')
    const fold = foldNotificationRecovery([
      splice('next-step', 0, 0, [ordinaryFirst]),
      splice('next-step', 0, 1, []),
      admission(ordinaryFirst, 2_000),
      assistantEvent(2_400),
      turnEnd({ kind: 'completed' }, 2_500),
      splice('next-step', 0, 0, [ordinarySecond]),
      admission(ordinarySecond, 3_000),
      assistantEvent(3_400),
      turnEnd({ kind: 'completed' }, 3_500),
      splice('next-turn', 0, 0, [timelyPending], 4_000),
    ])
    expect(fold.timely.batch).toBe('batch-t5')
    expect(fold.timely.presented).toBe(false)
    expect(fold.ordinary.batch).toBe('batch-o5')
    expect(fold.ordinary.admitted).toHaveLength(2)
    expect(fold.ordinary.settled).toBe(true)
    expect(fold.ordinary.lastWakeMs).toBe(3_000)
  })

  it('a malformed splice record poisons the queue reconstruction: no trusted coverage may stand on it', () => {
    const message = notice('timely', 'batch-t6')
    const fold = foldNotificationRecovery([
      { type: 'agent/inbox/spliced', seq: seq++, time: 1_000, data: { target: 'nowhere', start: 0, inserted: [message] } },
      { type: 'agent/inbox/spliced', seq: seq++, time: 1_000, data: { target: 'next-step', start: 0, inserted: 'nope' } },
      splice('next-step', 0, 0, [message]),
    ])
    // The stages stay best-effort diagnostics, but no batch digest may be
    // trusted from a prefix whose positions the fold cannot reconstruct.
    expect(fold.timely.batch).toBeUndefined()
    expect(fold.timely.settled).toBe(false)
    expect(fold.timely.pending).toHaveLength(1)
  })

  it('validates the all-or-nothing binding: a half-copied surface binds nothing', () => {
    const halfCopied = createUserMessage({
      content: [{ type: 'text', text: 'x' }],
      source: {
        kind: AGENT_TEAM_PLUGIN_ID, form: 'notice', summary: TEAM_INBOX_NOTICE_SUMMARY,
        teamFacts: { textDigest: 'x', messages: [], activities: [], lane: 'timely', batch: 'b', hintCutoff: 4 },
      },
    })
    expect(noticeBindingOf(halfCopied)).toBeUndefined()
    const unbound = createUserMessage({ content: [{ type: 'text', text: 'x' }], source: { kind: 'user' } })
    expect(noticeBindingOf(unbound)).toBeUndefined()
  })
})

describe('foldNotificationRecovery — mixed queues and own-turn settlement (N-C1/N-C2)', () => {
  function normalUserMessage(text: string): UserMessage {
    return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
  }

  it('keeps queue positions faithful when non-notice input shares the durable queue', () => {
    const message = notice('timely', 'batch-m1')
    const normal = normalUserMessage('an ordinary user prompt')
    // Queue: [normal, notice]. Claiming from position 0 removes only the
    // normal input — the notice stays pending exactly where it was.
    const first = foldNotificationRecovery([
      splice('next-step', 0, 0, [normal, message]),
      splice('next-step', 0, 1, []),
    ])
    expect(first.timely.pending).toHaveLength(1)
    expect(first.timely.batch).toBe('batch-m1')
    expect(first.timely.claimed).toHaveLength(0)
    // Claiming both leaves nothing pending and names the notice claimed.
    const second = foldNotificationRecovery([
      splice('next-step', 0, 0, [normal, message]),
      splice('next-step', 0, 2, []),
    ])
    expect(second.timely.pending).toHaveLength(0)
    expect(second.timely.claimed).toHaveLength(1)
    expect(second.timely.batch).toBeUndefined()
  })

  it('settles an admitted notice only through its own turn\u2019s completed end', () => {
    const message = notice('ordinary', 'batch-m2')
    // The notice's own turn failed; a later unrelated turn completed. That
    // later turn says nothing about this notice — the unknown window stays.
    const fold = foldNotificationRecovery([
      splice('next-step', 0, 0, [message]),
      splice('next-step', 0, 1, []),
      turnStart(),
      admission(message),
      assistantEvent(),
      turnEnd({ kind: 'error', error: { message: 'gateway answered 401', code: 'AUTH' } }),
      turnStart(),
      assistantEvent(),
      turnEnd({ kind: 'completed' }),
    ])
    expect(fold.ordinary.presented).toBe(true)
    expect(fold.ordinary.settled).toBe(false)
    // The notice's own turn completing settles it.
    const settled = foldNotificationRecovery([
      splice('next-step', 0, 0, [message]),
      splice('next-step', 0, 1, []),
      turnStart(),
      admission(message),
      assistantEvent(),
      turnEnd({ kind: 'completed' }),
    ])
    expect(settled.ordinary.settled).toBe(true)
  })

  it('treats a partial cancel as queue history only for the canceled entries', () => {
    const kept = notice('timely', 'batch-m3')
    const canceled = notice('timely', 'batch-m4')
    const fold = foldNotificationRecovery([
      splice('next-step', 0, 0, [kept, canceled]),
      splice('next-step', 1, 1, [], 1_000, 'canceled'),
    ])
    expect(fold.timely.pending).toHaveLength(1)
    expect(fold.timely.batch).toBe('batch-m3')
    expect(fold.timely.claimed).toHaveLength(0)
  })

  it('follows an in-place replacement as a removal plus an insertion', () => {
    const first = notice('ordinary', 'batch-m5')
    const second = notice('ordinary', 'batch-m6')
    const fold = foldNotificationRecovery([
      splice('next-step', 0, 0, [first]),
      splice('next-step', 0, 1, [second]),
    ])
    expect(fold.ordinary.pending).toHaveLength(1)
    expect(fold.ordinary.batch).toBe('batch-m6')
    expect(fold.ordinary.claimed).toHaveLength(0)
  })
})

describe('foldNotificationRecovery — projection-grade splice validation (N-C1)', () => {
  it('rejects an out-of-range start or removal as an untrustworthy prefix: no coverage may stand on it', () => {
    const message = notice('timely', 'batch-range')
    // An insert far beyond the queue end: the real projection throws
    // "invalid inbox splice"; the fold must not silently trust the batch.
    const fold = foldNotificationRecovery([
      { type: 'agent/inbox/spliced', seq: seq++, time: 1_000, data: { target: 'next-step', start: 99, inserted: [message] } },
    ])
    expect(fold.timely.batch).toBeUndefined()
    expect(fold.timely.settled).toBe(false)
    // A removal beyond the end is the same refusal.
    const removal = foldNotificationRecovery([
      { type: 'agent/inbox/spliced', seq: seq++, time: 1_000, data: { target: 'next-step', start: 0, inserted: [message] } },
      { type: 'agent/inbox/spliced', seq: seq++, time: 1_000, data: { target: 'next-step', start: 0, removedCount: 3 } },
    ])
    expect(removal.timely.batch).toBeUndefined()
    expect(removal.timely.settled).toBe(false)
  })

  it('rejects a duplicate identity across the two durable queues', () => {
    const message = notice('timely', 'batch-dup')
    const fold = foldNotificationRecovery([
      { type: 'agent/inbox/spliced', seq: seq++, time: 1_000, data: { target: 'next-step', start: 0, inserted: [message] } },
      // The same identity in next-turn as well: the durable projection
      // refuses it, so the fold cannot either.
      { type: 'agent/inbox/spliced', seq: seq++, time: 1_000, data: { target: 'next-turn', start: 0, inserted: [message] } },
    ])
    expect(fold.timely.batch).toBeUndefined()
    expect(fold.timely.settled).toBe(false)
  })

  it('rejects a negative or unsafe removal count', () => {
    const message = notice('timely', 'batch-negative')
    const fold = foldNotificationRecovery([
      { type: 'agent/inbox/spliced', seq: seq++, time: 1_000, data: { target: 'next-step', start: 0, inserted: [message] } },
      { type: 'agent/inbox/spliced', seq: seq++, time: 1_000, data: { target: 'next-step', start: 0, removedCount: -1 } },
    ])
    expect(fold.timely.batch).toBeUndefined()
    expect(fold.timely.settled).toBe(false)
  })
})

describe('foldNotificationRecovery — trusted wake anchor (N-C7)', () => {
  it('anchors the wake on the newest admitted notice by log position, not the wall-clock maximum', () => {
    const earlier = notice('ordinary', 'batch-w1')
    const later = notice('ordinary', 'batch-w2')
    // The later notice carries an earlier wall-clock stamp: the anchor is the
    // later log position, never the maximum stamp.
    const fold = foldNotificationRecovery([
      splice('next-step', 0, 0, [earlier]),
      splice('next-step', 0, 1, []),
      admission(earlier, 10_000),
      assistantEvent(10_100),
      turnEnd({ kind: 'completed' }, 10_200),
      splice('next-step', 0, 0, [later]),
      splice('next-step', 0, 1, []),
      admission(later, 8_000),
      assistantEvent(8_100),
      turnEnd({ kind: 'completed' }, 8_200),
    ])
    expect(fold.ordinary.batch).toBe('batch-w2')
    expect(fold.ordinary.lastWakeMs).toBe(8_000)
  })
})
