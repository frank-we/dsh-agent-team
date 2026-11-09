import { describe, expect, it } from 'vitest'
import { planTwoLaneInboxDelivery, splitInboxLanes, deliveryBatchId,
  type LaneThreadInput, type LaneThreadMaterial } from '../src/notification-lanes.ts'
import { teamMessageSurface, visibleTeamSurface } from '../src/surface-visibility.ts'
import { AGENT_TEAM_PLUGIN_ID } from '../src/context-source.ts'
import type { AgentTeamActivityRef, AgentTeamMessageRef, AgentTeamProject, AgentTeamProjectRef,
  AgentTeamThreadReadFact, AgentTeamThreadRef } from '../src/types/entities.ts'
import type { AgentTeamInboxItem, AgentTeamInboxReminder, AgentTeamMainTimelineEntry } from '../src/types/requests-results.ts'

const project = 'project:00000000-0000-4000-8000-000000000001' as AgentTeamProjectRef
const thread = 'thread:00000000-0000-4000-8000-00000000000a' as AgentTeamThreadRef
const activity = 'activity:00000000-0000-4000-8000-0000000000a1' as AgentTeamActivityRef

function messageFact(sequence: number, direct: boolean) {
  return { fact: { kind: 'message' as const, sequence, unread: true, direct,
    message: { threadRef: thread, messageRef: `message:${sequence}` as AgentTeamMessageRef, body: 'body', sequence, occurredAt: '' } }, unread: true, direct }
}

function activityFact(sequence: number, direct: boolean) {
  return { fact: { kind: 'activity' as const, sequence, unread: true, direct,
    activity: { activityRef: activity, threadRef: thread, taskRef: 'task:1', actor: 'member:x', kind: 'promote', sequence, occurredAt: '' } }, unread: true, direct }
}

function item(): AgentTeamInboxItem {
  return { projectRef: project, thread: { threadRef: thread }, unreadCount: 2, directCount: 1, newestSequence: 2,
    newestOccurredAt: '', newestActor: { memberId: 'member:x' }, liveClaimOwners: [], reminders: [] } as unknown as AgentTeamInboxItem
}

function threadInput(facts: readonly ({ fact: object; unread: boolean; direct: boolean })[],
  options: { reminders?: readonly object[]; controlActivityRefs?: AgentTeamActivityRef[]; following?: boolean } = {}): LaneThreadInput {
  const base = { ...item(), ...(options.following === false ? {} : { attention: {} }) }
  return { item: base as AgentTeamInboxItem,
    facts: facts as unknown as AgentTeamThreadReadFact[],
    reminders: (options.reminders ?? []) as unknown as AgentTeamInboxReminder[],
    ...(options.controlActivityRefs === undefined ? {} : { controlActivityRefs: options.controlActivityRefs }) }
}

/** The material shape each lane plans with: no control refs, reminders materialized. */
function laneMaterial(facts: readonly ({ fact: object; unread: boolean; direct: boolean })[]): LaneThreadMaterial {
  return { item: item(), facts: facts as unknown as AgentTeamThreadReadFact[], reminders: [] }
}

describe('the lane split is a pure function of committed facts', () => {
  it('puts mention and linked-reply Messages on the timely lane (T01, T02)', () => {
    const split = splitInboxLanes({ threads: [threadInput([messageFact(1, true), messageFact(2, false)])], main: [] })
    expect(split.timely.threads[0]!.facts.map(fact => fact.fact.sequence)).toEqual([1])
    expect(split.ordinary.threads[0]!.facts.map(fact => fact.fact.sequence)).toEqual([2])
  })

  it('keeps bare names and code-cited names ordinary: only the commit-frozen marker upgrades (T03)', () => {
    // A bare name never mints a direct marker, so the fact arrives direct:false
    // here; the split has nothing else to look at and keeps it ordinary.
    const split = splitInboxLanes({ threads: [threadInput([messageFact(1, false)])], main: [] })
    expect(split.timely.threads).toEqual([])
    expect(split.ordinary.threads[0]!.facts).toHaveLength(1)
  })

  it('rides responsibility markers and control receipts on the timely lane (T04, T06)', () => {
    const split = splitInboxLanes({
      threads: [threadInput([activityFact(1, true), activityFact(2, false)], { controlActivityRefs: [activity] })],
      main: [],
    })
    // The control receipt makes the reader the fact's subject even without a marker.
    expect(split.timely.threads[0]!.facts.map(fact => fact.fact.sequence)).toEqual([1, 2])
    expect(split.ordinary.threads).toEqual([])
  })

  it('delivers an effective reminder on the timely lane even with no timely fact (T04)', () => {
    const reminders = [{ taskRef: 'task:1', kind: 'review-backlog' as const, recipient: 'member:x', baselineSequence: 1, sequence: 5, occurredAt: '' }]
    const split = splitInboxLanes({ threads: [threadInput([messageFact(1, false)], { reminders })], main: [] })
    expect(split.timely.threads[0]!.reminders).toHaveLength(1)
    expect(split.timely.threads[0]!.facts).toEqual([])
    expect(split.ordinary.threads[0]!.facts).toHaveLength(1)
  })

  it('never upgrades an observer by owner standing: ordinary stays ordinary (T05)', () => {
    const split = splitInboxLanes({ threads: [threadInput([messageFact(1, false), activityFact(2, false)], { following: false })], main: [] })
    expect(split.timely.threads).toEqual([])
  })

  it('splits Main stream entries on their own direct flag (T04)', () => {
    const entries = [
      { kind: 'activity', sequence: 1, occurredAt: '', unread: true, direct: true, activity: {} },
      { kind: 'thread-card', sequence: 2, occurredAt: '', unread: true, direct: false, card: {} },
    ] as unknown as AgentTeamMainTimelineEntry[]
    const mainProject = { projectRef: project } as unknown as AgentTeamProject
    const split = splitInboxLanes({ threads: [], main: [{ project: mainProject, entries }] })
    expect(split.timely.main[0]!.entries).toHaveLength(1)
    expect(split.ordinary.main[0]!.entries).toHaveLength(1)
  })

  it('DM stays out of the notice material entirely: it is not a lane question (T07)', () => {
    // A DM writes no Inbox marker and no unread fact, so no material carries it
    // in either lane — the split is never asked about one.
    expect(splitInboxLanes({ threads: [], main: [] }).timely).toEqual({ threads: [], main: [] })
  })
})

describe('each lane plans with its own covered record', () => {
  it('an unchanged timely lane stands down while the ordinary lane rederives', () => {
    const timely = { threads: [laneMaterial([messageFact(1, true)])], main: [] }
    const ordinary = { threads: [laneMaterial([messageFact(2, false)])], main: [] }
    const first = planTwoLaneInboxDelivery({ timely, ordinary })
    expect(first.timely.trigger).toBe('immediate')
    expect(first.ordinary.trigger).toBe('immediate')
    const second = planTwoLaneInboxDelivery({ timely, ordinary, covered: { timely: first.timely.delivered } })
    expect(second.timely.trigger).toBeUndefined()
    expect(second.ordinary.trigger).toBe('immediate')
  })

  it('a timely trigger never records the ordinary facts it did not render', () => {
    const timely = { threads: [laneMaterial([messageFact(1, true)])], main: [] }
    const ordinary = { threads: [laneMaterial([messageFact(2, false)])], main: [] }
    const plan = planTwoLaneInboxDelivery({ timely, ordinary })
    // The timely plan's delivered record names only timely facts: withdrawing
    // the ordinary notice cannot claim its facts were answered.
    expect(plan.timely.delivered).not.toContain('2')
    expect(plan.ordinary.delivered).toContain('2')
  })

  it('the batch identity digests the coverage record the attempt answered', () => {
    expect(deliveryBatchId('covered')).toBe(deliveryBatchId('covered'))
    expect(deliveryBatchId('covered')).not.toBe(deliveryBatchId('other'))
    expect(deliveryBatchId('')).toHaveLength(16)
  })
})

describe('the notice source binds the delivery contract onto its own surface', () => {
  it('carries lane, batch, hint cutoff, fact refs and omissions, all or nothing', () => {
    const surface = teamMessageSurface('text', [], [], { lane: 'timely', batch: deliveryBatchId('x'), hintCutoff: 7,
      factRefs: ['message:1'], omissions: ['activity:9'] })
    expect(surface).toMatchObject({ lane: 'timely', batch: deliveryBatchId('x'), hintCutoff: 7,
      factRefs: ['message:1'], omissions: ['activity:9'] })
    const plain = teamMessageSurface('text', [], [])
    expect(plain).not.toHaveProperty('lane')
    expect(plain).not.toHaveProperty('factRefs')
  })

  it('reads the binding back from a well-formed notice source and refuses a half-copied one', () => {
    const text = 'Direct Team mention — the mirror signed the wrong artifact'
    const binding = { lane: 'timely' as const, batch: deliveryBatchId('x'), hintCutoff: 7, factRefs: ['message:1'], omissions: ['activity:9'] }
    const noticeSession = (teamFacts: unknown) => ({
      session: {
        surface: { nodes: [0] },
        snapshotEvents: (offset: number) => (offset === 0 ? [{ type: 'user/message' }] : []),
        deriveEventMessage: (event: { type: string }) => event.type === 'user/message'
          ? { role: 'user', source: { kind: AGENT_TEAM_PLUGIN_ID, form: 'notice', teamFacts },
              content: [{ type: 'text', text }] }
          : null,
      },
    })
    const wellFormed = visibleTeamSurface(noticeSession(teamMessageSurface(text, [], [], binding)) as never)
    expect(wellFormed).toHaveLength(1)
    expect(wellFormed[0]).toMatchObject({ lane: 'timely', batch: binding.batch, hintCutoff: 7,
      factRefs: ['message:1'], omissions: ['activity:9'] })

    // The delivery contract is all-or-nothing: a source that names a lane but
    // drops one field attests nothing, and an unknown lane never passes.
    const halfCopied = (field: 'batch' | 'hintCutoff' | 'lane') =>
      visibleTeamSurface(noticeSession({ ...teamMessageSurface(text, [], [], binding), [field]: undefined }) as never)
    expect(halfCopied('batch')).toEqual([])
    expect(halfCopied('hintCutoff')).toEqual([])
    expect(visibleTeamSurface(noticeSession({ ...teamMessageSurface(text, [], [], binding), lane: 'urgent' }) as never)).toEqual([])
  })
})

describe('a Main entry the last notice could not render is debt, not coverage', () => {
  const mainEntry = (sequence: number, direct: boolean): AgentTeamMainTimelineEntry => ({
    kind: 'message', sequence, occurredAt: '', unread: true, direct,
    message: { projectRef: project, messageRef: `message:main-${sequence}` as AgentTeamMessageRef, body: 'body', sequence, occurredAt: '' },
    mentions: [],
  }) as unknown as AgentTeamMainTimelineEntry

  it('keeps an unrendered Main entry out of the covered signature, so an unchanged rederivation re-presents it (P2)', () => {
    const threads = [laneMaterial([messageFact(1, false)])]
    const asProject = { project: { projectRef: project } as AgentTeamProject, entries: [mainEntry(7, true), mainEntry(8, false)] }
    const main = [asProject]
    const first = planTwoLaneInboxDelivery({ timely: { threads: [], main }, ordinary: { threads, main } })
    expect(first.ordinary.delivered).not.toBe('')
    // With no debt recorded, an unchanged plan stands down.
    const answered = planTwoLaneInboxDelivery({
      timely: { threads: [], main }, ordinary: { threads, main },
      covered: { ordinary: first.ordinary.delivered },
    })
    expect(answered.ordinary.trigger).toBeUndefined()

    // The notice never rendered the timely Main entry: that entry is debt, so
    // the covered signature no longer names it and the same material
    // re-presents instead of standing down.
    const owed = planTwoLaneInboxDelivery({
      timely: { threads: [], main }, ordinary: { threads, main },
      covered: { ordinary: first.ordinary.delivered },
      undeliveredMain: { ordinary: [{ projectRef: project, sequences: [7] }] },
    })
    expect(owed.ordinary.delivered).not.toBe(first.ordinary.delivered)
    expect(owed.ordinary.trigger).toBe('immediate')
    // The entry keeps its place in the signature: the owed facts still enter
    // it, exactly like an unrendered Thread's facts do.
    expect(owed.ordinary.signature).toBe(first.ordinary.signature)
  })
})
