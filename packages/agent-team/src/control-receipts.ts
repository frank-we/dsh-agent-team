/**
 * Recipient derivation for control receipts.
 *
 * A control receipt records that one Member was the legitimate subject of a
 * control fact the moment its operation committed: the accountable or Claim
 * owner a transfer, close, acceptance, reopen, Project archival, Workspace
 * departure or Member archival actually touched. It is deliberately a pure
 * function of the operation's own committed fields and the projection as it
 * stood immediately before that operation — never of current active Claims, the
 * latest accountable, `direct` flags, followers, or free text, all of which
 * describe a later state and would silently rewrite history on replay.
 *
 * The same walk runs at commit time (to build the delta) and during strict
 * replay (to re-derive the expected delta), so a hand-edited or truncated
 * receipt cannot survive a restart.
 */

import type {
  AgentTeamActivityRef,
  AgentTeamClaimRef,
  AgentTeamControlFact,
  AgentTeamControlKind,
  AgentTeamControlRole,
  AgentTeamMemberId,
  AgentTeamOperationId,
  AgentTeamProjectRef,
  AgentTeamTaskRef,
  AgentTeamThreadRef,
} from './types.ts'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'

/** What every control fact carries regardless of the operation that produced it. */
export interface ControlFactSource {
  readonly kind: AgentTeamControlKind
  readonly operationId: AgentTeamOperationId
  readonly sequence: number
  readonly occurredAt: string
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  /** Absent when the fact lives in the Project's Main stream rather than in a Thread. */
  readonly threadRef?: AgentTeamThreadRef | undefined
  readonly taskRef?: AgentTeamTaskRef | undefined
}

/** One Member's angle on the control fact, in operation-internal order. */
export interface ControlRecipient {
  readonly memberId: AgentTeamMemberId
  readonly role: AgentTeamControlRole
  /** Original Activity identity; absent when the fact is identified by its operation alone. */
  readonly activityRef?: AgentTeamActivityRef | undefined
  readonly claimRefs?: readonly AgentTeamClaimRef[]
  readonly from?: AgentTeamMemberId | undefined
  readonly to?: AgentTeamMemberId | undefined
}

/**
 * Build the immutable receipts for one operation from its source and the
 * recipients derived from it. Order is the caller's recipient order, which the
 * derivation keeps stable so replay compares positionally.
 */
export function controlFactsFor(source: ControlFactSource, recipients: readonly ControlRecipient[]): readonly AgentTeamControlFact[] {
  const facts: AgentTeamControlFact[] = []
  const seen = new Set<string>()
  for (const recipient of recipients) {
    // One Member, one fact per original identity: overlapping roles inside one
    // operation merge rather than double-count, but two distinct facts never do.
    const key = `${recipient.memberId}\u0000${recipient.activityRef ?? ''}`
    if (seen.has(key)) {
      // The merged fact keeps its first role and gains the other angle's Claims:
      // a Member who was both the accountable and an affected Claim owner has one
      // receipt, and it still names every Claim of theirs the fact touched.
      if (recipient.claimRefs !== undefined && recipient.claimRefs.length > 0) {
        const existing = facts.find(fact => `${fact.memberId}\u0000${fact.activityRef ?? ''}` === key)!
        const merged = [...new Set([...existing.claimRefs, ...recipient.claimRefs])]
        facts[facts.indexOf(existing)] = Object.freeze({ ...existing, claimRefs: Object.freeze(merged) })
      }
      continue
    }
    seen.add(key)
    facts.push(Object.freeze({
      memberId: recipient.memberId,
      ...(recipient.activityRef === undefined ? {} : { activityRef: recipient.activityRef }),
      operationId: source.operationId,
      sequence: source.sequence,
      order: facts.length,
      occurredAt: source.occurredAt,
      kind: source.kind,
      workspaceId: source.workspaceId,
      projectRef: source.projectRef,
      ...(source.threadRef === undefined ? {} : { threadRef: source.threadRef }),
      ...(source.taskRef === undefined ? {} : { taskRef: source.taskRef }),
      role: recipient.role,
      claimRefs: Object.freeze([...(recipient.claimRefs ?? [])]),
      ...(recipient.from === undefined ? {} : { from: recipient.from }),
      ...(recipient.to === undefined ? {} : { to: recipient.to }),
    }))
  }
  return Object.freeze(facts)
}

/** Identity of one receipt inside a Member's private set: the Member plus the original fact identity. */
export function controlFactKey(fact: AgentTeamControlFact): string {
  return `${fact.memberId}\u0000${fact.activityRef ?? fact.operationId}`
}

/**
 * The subject of an ownership change: the one Member whose own owner standing
 * changed. Nobody else's standing moved, so no other owner and no Main stream
 * follower is a subject — following the stream is not owning the Project.
 */
export function ownerRecipients(args: {
  readonly memberId: AgentTeamMemberId | undefined
  readonly activityRef: AgentTeamActivityRef
  readonly isReceivable: (memberId: AgentTeamMemberId) => boolean
}): readonly ControlRecipient[] {
  if (args.memberId === undefined || !args.isReceivable(args.memberId)) return []
  return [{ memberId: args.memberId, role: 'owner', activityRef: args.activityRef }]
}

/**
 * The recipients of one transfer, in the order the operation fixes them: the new
 * accountable first, then the previous one. The previous accountable is a
 * recipient even when it is also the actor — being the actor is not being the
 * subject, and a transfer away from a Member is exactly the control fact that
 * Member must be able to discover.
 *
 * `isReceivable` filters to identities that really have a private inbox in this
 * ledger; the Human's Activity and Inbox contract is unchanged, so the Human is
 * never a receipt recipient.
 */
export function transferRecipients(args: {
  readonly from: AgentTeamMemberId
  readonly to: AgentTeamMemberId
  readonly activityRef: AgentTeamActivityRef
  readonly isReceivable: (memberId: AgentTeamMemberId) => boolean
}): readonly ControlRecipient[] {
  const recipients: ControlRecipient[] = []
  if (args.isReceivable(args.to)) recipients.push({ memberId: args.to, role: 'accountable', activityRef: args.activityRef, from: args.from, to: args.to })
  if (args.isReceivable(args.from)) recipients.push({ memberId: args.from, role: 'previous-accountable', activityRef: args.activityRef, from: args.from, to: args.to })
  return recipients
}

/** One Member's affected Claims, as the operation's own immutable refs name them. */
export interface AffectedClaims {
  readonly memberId: AgentTeamMemberId
  readonly claimRefs: readonly AgentTeamClaimRef[]
}

/**
 * The recipients of one Thread-scoped Task fact — a close, an acceptance, a
 * reopen or a departure that released Claims — in a fixed order so write and
 * replay compare positionally: the accountable the fact names first, then the
 * owners of the Claims it touched, each owner's Claims in the order the
 * operation committed them.
 *
 * `accountable` is the event-time accountable only where the fact really ended
 * or moved that responsibility. A departure that releases one Member's Claims
 * does not thereby touch another Task's accountable, so it passes none.
 */
export function taskFactRecipients(args: {
  readonly accountable?: AgentTeamMemberId | undefined
  readonly affected?: readonly AffectedClaims[] | undefined
  readonly activityRef: AgentTeamActivityRef
  readonly isReceivable: (memberId: AgentTeamMemberId) => boolean
}): readonly ControlRecipient[] {
  const recipients: ControlRecipient[] = []
  if (args.accountable !== undefined && args.isReceivable(args.accountable)) {
    recipients.push({ memberId: args.accountable, role: 'accountable', activityRef: args.activityRef })
  }
  for (const affected of args.affected ?? []) {
    if (!args.isReceivable(affected.memberId)) continue
    recipients.push({ memberId: affected.memberId, role: 'claim-owner', activityRef: args.activityRef, claimRefs: affected.claimRefs })
  }
  return recipients
}

/**
 * Fold an operation's own Claim refs into per-owner affected sets: the owners
 * come from the pre-operation projection because a released or completed Claim
 * is exactly what the operation changed, and its owner is immutable.
 */
export function affectedClaims(claimRefs: readonly AgentTeamClaimRef[],
  ownerOf: (claimRef: AgentTeamClaimRef) => AgentTeamMemberId | undefined): readonly AffectedClaims[] {
  const byOwner = new Map<AgentTeamMemberId, AgentTeamClaimRef[]>()
  for (const claimRef of claimRefs) {
    const owner = ownerOf(claimRef)
    if (owner === undefined) continue
    const refs = byOwner.get(owner) ?? []
    refs.push(claimRef)
    byOwner.set(owner, refs)
  }
  return [...byOwner.entries()].map(([memberId, refs]) => Object.freeze({ memberId, claimRefs: Object.freeze(refs) }))
}

/**
 * One control fact as the operation that committed it describes it, before the
 * source address is resolved. Every field here is read out of the operation's
 * own committed bytes — never from the projection, current state or a caller
 * argument — so the same walk yields the same sources at commit time and during
 * replay.
 */
export interface ControlSource {
  readonly kind: AgentTeamControlKind
  /** Envelope of the operation that commits this fact. */
  readonly operationId: AgentTeamOperationId
  readonly sequence: number
  readonly occurredAt: string
  /** Original Activity identity; absent for a fact whose subject has no Activity of its own. */
  readonly activityRef?: AgentTeamActivityRef | undefined
  /** Thread / Task address when the operation names them directly. */
  readonly threadRef?: AgentTeamThreadRef | undefined
  readonly taskRef?: AgentTeamTaskRef | undefined
  /** Project address when the operation names it directly. */
  readonly projectRef?: AgentTeamProjectRef | undefined
  /** Workspace address when the operation names it directly. */
  readonly workspaceId?: WorkspaceId | undefined
  /** The operation's own Claim refs whose owners are this fact's subjects. */
  readonly claimRefs: readonly AgentTeamClaimRef[]
  readonly from?: AgentTeamMemberId | undefined
  readonly to?: AgentTeamMemberId | undefined
  /** The one Member whose own owner standing this fact changed, when the fact is an ownership change. */
  readonly subject?: AgentTeamMemberId | undefined
}

/** The parts of an operation the source walk needs; the envelope is the same one the operation commits. */
export interface ControlSourceEnvelope {
  readonly operationId: AgentTeamOperationId
  readonly sequence: number
  readonly occurredAt: string
}

/** The control facts one operation kind can mint, keyed by the operation kind. */
const CONTROL_KIND_OF: Readonly<Record<string, AgentTeamControlKind>> = Object.freeze({
  'team/project-archived': 'project-archived',
  'team/member-workspace-left': 'workspace-left',
  'team/member-archived': 'member-archived',
  'team/member-removed': 'member-removed',
})

/** The two ownership changes, which name their subject in a Main stream Activity rather than a Thread one. */
const OWNER_KIND_OF: Readonly<Record<string, AgentTeamControlKind>> = Object.freeze({
  'team/project-owner-added': 'owner-added',
  'team/project-owner-removed': 'owner-removed',
})

const TASK_FACT_KIND: Readonly<Record<string, AgentTeamControlKind>> = Object.freeze({
  close: 'close', accept: 'accept', reopen: 'reopen',
})

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}

function asText(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function asTexts(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function asRecords(value: unknown): readonly Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(asRecord).filter((item): item is Record<string, unknown> => item !== undefined) : []
}

/** Every Activity an operation commits, whichever field carries it, as `[activity, envelopeKey]`-free records. */
function operationsActivities(data: Record<string, unknown>): readonly Record<string, unknown>[] {
  return [...asRecords(data['activities']), ...asRecords(data['transfers'])]
}

/**
 * Walk one operation's own committed fields into the control facts it may mint.
 * An operation that changes no Member's responsibility or access qualification
 * yields none: a suspend, an ordinary Thread write, a message, a read or an
 * ownership-independent edit is not a control fact.
 *
 * A departure (a Project archived, a Workspace left, a Member archived or
 * removed) contributes one source per released-Claim Activity and one per
 * responsibility-return transfer it wrote — the two Activity identities whose
 * subjects it really touched. Its Task hidden behind the departure is not one:
 * an open Task that merely becomes unreachable has no per-subject Activity, so
 * claiming it as a control fact would invent a fact the reader could never open.
 *
 * An ownership change contributes its Main stream Activity, whose subject is
 * the one Member whose owner standing moved. A withdrawal also contributes each
 * responsibility-return transfer it wrote, so the owner it took Tasks from can
 * find the handover as well as the withdrawal.
 */
export function controlSourcesOf(operationKind: string, data: unknown, envelope: ControlSourceEnvelope): readonly ControlSource[] {
  const record = asRecord(data)
  if (record === undefined) return []
  const base = { operationId: envelope.operationId, sequence: envelope.sequence, occurredAt: envelope.occurredAt }
  const ownerKind = OWNER_KIND_OF[operationKind]
  if (ownerKind !== undefined) {
    const activity = asRecord(record['activity'])
    if (activity === undefined) return []
    const sources: ControlSource[] = [Object.freeze({ ...base, kind: ownerKind,
      activityRef: asText(activity['activityRef']) as AgentTeamActivityRef | undefined,
      projectRef: asText(activity['projectRef']) as AgentTeamProjectRef | undefined,
      workspaceId: asText(record['workspaceId']) as WorkspaceId | undefined,
      claimRefs: Object.freeze([]), subject: asText(activity['memberId']) as AgentTeamMemberId | undefined })]
    for (const transfer of asRecords(record['transfers'])) {
      sources.push(Object.freeze({ ...base, kind: ownerKind,
        activityRef: asText(transfer['activityRef']) as AgentTeamActivityRef | undefined,
        threadRef: asText(transfer['threadRef']) as AgentTeamThreadRef | undefined,
        taskRef: asText(transfer['taskRef']) as AgentTeamTaskRef | undefined,
        workspaceId: asText(record['workspaceId']) as WorkspaceId | undefined,
        claimRefs: Object.freeze([]), from: asText(transfer['from']) as AgentTeamMemberId | undefined,
        to: asText(transfer['to']) as AgentTeamMemberId | undefined }))
    }
    return sources
  }
  if (operationKind === 'team/task-accountable-changed') {
    const activity = asRecord(record['activity'])
    const task = asRecord(record['task'])
    const thread = asRecord(record['thread'])
    if (activity === undefined || task === undefined || thread === undefined) return []
    return [Object.freeze({ ...base, kind: 'transfer' as const, activityRef: asText(activity['activityRef']) as AgentTeamActivityRef | undefined,
      threadRef: asText(thread['threadRef']) as AgentTeamThreadRef | undefined, taskRef: asText(task['taskRef']) as AgentTeamTaskRef | undefined,
      projectRef: asText(task['projectRef']) as AgentTeamProjectRef | undefined, workspaceId: asText(record['workspaceId']) as WorkspaceId | undefined,
      claimRefs: Object.freeze([]), from: asText(activity['from']) as AgentTeamMemberId | undefined,
      to: asText(activity['to']) as AgentTeamMemberId | undefined })]
  }
  if (operationKind === 'team/task-changed') {
    const activity = asRecord(record['activity'])
    const task = asRecord(record['task'])
    const thread = asRecord(record['thread'])
    if (activity === undefined || task === undefined || thread === undefined) return []
    const kind = TASK_FACT_KIND[asText(activity['kind']) ?? '']
    if (kind === undefined) return []
    // The acceptance discriminator names every done Claim at commit time;
    // legacy records carry only the atomically completed ones. Both are this
    // Member's affected Claims, so both are read, without a duplicate ref.
    const claimRefs = kind === 'close' ? asTexts(activity['releasedClaimRefs'])
      : kind === 'accept' ? [...new Set([...asTexts(activity['acceptedClaimRefs']), ...asTexts(activity['completedClaimRefs'])])]
        : []
    return [Object.freeze({ ...base, kind, activityRef: asText(activity['activityRef']) as AgentTeamActivityRef | undefined,
      threadRef: asText(thread['threadRef']) as AgentTeamThreadRef | undefined, taskRef: asText(task['taskRef']) as AgentTeamTaskRef | undefined,
      projectRef: asText(task['projectRef']) as AgentTeamProjectRef | undefined, workspaceId: asText(record['workspaceId']) as WorkspaceId | undefined,
      claimRefs: Object.freeze(claimRefs as AgentTeamClaimRef[]) })]
  }
  const kind = CONTROL_KIND_OF[operationKind]
  if (kind === undefined) return []
  return operationsActivities(record).map(activity => Object.freeze({
    ...base, kind,
    activityRef: asText(activity['activityRef']) as AgentTeamActivityRef | undefined,
    threadRef: asText(activity['threadRef']) as AgentTeamThreadRef | undefined,
    taskRef: asText(activity['taskRef']) as AgentTeamTaskRef | undefined,
    workspaceId: asText(record['workspaceId']) as WorkspaceId | undefined,
    claimRefs: Object.freeze(asTexts(activity['claimRefs']) as AgentTeamClaimRef[]),
    from: asText(activity['from']) as AgentTeamMemberId | undefined,
    to: asText(activity['to']) as AgentTeamMemberId | undefined,
  }))
}
