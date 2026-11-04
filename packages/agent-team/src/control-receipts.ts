/**
 * Recipient derivation for control receipts.
 *
 * A control receipt records that one Member was the legitimate subject of a
 * control fact the moment its operation committed: the accountable or Claim
 * owner a transfer, close, acceptance, ownership change or lifecycle event
 * actually touched. It is deliberately a pure function of the operation's own
 * committed fields and the projection as it stood immediately before that
 * operation — never of current active Claims, the latest accountable, `direct`
 * flags, followers, or free text, all of which describe a later state and would
 * silently rewrite history on replay.
 *
 * The same function runs at commit time (to build the delta) and during strict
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
  readonly threadRef: AgentTeamThreadRef
  readonly taskRef: AgentTeamTaskRef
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
    if (seen.has(key)) continue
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
      threadRef: source.threadRef,
      taskRef: source.taskRef,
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
