import { createHash } from 'node:crypto'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionLogOffset } from '@deepseek-ai/dsh-session'
import { activityFact, activityFactDigest, activityIdentity, type ActivityFact, type ActivityIdentity } from './activity-facts.ts'
import { isAgentTeamSource } from './context-source.ts'
import type { NotificationLane } from './notification-lanes.ts'
import type { AgentTeamMainTimelineEntry, AgentTeamMemberId, AgentTeamProjectRef, AgentTeamThreadReadFact, AgentTeamThreadRef } from './types.ts'

export const NOTIFICATION_TRUNCATION_MARKER = '[Message body truncated; use team_thread read for the full Message.]'
export const NOTIFICATION_BODY_MAX_CHARACTERS = 8 * 1024

export type SurfaceActivityBinding = ActivityIdentity & { readonly factDigest: string }

/** The delivery lane a notice belongs to: the reader's own summons, or ordinary backlog. */
export type NoticeLane = NotificationLane

/** The delivery contract an Inbox notice binds onto its own surface, for recovery rederivation and audits. */
export interface NoticeSourceBinding {
  readonly lane: NoticeLane
  /** Digest of the coverage record the delivery attempt answered, so a successor can tell which batch this notice was. */
  readonly batch: string
  /** Newest committed sequence the notice actually presented; facts after it are not answered by this hint. */
  readonly hintCutoff: number
  /** Fact identities the notice rendered, in render order. */
  readonly factRefs: readonly string[]
  /** Fact identities the notice dropped, which stay unread. */
  readonly omissions: readonly string[]
}

export type TeamMessageSurface = {
  readonly textDigest: string
  readonly messages: readonly (MessageAddress & { readonly messageRef: string; readonly bodyDigest: string; readonly start?: number; readonly end?: number; readonly total?: number })[]
  readonly activities: readonly SurfaceActivityBinding[]
  /** Present only on a notice that carries the delivery contract; ordinary tool rejections and recovery notices omit it. */
  readonly lane?: NoticeLane
  readonly batch?: string
  readonly hintCutoff?: number
  readonly factRefs?: readonly string[]
  readonly omissions?: readonly string[]
}

type MessageAddress = { readonly threadRef: string; readonly projectRef?: never }
  | { readonly projectRef: string; readonly threadRef?: never }

export type RenderedTeamMessage = MessageAddress & {
  readonly messageRef: string
  readonly body: string
  readonly part?: { readonly start: number; readonly end: number }
}

const digest = (text: string): string => createHash('sha256').update(text).digest('hex')

/** Bind rendered bodies or exact parts to the producer's complete output text. */
export function teamMessageSurface(text: string, messages: readonly RenderedTeamMessage[], activities: readonly ActivityFact[] = [],
  source?: NoticeSourceBinding) {
  const boundActivities = activities.map(fact => ({ ...activityIdentity(fact), factDigest: activityFactDigest(fact) }))
  return { textDigest: digest(text), messages: messages.map(message => ({
    ...(message.threadRef === undefined ? { projectRef: message.projectRef } : { threadRef: message.threadRef }),
    messageRef: message.messageRef, bodyDigest: digest(message.body),
    ...(message.part === undefined ? {} : { ...message.part, total: message.body.length }),
  })), activities: boundActivities,
  ...(source === undefined ? {} : { lane: source.lane, batch: source.batch, hintCutoff: source.hintCutoff,
    factRefs: [...source.factRefs], omissions: [...source.omissions] }) }
}

/**
 * One currently-visible Team surface item together with the ACTUAL text this
 * scan derived for it and where it came from. The binding fields stay exactly
 * what the notice or the tool result recorded; `text`, `sequence`, `messageId`
 * and `source` are this pass's own derivation, so a consumer never has to trust
 * a body binding for what is on the surface right now. Runtime-only: nothing
 * here is persisted, and a cropped node returns no entry at all — the original
 * event's text is never resurrected for it.
 */
export type VisibleTeamSurfaceEntry = TeamMessageSurface & {
  /** The full text derived from this event's own content on this pass. */
  readonly text: string
  /** The Session log position of the event this text came from. */
  readonly sequence: number
  /** The derived message's id, when the event produced one. */
  readonly messageId?: string
  /** The derived message's source, when the event produced one. */
  readonly source?: unknown
}

export function visibleTeamSurface(agent: Pick<Agent, 'session'>): readonly VisibleTeamSurfaceEntry[] {
  const entries: VisibleTeamSurfaceEntry[] = []
  for (const sequence of agent.session.surface.nodes) {
    const event = agent.session.snapshotEvents(SessionLogOffset(sequence), SessionLogOffset(sequence + 1))[0]
    if (event === undefined) continue
    const message = agent.session.deriveEventMessage(event)
    if (message === null) continue
    let binding: unknown
    if (event.type === 'user/message' && message.role === 'user' && isAgentTeamSource(message.source) && message.source.form === 'notice') {
      binding = message.source.teamFacts
    } else if (event.type === 'tool/result' && message.role === 'tool' && !message.isError) {
      const ownCall = event.sourceEventSeqs?.some(sequence => {
        const call = agent.session.snapshotEvents(SessionLogOffset(sequence), SessionLogOffset(sequence + 1))[0]
        return call?.type === 'tool/call' && call.data.callId === message.toolCallId
          && (call.data.name === 'team_thread' || call.data.name === 'team_message' || call.data.name === 'team_task')
      })
      if (!ownCall) continue
      const meta = event.data.meta
      if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) continue
      binding = meta['teamFacts']
    }
    const surface = surfaceOf(binding)
    if (surface === undefined || message.content.some(part => part.type !== 'text')) continue
    // This pass's own derivation: never the raw event content, a metadata
    // rewrite, or text from a node the surface no longer holds.
    const text = message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
    if (digest(text) !== surface.textDigest) continue
    entries.push({ ...surface, text, sequence, ...(message.id === undefined ? {} : { messageId: message.id }), source: message.source })
  }
  return entries
}

function surfaceOf(value: unknown): TeamMessageSurface | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const surface = value as Partial<TeamMessageSurface> & { readonly activities?: unknown }
  if (typeof surface.textDigest !== 'string' || !Array.isArray(surface.messages)) return undefined
  if (!surface.messages.every(message => message !== null && typeof message === 'object'
    && ((typeof message.threadRef === 'string' && message.projectRef === undefined)
      || (typeof message.projectRef === 'string' && message.threadRef === undefined))
    && typeof message.messageRef === 'string' && typeof message.bodyDigest === 'string')) return undefined
  const activities = surface.activities
  if (activities !== undefined && (!Array.isArray(activities) || !activities.every(isSurfaceActivityBinding))) return undefined
  if (!isNoticeSourceBinding(surface)) return undefined
  return { ...(surface as TeamMessageSurface), activities: (activities ?? []) as readonly SurfaceActivityBinding[] }
}

/** One body a notice rendered; only the exact pair duplicates. */
export interface RenderedBodyIdentity {
  readonly messageRef: string
  readonly bodyDigest: string
}

export const EMPTY_BODY_KEYS: ReadonlySet<string> = new Set<string>()

export function renderedBodyKey(messageRef: string, bodyDigest: string): string {
  return `${messageRef}\u0000${bodyDigest}`
}

export function bodyDigestOf(body: string): string {
  return digest(body)
}

/** A notice's rendered bodies, or `undefined` when malformed. */
export function renderedBodyIdentitiesOf(surface: Partial<TeamMessageSurface>): readonly RenderedBodyIdentity[] | undefined {
  const messages: unknown = surface.messages
  if (!Array.isArray(messages)) return undefined
  const identities: RenderedBodyIdentity[] = []
  for (const message of messages as ReadonlyArray<{ messageRef?: unknown; bodyDigest?: unknown }>) {
    if (typeof message !== 'object' || message === null) return undefined
    if (typeof message.messageRef !== 'string' || message.messageRef === '') return undefined
    if (typeof message.bodyDigest !== 'string' || message.bodyDigest === '') return undefined
    identities.push({ messageRef: message.messageRef, bodyDigest: message.bodyDigest })
  }
  return identities
}

/**
 * The delivery contract is all-or-nothing and strictly typed: a surface that
 * names a lane must name the whole binding, so a half-copied source can never
 * pass as a notice with a delivery record.
 */
export function isNoticeSourceBinding(surface: Partial<TeamMessageSurface>): boolean {
  if (surface.lane === undefined) return surface.batch === undefined && surface.hintCutoff === undefined
    && surface.factRefs === undefined && surface.omissions === undefined
  if (surface.lane !== 'timely' && surface.lane !== 'ordinary') return false
  return typeof surface.batch === 'string' && typeof surface.hintCutoff === 'number'
    && Array.isArray(surface.factRefs) && surface.factRefs.every(ref => typeof ref === 'string')
    && Array.isArray(surface.omissions) && surface.omissions.every(ref => typeof ref === 'string')
}

/**
 * The whole delivery contract a validated surface carries, or `undefined` when
 * it binds none: the strict read side of {@link isNoticeSourceBinding} that
 * narrows only when the fields are really present, so a no-binding surface
 * never claims a lane.
 */
export function noticeSourceOf(surface: Partial<TeamMessageSurface>): NoticeSourceBinding | undefined {
  const { lane, batch, hintCutoff, factRefs, omissions } = surface
  if (lane === undefined || batch === undefined || hintCutoff === undefined || factRefs === undefined || omissions === undefined) return undefined
  if (!isNoticeSourceBinding({ lane, batch, hintCutoff, factRefs, omissions })) return undefined
  return { lane, batch, hintCutoff, factRefs: [...factRefs], omissions: [...omissions] }
}

function isSurfaceActivityBinding(value: unknown): value is SurfaceActivityBinding {
  if (typeof value !== 'object' || value === null) return false
  const item = value as { readonly scope?: unknown; readonly activityRef?: unknown; readonly threadRef?: unknown; readonly projectRef?: unknown; readonly factDigest?: unknown }
  if (typeof item.activityRef !== 'string' || typeof item.factDigest !== 'string') return false
  return (item.scope === 'thread' && typeof item.threadRef === 'string' && item.projectRef === undefined)
    || (item.scope === 'main' && typeof item.projectRef === 'string' && item.threadRef === undefined)
}

export function isFactOnSurface(entries: readonly TeamMessageSurface[], fact: AgentTeamThreadReadFact, threadRef: AgentTeamThreadRef): boolean {
  if (fact.fact.kind === 'activity') {
    return fact.fact.activity.threadRef === threadRef && isActivityOnSurface(entries, activityFact(fact.fact.activity))
  }
  if (fact.fact.kind !== 'message' || fact.fact.message.body === '') return false
  const { messageRef, body } = fact.fact.message
  return missingMessageRange(entries, { threadRef, messageRef, body }) === undefined
}

export function isMainEntryOnSurface(entries: readonly TeamMessageSurface[], entry: AgentTeamMainTimelineEntry, projectRef: AgentTeamProjectRef): boolean {
  if (entry.kind === 'activity') {
    return entry.activity.projectRef === projectRef && isActivityOnSurface(entries, activityFact(entry.activity))
  }
  if (entry.kind !== 'message' || entry.message.body === '') return false
  return missingMessageRange(entries, { projectRef, messageRef: entry.message.messageRef, body: entry.message.body }) === undefined
}

/** A Command or Remote projection is not a Session output: only the bound activity text attests. */
function isActivityOnSurface(entries: readonly TeamMessageSurface[], fact: ActivityFact): boolean {
  const identity = activityIdentity(fact)
  const factDigest = activityFactDigest(fact)
  return entries.some(entry => entry.activities.some(activity => activity.factDigest === factDigest
    && activity.activityRef === identity.activityRef
    && (identity.scope === 'thread'
      ? activity.scope === 'thread' && activity.threadRef === identity.threadRef
      : activity.scope === 'main' && activity.projectRef === identity.projectRef)))
}

export function missingMessageRange(entries: readonly TeamMessageSurface[], target: RenderedTeamMessage): { start: number; end: number } | undefined {
  const bodyDigest = digest(target.body)
  const ranges = entries.flatMap(entry => entry.messages.filter(message => message.threadRef === target.threadRef
    && message.projectRef === target.projectRef && message.messageRef === target.messageRef && message.bodyDigest === bodyDigest)
    .flatMap(message => message.start === undefined && message.end === undefined && message.total === undefined
      ? [{ start: 0, end: target.body.length }]
      : Number.isInteger(message.start) && Number.isInteger(message.end) && message.total === target.body.length
        && message.start! >= 0 && message.end! > message.start! && message.end! <= target.body.length
        ? [{ start: message.start!, end: message.end! }] : []))
    .sort((left, right) => left.start - right.start)
  let start = 0
  for (const range of ranges) {
    if (range.start > start) return { start, end: range.start }
    start = Math.max(start, range.end)
  }
  return start >= target.body.length ? undefined : { start, end: target.body.length }
}

export function surfaceVisibilityProbe(agentFor: (memberId: AgentTeamMemberId) => Agent | undefined) {
  return (memberId: AgentTeamMemberId, facts: readonly AgentTeamThreadReadFact[], threadRef: AgentTeamThreadRef): boolean => {
    const agent = agentFor(memberId)
    if (agent === undefined) return false
    const entries = visibleTeamSurface(agent)
    return facts.every(fact => isFactOnSurface(entries, fact, threadRef))
  }
}
