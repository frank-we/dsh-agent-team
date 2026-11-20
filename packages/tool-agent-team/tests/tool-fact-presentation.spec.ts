import { describe, expect, it } from 'vitest'
import { teamMessageSurface } from '@contexera/dsh-agent-team/host'
import { activityFromView } from '../src/activity-view.ts'
import { renderText, teamTools } from './render-text.ts'

// The Module's seam is one call: a render produces the text, and the same call
// binds exactly the complete facts that text shows. These cases fix that
// coupling by value, through the real `apply` registration rather than a
// hand-built registry.

const THREAD = 'thread:d78400e4-4925-4065-87b1-3f81b4a4b5fb'
const PROJECT = 'project:046dd831-c679-4279-b6aa-7813476cf12e'
const MESSAGE = 'message:d78400e4-4925-4065-87b1-3f81b4a4b5fb'
const TASK = 'task:3245ad40-43fd-4191-a416-7dcaf3a340f2'
const CLAIM = 'claim:326f0b21-a41c-4c47-be18-ad0d4ecfc139'
const MEMBER = 'member:6e8a5b10-df16-4ec0-943a-63738010953f'

/** One unread Thread message fact, shaped exactly as `read` returns it. */
function messageFact(sequence: number, body: string) {
  return { sequence, kind: 'message', messageRef: MESSAGE, body, sender: 'human', mentions: [], unread: true, direct: false }
}

describe('a rejection binds only the complete facts its text shows', () => {
  it('hands the reconsidered write the current token and the facts it rendered', () => {
    const tool = teamTools().get('team_message')!
    const args = { action: 'reply', threadRef: THREAD, body: 'Paused', baseRevision: 1 }
    const fact = messageFact(2, 'Hold release')
    const value = { kind: 'unread_required', threadRef: THREAD, revision: 2, unreadCount: 1, directCount: 0, facts: [fact] }
    const text = renderText(tool, args, value)
    expect(text).toContain('Next write — baseRevision: 2')
    expect(tool.output.presentationMeta?.(args, value as never)).toEqual({
      kind: value.kind,
      teamFacts: teamMessageSurface(text, [{ threadRef: THREAD, messageRef: fact.messageRef, body: fact.body }]),
    })
  })

  it('binds nothing and withholds the token when the body was cut', () => {
    const tool = teamTools().get('team_message')!
    const args = { action: 'reply', threadRef: THREAD, body: 'Paused', baseRevision: 1 }
    const fact = messageFact(2, 'x'.repeat(8193))
    const value = { kind: 'unread_required', threadRef: THREAD, revision: 2, unreadCount: 1, directCount: 0, facts: [fact] }
    const text = renderText(tool, args, value)
    expect(text).not.toContain('Next write — baseRevision')
    expect(tool.output.presentationMeta?.(args, value as never)).toEqual({
      kind: value.kind, teamFacts: teamMessageSurface(text, []),
    })
  })

  it('binds an unrecognized token nowhere, because that result identifies no fact', () => {
    const tool = teamTools().get('team_task')!
    const args = { action: 'claim', taskRef: TASK, direction: 'Review', baseRevision: 1 }
    const value = { kind: 'stale_revision', threadRef: THREAD, taskRef: TASK, expectedRevision: 1, revision: 9,
      staleTokenKind: 'unrecognized', facts: [messageFact(9, 'Newer work')] }
    const text = renderText(tool, args, value)
    expect(text).not.toContain('Next write — baseRevision')
    expect(tool.output.presentationMeta?.(args, value as never)).toEqual({
      kind: value.kind, teamFacts: teamMessageSurface(text, []),
    })
  })
})

describe('a reading binds the anchor by the rule its page follows', () => {
  const anchor = { messageRef: MESSAGE, sender: 'human', body: 'Anchor body', sequence: 3 }

  it('a history first page binds a full anchor its facts do not already hold', () => {
    const tool = teamTools().get('team_thread')!
    const args = { action: 'history', threadRef: THREAD }
    const value = { kind: 'history', threadRef: THREAD, projectRef: PROJECT, revision: 3, following: false,
      anchor, claims: [], facts: [messageFact(2, 'Older')], cursor: 2, hasMore: false }
    const text = renderText(tool, args, value)
    expect(text).toContain('Anchor 3')
    expect(tool.output.presentationMeta?.(args, value as never)).toEqual({
      teamFacts: teamMessageSurface(text, [{ threadRef: THREAD, messageRef: MESSAGE, body: 'Older' },
        { threadRef: THREAD, messageRef: MESSAGE, body: anchor.body }]),
    })
  })

  it('a history continuation binds no anchor, because it showed only the bounded subject', () => {
    const tool = teamTools().get('team_thread')!
    const args = { action: 'history', threadRef: THREAD, beforeSequence: 2 }
    const value = { kind: 'history', threadRef: THREAD, projectRef: PROJECT, revision: 3, following: false,
      anchor, claims: [], facts: [messageFact(1, 'Oldest')], cursor: 1, hasMore: false }
    const text = renderText(tool, args, value)
    expect(text).toContain('— Anchor body')
    expect(tool.output.presentationMeta?.(args, value as never)).toEqual({
      teamFacts: teamMessageSurface(text, [{ threadRef: THREAD, messageRef: MESSAGE, body: 'Oldest' }]),
    })
  })

  it('a history page whose facts already hold the anchor binds it once', () => {
    const tool = teamTools().get('team_thread')!
    const args = { action: 'history', threadRef: THREAD }
    const anchor = { messageRef: MESSAGE, sender: 'human', body: 'Anchor body', sequence: 3 }
    const value = { kind: 'history', threadRef: THREAD, projectRef: PROJECT, revision: 3, following: false,
      anchor, claims: [], facts: [{ ...messageFact(3, anchor.body), unread: false }], cursor: 3, hasMore: false }
    const text = renderText(tool, args, value)
    expect(tool.output.presentationMeta?.(args, value as never)).toEqual({
      teamFacts: teamMessageSurface(text, [{ threadRef: THREAD, messageRef: MESSAGE, body: anchor.body }]),
    })
  })

  it('a read shows the bounded subject and binds no full anchor', () => {
    const tool = teamTools().get('team_thread')!
    const args = { action: 'read', threadRef: THREAD }
    const value = { kind: 'read', threadRef: THREAD, projectRef: PROJECT, revision: 2, following: false,
      anchor, claims: [], facts: [], readThroughSequence: 1, remainingUnreadCount: 1 }
    const text = renderText(tool, args, value)
    expect(text).toContain('Read — no facts acknowledged; 1 unread update(s) remain.')
    expect(tool.output.presentationMeta?.(args, value as never)).toEqual({ teamFacts: teamMessageSurface(text, []) })
  })
})

describe('a reading binds the exact facts it displayed', () => {
  it('a Message part binds start and end against the full body digest', () => {
    const tool = teamTools().get('team_thread')!
    const args = { action: 'read', threadRef: THREAD }
    const body = 'a'.repeat(40)
    const value = { kind: 'read', threadRef: THREAD, projectRef: PROJECT, revision: 2, following: false,
      anchor: { messageRef: MESSAGE, sender: 'human', body, sequence: 2 },
      claims: [], facts: [messageFact(2, body)], readThroughSequence: 2, remainingUnreadCount: 0,
      messageParts: [{ messageRef: MESSAGE, start: 4, end: 12, complete: false }] }
    const text = renderText(tool, args, value)
    expect(tool.output.presentationMeta?.(args, value as never)).toEqual({
      teamFacts: teamMessageSurface(text, [{ threadRef: THREAD, messageRef: MESSAGE, body, part: { start: 4, end: 12 } }]),
    })
  })

  it('an omitted Message body binds nothing, because the model already holds it', () => {
    const tool = teamTools().get('team_thread')!
    const args = { action: 'read', threadRef: THREAD }
    const fact = { ...messageFact(2, 'Already in context'), bodyOmitted: true }
    const value = { kind: 'read', threadRef: THREAD, projectRef: PROJECT, revision: 2, following: false,
      anchor: { messageRef: MESSAGE, sender: 'human', body: 'Already in context', sequence: 2 },
      claims: [], facts: [fact], readThroughSequence: 2, remainingUnreadCount: 0 }
    const text = renderText(tool, args, value)
    expect(text).toContain('body already in current context; omitted.')
    expect(tool.output.presentationMeta?.(args, value as never)).toEqual({ teamFacts: teamMessageSurface(text, []) })
  })

  it('a complete Thread Activity binds its exact identity on the Thread address', () => {
    const tool = teamTools().get('team_thread')!
    const args = { action: 'read', threadRef: THREAD }
    const activity = { sequence: 3, kind: 'activity', activity: 'accept', activityRef: 'activity:accept', actor: MEMBER,
      taskRef: TASK, threadRef: THREAD, completedClaimRefs: [CLAIM], acceptedClaimRefs: [CLAIM], unread: true, direct: false }
    const value = { kind: 'read', threadRef: THREAD, projectRef: PROJECT, revision: 3, following: false,
      anchor: { messageRef: MESSAGE, sender: 'human', body: 'anchor', sequence: 1 },
      claims: [], facts: [activity], readThroughSequence: 3, remainingUnreadCount: 0 }
    const text = renderText(tool, args, value)
    // The expected binding is built through the same authority the Module uses:
    // the Host's Activity identity for the exact fact this render displayed.
    expect(tool.output.presentationMeta?.(args, value as never)).toEqual({
      teamFacts: teamMessageSurface(text, [], [activityFromView(activity)!]),
    })
  })

  it('an omitted Activity identity binds nothing at all', () => {
    const tool = teamTools().get('team_thread')!
    const args = { action: 'read', threadRef: THREAD }
    const activity = { sequence: 3, kind: 'activity', activity: 'accept', activityRef: 'activity:accept', actor: MEMBER,
      taskRef: TASK, threadRef: THREAD, completedClaimRefs: [CLAIM], unread: true, direct: false, activityOmitted: true }
    const value = { kind: 'read', threadRef: THREAD, projectRef: PROJECT, revision: 3, following: false,
      anchor: { messageRef: MESSAGE, sender: 'human', body: 'anchor', sequence: 1 },
      claims: [], facts: [activity], readThroughSequence: 3, remainingUnreadCount: 0 }
    const text = renderText(tool, args, value)
    expect(text).toContain('complete event already in current context; omitted.')
    expect(tool.output.presentationMeta?.(args, value as never)).toEqual({ teamFacts: teamMessageSurface(text, []) })
  })
})

describe('a Main stream reading binds by projectRef, never by threadRef', () => {
  const entry = (overrides: Record<string, unknown>) => ({ sequence: 5, kind: 'message', occurredAt: '2026-11-20T09:00:00+08:00',
    unread: true, direct: false, sender: 'human', messageRef: MESSAGE, body: 'Main body', mentions: [], ...overrides })

  function mainValue(facts: Record<string, unknown>[]) {
    return { kind: 'read', scope: 'main', projectRef: PROJECT, workspaceId: 'workspace:alpha',
      entries: facts, standing: { following: true, head: 5, unreadCount: 1, directCount: 0 },
      readThroughSequence: 5, remainingUnreadCount: 0 }
  }

  it('a complete Main message binds its projectRef and its part window', () => {
    const tool = teamTools().get('team_thread')!
    const args = { action: 'read', projectRef: PROJECT }
    const value = mainValue([entry({})])
    const text = renderText(tool, args, value)
    expect(tool.output.presentationMeta?.(args, value as never)).toEqual({
      teamFacts: teamMessageSurface(text, [{ projectRef: PROJECT, messageRef: MESSAGE, body: 'Main body' }]),
    })
  })

  it('a complete Main Activity binds on the projectRef scope the Host rebuilds it from', () => {
    const tool = teamTools().get('team_thread')!
    const args = { action: 'read', projectRef: PROJECT }
    const activity = { sequence: 5, kind: 'activity', activity: 'owner-added', activityRef: 'activity:owner-added',
      occurredAt: '2026-11-20T09:00:00+08:00', unread: true, direct: false, actor: MEMBER, memberId: MEMBER, projectRef: PROJECT }
    const value = mainValue([activity])
    const text = renderText(tool, args, value)
    expect(tool.output.presentationMeta?.(args, value as never)).toEqual({
      teamFacts: teamMessageSurface(text, [], [activityFromView(activity, PROJECT)!]),
    })
  })

  it('an omitted Main body binds nothing', () => {
    const tool = teamTools().get('team_thread')!
    const args = { action: 'read', projectRef: PROJECT }
    const value = mainValue([entry({ bodyOmitted: true })])
    const text = renderText(tool, args, value)
    expect(tool.output.presentationMeta?.(args, value as never)).toEqual({ teamFacts: teamMessageSurface(text, []) })
  })
})