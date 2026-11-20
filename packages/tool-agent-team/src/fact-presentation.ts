import { activityText, teamMessageSurface } from '@contexera/dsh-agent-team/host'
import { formatTeamTimestamp } from '@contexera/dsh-agent-team/time-format'
import { recoveryFor } from '@contexera/dsh-agent-team/recovery-hints'
import type { AgentTeamActivity, AgentTeamThreadFact } from '@contexera/dsh-agent-team/types'
import { activityFromView } from './activity-view.ts'
import { mainEntryLine, type MainEntryView } from './main-stream.ts'
import type { MessagePart } from './reading-budget.ts'

/** The complete Activity facts a rendered surface binds; an omitted identity is already bound by its original output. */
function activityBindings(views: readonly { readonly kind?: string; readonly activityOmitted?: boolean }[], projectRef?: string) {
  return views.flatMap(view => {
    if (view.kind !== 'activity' || view.activityOmitted === true) return []
    const complete = activityFromView(view as Parameters<typeof activityFromView>[0], projectRef)
    return complete === undefined ? [] : [complete]
  })
}

/** Model-facing view of one structured Thread activity fact, shared by read, history and rejections. */
interface ActivityFactView {
  readonly sequence: number
  readonly kind: 'activity'
  readonly activity: string
  readonly activityRef: string
  readonly actor: string
  readonly taskRef: string
  readonly threadRef: string
  readonly occurredAt?: string
  readonly claimRef?: string
  readonly claimRefs?: string[]
  readonly completedClaimRefs?: string[]
  readonly acceptedClaimRefs?: string[]
  readonly releasedClaimRefs?: string[]
  readonly from?: string
  readonly to?: string
  readonly refollowedMembers?: string[]
  readonly unread?: boolean
  readonly direct?: boolean
  /** The complete event is already in the current context, so only its identity is repeated. */
  readonly activityOmitted?: boolean
}

/** Model-facing view of one message fact. */
interface MessageFactView {
  readonly sequence: number
  readonly kind: 'message'
  readonly messageRef: string
  readonly body: string
  readonly bodyOmitted?: boolean
  readonly sender: string
  readonly occurredAt?: string
  readonly mentions: string[]
  readonly unread?: boolean
  readonly direct?: boolean
  /** The Message this one answers, when it is a reply. */
  readonly replyToMessageRef?: string
  /** The same target resolved for reading: who wrote it and its first line. Separate from `replyToMessageRef` (the ref you pass back to `team_message.reply`) because one field carrying both meanings would be wrong half the time. */
  readonly replyTo?: ReplyContextView
}

/** One Message's answer target, as the Agent surfaces print it. */
export interface ReplyContextView {
  readonly sender: string
  readonly excerpt: string
}

export type FactView = MessageFactView | ActivityFactView

/** The one Activity → view projection: every immutable field, so the view can rebuild the exact fact the Host bound. */
export function activityFactView(
  activity: AgentTeamActivity,
  markers?: { readonly unread: boolean; readonly direct: boolean } | undefined,
  occurredAt?: string | undefined,
): ActivityFactView {
  return {
    sequence: activity.sequence, kind: 'activity', activity: activity.kind, activityRef: activity.activityRef,
    actor: activity.actor, taskRef: activity.taskRef, threadRef: activity.threadRef,
    ...(occurredAt === undefined ? {} : { occurredAt }),
    ...('claimRef' in activity ? { claimRef: activity.claimRef } : {}),
    ...('claimRefs' in activity ? { claimRefs: [...activity.claimRefs] } : {}),
    ...('completedClaimRefs' in activity && (activity.completedClaimRefs?.length ?? 0) > 0 ? { completedClaimRefs: [...activity.completedClaimRefs!] } : {}),
    ...('acceptedClaimRefs' in activity && (activity.acceptedClaimRefs?.length ?? 0) > 0 ? { acceptedClaimRefs: [...activity.acceptedClaimRefs!] } : {}),
    ...('releasedClaimRefs' in activity && (activity.releasedClaimRefs?.length ?? 0) > 0 ? { releasedClaimRefs: [...activity.releasedClaimRefs!] } : {}),
    ...('from' in activity && activity.from !== undefined ? { from: activity.from } : {}),
    ...('to' in activity && activity.to !== undefined ? { to: activity.to } : {}),
    ...('refollowedMembers' in activity && (activity.refollowedMembers?.length ?? 0) > 0 ? { refollowedMembers: [...activity.refollowedMembers!] } : {}),
    ...(markers === undefined ? {} : { unread: markers.unread, direct: markers.direct }),
  }
}

/** Unread/direct markers sit on the fact line itself; a fact carrying neither renders neither. */
function factMarkers(fact: FactView): string {
  if (fact.unread === undefined) return ''
  if (fact.direct === true) return ' [direct]'
  if (fact.unread === true) return ' [unread]'
  return ''
}

/** One complete Activity fact's line; the Host's shared formatter is the only Activity rendering. */
function activityLine(fact: ActivityFactView): string {
  const complete = activityFromView(fact)
  if (complete === undefined) throw new Error(`Activity view at sequence ${fact.sequence} lacks its immutable identity`)
  return activityText(complete)
}

/** The single explicit hand-off of a usable write token. */
export function nextWriteLine(revision: number): string {
  return `Next write — baseRevision: ${revision} (copy exactly; never derive or cite).`
}

/** The one model-facing schema for a Thread fact, shared by the read result and by the facts a rejected write carries back. */
export const FACT_SCHEMA = {
  type: 'object', additionalProperties: false, properties: {
    sequence: { type: 'number', required: true }, kind: { type: 'string', required: true }, messageRef: { type: 'string' }, body: { type: 'string' }, bodyOmitted: { type: 'boolean' }, sender: { type: 'string' }, occurredAt: { type: 'string' }, mentions: { type: 'array', items: { type: 'string' } }, replyToMessageRef: { type: 'string' }, replyTo: { type: 'object', additionalProperties: false, properties: { sender: { type: 'string', required: true }, excerpt: { type: 'string', required: true } } }, activity: { type: 'string' }, activityRef: { type: 'string' }, actor: { type: 'string' }, taskRef: { type: 'string' }, threadRef: { type: 'string' }, claimRef: { type: 'string' }, claimRefs: { type: 'array', items: { type: 'string' } }, completedClaimRefs: { type: 'array', items: { type: 'string' } }, acceptedClaimRefs: { type: 'array', items: { type: 'string' } }, releasedClaimRefs: { type: 'array', items: { type: 'string' } }, from: { type: 'string' }, to: { type: 'string' }, refollowedMembers: { type: 'array', items: { type: 'string' } }, unread: { type: 'boolean' }, direct: { type: 'boolean' }, activityOmitted: { type: 'boolean' },
  },
} as const

/** One fact as a rejection render receives it: the read fields with tag fields widened to plain strings, because the tool's output schema types `kind` as a string rather than a literal union. */
type RejectedFact = {
  readonly sequence: number
  readonly kind: string
  readonly messageRef?: string
  readonly body?: string
  readonly sender?: string
  readonly occurredAt?: string
  readonly mentions?: readonly string[]
  readonly replyToMessageRef?: string
  readonly replyTo?: ReplyContextView
  readonly activity?: string
  readonly actor?: string
  readonly taskRef?: string
  readonly claimRef?: string
  readonly claimRefs?: readonly string[]
  readonly completedClaimRefs?: readonly string[]
  readonly acceptedClaimRefs?: readonly string[]
  readonly releasedClaimRefs?: readonly string[]
  readonly unread?: boolean
  readonly direct?: boolean
}

type FactSurfaceFact = RejectedFact & {
  readonly threadRef?: string
  readonly bodyOmitted?: boolean
  readonly activityOmitted?: boolean
  readonly from?: string
  readonly to?: string
  readonly refollowedMembers?: readonly string[]
}

const REJECTION_FACT_LIMIT = 20
const REJECTION_BODY_MAX_CHARACTERS = 8 * 1024
const REJECTION_MAX_CHARACTERS = 16 * 1024
const REJECTION_BODY_TRUNCATION_MARKER = '[Message body truncated; the full change is not shown here.]'

function messageIdentities(threadRef: string | undefined, facts: readonly RejectedFact[]) {
  return threadRef === undefined ? [] : facts.flatMap(fact => fact.kind === 'message' && fact.messageRef !== undefined && fact.body !== undefined
    ? [{ threadRef, messageRef: fact.messageRef, body: fact.body }]
    : [])
}

interface ThreadRejection {
  readonly kind: string
  readonly threadRef?: string
  readonly taskRef?: string
  readonly unreadCount?: number
  readonly directCount?: number
  readonly revision?: number
  readonly staleTokenKind?: 'unknown' | 'unrecognized'
  readonly facts?: readonly RejectedFact[]
}

/** Selection, recovery guidance and the surface binding describe the same bounded result. */
export function renderRejection(value: ThreadRejection) {
  const identity = [value.threadRef, value.taskRef].filter(part => part !== undefined).join(' · ')
  if (value.kind !== 'unread_required' && value.kind !== 'stale_revision') {
    return { text: [`Not committed — ${value.kind}.`, identity === '' ? 'No message was added.' : `${identity} — no message was added.`].join('\n'), messages: [] }
  }
  const facts = value.facts ?? []
  const unrecognized = value.staleTokenKind === 'unrecognized'
  const shown: RejectedFact[] = []
  const completeFacts: RejectedFact[] = []
  let truncated = false
  const lines = () => {
    const allShown = !unrecognized && !truncated && shown.length === facts.length
      && (value.kind !== 'unread_required' || facts.length === value.unreadCount)
    const canReconsider = allShown && value.staleTokenKind === undefined
      && facts.every(fact => fact.kind === 'message' ? fact.messageRef !== undefined : activityFromView(fact) !== undefined)
    const headline = value.kind === 'unread_required' ? 'Not committed — unread_required.'
      : unrecognized ? 'Not committed — that write token was never a revision this Thread reached (stale_revision).'
        : value.staleTokenKind === 'unknown' ? 'Not committed — the write token does not establish a known Thread baseline (stale_revision).'
          : 'Not committed — the Thread changed after your last read (stale_revision).'
    return [headline,
      value.kind === 'unread_required' ? `${identity} · ${value.unreadCount ?? 0} unread, ${value.directCount ?? 0} direct` : identity,
      ...(unrecognized || facts.length === 0 ? [] : ['', allShown
        ? `${facts.length} pending fact(s), shown in full:`
        : `${shown.length} of ${facts.length} pending fact(s) included; some content is truncated or omitted:`,
      ...shown.map(fact => factLine(fact as FactView))]),
      recoveryFor(unrecognized ? 'stale_revision_token_unrecognized' : value.kind)
        .sentence({ threadRef: value.threadRef, taskRef: value.taskRef, completeFacts: canReconsider }),
      ...(canReconsider && value.revision !== undefined ? [nextWriteLine(value.revision)]
        : ['No write token is provided; the required reading is not satisfied by this result.']),
    ]
  }
  if (!unrecognized) {
    for (const fact of facts.slice(0, REJECTION_FACT_LIMIT)) {
      const cut = fact.kind === 'message' && (fact.body?.length ?? 0) > REJECTION_BODY_MAX_CHARACTERS
      const rendered = cut ? { ...fact, body: `${fact.body!.slice(0, REJECTION_BODY_MAX_CHARACTERS)}\n${REJECTION_BODY_TRUNCATION_MARKER}` } : fact
      shown.push(rendered)
      truncated ||= cut
      if (lines().join('\n').length > REJECTION_MAX_CHARACTERS) {
        shown.pop()
        break
      }
      if (!cut && (fact.kind === 'message' || activityFromView(fact) !== undefined)) completeFacts.push(fact)
    }
  }
  return { text: lines().join('\n'), messages: messageIdentities(value.threadRef, completeFacts),
    activities: activityBindings(completeFacts) }
}

export function renderMainRejection(value: { projectRef?: string; unreadCount?: number; directCount?: number; entries?: readonly MainEntryView[] }) {
  const entries = value.entries ?? []
  const shown: MainEntryView[] = []
  const complete: MainEntryView[] = []
  let truncated = false
  const lines = () => {
    const canReconsider = !truncated && shown.length === entries.length && entries.length === value.unreadCount
      && entries.every(entry => entry.kind === 'message' ? entry.messageRef !== undefined && entry.body !== undefined
        : activityFromView(entry, value.projectRef) !== undefined)
    return ['Not committed — main_unread_required.', `${value.projectRef ?? ''} · ${value.unreadCount ?? 0} unread, ${value.directCount ?? 0} direct`,
      ...(entries.length === 0 ? [] : ['', canReconsider ? `${shown.length} pending Main stream entries, shown in full:`
        : `${shown.length} of ${entries.length} Main stream entries included; some content is truncated or omitted:`, ...shown.map(mainEntryLine)]),
      recoveryFor('main_unread_required').sentence({ projectRef: value.projectRef, completeFacts: canReconsider })]
  }
  for (const entry of entries.slice(0, REJECTION_FACT_LIMIT)) {
    const cut = entry.kind === 'message' && (entry.body?.length ?? 0) > REJECTION_BODY_MAX_CHARACTERS
    shown.push(cut ? { ...entry, body: `${entry.body!.slice(0, REJECTION_BODY_MAX_CHARACTERS)}\n${REJECTION_BODY_TRUNCATION_MARKER}` } : entry)
    truncated ||= cut
    if (lines().join('\n').length > REJECTION_MAX_CHARACTERS) { shown.pop(); break }
    if (!cut) complete.push(entry)
  }
  return { text: lines().join('\n'), messages: complete.flatMap(entry => value.projectRef === undefined || entry.kind !== 'message' || entry.messageRef === undefined || entry.body === undefined
    ? [] : [{ projectRef: value.projectRef, messageRef: entry.messageRef, body: entry.body }]),
    activities: complete.flatMap(entry => { const fact = activityFromView(entry, value.projectRef); return fact === undefined ? [] : [fact] }) }
}

/** One rejection's meta: its outcome kind plus the facts its rendered text carries, bound so a reconsidered write needs no second read. */
export function rejectionMeta(value: { kind: string }, rendered: { text: string; messages: Parameters<typeof teamMessageSurface>[1]; activities?: Parameters<typeof teamMessageSurface>[2] }) {
  return { kind: value.kind, teamFacts: teamMessageSurface(rendered.text, rendered.messages, rendered.activities ?? []) }
}

/** What a Message answers, as one bracketed clause: resolved context when the reader's window reaches it, otherwise the bare ref, which the reader can hand to `team_thread message` for the original text. */
export function repliesToClause(replyToMessageRef: string | undefined, replyTo: ReplyContextView | undefined): string {
  if (replyToMessageRef === undefined) return ''
  return replyTo === undefined
    ? ` (replies to ${replyToMessageRef})`
    : ` (replies to @${replyTo.sender} — "${replyTo.excerpt}")`
}

/** The one Host-read-fact → view projection, shared by a Thread read and by the facts a rejected write carries back, so the two surfaces cannot drift. */
export function readFactView(entry: {
  readonly fact: AgentTeamThreadFact
  readonly unread: boolean
  readonly direct: boolean
}, bodyOmitted = false, activityOmitted = false): FactView {
  return entry.fact.kind === 'message'
    ? { sequence: entry.fact.sequence, kind: 'message', messageRef: entry.fact.message.messageRef, body: entry.fact.message.body, sender: entry.fact.message.sender,
      ...(bodyOmitted ? { bodyOmitted: true } : {}),
      mentions: [...entry.fact.mentions],
      ...(entry.fact.message.replyToMessageRef === undefined ? {} : { replyToMessageRef: entry.fact.message.replyToMessageRef }),
      ...(entry.fact.replyTo === undefined ? {} : { replyTo: entry.fact.replyTo }),
      unread: entry.unread, direct: entry.direct, occurredAt: entry.fact.occurredAt }
    : { ...activityFactView(entry.fact.activity, { unread: entry.unread, direct: entry.direct }, entry.fact.occurredAt),
      ...(activityOmitted ? { activityOmitted: true } : {}) }
}

/** One rendered fact line; markers are inline, never a separate ellipsis line. */
export function factLine(fact: FactView): string {
  const at = fact.occurredAt === undefined ? '' : ` ${formatTeamTimestamp(fact.occurredAt)}`
  return fact.kind === 'message'
    ? `${fact.sequence}${at} [${fact.sender ?? 'unknown sender'}]${factMarkers(fact)}${repliesToClause(fact.replyToMessageRef, fact.replyTo)} ${fact.bodyOmitted ? `${fact.messageRef} — body already in current context; omitted.` : fact.body}`
    : fact.activityOmitted === true
      ? `${fact.sequence}${at} Activity ${fact.activityRef}${factMarkers(fact)} — complete event already in current context; omitted.`
      : `${activityLine(fact)}${at}${factMarkers(fact)}`
}

export interface FactSurfaceReading {
  readonly scope?: string
  readonly kind: string
  readonly projectRef: string
  readonly threadRef?: string
  readonly message?: {
    readonly messageRef: string
    readonly sender: string
    readonly sequence: number
    readonly occurredAt?: string
    readonly body: string
    readonly bodyOmitted?: boolean
  }
  readonly anchor?: {
    readonly messageRef: string
    readonly sender: string
    readonly body: string
    readonly sequence: number
    readonly occurredAt?: string
    readonly replyToMessageRef?: string
    readonly replyTo?: ReplyContextView
  }
  readonly facts?: readonly FactSurfaceFact[]
  readonly entries?: readonly MainEntryView[]
  readonly messageParts?: readonly MessagePart[]
}

export function readingFactsMeta(
  args: { readonly beforeSequence?: number },
  value: FactSurfaceReading,
  text: string,
): { teamFacts: ReturnType<typeof teamMessageSurface> } {
  if (value.scope === 'main') {
    const messages = value.kind === 'message' ? value.message === undefined || value.message.bodyOmitted === true ? [] : [value.message]
      : (value.entries ?? []).filter(entry => entry.kind === 'message' && !entry.bodyOmitted)
    return { teamFacts: teamMessageSurface(text, messages.flatMap(message => message.messageRef === undefined || message.body === undefined
      ? [] : [{ projectRef: value.projectRef, messageRef: message.messageRef, body: message.body,
        ...(value.messageParts?.find(part => part.messageRef === message.messageRef) === undefined ? {}
          : { part: value.messageParts!.find(part => part.messageRef === message.messageRef)! }) }]),
      activityBindings(value.entries ?? [], value.projectRef)) }
  }
  const facts = value.kind === 'message'
    ? value.message === undefined ? [] : [{ ...value.message, kind: 'message' as const }]
    : [...value.facts ?? []]
  const anchorInFacts = facts.some(fact => fact.sequence === value.anchor?.sequence)
  const fullAnchor = value.kind === 'history' && args.beforeSequence === undefined
  if (value.kind !== 'message' && !anchorInFacts && fullAnchor && value.anchor !== undefined) {
    facts.push({ ...value.anchor, kind: 'message' })
  }
  return { teamFacts: teamMessageSurface(text, messageIdentities(value.threadRef, facts.filter(fact => !('bodyOmitted' in fact && fact.bodyOmitted)))
    .map(message => { const part = value.messageParts?.find(part => part.messageRef === message.messageRef)
      return { ...message, ...(part === undefined ? {} : { part: { start: part.start, end: part.end } }) } }), activityBindings(facts)) }
}