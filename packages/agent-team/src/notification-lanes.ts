/**
 * The two delivery lanes over committed facts.
 *
 * Classification is a pure function of the notification material the ledger
 * already derived — it never looks at the current active Claim, the reader's
 * owner standing, `fact.direct` beyond what the commit froze, or free text. A
 * fact lands in exactly one lane:
 *
 * - **timely** — facts that carry the reader's own obligation or summons: a
 *   mention or linked-reply Message (its recipients were frozen at commit), an
 *   Activity a responsibility event minted for the reader's own role, a live
 *   control receipt naming the reader, or an effective reminder addressed to
 *   the reader.
 * - **ordinary** — everything else: follower unread through Attention, observer
 *   Activity, routine status, Thread cards and Main stream backlog. Owner and
 *   non-owner read the same rule; nothing here upgrades an observer.
 *
 * The split feeds one `planInboxDelivery` per lane, so each lane keeps its own
 * covered signature, its own undelivered bookkeeping and its own delivery
 * attempt. The lane of a fact is a delivery-period property: it is derived,
 * never written into an operation, so no delta changes and no rules version
 * moves.
 */

import { createHash } from 'node:crypto'
import type { AgentTeamInboxItem, AgentTeamInboxReminder } from './types/requests-results.ts'
import type { AgentTeamActivityRef, AgentTeamProject, AgentTeamProjectRef, AgentTeamThreadReadFact, AgentTeamThreadRef } from './types/entities.ts'
import type { AgentTeamMainTimelineEntry } from './types/requests-results.ts'
import { planInboxDelivery, type InboxDeliveryPlan, type InboxMainUnread } from './inbox-delivery.ts'

export type NotificationLane = 'timely' | 'ordinary'

/** One Thread's notification material with its lane split already applied. */
export interface LaneThreadMaterial {
  readonly item: AgentTeamInboxItem
  readonly facts: readonly AgentTeamThreadReadFact[]
  readonly reminders: readonly AgentTeamInboxReminder[]
}

/** One lane's whole notice material, Main stream entries still carrying their Project for rendering. */
export interface LaneMaterial {
  readonly threads: readonly LaneThreadMaterial[]
  readonly main: readonly { readonly project: AgentTeamProject; readonly entries: readonly AgentTeamMainTimelineEntry[] }[]
}

/** What the lane's last delivery attempt answered, as `planInboxDelivery` consumes it. */
export interface LaneCoverage {
  readonly covered?: string | undefined
  readonly undelivered?: readonly AgentTeamThreadRef[] | undefined
}

/** Both lanes' plans, each with its own trigger, signature and covered record. */
export interface TwoLaneInboxDeliveryPlan {
  readonly timely: InboxDeliveryPlan
  readonly ordinary: InboxDeliveryPlan
}

/** The batch identity a notice binds onto its surface: a digest of the coverage record the attempt answered. */
export function deliveryBatchId(delivered: string): string {
  return createHash('sha256').update(delivered).digest('hex').slice(0, 16)
}

/** One Thread's notification material plus the control receipts that make its facts the reader's own obligation. */
export interface LaneThreadInput {
  readonly item: AgentTeamInboxItem
  readonly facts: readonly AgentTeamThreadReadFact[]
  readonly reminders?: readonly AgentTeamInboxReminder[] | undefined
  /** Activity refs of this reader's live control receipts in the Thread. */
  readonly controlActivityRefs?: readonly AgentTeamActivityRef[] | undefined
}

/**
 * Split the notification material into the two lanes. A Thread may appear on
 * both sides when it mixes a direct fact with ordinary backlog; its reminders
 * ride the timely side alone. A Main stream entry rides its own `direct` flag:
 * ownership-change markers name the reader, everything else is backlog.
 */
export function splitInboxLanes(input: {
  readonly threads: readonly LaneThreadInput[]
  readonly main: readonly { readonly project: AgentTeamProject; readonly entries: readonly AgentTeamMainTimelineEntry[] }[]
}): { readonly timely: LaneMaterial; readonly ordinary: LaneMaterial } {
  const controlled = new Set(input.threads.flatMap(thread => thread.controlActivityRefs ?? []))
  const timelyThreads: LaneThreadMaterial[] = []
  const ordinaryThreads: LaneThreadMaterial[] = []
  for (const thread of input.threads) {
    const timelyFacts = thread.facts.filter(fact => isTimelyFact(fact, controlled))
    const ordinaryFacts = thread.facts.filter(fact => !isTimelyFact(fact, controlled))
    const reminders = thread.reminders ?? []
    if (timelyFacts.length > 0 || reminders.length > 0) {
      timelyThreads.push(Object.freeze({ item: thread.item, facts: Object.freeze(timelyFacts), reminders: Object.freeze([...reminders]) }))
    }
    if (ordinaryFacts.length > 0) {
      ordinaryThreads.push(Object.freeze({ item: thread.item, facts: Object.freeze(ordinaryFacts), reminders: Object.freeze([]) }))
    }
  }
  const timelyMain: { project: AgentTeamProject; entries: readonly AgentTeamMainTimelineEntry[] }[] = []
  const ordinaryMain: { project: AgentTeamProject; entries: readonly AgentTeamMainTimelineEntry[] }[] = []
  for (const entry of input.main) {
    const timelyEntries = entry.entries.filter((entry: AgentTeamMainTimelineEntry) => entry.direct === true)
    const ordinaryEntries = entry.entries.filter((entry: AgentTeamMainTimelineEntry) => entry.direct !== true)
    if (timelyEntries.length > 0) timelyMain.push(Object.freeze({ project: entry.project, entries: Object.freeze(timelyEntries) }))
    if (ordinaryEntries.length > 0) ordinaryMain.push(Object.freeze({ project: entry.project, entries: Object.freeze(ordinaryEntries) }))
  }
  return Object.freeze({
    timely: Object.freeze({ threads: Object.freeze(timelyThreads), main: Object.freeze(timelyMain) }),
    ordinary: Object.freeze({ threads: Object.freeze(ordinaryThreads), main: Object.freeze(ordinaryMain) }),
  })
}

/** A fact the reader owes personally: a summons marker, a responsibility marker or a control receipt. */
function isTimelyFact(fact: AgentTeamThreadReadFact, controlled: ReadonlySet<string>): boolean {
  if (fact.direct) return true
  return fact.fact.kind === 'activity' && controlled.has(fact.fact.activity.activityRef)
}

/**
 * Plan both lanes in one call. Each lane runs the same single-class planner
 * over its own material with its own covered record, so an unchanged lane
 * stands down while the other lane rederives — and a timely trigger never
 * records the ordinary facts it did not render.
 */
export function planTwoLaneInboxDelivery(input: {
  readonly timely: LaneMaterial
  readonly ordinary: LaneMaterial
  readonly covered?: { readonly timely?: string | undefined; readonly ordinary?: string | undefined }
  readonly undelivered?: { readonly timely?: readonly AgentTeamThreadRef[] | undefined; readonly ordinary?: readonly AgentTeamThreadRef[] | undefined }
  /** Main stream entries each lane's last notice could not render, by Project and sequence. */
  readonly undeliveredMain?: {
    readonly timely?: readonly { readonly projectRef: AgentTeamProjectRef; readonly sequences: readonly number[] }[] | undefined
    readonly ordinary?: readonly { readonly projectRef: AgentTeamProjectRef; readonly sequences: readonly number[] }[] | undefined
  }
}): TwoLaneInboxDeliveryPlan {
  const toPlan = (material: LaneMaterial): InboxMainUnread[] =>
    material.main.map(({ project, entries }) => ({ projectRef: project.projectRef, entries }))
  return Object.freeze({
    timely: planInboxDelivery({ threads: input.timely.threads, main: toPlan(input.timely),
      covered: input.covered?.timely, undelivered: input.undelivered?.timely, undeliveredMain: input.undeliveredMain?.timely }),
    ordinary: planInboxDelivery({ threads: input.ordinary.threads, main: toPlan(input.ordinary),
      covered: input.covered?.ordinary, undelivered: input.undelivered?.ordinary, undeliveredMain: input.undeliveredMain?.ordinary }),
  })
}
