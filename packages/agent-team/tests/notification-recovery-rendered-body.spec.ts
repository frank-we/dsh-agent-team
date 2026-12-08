/**
 * #39 — recovery must not re-deliver a body the Session already presented.
 *
 * Inputs are REAL: every notice below is built by `createUserMessage` +
 * `teamMessageSurface` from actual bodies, so each `(messageRef, bodyDigest)`
 * is the shipped digest of the body it binds — never a handcrafted constant.
 * The fold is fed a durable prefix in real event order (splice → claim →
 * admission → request evidence → turn end).
 *
 * A1/A2/A3/A4 are judged here on the fold's own output; A5's ledger
 * non-divergence and A6's exact-owner hold are judged in the delivery spec.
 */

import { describe, expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { AGENT_TEAM_PLUGIN_ID } from '../src/context-source.ts'
import { TEAM_INBOX_NOTICE_SUMMARY } from '../src/context-projection.ts'
import { teamMessageSurface, type NoticeSourceBinding } from '../src/surface-visibility.ts'
import { foldNotificationRecovery, type RecoveryLogEvent } from '../src/notification-recovery.ts'

let seq = 0
const resetSeq = (): void => { seq = 0 }

/** One real notice carrying one real body: its pair is the shipped digest of that body. */
function noticeWithBody(lane: NoticeSourceBinding['lane'], batch: string,
  bodies: ReadonlyArray<{ messageRef: string; body: string; part?: { start: number; end: number } }>): UserMessage {
  const text = 'Team Inbox has unread work.'
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: AGENT_TEAM_PLUGIN_ID, form: 'notice', summary: TEAM_INBOX_NOTICE_SUMMARY,
      teamFacts: teamMessageSurface(text, bodies.map(body => ({
        threadRef: 'thread:t1' as never, messageRef: body.messageRef as never, body: body.body,
        ...(body.part === undefined ? {} : { part: body.part }),
      })), [], { lane, batch, hintCutoff: 4, factRefs: bodies.map(body => body.messageRef), omissions: [] }),
    },
  })
}

const splice = (target: 'next-step' | 'next-turn', start: number, removedCount: number,
  inserted: readonly UserMessage[], outcome?: 'canceled'): RecoveryLogEvent => ({
  type: 'agent/inbox/spliced', seq: seq++, time: 1_000,
  data: { target, start, ...(removedCount === 0 ? {} : { removedCount }), inserted: [...inserted],
    ...(outcome === undefined ? {} : { outcome }) },
})
const admission = (message: UserMessage): RecoveryLogEvent =>
  ({ type: 'user/message', seq: seq++, time: 2_000, data: message })
const requestEvidence = (): RecoveryLogEvent =>
  ({ type: 'assistant/message', seq: seq++, time: 2_500, data: { turn: 1, step: 1, message: {} } })
const turnStart = (): RecoveryLogEvent =>
  ({ type: 'turn/start', seq: seq++, time: 500, data: { turn: 1 } })
const turnEnd = (): RecoveryLogEvent =>
  ({ type: 'turn/end', seq: seq++, time: 3_000, data: { turn: 1, reason: { kind: 'completed' } } })

/** The presented journey: queued → claimed → admitted → request input → completed turn. */
const presented = (message: UserMessage): readonly RecoveryLogEvent[] => [
  turnStart(), splice('next-step', 0, 0, [message]), splice('next-step', 0, 1, []),
  admission(message), requestEvidence(), turnEnd(),
]

describe('#39 recovery rendered-body identity', () => {
  it('A1: an admitted-and-presented body is reported as presented, with its exact pair', () => {
    resetSeq()
    const old = noticeWithBody('timely', 'batch-old', [{ messageRef: 'message:old', body: 'already-presented' }])
    const fold = foldNotificationRecovery(presented(old))
    expect(fold.timely.presentedBodies).toEqual([
      { messageRef: 'message:old', bodyDigest: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ])
  })

  it('A2/A4: a still-queued or claimed-never-admitted body is NOT presented', () => {
    resetSeq()
    const queued = noticeWithBody('timely', 'batch-queued', [{ messageRef: 'message:owed', body: 'still-owed' }])
    const claimedOnly = noticeWithBody('ordinary', 'batch-claimed', [{ messageRef: 'message:lost', body: 'never-admitted' }])
    const fold = foldNotificationRecovery([
      splice('next-step', 0, 0, [queued]),
      splice('next-turn', 0, 0, [claimedOnly]),
      splice('next-turn', 0, 1, []),
    ])
    expect(fold.timely.presentedBodies).toEqual([])
    expect(fold.ordinary.presentedBodies).toEqual([])
    expect(fold.timely.pending).toHaveLength(1)
    expect(fold.ordinary.claimed).toHaveLength(1)
  })

  it('A4: an admitted notice without request evidence is not presented', () => {
    resetSeq()
    const appended = noticeWithBody('timely', 'batch-appended', [{ messageRef: 'message:appended', body: 'no-request' }])
    const fold = foldNotificationRecovery([
      turnStart(), splice('next-step', 0, 0, [appended]), splice('next-step', 0, 1, []), admission(appended),
    ])
    // The fold already refuses to call this admitted: request-input evidence is
    // the gate, so its body can never become presentation proof.
    expect(fold.timely.admitted).toHaveLength(0)
    expect(fold.timely.presentedBodies).toEqual([])
  })

  it('A3: the dedupe key is the pair — same ref with a different body is a different identity', () => {
    resetSeq()
    const first = noticeWithBody('timely', 'batch-1', [{ messageRef: 'message:same', body: 'original' }])
    const replacement = noticeWithBody('ordinary', 'batch-2', [{ messageRef: 'message:same', body: 'replacement' }])
    const fold = foldNotificationRecovery([...presented(first), ...presented(replacement)])
    expect(fold.timely.presentedBodies).toHaveLength(1)
    expect(fold.ordinary.presentedBodies).toHaveLength(1)
    expect(fold.timely.presentedBodies[0]!.bodyDigest).not.toBe(fold.ordinary.presentedBodies[0]!.bodyDigest)
    expect(fold.timely.presentedBodies[0]!.messageRef).toBe('message:same')
  })

  it('A3: the same body under different refs stays two identities', () => {
    resetSeq()
    const first = noticeWithBody('timely', 'batch-1', [{ messageRef: 'message:a', body: 'identical' }])
    const second = noticeWithBody('ordinary', 'batch-2', [{ messageRef: 'message:b', body: 'identical' }])
    const fold = foldNotificationRecovery([...presented(first), ...presented(second)])
    const digests = [...fold.timely.presentedBodies, ...fold.ordinary.presentedBodies].map(body => body.bodyDigest)
    expect(digests).toHaveLength(2)
    expect(digests[0]).toBe(digests[1])
    expect(fold.timely.presentedBodies[0]!.messageRef).toBe('message:a')
    expect(fold.ordinary.presentedBodies[0]!.messageRef).toBe('message:b')
  })
})
