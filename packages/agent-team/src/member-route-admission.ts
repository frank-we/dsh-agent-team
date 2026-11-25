/**
 * Member route admission — the Host-side request-preparation gate (M05).
 *
 * Every ordinary request a Team Member sends passes one gate here. Each
 * admission freezes the durable facts that own its route — the accepted
 * target version and the resolved provider/model/effort — from the ledger,
 * so a target saved mid-preparation cannot leak into the request being
 * prepared: the freeze covers one request, and the next admission re-reads.
 *
 * The route a request will actually use is decided against the durable last
 * actual route — the Member Session's own persisted request header — never
 * against `selection.current` or the derived echo. When the resolved route's
 * provider/model differs from that actual route, a safe history migration
 * must complete inside the open turn before the new-route request is
 * admitted: the engine's tool-paired compaction summarizes the safe range
 * (the summary itself routed to the approved new route first, the
 * still-approved old route as fallback, chosen by full capacity metering);
 * a migration that cannot run safely pauses the Session's new normal instead
 * of switching models directly. A same-provider/model effort-only change is
 * not a route change and needs no migration.
 *
 * The gate owns the failure contract: a target version that changes while a
 * request is being prepared stops that admission and puts the claimed input
 * back into the pending Inbox unchanged; a migration without a safe range,
 * unknown capacity, or a post-migration normal that cannot fit pauses the
 * Session and keeps the input. Neither path rolls back the accepted target,
 * retries automatically, or invents a third route.
 *
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ModelSelectionRef } from '@deepseek-ai/dsh-agent'
import { toolPairingBalancedAfter, toolPairingBalancedBefore, type CompactionResult } from '@deepseek-ai/dsh-compaction'
import { Session } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader, SessionId, SessionLogOffset, SessionMessageProjection, SessionSeq } from '@deepseek-ai/dsh-session'
import type { LlmCallConfig, UserMessage } from '@deepseek-ai/dsh-llm'
import type { PromptAssembly } from '@deepseek-ai/dsh-system-prompt'
import { isDeepStrictEqual } from 'node:util'
import { measureMemberInput, MEMBER_OUTPUT_RESERVE } from './member-compaction.ts'
import type { StoredSessionReadResult } from './stored-session-reader.ts'
import type { AgentTeamMemberId, AgentTeamModelSelection, AgentTeamReceiptRef } from './types.ts'

/** Routes equal on the fields that make one route a different provider destination. */
export function sameRoute(left: AgentTeamModelSelection, right: AgentTeamModelSelection): boolean {
  return left.provider === right.provider && left.model === right.model
}

/** Selections equal on every field a request carries, effort included. */
export function sameSelection(left: AgentTeamModelSelection, right: AgentTeamModelSelection): boolean {
  return isDeepStrictEqual(
    { ...left, reasoningEffort: left.reasoningEffort },
    { ...right, reasoningEffort: right.reasoningEffort },
  )
}

/** One admission's frozen facts: the target version and route this request uses. */
export interface MemberRouteFrozen {
  readonly targetVersion: number
  readonly route: AgentTeamModelSelection
}

/** Why a stopped admission did not send its request; the input stays pending either way. */
export type MemberRouteStop =
  /** The accepted target version changed while this admission was preparing; the next admission re-reads. */
  | { readonly kind: 'target-version-changed'; readonly fromVersion: number; readonly toVersion: number }
  /**
   * The resolved configuration diverged from the frozen route (provider/model/effort), the step's assembled
   * selection predates the frozen target, or a `null` target's inherited Host default moved; never send a
   * diverged route.
   */
  | { readonly kind: 'route-diverged'; readonly detail?: string }
  /** The route change has no safe migration path, or the capacity is unknown or insufficient; the Session pauses for explicit recovery. */
  | { readonly kind: 'migration-unsafe'; readonly detail: string }
  /** The Member retired or its live binding moved while this admission prepared; nothing is re-spliced and no pause is written. */
  | { readonly kind: 'member-retired' }

/** The error a stopped admission carries; the Host recognizes it and records no runtime failure. */
export class MemberRouteAdmissionStop extends Error {
  constructor(readonly stop: MemberRouteStop) {
    super(`agent-team: route admission stopped (${stop.kind})`)
    this.name = 'MemberRouteAdmissionStop'
  }
}

/** Identity of one route admission attempt, derived from the durable facts that name it. */
export interface RouteAttemptRef {
  readonly attemptId: string
  readonly sessionId: SessionId
  /** The accepted target version frozen at admission; 0 has no receipt. */
  readonly targetVersion: number
  /** The resolved route the admission froze, Host default already applied. */
  readonly route: AgentTeamModelSelection
  readonly receiptRef?: AgentTeamReceiptRef | undefined
  /** The intent frozen at admission — a selection, or `null` to inherit the Host default. */
  readonly intent: AgentTeamModelSelection | null
  /** The durable actual route the attempt starts from, when one exists. */
  readonly fromRoute?: AgentTeamModelSelection | undefined
}

/** One attempt's identity as the gate names it for a later record: the fold's own facts, never a re-derived copy. */
export type RouteAttemptIdentity = RouteAttemptRef

export interface MemberRouteAttemptRecord {
  readonly attempt: RouteAttemptIdentity
  readonly phase: 'first' | 'same' | 'effort-only' | 'migration'
  /** Session log offset the attempt cut at; cold claims require effects after it. */
  readonly sessionCutoffSeq: number
  /** The logical admission's turn and step, so a cold claim matches the exact call. */
  readonly turn: number
  readonly step: number
  /**
   * The safe history span a migration selected before any effect ran, when this
   * attempt is one. It is a positional span of the original Session's surface:
   * the gate proves its endpoints are surface positions, ordered as the surface
   * orders them, with a balanced tool pairing, before it writes. All of it lies
   * before the cut — the cut is the gap the attempt opened at and does not belong
   * to that history yet, while the compaction markers land after it. Only a
   * migration carries a range; a first, same, or effort-only admission never
   * invents one, and a surface whose replacement nodes make the span's sequence
   * numbers non-monotonic is still the span the engine compacts.
   */
  readonly range?: { readonly startSeq: number; readonly endSeq: number } | undefined
  /** Message identities of the pending input the attempt carries; never their bodies. */
  readonly pendingMessageIds: readonly string[]
}

/** One migration's durable association: the exact compaction transaction and whether the barrier had a real persistence listener. */
export interface MemberRouteCommitRecord {
  readonly compactionId: string
  readonly startSeq: number
  readonly endSeq: number
  readonly flushParticipated: boolean
}

/** Structured stage an admission failure landed in; never a raw error string alone. */
export type RoutePauseStage =
  | 'capacity-unknown'
  | 'summary-failed'
  | 'commit-unknown'
  | 'normal-capacity'
  | 'target-changed'
  | 'retired'

/**
 * The ledger writes this gate performs, in the cross-store order the ruling
 * fixes: prepared before any external effect, the completion only after the
 * real marker pair and a flush that had a persistence listener, and a pause
 * awaited as a durable fact of the attempt. Each resolves once the ledger holds
 * the record; the gate never writes a Session event for a route fact.
 */
export interface MemberRouteAttemptRecords {
  readonly prepared: (record: MemberRouteAttemptRecord) => Promise<void>
  readonly stopped: (attempt: RouteAttemptRef, detail: string) => Promise<void>
  readonly committed: (attempt: RouteAttemptRef, record: MemberRouteCommitRecord) => Promise<void>
  readonly associated: (attempt: RouteAttemptRef, settlement: {
    readonly settlementType: 'assistant/message' | 'assistant/attempt'
    readonly settlementSeq: number
    /** The request header in force at settlement time: the route evidence a settlement cannot carry. */
    readonly headerSeq: number
    readonly turn: number
    readonly step: number
  }) => Promise<void>
  readonly paused: (attempt: RouteAttemptRef, stage: RoutePauseStage, detail: string, dispatched?: boolean) => Promise<void>
}

/** One attempt as the ledger fold currently derives it; a projection reads the fold, never the gate's memory. */
export interface MemberRouteAttemptView {
  readonly attempt: RouteAttemptIdentity
  readonly status: 'prepared' | 'stopped' | 'committed' | 'associated' | 'paused'
  readonly phase: 'first' | 'same' | 'effort-only' | 'migration'
  /** Session log offset the attempt cut at; cold claims require effects after it. */
  readonly sessionCutoffSeq: number
  /** The logical admission's turn and step, so a cold claim matches the exact call. */
  readonly turn: number
  readonly step: number
  /** The safe range this attempt selected before its effect ran. */
  readonly range?: { readonly startSeq: number; readonly endSeq: number } | undefined
  /** The compaction transaction this attempt committed, once it did. */
  readonly migration?: { readonly compactionId: string; readonly startSeq: number; readonly endSeq: number } | undefined
  /** The settlement that proves this call, once it associated, and its header. */
  readonly settlementType?: 'assistant/message' | 'assistant/attempt' | undefined
  readonly settlementSeq?: number | undefined
  readonly headerSeq?: number | undefined
  /** The structured stage and diagnostic a paused attempt landed in. */
  readonly stage?: string | undefined
  readonly detail?: string | undefined
  /** Whether the paused attempt's request had been dispatched; absent means unknown. */
  readonly dispatched?: boolean | undefined
  /** The ledger sequence of the pause record; absent when no record holds this pause yet. */
  readonly pausedSequence?: number | undefined
}

/** The seams one Host hands the gate; every one reads current facts, never a stale copy. */
export interface MemberRouteAdmissionDeps {
  /** The durable accepted target and its version, read fresh at each admission. */
  readonly target: () => { readonly intent: AgentTeamModelSelection | null; readonly version: number }
  /** The Host default route a `null` target inherits. */
  readonly hostDefault: () => AgentTeamModelSelection
  /** The compaction engine mounted in this Member's preset scope, or undefined. */
  readonly engineFor: () => RouteMigrationEngine | undefined
  /** Resolve one route's context capacity; `known: false` means the metering cannot proceed and the admission must fail closed. */
  readonly routeCapacity: (route: AgentTeamModelSelection, signal: AbortSignal) => Promise<{ readonly known: boolean; readonly contextWindow: number | undefined }>
  /** Report a paused Session; the projection surfaces it until explicit recovery. */
  readonly onPause: (detail: string) => void
  /** Clear the paused state (a resumed gate or a generation swap). */
  readonly onResume: () => void
  /** The Member Agent is retiring; admissions must stop cleanly. */
  readonly retired: () => boolean
  /** The durable Member this gate admits for; the attempt identity names it. */
  readonly memberId: AgentTeamMemberId
  /** The receipt that accepted the Member's current durable target; absent when version 0. */
  readonly targetReceiptRef: () => AgentTeamReceiptRef | undefined
  /** The ledger writes, in the ruling's cross-store order; awaited, never fire-and-forget. */
  readonly records: MemberRouteAttemptRecords
  /** Every route attempt the ledger fold currently derives, read fresh. */
  readonly attempts: () => readonly MemberRouteAttemptView[]
  /** Read one Member Session's original durable medium through the Team's single stored-Session seam; a failure proves nothing. */
  readonly readStoredSession: (sessionId: SessionId) => Promise<StoredSessionReadResult>
  /** The message interpreters the reading context installs; the cutoff rebuild refuses to guess without them. */
  readonly messageProjections: () => readonly SessionMessageProjection[]
  /** Whether the Host still accepts admissions at all (a shutting-down Host stops every pending one). */
  readonly accepting: () => boolean
  /** The Agent a mounted live handle carries for this Member, or undefined before the first mount. */
  readonly liveAgent: () => Agent | undefined
  /** Whether one Agent's scope is still alive; a disposed or unloaded scope invalidates this admission. */
  readonly scopeAlive: (agent: Agent) => boolean
  /** The durable Member state as the ledger currently holds it; anything but `enabled` invalidates this admission. */
  readonly memberState: () => string | undefined
  /** The Session the ledger binds this Member to right now; a moved binding invalidates this admission. */
  readonly sessionBinding: () => SessionId | undefined
  /** The ledger sequence of the accepted target's own record; absent when it cannot be read. */
  readonly targetAcceptedSequence?: (() => number | undefined) | undefined
  /** Hand one route-writer chain to the Host's writer lifecycle, which drains it. */
  readonly trackWriter: (chain: Promise<unknown>) => void
}

/**
 * One admission's immutable frozen identity, captured before any of its
 * asynchronous work runs. Every later action this admission takes is checked
 * against it, so a target saved, a route moved, a Member disabled, or a binding
 * swapped while an await was open cannot be paid for by a stale wake.
 */
export interface RouteAdmissionFreeze {
  readonly memberId: AgentTeamMemberId
  readonly agent: Agent
  readonly sessionId: SessionId
  readonly targetVersion: number
  /** The complete resolved route this admission froze — provider, model and effort. */
  readonly route: AgentTeamModelSelection
}

/**
 * The one guard shape every asynchronous step of one admission runs through
 * (§18.10). It identifies and blocks illegal successors only: the cancel
 * settlement, a pause record and a started writer keep their own owners, so the
 * guard never fabricates a domain outcome.
 */
export interface RouteAdmissionGuard {
  /**
   * Which owner category (if any) currently forbids the next action, in the
   * ruling's order: this admission's cancellation, a lifecycle owner that no
   * longer holds, or a frozen fact that moved. `undefined` means the admission
   * may still act.
   */
  check(): MemberRouteAdmissionStop | undefined
  /**
   * Run one effect under the guard: it is never started when the guard already
   * forbids it, and it is rechecked after both settle branches. A cancellation
   * rethrows the payload's own abort reason, so the Harness's turn-cancel
   * classification owns the outcome.
   */
  effect<T>(work: () => Promise<T>): Promise<T>
}

/**
 * The scope one guarded step runs under: an admission's payload guard, or the
 * activation lease a cold reconciliation holds. Both answer the same question —
 * may this step still consume what it asked for — but they exit differently, so
 * the step's result says which one it was rather than collapsing both into a
 * missing value (§18.11).
 */
export type RouteAdmissionScope =
  | { readonly kind: 'admission'; readonly check: RouteAdmissionGuard['check'] }
  | { readonly kind: 'activation'; readonly held: () => boolean }

/** One guarded step's outcome under a scope: a value, or an owner that withdrew. */
export type RouteGuarded<T> =
  | { readonly revoked: false; readonly value: T }
  | { readonly revoked: true }

/**
 * One stored read as the proof's source, told apart from a read that failed: a
 * read the seam refused carries the reader's own failure kind and detail, and a
 * read an owner withdrew carries no reason at all (§18.11).
 */
export type RouteTransactionSourceResult =
  | { readonly ok: true; readonly source: RouteTransactionSource }
  | { readonly ok: false; readonly reason?: string }

/** Whether the migration transaction this attempt names is provable, and why not when it is not. */
export type RouteMigrationProof =
  | { readonly proven: true }
  | { readonly proven: false; readonly reason?: string }

/** Run one effect under one scope, rechecked before it starts and after either settle branch. */
async function guarded<T>(scope: RouteAdmissionScope, work: () => Promise<T>): Promise<RouteGuarded<T>> {
  if (scope.kind === 'activation' && !scope.held()) return { revoked: true }
  const before = scope.kind === 'admission' ? scope.check() : undefined
  if (before !== undefined) throw before
  // Either settle branch is observed before the value is consumed, so a
  // cancellation, a lost lifecycle owner or a moved frozen fact stops this
  // admission and nothing downstream writes on its behalf. The ruling's order is
  // kept: the current disposition outranks an older exception.
  const settled = await work().then(
    value => ({ settled: true as const, value }),
    error => ({ settled: false as const, error }),
  )
  if (scope.kind === 'activation' && !scope.held()) return { revoked: true }
  const after = scope.kind === 'admission' ? scope.check() : undefined
  if (after !== undefined) throw after
  if (!settled.settled) throw settled.error
  return { revoked: false, value: settled.value }
}

/**
 * The one activation-lease predicate the gate's cold path and the Host's setup
 * both run (§18.9/§18.11): the Host still accepts, the durable Member is still
 * enabled and still bound to exactly this Session, the Agent this activation
 * owns is still alive, and a mounted handle — when there is one — is that same
 * Agent. A missing handle never substitutes for the captured Agent's liveness,
 * and a disposed or unloaded scope is never a binding.
 */
export function activationLeaseHeld(facts: {
  readonly accepting: boolean
  readonly enabled: boolean
  readonly sessionBinding: SessionId | undefined
  readonly capturedSessionId: SessionId
  /** The Agent this activation owns, once the lifecycle has created one. */
  readonly capturedAgent: Agent | undefined
  /** Whether that Agent's scope is still alive; true before it exists. */
  readonly capturedScopeAlive: boolean
  /** The Agent a mounted handle carries, if any. */
  readonly liveAgent: Agent | undefined
}): boolean {
  if (!facts.accepting) return false
  if (!facts.enabled) return false
  if (facts.sessionBinding !== facts.capturedSessionId) return false
  if (facts.capturedAgent !== undefined && !facts.capturedScopeAlive) return false
  return facts.liveAgent === undefined || facts.liveAgent === facts.capturedAgent
}

/**
 * The activation lease a cold reconciliation (and a Host setup) runs under:
 * revocable, and revoked by durable facts — the Member no longer enabled, its
 * ledger binding no longer this Session, or the Host no longer accepting — never
 * by a live gate's `retired()` judgment, which during setup has no handle to
 * read yet and would mistake a fresh boot for a retirement (§18.10/§18.11).
 */
export interface RouteActivationLease {
  /** Whether this activation still owns the work it started. */
  held(): boolean
  /** The scope this lease hands to one guarded step. */
  scope(): RouteAdmissionScope
}

/** The public compaction surface a route migration may use inside an open turn. */
export interface RouteMigrationEngine {
  compactRegion(start: SessionSeq, end: SessionSeq, agent: Agent, signal?: AbortSignal): Promise<CompactionResult>
  /** Provide ordered approved candidates for the pending migration summary; they stay armed across the call's summary retries. */
  setMigrationCandidates(candidates: readonly { route: AgentTeamModelSelection; contextWindow: number }[]): void
  /** Drop any pending candidates: a compaction call that ends without a completed send leaves none behind. */
  clearMigrationCandidates(): void
}

/** Minimum recent history the migration keeps verbatim; the summarizer must not consume the working tail. */
export const ROUTE_MIGRATION_RETAIN_TOKENS = 16_384

/**
 * Select the safe tool-paired range a route migration may compact, mirroring
 * the parent engine's own range policy (`selectCompactableRange`): a priced
 * recent tail is retained verbatim, the walk back to its start lands on a
 * tool-paired boundary, and the range covers the first non-system node
 * through that boundary. `null` when no safe range exists — the caller must
 * block instead of inventing one.
 *
 * The meter's priced nodes must appear on the current surface in order (the
 * parent engine throws on the same mismatch, and its `compactRegion`
 * re-measures through the same meter before summarizing, so a phantom span
 * would only fail there). A meter that prices anchors the surface does not
 * carry yields no range and the admission pauses instead of compacting
 * against a phantom span.
 */
export function selectRouteMigrationRange(
  session: Parameters<typeof toolPairingBalancedBefore>[0],
  measurement: { readonly nodes: readonly { readonly seq: SessionSeq; readonly tokens: number }[] },
  retainTokens: number = ROUTE_MIGRATION_RETAIN_TOKENS,
): { readonly start: SessionSeq; readonly end: SessionSeq } | null {
  const pricedNodes = measurement.nodes
  if (pricedNodes.length === 0) return null
  const surfaceNodes = session.surface.nodes
  if (surfaceNodes.length !== pricedNodes.length || surfaceNodes.some((seq, index) => seq !== pricedNodes[index]?.seq)) return null
  const head = session.eventAt(surfaceNodes[0]!)
  const firstIdx = head?.type === 'system/message' ? 1 : 0
  let keepFromIdx = pricedNodes.length
  let accumulated = 0
  for (let index = pricedNodes.length - 1; index >= 0; index -= 1) {
    accumulated += pricedNodes[index]?.tokens ?? 0
    keepFromIdx = index
    if (accumulated >= retainTokens) break
  }
  if (keepFromIdx <= firstIdx) return null
  while (keepFromIdx > firstIdx && !toolPairingBalancedBefore(session, surfaceNodes[keepFromIdx]!)) keepFromIdx -= 1
  if (keepFromIdx <= firstIdx) return null
  return { start: surfaceNodes[firstIdx]!, end: surfaceNodes[keepFromIdx - 1]! }
}

/** Whether the proposed range stays a balanced replacement target right now. */
export function routeMigrationRangeSafe(
  session: Parameters<typeof toolPairingBalancedBefore>[0],
  range: { readonly start: SessionSeq; readonly end: SessionSeq },
): boolean {
  const nodes = session.surface.nodes
  const startIdx = nodes.indexOf(range.start)
  const endIdx = nodes.indexOf(range.end)
  if (startIdx === -1 || endIdx === -1 || startIdx > endIdx) return false
  return toolPairingBalancedBefore(session, range.start) && toolPairingBalancedAfter(session, range.end)
}

/**
 * The durable route of the last real ordinary request: the route a request that
 * actually ran proved, read from the ledger's own associations. A header this
 * Session logged is not one — a request cancelled after its header was appended
 * never reached the adapter, and reading it as the actual route would fake a
 * route change the next admission then cannot migrate.
 */
export function durableActualRoute(agent: Agent, attempts: readonly MemberRouteAttemptView[]): AgentTeamModelSelection | null {
  return provenRouteOf(agent.session, attempts, agent.session.id, lastProvenVersion(agent.session, attempts, agent.session.id))
}

/** The request header in force at a Session position: the route evidence a settlement cannot carry, because a model source never names the effort. */
export function headerInForceAt(session: { ownEvents(): readonly { readonly type: string; readonly seq: number; readonly data: unknown }[] }, seq: number): { readonly seq: number; readonly config: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string } } | undefined {
  let found: { readonly seq: number; readonly config: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string } } | undefined
  for (const event of session.ownEvents()) {
    if (event.type !== 'request/header' || event.seq > seq) continue
    const header = (event.data as { readonly header?: { readonly config?: { readonly provider?: unknown; readonly model?: unknown; readonly reasoningEffort?: unknown } } }).header
    if (header?.config === undefined) continue
    found = {
      seq: event.seq,
      config: {
        provider: String(header.config.provider),
        model: String(header.config.model),
        ...(typeof header.config.reasoningEffort === 'string' ? { reasoningEffort: header.config.reasoningEffort } : {}),
      },
    }
  }
  return found
}

/**
 * Whether an associated label names a settlement this Session really holds
 * (§18.2-2): the exact event at the sequence and type it names, for its own turn
 * and step, after its cut, on the route it froze, under the header then in force
 * naming that whole route. Another, similar success never substitutes for it.
 */
export function associatedProven(
  session: { ownEvents(): readonly { readonly type: string; readonly seq: number; readonly data: unknown }[] },
  view: MemberRouteAttemptView,
): boolean {
  if (view.status !== 'associated' || view.settlementType !== 'assistant/message' || view.settlementSeq === undefined || view.headerSeq === undefined) return false
  const settlement = session.ownEvents().find(event => event.seq === view.settlementSeq && event.type === view.settlementType)
  if (settlement === undefined || settlement.seq < view.sessionCutoffSeq) return false
  const data = settlement.data as {
    readonly turn?: unknown; readonly step?: unknown
    readonly message?: { readonly source?: { readonly kind?: unknown; readonly provider?: unknown; readonly model?: unknown }; readonly content?: readonly unknown[] }
  }
  if (data.turn !== view.turn || data.step !== view.step) return false
  const source = data.message?.source
  if (source?.kind !== 'model' || source.provider !== view.attempt.route.provider || source.model !== view.attempt.route.model) return false
  const header = headerInForceAt(session, settlement.seq)
  if (header === undefined || header.seq !== view.headerSeq) return false
  if (header.config.provider !== view.attempt.route.provider || header.config.model !== view.attempt.route.model) return false
  return (header.config.reasoningEffort ?? null) === (view.attempt.route.reasoningEffort ?? null)
}

/** The newest version this generation really ran, as its label and this Session both prove. */
export function lastProvenVersion(
  session: { ownEvents(): readonly { readonly type: string; readonly seq: number; readonly data: unknown }[] },
  attempts: readonly MemberRouteAttemptView[],
  sessionId: SessionId,
): number | undefined {
  let version: number | undefined
  for (const view of attempts) {
    if (view.attempt.sessionId !== sessionId) continue
    if (view.status !== 'associated' || view.settlementType !== 'assistant/message') continue
    if (!associatedProven(session, view)) continue
    if (version === undefined || view.attempt.targetVersion > version) version = view.attempt.targetVersion
  }
  return version
}

/** The route the newest proven request ran on, from its own attempt and settlement. */
export function provenRouteOf(
  session: { ownEvents(): readonly { readonly type: string; readonly seq: number; readonly data: unknown }[] },
  attempts: readonly MemberRouteAttemptView[],
  sessionId: SessionId,
  version: number | undefined,
): AgentTeamModelSelection | null {
  if (version === undefined) return null
  let route: AgentTeamModelSelection | null = null
  for (const view of attempts) {
    if (view.attempt.sessionId !== sessionId || view.attempt.targetVersion !== version) continue
    if (view.status !== 'associated' || view.settlementType !== 'assistant/message') continue
    if (!associatedProven(session, view)) continue
    route = view.attempt.route
  }
  return route
}

/** The committed migration this exact route change may reuse: the whole transaction — Member, generation, migration, exact from/to routes — never a bare version, which a moved inherited default does not bump. */
export function deriveReusableMigration(
  attempts: readonly MemberRouteAttemptView[],
  sessionId: SessionId,
  actual: AgentTeamModelSelection,
  route: AgentTeamModelSelection,
): MemberRouteAttemptView | undefined {
  let found: MemberRouteAttemptView | undefined
  for (const view of attempts) {
    if (view.attempt.sessionId !== sessionId || view.status !== 'committed') continue
    if (!sameSelection(view.attempt.route, route)) continue
    if (view.attempt.fromRoute === undefined || !sameSelection(view.attempt.fromRoute, actual)) continue
    found = view
  }
  return found
}

/** The settlement this attempt's own request really reached: an `assistant/message` for its turn and step, at or after its cut, on the route it froze. A failure is not one, and a summary never proves a normal. */
export function exactSettlementFor(
  session: { ownEvents(): readonly { readonly type: string; readonly seq: number; readonly data: unknown }[] },
  view: MemberRouteAttemptView,
): { readonly type: 'assistant/message'; readonly seq: number } | undefined {
  if (view.phase === 'migration') return undefined
  for (const event of session.ownEvents()) {
    if (event.type !== 'assistant/message' || event.seq < view.sessionCutoffSeq) continue
    const data = event.data as { readonly turn?: unknown; readonly step?: unknown; readonly message?: { readonly source?: { readonly kind?: unknown; readonly provider?: unknown; readonly model?: unknown } } }
    if (data.turn !== view.turn || data.step !== view.step) continue
    const source = data.message?.source
    if (source?.kind !== 'model' || source.provider !== view.attempt.route.provider || source.model !== view.attempt.route.model) continue
    const header = headerInForceAt(session, event.seq)
    if (header === undefined) continue
    if ((header.config.reasoningEffort ?? null) !== (view.attempt.route.reasoningEffort ?? null)) continue
    return { type: 'assistant/message', seq: event.seq }
  }
  return undefined
}

/** Whether this attempt's request already produced an external effect (§18.1); a turn's label never decides it. */
export function externalEffectStarted(session: { ownEvents(): readonly { readonly type: string; readonly seq: number; readonly data: unknown }[] }, view: MemberRouteAttemptView): boolean {
  return session.ownEvents().some(event => {
    if (event.type === 'compaction/start') return event.seq >= view.sessionCutoffSeq
    if (event.type !== 'assistant/attempt' && event.type !== 'assistant/message') return false
    const data = event.data as { readonly turn?: unknown; readonly step?: unknown }
    return data.turn === view.turn && data.step === view.step
  })
}

/**
 * Whether one attempt provably ended before any external effect, proved from the
 * complete original medium (never the live append buffer): the attempt's own
 * Session, dense from seq 0, an ended turn, and nothing after its cut.
 */
export function zeroEffectProven(source: RouteTransactionSource | undefined, view: MemberRouteAttemptView): boolean {
  if (source === undefined || source.sessionId !== view.attempt.sessionId) return false
  const cutoff = view.sessionCutoffSeq
  if (!Number.isSafeInteger(cutoff) || cutoff < 0 || source.events.length < cutoff) return false
  if (source.events.some((event, index) => event.seq !== index)) return false
  const stored = { ownEvents: () => source.events }
  // A request header after the cut is the medium's own record that a request was
  // dispatched in this window: a stream or a message is not the only evidence of
  // a request, and a killed process leaves the header without either. Any such
  // header keeps the attempt unproven rather than trading it for `none`.
  if (source.events.some(event => event.seq >= cutoff && event.type === 'request/header')) return false
  if (durableTurnOutcome(stored, view.turn) === undefined) return false
  return !externalEffectStarted(stored, view)
}

/** The settlement a cancelled request left behind when it had already received provider text. */
export function retainedPrefixFor(
  session: { ownEvents(): readonly { readonly type: string; readonly seq: number; readonly data: unknown }[] },
  view: MemberRouteAttemptView,
): number | undefined {
  for (const event of session.ownEvents()) {
    if (event.type !== 'assistant/message') continue
    const data = event.data as { readonly turn?: unknown; readonly step?: unknown }
    if (data.turn !== view.turn || data.step !== view.step) continue
    return event.seq
  }
  return undefined
}

/** One complete read of the original medium (§18.9): the proof never folds a live append buffer. */
export interface RouteTransactionSource {
  readonly sessionId: SessionId
  readonly header: SessionHeader
  readonly inheritedEventCount: SessionLogOffset
  /** The complete stored log, dense from seq 0 — the inherited prefix included. */
  readonly events: readonly SessionEvent[]
  /** The message interpreters the reading context installs; missing ones refuse the rebuild. */
  readonly projections: readonly SessionMessageProjection[]
}

/** One stored read as the proof's source; a read that failed proves nothing. */
export function transactionSourceOf(
  sessionId: SessionId,
  read: StoredSessionReadResult,
  projections: readonly SessionMessageProjection[],
): RouteTransactionSource | undefined {
  if (!read.ok) return undefined
  const { header, inheritedEventCount, events } = read.inspection
  return { sessionId, header, inheritedEventCount, events, projections }
}

/**
 * The complete Session as it stood at the attempt's cut, rebuilt from the
 * original medium through the public constructor (§18.9): every event before
 * the cut — the fork-inherited prefix included — replayed by the canonical
 * surface fold the Session package itself owns. There is no second surface
 * authority here, so an inherited node is a node exactly as the official
 * constructor sees it, and a missing message interpreter, a non-dense log, or
 * an inherited prefix that overruns the cut rebuilds nothing at all.
 */
function cutoffSessionOf(source: RouteTransactionSource, cutoffSeq: number): Session | undefined {
  if (!Number.isSafeInteger(cutoffSeq) || cutoffSeq < 0) return undefined
  if (source.inheritedEventCount < 0 || source.inheritedEventCount > cutoffSeq) return undefined
  const prefix = source.events.filter(event => event.seq < cutoffSeq)
  // The prefix is the log from seq 0: a short or non-dense read is not the
  // history this attempt cut into.
  if (prefix.length !== cutoffSeq) return undefined
  if (prefix.some((event, index) => event.seq !== index)) return undefined
  try {
    return Session.create(source.sessionId, prefix, source.header, source.inheritedEventCount, source.projections)
  } catch {
    // A missing projection or an event the constructor refuses: unknown, never a guess.
    return undefined
  }
}

/**
 * The one complete successful compaction transaction one migration attempt
 * really committed (§18.2-3/§18.9): a numbered owner turn opening after the cut,
 * the one summary it produced, the checkpoint replacement immediately following
 * it, and a clean close. The history the transaction compacted is proved
 * against the Session as the original medium held it before the cut — the span,
 * the summary's own list, and both tool-pairing cuts on that complete surface —
 * so a span the log never placed there proves nothing. A failed or partial
 * transaction, a second candidate, a refused read, or a label the medium does
 * not hold is unknown, and unknown never re-sends anything.
 */
export function migrationTransactionOf(
  source: RouteTransactionSource,
  view: MemberRouteAttemptView,
): { readonly compactionId: string; readonly startSeq: number; readonly endSeq: number } | undefined {
  if (view.phase !== 'migration') return undefined
  // The range the attempt claimed before its effect ran is part of the proof: a
  // migration whose prepared record does not name the history it compacted has no
  // transaction to identify, whatever the medium holds.
  if (view.range === undefined) return undefined
  if (view.attempt.sessionId !== source.sessionId) return undefined
  const events = source.events
  const cutoffSeq = view.sessionCutoffSeq
  const approved = [view.attempt.route, view.attempt.fromRoute].filter((route): route is AgentTeamModelSelection => route !== undefined)
  // The complete Session at the cut, and the span this attempt's range names
  // inside it: both endpoints must be positions of that surface, in the order
  // the surface placed them.
  const cutoffSession = cutoffSessionOf(source, cutoffSeq)
  if (cutoffSession === undefined) return undefined
  const from = cutoffSession.surface.nodes.indexOf(view.range.startSeq as SessionSeq)
  const to = cutoffSession.surface.nodes.indexOf(view.range.endSeq as SessionSeq)
  if (from === -1 || to === -1 || from > to) return undefined
  const span = cutoffSession.surface.nodes.slice(from, to + 1)
  // The protected head the engine never compacts: a `system/message` holding
  // surface node 0 stays outside the span (region.ts's own rule, over the same
  // rebuilt surface).
  const head = events.find(event => event.seq === cutoffSession.surface.nodes[0])
  if (head?.type === 'system/message' && span.includes(cutoffSession.surface.nodes[0]!)) return undefined
  // Both cuts of that span on the complete cutoff surface. The official balance
  // carries unanswered tool calls forward from the surface's start, so a call
  // opened before the span and closed inside it — or one left open across
  // either edge — is exactly what these two checks refuse.
  try {
    if (!toolPairingBalancedBefore(cutoffSession, span[0]!)) return undefined
    if (!toolPairingBalancedAfter(cutoffSession, span[span.length - 1]!)) return undefined
  } catch {
    return undefined
  }
  let claimed: { readonly compactionId: string; readonly startSeq: number; readonly endSeq: number } | undefined
  for (const start of events) {
    if (start.type !== 'compaction/start' || start.seq < cutoffSeq) continue
    const startData = start.data as { readonly compactionId?: unknown; readonly turn?: unknown }
    // A numbered owner turn, not a standalone manual transaction between turns.
    if (typeof startData.compactionId !== 'string' || startData.compactionId === '') continue
    if (typeof startData.turn !== 'number' || startData.turn !== view.turn) continue
    const end = events.find(event => event.type === 'compaction/end' && event.seq > start.seq
      && (event.data as { readonly compactionId?: unknown }).compactionId === startData.compactionId)
    // A failed close is a failed transaction, written once per failed attempt.
    if (end === undefined || (end.data as { readonly error?: unknown }).error !== undefined) continue
    // Exactly one summary belongs to this transaction: a second one is a second
    // summarization nobody proved, not an extra copy of the same fact.
    const summaries = events.filter(event => event.type === 'compaction/summary' && event.seq > start.seq && event.seq < end.seq
      && (event.data as { readonly compactionId?: unknown }).compactionId === startData.compactionId)
    if (summaries.length !== 1) continue
    const summary = summaries[0]!
    const summaryData = summary.data as {
      readonly summary?: readonly unknown[]; readonly provider?: unknown; readonly model?: unknown
      readonly shadowedRange?: { readonly start?: unknown; readonly end?: unknown }
      readonly shadowedSeqs?: readonly unknown[]
    }
    if (!Array.isArray(summaryData.summary) || summaryData.summary.length === 0) continue
    const shadowed = summaryData.shadowedRange
    if (shadowed === undefined || typeof shadowed.start !== 'number' || typeof shadowed.end !== 'number') continue
    if (shadowed.start !== view.range.startSeq || shadowed.end !== view.range.endSeq) continue
    // The span it lists is the span the complete cutoff surface held: a log-only
    // event added to the list, a node created after the cut, or a dropped node
    // makes the two disagree.
    const shadowedSeqs = summaryData.shadowedSeqs
    if (!Array.isArray(shadowedSeqs) || shadowedSeqs.length !== span.length) continue
    if (shadowedSeqs.some((seq, index) => seq !== span[index])) continue
    // One of the approved candidate routes wrote it, never a third model.
    if (typeof summaryData.provider !== 'string' || typeof summaryData.model !== 'string') continue
    if (!approved.some(route => route.provider === summaryData.provider && route.model === summaryData.model)) continue
    // The replacement this summary drove is the event immediately after it: the
    // adjacency is contractual, so anything between them means the summary was
    // never committed as the engine commits one.
    const replacement = events[events.indexOf(summary) + 1]
    if (replacement === undefined || replacement.type !== 'user/message' || replacement.seq !== summary.seq + 1) continue
    // Its sources are the opening marker, the summary and exactly that span, in
    // that order — the surface facts ride on the event, not its message.
    const sourced = replacement.sourceEventSeqs ?? []
    if (sourced.length !== span.length + 2) continue
    if (sourced[0] !== start.seq || sourced[1] !== summary.seq) continue
    if (sourced.slice(2).some((seq, index) => seq !== span[index])) continue
    const surfaceOp = replacement.surfaceOp
    if (surfaceOp === undefined || typeof surfaceOp !== 'object' || surfaceOp.op !== 'replace') continue
    if (surfaceOp.startSeq !== view.range.startSeq || surfaceOp.endSeq !== view.range.endSeq) continue
    const candidate = { compactionId: startData.compactionId, startSeq: start.seq, endSeq: end.seq }
    if (claimed !== undefined) return undefined
    claimed = candidate
  }
  return claimed
}

/**
 * Whether the original medium really holds the transaction a committed label
 * names: the complete transaction, at the offsets and id the label records. A
 * label whose transaction the medium does not hold never stands in for the
 * migration it names.
 */
export function committedMigrationProven(
  source: RouteTransactionSource,
  view: MemberRouteAttemptView,
): boolean {
  if (view.phase !== 'migration' || view.status !== 'committed' || view.migration === undefined) return false
  const transaction = migrationTransactionOf(source, view)
  return transaction !== undefined
    && transaction.compactionId === view.migration.compactionId
    && transaction.startSeq === view.migration.startSeq
    && transaction.endSeq === view.migration.endSeq
}

/** How the turn this attempt belonged to durably ended, from the original Session. */
export function durableTurnOutcome(session: { ownEvents(): readonly { readonly type: string; readonly data: unknown }[] }, turn: number): string | undefined {
  for (const event of session.ownEvents()) {
    if (event.type !== 'turn/end') continue
    const data = event.data as { readonly turn?: unknown; readonly reason?: { readonly kind?: unknown } }
    if (data.turn !== turn) continue
    return typeof data.reason?.kind === 'string' ? data.reason.kind : undefined
  }
  return undefined
}

/** The diagnostic for an unprovable admission: the durable failure its turn ended with. */
export function durableFailureDetail(
  session: { ownEvents(): readonly { readonly type: string; readonly data: unknown }[] },
  view: MemberRouteAttemptView,
  fallback: string,
): string {
  for (const event of session.ownEvents()) {
    if (event.type !== 'turn/end') continue
    const data = event.data as { readonly turn?: unknown; readonly reason?: { readonly kind?: unknown; readonly error?: { readonly message?: unknown } } }
    if (data.turn !== view.turn || data.reason?.kind !== 'error') continue
    const message = data.reason.error?.message
    return typeof message === 'string' && message !== ''
      ? `${fallback}: the turn failed with '${message}', so the Session stays stopped for explicit recovery`
      : `${fallback}; the Session stays stopped for explicit recovery`
  }
  return `${fallback}; the Session stays stopped for explicit recovery`
}

/** The newest attempt of this Session generation the fold holds prepared but never closed. */
export function deriveUnresolvedAttempt(attempts: readonly MemberRouteAttemptView[], sessionId: SessionId): MemberRouteAttemptView | undefined {
  let unresolved: MemberRouteAttemptView | undefined
  for (const view of attempts) {
    if (view.attempt.sessionId !== sessionId || view.status !== 'prepared') continue
    unresolved = view
  }
  return unresolved
}

/** The observable state of one Member's admission gate; the projection consumes it read-only. */
export interface MemberRouteAdmissionState {
  /** A route migration (or other safe preparation) is running for this Member. */
  preparing(): boolean
  /** The pause this Member's new normal still owes, with the diagnostic and the proven effect verdict. */
  paused(): MemberRoutePause | undefined
  /** The route of the last real ordinary request proven from the durable header. */
  lastActual(): AgentTeamModelSelection | null
  /** The version the last proven request was prepared under; undefined when none is associated yet. */
  appliedVersion(): number | undefined
  /** Complete the durable claims a dead process left open, or stop over them. */
  reconcile(): Promise<void>
  /** Re-decide the pause this Member owes from the original medium: a read only, no record written. */
  refreshPause(): Promise<void>
}

/**
 * Install the admission gate on one Member Agent's scoped context.
 *
 * Register after `installModelSelection` and `installMemberCompaction` so the
 * gate's prepended listeners run first in their waterfalls: the freeze and the
 * migration decision happen before the budget preparation, and the post-checks
 * see the final resolved configuration.
 */
export function installRouteAdmission(
  ctx: Context,
  agent: Agent,
  selection: ModelSelectionRef,
  deps: MemberRouteAdmissionDeps,
): MemberRouteAdmissionState {
  let claimed: readonly UserMessage[] = []
  let preparingNow = false
  /** The step's assembled prompt, captured for the final normal's input re-verification. */
  let assembledPrompt: PromptAssembly | undefined
  /** The attempt the next admitted request associates with; one association each. */
  let associationTarget: RouteAttemptRef | undefined
  /** The session offset the associated attempt cut at: a settlement before it predates this admission. */
  let associationCutoff = 0
  /** The logical turn and step the opened attempt belongs to. */
  let admissionTurn = 0
  let admissionStep = 0
  /** Live streams of this Agent, by runtime attempt id. */
  const liveStreams = new Map<string, { readonly turn: number; readonly step: number; readonly attemptId?: string; readonly cutoff?: number; readonly failure?: string }>()
  /** This gate's own association chains, so the next admission can wait for them (§17.3). */
  const gateWriters = new Set<Promise<unknown>>()
  /** Admissions whose final outcome was a recorded failure and never recovered. */
  const unresolvedFailures = new Map<string, string>()
  /** Waterfalls this gate is inside: a nested auxiliary call is no admission. */
  let admissionDepth = 0
  const associatedAttempts = new Set<string>()
  /** What the original medium proved about the newest pause; `unverified` until a read decides it. */
  let pausedEffect: RoutePauseEffect = 'unverified'
/** A latched Session stops every new normal until explicit recovery (§17.3). */
  let latchedDetail: string | undefined

  /**
   * The pause the fold still owes, read fresh on every call: the gate holds no
   * pause of its own, so a record written by another process, a cold claim or a
   * resumed generation is read exactly as this one is (§18.9). A newer target
   * supersedes only a pause whose own durable verdict proves its request was
   * never dispatched, or one the original medium proves sent nothing; anything
   * unproven keeps blocking.
   */
  const currentPause = (): MemberRoutePause | undefined => {
    const fact = derivePausedFact(deps.attempts())
    if (fact === undefined) {
      // A pause this process observed but could not record (a refused put) keeps
      // blocking: no record means no order to compare, and a missing order never
      // releases anything.
      // A prepared migration is a durable fact that outranks a latch: the
      // projection reads its own `commit-uncertain` verdict for it, so the latch
      // does not stand in for that answer.
      const preparedMigration = deps.attempts().some(view => view.attempt.sessionId === agent.session.id
        && view.phase === 'migration' && view.status === 'prepared')
      if (latchedDetail !== undefined && !preparedMigration) return { detail: latchedDetail, effectState: 'unknown' }
      return undefined
    }
    const { version } = deps.target()
    if (pauseSuperseded(fact, version, deps.targetAcceptedSequence?.(), pausedEffect === 'none')) return undefined
    const effectState: RoutePauseEffect = fact.dispatched === false
      ? 'none'
      : fact.dispatched === true
        ? 'unknown'
        : pausedEffect
    // The process-local latch is diagnostic only: it adds a line to the durable
    // diagnostic and never blocks on its own, because the durable record (or the
    // prepared attempt it left behind) is the guard a reader can check.
    return { detail: latchedDetail === undefined ? fact.detail : `${fact.detail} (${latchedDetail})`, effectState }
  }

  /**
   * The lifecycle-owner half of one admission-scoped guard (§18.10): the same
   * activation-lease predicate the cold path and the Host run, so a live
   * admission and a cold one can never disagree about who owns this Member: no
   * handle fallback, and a dead scope is not a binding. It carries no freeze,
   * because before one is read there is nothing frozen to have moved — which is
   * also what makes it the right check for a capture step, whose own step has
   * not frozen anything yet.
   */
  const lifecycleStop = (): MemberRouteAdmissionStop | undefined => {
    if (deps.retired()) return new MemberRouteAdmissionStop({ kind: 'member-retired' })
    if (!activationLeaseHeld({
      accepting: deps.accepting(),
      enabled: deps.memberState() === 'enabled',
      sessionBinding: deps.sessionBinding(),
      capturedSessionId: agent.session.id,
      capturedAgent: agent,
      capturedScopeAlive: deps.scopeAlive(agent),
      liveAgent: deps.liveAgent(),
    })) return new MemberRouteAdmissionStop({ kind: 'member-retired' })
    return undefined
  }

  /**
   * One admission-scoped guard (§18.10): the frozen facts this admission may
   * still act on, checked before an effect starts and after either settle
   * branch. The order is the ruling's — this payload's cancellation first (the
   * Harness's own cancel classification owns its outcome), then the lifecycle
   * owner, then the frozen target and route — so a wake that lost its owner
   * never buys a successor effect.
   */
  const admissionGuard = (freeze: RouteAdmissionFreeze | undefined, signal: AbortSignal): RouteAdmissionGuard => {
    const frozenStop = (): MemberRouteAdmissionStop | undefined => {
      // Before the freeze is read there is nothing frozen to have moved: the
      // owner half alone decides this early window.
      if (freeze === undefined) return undefined
      const fresh = deps.target()
      if (fresh.version !== freeze.targetVersion) {
        return new MemberRouteAdmissionStop({ kind: 'target-version-changed', fromVersion: freeze.targetVersion, toVersion: fresh.version })
      }
      const resolved = resolvedRoute(fresh.intent)
      if (!sameSelection(resolved, freeze.route)) {
        return new MemberRouteAdmissionStop({
          kind: 'route-diverged',
          detail: `the admission's resolved route moved while it was preparing (froze '${freeze.route.provider}/${freeze.route.model}', now '${resolved.provider}/${resolved.model}')`,
        })
      }
      return undefined
    }
    const check = (): MemberRouteAdmissionStop | undefined => {
      if (signal.aborted) signal.throwIfAborted()
      return lifecycleStop() ?? frozenStop()
    }
    return {
      check,
      effect: async work => {
        // One shape for every scope: the same lazy start, the same recheck after
        // either settle branch, the same current-disposition-first order.
        const step = await guarded({ kind: 'admission', check }, work)
        if (step.revoked) throw new Error('unreachable: an admission scope never revokes silently')
        return step.value
      },
    }
  }

  /** The attempt id derived from the durable facts that name one attempt. */
  const attemptIdFor = (sessionId: SessionId, targetVersion: number, route: AgentTeamModelSelection, cutoffSeq: number): string =>
    `attempt:${sessionId}:${targetVersion}:${route.provider}/${route.model}:${cutoffSeq}`

  /**
   * The original medium of one Member Session as the proof's source, read
   * through the Team's single stored-Session seam (§18.9). Every proof the gate
   * runs — the live commit, the cold claim, the reused label — starts here, so
   * all three read the same bytes through the same seam.
   *
   * The scope is passed down, not wrapped around the whole call (§18.11): the
   * read is rechecked the moment it settles, and the message interpreters are
   * read only after that check, so a cancelled or revoked caller never touches
   * a projection service its owner may already have unloaded.
   *
   * The result tells the two exits apart: a read the seam refused carries the
   * reader's own failure kind and detail, while a revoked owner carries none at
   * all — no caller may write a pause off a boolean.
   */
  const routeTransactionSource = async (
    scope: RouteAdmissionScope,
    sessionId: SessionId,
  ): Promise<RouteTransactionSourceResult> => {
    const read = await guarded(scope, () => deps.readStoredSession(sessionId))
    if (read.revoked) return { ok: false }
    if (!read.value.ok) {
      return { ok: false, reason: `the original medium read failed for session '${read.value.failure.sessionId}' (${read.value.failure.kind}: ${read.value.failure.detail})` }
    }
    const source = transactionSourceOf(sessionId, read.value, deps.messageProjections())
    return source === undefined
      ? { ok: false, reason: 'the original medium read carried no session to rebuild' }
      : { ok: true, source }
  }

  /**
   * Prove the compaction this call really committed, by the same canonical
   * criterion a cold reader uses (§18.9): the original medium is read explicitly
   * through the Team's stored-Session seam, the cutoff is rebuilt from that read
   * through the public constructor, and the span and both its cuts are proved on
   * the complete surface. A marker pair alone, or an append that never reached
   * the medium, never closes a migration.
   *
   * Each asynchronous step runs under the same scope — the read, and the proof
   * behind it (§18.11) — so the caller never consumes a value its owner has
   * withdrawn. A refused read reports the reader's own kind and detail, so the
   * diagnostic a pause records is the reader's, never a boolean standing in for
   * it (H5).
   */
  const proveMigrationTransaction = async (
    scope: RouteAdmissionScope,
    record: MemberRouteCommitRecord,
    sessionId: SessionId,
    view: { readonly attempt: RouteAttemptIdentity; readonly sessionCutoffSeq: number; readonly turn: number; readonly step: number; readonly range?: { readonly startSeq: number; readonly endSeq: number } | undefined },
  ): Promise<RouteMigrationProof> => {
    const loaded = await routeTransactionSource(scope, sessionId)
    if (!loaded.ok) return loaded.reason === undefined ? { proven: false } : { proven: false, reason: loaded.reason }
    // The proof itself is now pure computation with no await of its own, so the
    // guarded step around it rechecks the scope once — there is no inner Promise
    // layer left to bypass (§18.11).
    const proved = await guarded(scope, async () => migrationTransactionOf(loaded.source, {
      ...view,
      status: 'prepared',
      phase: 'migration',
    }))
    if (proved.revoked) return { proven: false }
    if (proved.value === undefined) return { proven: false, reason: 'the durable log holds no complete compaction transaction for this attempt' }
    return proved.value.compactionId === record.compactionId
      && proved.value.startSeq === record.startSeq
      && proved.value.endSeq === record.endSeq
      ? { proven: true }
      : { proven: false }
  }

  /**
   * A pause is a durable fact of the attempt; a refused write leaves it
   * unresolved. The guard the caller holds gates the write, and it decides again
   * after the put: a disposition that withdrew while the write ran publishes no
   * diagnostic and puts no input back (§18.11).
   *
   * `dispatched` is the call site's own fact, never a later guess: every caller
   * runs inside the `agent/request` waterfall, which the Harness settles before
   * it appends that request's header, so a failure thrown here proves no byte
   * left. The one attempt a record already paused cannot be rewritten (the write
   * requires `prepared`), so this verdict has to be decided at the only write
   * there is.
   */
  const pauseAdmission = async (attempt: RouteAttemptIdentity | undefined, stage: RoutePauseStage, detail: string, guard: RouteAdmissionGuard, signal: AbortSignal, dispatched: boolean | undefined): Promise<void> => {
    const stop = guard.check()
    if (stop !== undefined) throw stop
    if (attempt !== undefined) {
      try {
        await deps.records.paused(attempt, stage, detail, dispatched)
      } catch {
        // A refused pause has no record and therefore no order to compare: the
        // process-local latch keeps this Session stopped until an explicit
        // recovery, exactly as a durable record would, and a cold reconciliation
        // still claims the real marker pair.
        latchedDetail = detail
      }
    }
    const settled = guard.check()
    if (settled !== undefined) {
      restoreInput(claimed, signal)
      throw settled
    }
    deps.onPause(detail)
  }

/** Latch this Session after a route-writer failure; a refused pause leaves it unresolved. */
  const latchFromFailure = async (attempt: RouteAttemptRef | undefined, detail: string): Promise<void> => {
    latchedDetail = detail
    if (attempt !== undefined) {
      try {
        await deps.records.paused(attempt, 'commit-unknown', detail)
      } catch {
        // The prepared attempt stays unresolved; the local latch still stops
        // every new normal in this process.
      }
    }
  }

  /**
   * One route-writer chain belongs to this gate's own set and the Host's: a drain
   * waits for every chain that started, so a record the Session is about to trust
   * is never still in flight when a reader looks (§17).
   */
  const trackRouteChain = (chain: Promise<unknown>): void => {
    gateWriters.add(chain)
    void chain.then(
      () => { gateWriters.delete(chain) },
      () => { gateWriters.delete(chain) },
    )
    deps.trackWriter(chain)
  }

  /**
   * Put this admission's claimed input back on this Agent's own pending queue.
   *
   * Whether it may is a three-way split over why the admission is ending, not a
   * single cancellation test (M05-R1, input attribution): a cancelled admission
   * and one whose lifecycle owner withdrew both leave the inbox semantics to
   * whoever ended them — splicing would resurrect input the cancel already
   * disposed, or park input on a Session that is no longer this Member's — while
   * an admission that ends for its own reason (a moved target, a pause with its
   * own durable stop, an unprovable attempt) keeps its input pending so the next
   * legitimate turn carries it.
   *
   * The owner half is the same `lifecycleStop()` predicate the guard runs, not
   * the narrower retired-only test it used to be: a Member that stopped
   * accepting, lost its enabled state, or was re-bound to another Session is as
   * much a withdrawal as a retirement, and its input belongs to whoever ends it.
   */
  const restoreInput = (messages: readonly UserMessage[], signal: AbortSignal): void => {
    if (messages.length === 0 || signal.aborted || lifecycleStop() !== undefined) return
    agent.inbox.splice('next-turn', 0, 0, [...messages])
  }

  const resolvedRoute = (intent: AgentTeamModelSelection | null): AgentTeamModelSelection =>
    intent ?? deps.hostDefault()

  /**
   * The disposition one capture step publishes under (§18.11): the
   * cancellation of the step doing the publishing and the current lifecycle
   * owner — never a previous request's guard. A retained signal or a frozen
   * selection from an earlier turn would misjudge a later one (the Harness
   * assembles, then runs pre-step, then the request, and each of those carries
   * its own signal), and before this step's request there is no freeze to have
   * moved, so the owner half alone decides. A step whose owner withdrew
   * publishes nothing: what it captured belongs to a wake that no longer
   * exists.
   */
  const captureStop = (signal: AbortSignal | undefined): MemberRouteAdmissionStop | undefined => {
    if (signal?.aborted === true) signal.throwIfAborted()
    return lifecycleStop()
  }

  // Prepend: capture the claimed input so a stopped admission can put it back.
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    const stop = captureStop(payload.signal)
    if (stop !== undefined) throw stop
    claimed = decision.kind === 'enter' ? decision.messages : []
    return decision
  }, { prepend: true })

  // Capture the assembled prompt so the final normal's metered input covers
  // the system prompt this step actually rendered.
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const assembled = await next()
    const stop = captureStop(context.signal)
    if (stop !== undefined) throw stop
    assembledPrompt = assembled
    return assembled
  }, { prepend: true })

  ctx.on('agent/request', async (payload, next) => {
    // Only the outermost request of a step is an ordinary normal.
    const outermost = admissionDepth === 0
    // Before this admission's freeze exists, the owner it may act for is only
    // this payload's cancellation and the lifecycle owner; the full guard joins
    // once the frozen target and route are read.
    let guard = admissionGuard(undefined, payload.signal)
    // A paused Session admits no new normal: the input goes back to the
    // pending Inbox and the step stops before any preparation runs.
    const owedPause = currentPause()
    if (owedPause !== undefined) {
      restoreInput(claimed, payload.signal)
      throw new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail: owedPause.detail })
    }
    // §17.3: a new normal never walks past this gate's own unsettled writer. The
    // wait is bounded by this admission's cancellation and spans only this gate.
    while (gateWriters.size > 0 && !payload.signal.aborted && !deps.retired()) {
      // The wait is interruptible: a cancelled admission must reach idle even
      // while a predecessor's writer is still holding a real flush.
      const settled = Promise.allSettled([...gateWriters])
      let onAbort: (() => void) | undefined
      const cancelled = new Promise<'cancelled'>(resolve => {
        if (payload.signal.aborted) { resolve('cancelled'); return }
        onAbort = () => { resolve('cancelled') }
        payload.signal.addEventListener('abort', onAbort)
      })
      try {
        await Promise.race([settled, cancelled])
      } finally {
        // The listener answers this race and nothing else: a wait that ended
        // because its own writers settled leaves no listener behind on a signal
        // that outlives the wake that added it (§18.11).
        if (onAbort !== undefined) payload.signal.removeEventListener('abort', onAbort)
      }
      // The wait settled — by this gate's writers or by this payload's
      // cancellation — and either way the same guard that decides the exit below
      // decides the next wait, so a cancellation or a lost owner never buys a
      // second loop over writers it no longer owns (§18.11).
      if (payload.signal.aborted) payload.signal.throwIfAborted()
      const waited = guard.check()
      if (waited !== undefined) throw waited
    }
    // The race settled: this continuation is rechecked before it derives
    // anything — a cancellation or a lost owner stops it here rather than
    // letting it read the fold and start a pause (§18.11).
    if (payload.signal.aborted) payload.signal.throwIfAborted()
    const raced = guard.check()
    if (raced !== undefined) throw raced
    // §17.3: an unclosed admission is a durable guard, not a process-local flag:
    // every writer that could have closed it has settled, so a prepared attempt
    // is unresolved and the next normal must not walk past it. What a cancelled
    // turn proves is read from its own request's facts, never from the turn's
    // ending label.
    const unresolved = deriveUnresolvedAttempt(deps.attempts(), agent.session.id)
    // An unclosed admission is a guard, not a flag: whatever ended its turn, the
    // next normal waits for a durable close. A cancelled admission that provably
    // sent nothing is closed by its own stopped record below, so it is not
    // unresolved any more; one that reached the adapter stays prepared until its
    // outcome is proven or explicitly recovered.
    // An associated label this Session cannot prove is the same unknown: it is not
    // ignored, and the admission it names is not skipped over. The last route a
    // proven request really ran on stays the durable actual; the unprovable one
    // pauses the Session with its identity named.
    const unprovenLabel = deps.attempts().find(view => view.attempt.sessionId === agent.session.id
      && view.status === 'associated' && !associatedProven(agent.session, view))
    if (unprovenLabel !== undefined) {
      const detail = `the route association '${unprovenLabel.attempt.attemptId}' cannot be proven on this Session; the Session stays stopped for explicit recovery`
      await pauseAdmission(unprovenLabel.attempt, 'commit-unknown', detail, guard, payload.signal, undefined)
      restoreInput(claimed, payload.signal)
      throw new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail })
    }
    if (unresolved !== undefined) {
      restoreInput(claimed, payload.signal)
      throw new MemberRouteAdmissionStop({
        kind: 'migration-unsafe',
        detail: durableFailureDetail(agent.session, unresolved, `the route admission '${unresolved.attempt.attemptId}' was prepared and never closed, so the Session stays stopped for explicit recovery`),
      })
    }
    if (deps.retired()) {
      // A retired Member (or a gate whose live binding moved to a successor)
      // stops here instead of preparing: continuing would send a request the
      // lifecycle has already withdrawn. The input belongs to the canceller or
      // the successor, so nothing is re-spliced and no pause is written.
      throw new MemberRouteAdmissionStop({ kind: 'member-retired' })
    }
    // Freeze per admission from the durable facts: one request, one snapshot.
    // The freeze also binds this step's assembled selection — the immutable
    // snapshot the prompt was actually built under — so a target that changed
    // between assembly and admission is stopped before any migration work
    // runs, instead of being caught only after the work is done.
    const { intent, version } = deps.target()
    const frozen: MemberRouteFrozen = { targetVersion: version, route: resolvedRoute(intent) }
    const assembled = selection.assembled === undefined
      ? undefined
      : {
        provider: selection.assembled.provider,
        model: selection.assembled.model,
        ...(selection.assembled.reasoningEffort === undefined ? {} : { reasoningEffort: selection.assembled.reasoningEffort }),
      }
    // Every asynchronous step from here on runs through one admission-scoped
    // guard (§18.10): the freeze is captured once, and the work — the reuse
    // read, the migration engine and its barrier, the original-medium read and
    // the proof behind it — is rechecked against it before it starts and after
    // either settle branch. `stopOnFrozenChange` survives as the guard's frozen
    // half, which is all it ever was: the cancellation and lifecycle-owner
    // halves are what the previous shape was missing.
    guard = admissionGuard({
      memberId: deps.memberId, agent, sessionId: agent.session.id, targetVersion: version, route: frozen.route,
    }, payload.signal)
    const stopOnFrozenChange = (): MemberRouteAdmissionStop | undefined => guard.check()

    /**
     * Classify one caught failure for a caller that was about to write a record
     * (§18.11): the current disposition outranks an older exception, so a stop
     * this gate (or the payload's own cancellation) already produced propagates
     * unchanged, and only a failure whose owner still holds is classified by its
     * real stage. A `MemberRouteAdmissionStop` must never be relabelled as a
     * barrier, summary or capacity failure (U5/U6).
     */
    const classifyCaught = (error: unknown): MemberRouteAdmissionStop | Error => {
      if (error instanceof MemberRouteAdmissionStop) return error
      if (payload.signal.aborted) payload.signal.throwIfAborted()
      // The full guard, not the narrower stop/abort/retired triple: a lost
      // lifecycle owner, a moved binding or a changed frozen fact outranks an
      // older exception, so a stale failure is never classified under a wake
      // that no longer owns anything.
      const stop = guard.check()
      if (stop !== undefined) return stop
      return error instanceof Error ? error : new Error(String(error))
    }
    if (assembled !== undefined && !sameSelection(assembled, frozen.route)) {
      // The prompt above this request was assembled under another selection:
      // sending would pair the frozen route with a stale assembly. The input
      // stays pending; the next turn assembles under the frozen target.
      restoreInput(claimed, payload.signal)
      throw new MemberRouteAdmissionStop({
        kind: 'route-diverged',
        detail: `the step's assembly captured '${assembled.provider}/${assembled.model}' while the admission froze '${frozen.route.provider}/${frozen.route.model}'`,
      })
    }
    const early = stopOnFrozenChange()
    if (early !== undefined) {
      // A new target version (or a moved inherited route) makes any prior
      // migration's committed compaction inapplicable: the next route change
      // needs its own migration summary, which the derived version below
      // decides.
      restoreInput(claimed, payload.signal)
      throw early
    }
    // Route change against the durable actual: migrate safely first. A forced
    // migration summarizing the paired range is the only path; without one the
    // Session pauses instead of switching models directly. The trigger reads
    // provider/model only — an effort-only change is not a route change.
    // A prepared attempt claims effects only after the cut it opens with.
    const cutoffSeq = agent.session.seq
    admissionTurn = payload.turn
    admissionStep = payload.step
    const actual = durableActualRoute(agent, deps.attempts())
    // Only a route change migrates, and its attempt opens before its effect. A
    // route change whose migration ALREADY committed for this from/to pair is not
    // a new one: the next normal runs on the committed route while the durable
    // actual still names the pre-migration request (a summary appends no header),
    // and a second attempt there would never close.
    const reusable = actual === null ? undefined : deriveReusableMigration(deps.attempts(), agent.session.id, actual, frozen.route)
    // A committed label the original medium cannot prove is unknown, and unknown
    // never re-runs a migration to paper over itself (§13–17): the Session pauses
    // with the label named, its input kept, and zero sends. The same predicate
    // the live commit and the cold claim consume proves the label it reuses.
    if (reusable !== undefined) {
      // The reuse read and the proof behind it are guarded steps, not one wrapped
      // promise: each await is rechecked when it settles and before a projection
      // is touched, so a cancellation that lands while the original medium is
      // being read stops this admission before it can write anything — no
      // successor prepared record, no re-migrated summary (§18.10/§18.11, H6/U1).
      const loaded = await routeTransactionSource({ kind: 'admission', check: guard.check }, agent.session.id)
      if (!loaded.ok && loaded.reason !== undefined) {
        const detail = `the committed migration this route change reuses cannot be read from this Session's durable log (${loaded.reason}); the Session pauses for explicit recovery instead of re-running a summary`
        await pauseAdmission(reusable.attempt, 'commit-unknown', detail, guard, payload.signal, undefined)
        restoreInput(claimed, payload.signal)
        throw new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail })
      }
      // The read settled under a valid owner: the failure it reports is a real
      // one, classified before anything is written for it.
      const stop = guard.check()
      if (stop !== undefined) {
        restoreInput(claimed, payload.signal)
        throw stop
      }
      const proven = loaded.ok && committedMigrationProven(loaded.source, reusable)
      if (!proven) {
        const detail = `the committed migration this route change reuses cannot be proven on this Session (transaction '${reusable.migration?.compactionId ?? 'unnamed'}' is not on its durable log); the Session pauses for explicit recovery instead of re-running a summary`
        await pauseAdmission(reusable.attempt, 'commit-unknown', detail, guard, payload.signal, undefined)
        restoreInput(claimed, payload.signal)
        throw new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail })
      }
    }
    const reusableMigration = reusable
    const migrating = actual !== null && !sameRoute(actual, frozen.route) && reusableMigration === undefined
    let openedAttempt: RouteAttemptIdentity | undefined
    const attempt: RouteAttemptIdentity = {
      attemptId: attemptIdFor(agent.session.id, frozen.targetVersion, frozen.route, cutoffSeq),
      sessionId: agent.session.id,
      targetVersion: frozen.targetVersion,
      ...(frozen.targetVersion === 0 ? {} : { receiptRef: deps.targetReceiptRef() }),
      intent,
      route: frozen.route,
      ...(actual === null ? {} : { fromRoute: actual }),
    }
    // The safe range is selected before anything is written or run: neither the
    // measurement nor the range choice is an external effect, and a cold reader
    // of this attempt needs the range it claimed to find the exact transaction.
    const alreadyCommitted = reusableMigration !== undefined
    const engineForMigration = deps.engineFor()
    const engineCtx = engineForMigration === undefined ? undefined : (engineForMigration as { ctx?: Context }).ctx
    const meter = engineCtx !== undefined && engineCtx.get('tokenMeter') !== undefined
      ? engineCtx.get('tokenMeter')!
      : ctx.get('tokenMeter')
    let selectedRange: { readonly start: SessionSeq; readonly end: SessionSeq } | null | undefined
    if (migrating && meter !== undefined) {
      const measurement = meter.measure(agent.session, agent.session.requestHeader())
      selectedRange = selectRouteMigrationRange(agent.session, measurement)
    }
    // One `finally` covers the whole period this flag stands for (M05-R4): the
    // prepared write, the recheck that follows it, and the migration machinery
    // itself. A stop raised between the set and the machinery — a refused write,
    // a target that moved or an owner that withdrew — is an ended preparation,
    // not an in-flight one, and the projection must read it that way. Splitting
    // the reset across the inner writes left exactly those exits reporting a
    // Session still preparing. The flag stands only for a migrating admission:
    // a route change whose migration already committed runs the same machinery
    // as a reuse, never as a fresh preparation.
    try {
      if (migrating) {
        openedAttempt = attempt
        preparingNow = true
        try {
          await deps.records.prepared({
            attempt,
            phase: 'migration',
            sessionCutoffSeq: cutoffSeq,
            turn: admissionTurn,
            step: admissionStep,
            ...(selectedRange === null || selectedRange === undefined ? {} : { range: { startSeq: Number(selectedRange.start), endSeq: Number(selectedRange.end) } }),
            pendingMessageIds: claimed.map(message => message.id),
          })
        } catch (error) {
          const failure = classifyCaught(error)
          if (failure instanceof MemberRouteAdmissionStop) throw failure
          const detail = `the route attempt could not be recorded as prepared (${failure.message}); the Session pauses`
          await pauseAdmission(undefined, 'commit-unknown', detail, guard, payload.signal, undefined)
          restoreInput(claimed, payload.signal)
          throw new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail })
        }
        // The write landed and this caller is being told: the association it
        // arms is a successor of that write, so the guard decides again before
        // anything is armed for it (§18.11). A target that moved or an owner
        // that withdrew while the record was being written buys no successor
        // state — the prepared record stays the unresolved guard it already is.
        const armedStop = guard.check()
        if (armedStop !== undefined) {
          restoreInput(claimed, payload.signal)
          throw armedStop
        }
        associationTarget = attempt
      }
      if (actual !== null && !sameRoute(actual, frozen.route)) {
        const stopBeforeEffect = (stage: RoutePauseStage, detail: string): never => {
          // The attempt is prepared and no effect ran: the pause is the durable
          // terminal fact of this attempt, and the input stays pending.
          throw Object.assign(new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail }), { attempt })
        }
        try {
          const engine = engineForMigration
          if (meter === undefined) {
            const detail = 'the token meter is unavailable; the migration capacity cannot be metered'
            await pauseAdmission(attempt, 'capacity-unknown', detail, guard, payload.signal, false)
            restoreInput(claimed, payload.signal)
            throw stopBeforeEffect('capacity-unknown', detail)
          }
          // The range was selected before this attempt was written; a migration
          // that found none pauses with a durable identity of its own, because the
          // prepared record already exists.
          const range = alreadyCommitted ? null : (selectedRange ?? null)
          if (!alreadyCommitted && (engine === undefined || range === null || !routeMigrationRangeSafe(agent.session, range))) {
            const detail = engine === undefined
              ? 'no compaction engine is mounted for the route migration'
              : range === null ? 'no safe compactable history range exists for the route migration' : 'the selected migration range is not a balanced replacement target'
            await pauseAdmission(attempt, 'summary-failed', detail, guard, payload.signal, false)
            restoreInput(claimed, payload.signal)
            throw stopBeforeEffect('summary-failed', detail)
          }
          // Build the ordered approved candidates for the migration summary:
          // the approved new route first, the still-approved old actual route as
          // the only fallback. The engine's summarize override meters the actual
          // envelope it receives and picks the first candidate whose window
          // fits; unknown capacity routes are excluded before the call.
          const candidates: { route: AgentTeamModelSelection; contextWindow: number }[] = []
          for (const route of [frozen.route, actual]) {
            // The capacity lookup awaited: the frozen target may have moved, the
            // payload may have been cancelled, or the binding may have left while
            // it ran — a summary armed for any of those must not go out.
            const capacity = await guard.effect(() => deps.routeCapacity(route, payload.signal))
            if (capacity.known && capacity.contextWindow !== undefined) {
              candidates.push({ route, contextWindow: capacity.contextWindow })
            }
          }
          if (!alreadyCommitted) {
            engine!.setMigrationCandidates(candidates)
            try {
              // The engine call and the durability barrier that follows are both
              // guarded effects: each is rechecked when it settles, before the
              // next step may start.
              const compacted = await guard.effect(() => engine!.compactRegion(range!.start, range!.end, agent, payload.signal))
              const commit: MemberRouteCommitRecord = {
                compactionId: compacted.compactionId,
                startSeq: compacted.startSeq,
                endSeq: compacted.endSeq,
                flushParticipated: false,
              }
              // The append is not the commit: the barrier decides, and only a
              // barrier a real persistence listener joined is durable proof. A
              // flush that answers `false` has no listener — recording a commit
              // on it would claim durability nothing witnessed.
              let barrier: boolean
              try {
                barrier = await guard.effect(() => ctx.sessions.flush(agent.session))
              } catch (error) {
                const failure = classifyCaught(error)
                if (failure instanceof MemberRouteAdmissionStop) throw failure
                const detail = `the migration commit's durability barrier failed (${failure.message}); the Session pauses instead of assuming the commit`
                await pauseAdmission(attempt, 'commit-unknown', detail, guard, payload.signal, undefined)
                restoreInput(claimed, payload.signal)
                throw new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail })
              }
              if (barrier === false) {
                const detail = 'no persistence listener joined the migration commit\'s barrier; the commit is not durable and the Session pauses'
                await pauseAdmission(attempt, 'commit-unknown', detail, guard, payload.signal, undefined)
                restoreInput(claimed, payload.signal)
                throw new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail })
              }
              // The durable medium owns the transaction facts: read it explicitly
              // and prove the complete transaction on the cutoff it rebuilt —
              // span, both tool-pairing cuts, summary list, adjacency — before
              // anything is recorded. The read and the proof behind it are one
              // guarded effect, so a cancellation that lands while the medium is
              // being read stops this admission before the ledger write instead
              // of committing under a stale wake (§18.10, H1).
              const proof = await proveMigrationTransaction({ kind: 'admission', check: guard.check }, commit, agent.session.id, {
                attempt,
                sessionCutoffSeq: cutoffSeq,
                turn: admissionTurn,
                step: admissionStep,
                ...(selectedRange === null || selectedRange === undefined ? {} : { range: { startSeq: Number(selectedRange.start), endSeq: Number(selectedRange.end) } }),
              })
              // The failure is classified before anything is written for it: a
              // cancellation or a lost owner outranks a late proof failure, and a
              // frozen fact that moved outranks it too, so no stale
              // proof-failure pause is written over either (§18.10, H3/H4).
              if (!proof.proven) {
                const stop = guard.check()
                if (stop !== undefined) {
                  restoreInput(claimed, payload.signal)
                  throw stop
                }
                const detail = proof.reason === undefined
                  ? `the migration's transaction (seq ${commit.startSeq}–${commit.endSeq}) is not this Session's compaction transaction; the Session pauses instead of recording an unproven commit`
                  : `the migration's transaction (seq ${commit.startSeq}–${commit.endSeq}) cannot be read from this Session's durable log (${proof.reason}); the Session pauses instead of recording an unproven commit`
                await pauseAdmission(attempt, 'commit-unknown', detail, guard, payload.signal, undefined)
                restoreInput(claimed, payload.signal)
                throw new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail })
              }
              // The completion is durable only now, in the ledger.
              try {
                await deps.records.committed(attempt, { ...commit, flushParticipated: true })
              } catch (error) {
                const failure = classifyCaught(error)
                if (failure instanceof MemberRouteAdmissionStop) throw failure
                const detail = `the migration commit could not be recorded (${failure.message}); the attempt stays unresolved and the Session pauses`
                await pauseAdmission(attempt, 'commit-unknown', detail, guard, payload.signal, undefined)
                restoreInput(claimed, payload.signal)
                throw new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail })
              }
              // The commit landed and this caller is being told: the association,
              // the input restoration and the turn this continuation ends are all
              // successors of that write, so the guard decides again first
              // (§18.11). A target that moved or an owner that withdrew while the
              // record was written closes nothing of its own.
              const committedStop = guard.check()
              if (committedStop !== undefined) {
                restoreInput(claimed, payload.signal)
                throw committedStop
              }
              associationTarget = attempt
              // Assembly–admission consistency (S03): the prompt was built for the
              // pre-migration route, so this admission ends and the next turn
              // re-assembles on the migrated surface under the durable target.
              restoreInput(claimed, payload.signal)
              throw new MemberRouteAdmissionStop({ kind: 'route-diverged' })
            } finally {
              // The approved candidates arm exactly this one compaction call —
              // its summary retries included — and must outlive nothing: a call
              // that fails, is cancelled, or ends without a completed send drops
              // them here, so no later ordinary compaction inherits a migration's
              // approved routes or falls back through them.
              engine!.clearMigrationCandidates()
            }
          }
          if (associationTarget === undefined) {
            // The migration this route change needs already committed under this
            // version (the fold says so): the request admitted below associates
            // with that committed attempt, by its own header position.
            const committedAttempt = deps.attempts().find(view => view.status === 'committed'
              && view.attempt.sessionId === agent.session.id && view.attempt.targetVersion === frozen.targetVersion)
            if (committedAttempt !== undefined) associationTarget = committedAttempt.attempt
          }
          // alreadyCommitted: the assembly ran on the migrated surface (the
          // summary checkpoint is a surface node), so the assembled selection
          // matches the frozen route — the admission proceeds normally.
        } catch (error) {
          // A migration engine failure (throw / reject / invalid summary) pauses
          // this Session's new normal with its diagnostic — the input stays
          // pending, the accepted target is not rolled back, and nothing retries.
          // A cancelled or retiring admission is not a migration failure: the
          // canceller owns the inbox semantics, and the pause must not leak to
          // the successor as a stale diagnostic.
          if (!(error instanceof MemberRouteAdmissionStop) && !payload.signal.aborted && !deps.retired()) {
            const detail = error instanceof Error ? error.message : String(error)
            await pauseAdmission(openedAttempt, 'summary-failed', detail, guard, payload.signal, false)
            restoreInput(claimed, payload.signal)
          }
          throw error
        }
      }
    } finally {
      if (migrating) preparingNow = false
    }
    const late = stopOnFrozenChange()
    if (late !== undefined) {
      restoreInput(claimed, payload.signal)
      throw late
    }
    // Durable before the header this call appends. A migrating admission
    // already opened its attempt above; a nested auxiliary call opens nothing.
    if (outermost && !migrating) {
      // The phase names the route this request carries: a frozen route whose
      // migration already committed is that route, even while the durable actual
      // still reads the pre-migration request — effort-only would claim an
      // already-applied change.
      const phase: 'first' | 'same' | 'effort-only' = actual === null
        ? 'first'
        : sameSelection(actual, frozen.route) || reusableMigration !== undefined
          ? 'same'
          : 'effort-only'
      try {
        await deps.records.prepared({
          attempt, phase, sessionCutoffSeq: cutoffSeq, turn: admissionTurn, step: admissionStep,
          pendingMessageIds: claimed.map(message => message.id),
        })
      } catch (error) {
        const failure = classifyCaught(error)
        if (failure instanceof MemberRouteAdmissionStop) throw failure
        const detail = `the route attempt could not be recorded as prepared (${failure.message}); the Session pauses`
        await pauseAdmission(undefined, 'commit-unknown', detail, guard, payload.signal, undefined)
        restoreInput(claimed, payload.signal)
        throw new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail })
      }
      // The ordinary write landed and this caller is being told: the
      // association, its cutoff and the attempt the downstream failure branch
      // would name are successors of that write, so the guard decides again
      // before anything is armed for it (§18.11). An owner that withdrew while
      // the record was written arms nothing for the request that follows.
      const openedStop = guard.check()
      if (openedStop !== undefined) {
        restoreInput(claimed, payload.signal)
        throw openedStop
      }
      associationTarget = attempt
      associationCutoff = cutoffSeq
      openedAttempt = attempt
    }
    let resolved: LlmCallConfig
    // The waterfall below is where an auxiliary call re-enters this gate: the
    // depth is held for the whole of it and released either way.
    admissionDepth += 1
    try {
      // The waterfall is this admission's own continuation, not an already
      // started writer, so it runs under the guard: a cancellation, a lost owner
      // or a moved frozen fact outranks whatever it returns (§18.11).
      resolved = await guard.effect(() => next())
    } catch (error) {
      // A budget-preparation failure is an admission-safety failure, not a
      // transient runtime error: the Session's new normal pauses with the
      // diagnostic and the input stays pending, exactly like a migration
      // failure. This continuation's own disposition is classified first, so a
      // stop or a cancellation is never relabelled as a capacity failure
      // (§18.11, U6).
      const failure = classifyCaught(error)
      if (failure instanceof MemberRouteAdmissionStop) throw failure
      await pauseAdmission(openedAttempt, 'normal-capacity', failure.message, guard, payload.signal, false)
      restoreInput(claimed, payload.signal)
      throw failure
    } finally {
      admissionDepth -= 1
    }
    // Final normal re-verification (S10/S12/S13): the request that actually
    // goes out is checked against the frozen route's live capacity itself —
    // unknown capacity fails closed here, independent of the proactive
    // compaction pressure switch, and the metered final input (system prompt,
    // tools, offered input, attachment projections) plus the output reserve
    // must fit the window.
    // The final capacity lookup is this admission's own continuation, so it runs
    // under the guard like every other effect — before it starts and after
    // either settle branch (§18.11). An unknown capacity is still the original
    // safety stage; what changes is that a cancellation, a lost owner or a moved
    // frozen fact is never written over it.
    const capacity = await guard.effect(() => deps.routeCapacity(frozen.route, payload.signal))
    if (!capacity.known || capacity.contextWindow === undefined) {
      const detail = `the frozen route's context capacity is unknown; the final request cannot be verified to fit`
      await pauseAdmission(openedAttempt, 'capacity-unknown', detail, guard, payload.signal, false)
      restoreInput(claimed, payload.signal)
      throw new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail })
    }
    const finalMeter = ctx.get('tokenMeter')
    if (finalMeter === undefined) {
      const detail = 'the token meter is unavailable; the final request cannot be metered'
      await pauseAdmission(openedAttempt, 'capacity-unknown', detail, guard, payload.signal, false)
      restoreInput(claimed, payload.signal)
      throw new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail })
    }
    const inputTokens = measureMemberInput(ctx, agent, resolved, claimed, assembledPrompt)
    // The allowance is the one this request actually carries: the resolved
    // `maxTokens` when the call declared one, and the fixed reserve otherwise.
    // A reserve standing in for a declared cap would let a normal through whose
    // own output allowance cannot fit the window.
    const outputAllowance = resolved.maxTokens ?? MEMBER_OUTPUT_RESERVE
    if (inputTokens + outputAllowance > capacity.contextWindow) {
      const detail = `the final request's metered input (${inputTokens} tokens) plus its output allowance (${outputAllowance}) exceeds the frozen route's context window (${capacity.contextWindow}); the Session pauses for explicit recovery`
      await pauseAdmission(openedAttempt, 'normal-capacity', detail, guard, payload.signal, false)
      restoreInput(claimed, payload.signal)
      throw new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail })
    }
    // Snapshot consistency covers every field the request carries — effort
    // included; the route-change trigger above compares provider/model only.
    const resolvedSelection: AgentTeamModelSelection = {
      provider: resolved.provider,
      model: resolved.model,
      ...(resolved.reasoningEffort === undefined ? {} : { reasoningEffort: resolved.reasoningEffort }),
    }
    if (!sameSelection(resolvedSelection, frozen.route)) {
      restoreInput(claimed, payload.signal)
      throw new MemberRouteAdmissionStop({ kind: 'route-diverged' })
    }
    const post = stopOnFrozenChange()
    if (post !== undefined) {
      restoreInput(claimed, payload.signal)
      throw post
    }
    // The admission is not proof: only the settlement this call really reaches
    // durably proves it ran, so nothing reports this version applied until then.
    return resolved
  }, { prepend: true })

  /**
   * Record one proven settlement as its attempt's association: the real Session
   * flush first, then the ledger write. The settlement a cancelled request left
   * behind — the provider text it had already received — goes through the same
   * path a committed stream end does, because it is the same fact: this
   * admission's request really ran on this route.
   */
  const writeAssociation = async (
    attempt: RouteAttemptIdentity,
    settlement: { readonly settlementType: 'assistant/message'; readonly settlementSeq: number; readonly headerSeq: number; readonly turn: number; readonly step: number },
  ): Promise<void> => {
    const durable = await ctx.sessions.flush(agent.session)
    if (durable !== true) throw new Error('the session flush joined no persistence listener')
    await deps.records.associated(attempt, settlement)
  }

  /**
   * Associate one attempt with a settlement this Session already holds, through
   * the gate's own writer chain. The header in force at that settlement is the
   * route evidence: a model source names provider and model but never the
   * effort, so the association is only written when the header names the whole
   * frozen route.
   */
  const associateSettlement = (attempt: RouteAttemptIdentity, settlement: { readonly seq: number; readonly turn: number; readonly step: number }): void => {
    if (associatedAttempts.has(attempt.attemptId)) return
    const header = headerInForceAt(agent.session, settlement.seq)
    if (header === undefined) return
    if (header.config.provider !== attempt.route.provider || header.config.model !== attempt.route.model) return
    if ((header.config.reasoningEffort ?? null) !== (attempt.route.reasoningEffort ?? null)) return
    associatedAttempts.add(attempt.attemptId)
    const chain = (async () => {
      try {
        await writeAssociation(attempt, {
          settlementType: 'assistant/message',
          settlementSeq: settlement.seq,
          headerSeq: header.seq,
          turn: settlement.turn,
          step: settlement.step,
        })
      } catch (error) {
        associatedAttempts.delete(attempt.attemptId)
        const detail = error instanceof Error ? error.message : String(error)
        // A chain arriving after its Session handle closed has no live Session
        // to protect: the attempt stays unresolved for a cold reconciliation.
        if (detail.includes('closed handle')) return
        await latchFromFailure(attempt, `the route association could not be recorded (${detail}); the Session stops admitting new normals`)
      }
    })()
    trackRouteChain(chain)
  }

  // §15: the stream end is the evidence: a committed end names the exact
  // settlement, and the header in force then carries the route evidence it
  // cannot (a model source names provider and model, never the effort).
  ctx.on('agent/assistant-stream', payload => {
    if (payload.agent !== agent) return
    const frame = payload.frame
    if (frame.type === 'chunk' && frame.chunk.type === 'finish' && frame.chunk.reason.kind === 'error') {
      // The failure the loop reports before its settlement, so a latch can name
      // the real cause rather than only the attempt.
      const stream = liveStreams.get(frame.attemptId)
      if (stream !== undefined) liveStreams.set(frame.attemptId, { ...stream, failure: frame.chunk.reason.failure.message })
      return
    }
    if (frame.type === 'start') {
      // The stream binds to the admission open for this turn/step and freezes its identity.
      const bound = associationTarget !== undefined && frame.turn === admissionTurn && frame.step === admissionStep
      liveStreams.set(frame.attemptId, bound
        ? { turn: frame.turn, step: frame.step, attemptId: associationTarget!.attemptId, cutoff: associationCutoff }
        : { turn: frame.turn, step: frame.step })
      return
    }
    if (frame.type !== 'end' || frame.outcome.kind !== 'committed') return
    const committed = frame.outcome
    const stream = liveStreams.get(frame.attemptId)
    liveStreams.delete(frame.attemptId)
    if (stream === undefined) return
    // An unbound stream — a nested auxiliary call — proves nothing here.
    if (stream.attemptId === undefined) return
    const target = associationTarget
    if (target === undefined || target.attemptId !== stream.attemptId) return
    // It must be this attempt's own settlement: same turn/step, at or after the cut.
    const settlement = agent.session.eventAt(committed.seq)
    if (settlement === undefined || settlement.type !== committed.eventType) return
    const settlementTurn = (settlement.data as { readonly turn?: unknown }).turn
    const settlementStep = (settlement.data as { readonly step?: unknown }).step
    if (settlementTurn !== stream.turn || settlementStep !== stream.step) return
    if (committed.seq < stream.cutoff!) return
    const eventType = committed.eventType
    if (eventType === 'assistant/attempt') {
      // A failure settlement proves the recorded failure, never an application:
    // several runtime attempts belong to one admission, so an intermediate one
    // closes nothing and waits for the final outcome.
      unresolvedFailures.set(target.attemptId, stream.failure === undefined || stream.failure === '' ? 'the request settled as a failed attempt' : stream.failure)
      return
    }
    unresolvedFailures.delete(target.attemptId)
    const message = (settlement.data as { readonly message?: { readonly source?: { readonly kind?: string; readonly provider?: string; readonly model?: string } } }).message
    const source = message?.source
    if (source?.kind !== 'model' || source.provider !== target.route.provider || source.model !== target.route.model) return
    // §15.2 item 4: flush the real Session first, then record the association;
    // the chain goes to the Host's writer lifecycle and this gate's own set.
    associateSettlement(target, { seq: committed.seq, turn: stream.turn, step: stream.step })
  })

  // §17.3: a turn's final outcome settles its admissions. A cancelled turn is
  // classified by what its own request really did — never by the turn's label:
  // one that provably sent nothing is closed here with a durable stopped record
  // (the trusted zero-effect terminal a cold reader can also trust), one that
  // reached the adapter and kept provider text is associated as the execution it
  // really was, and one whose effect is unknown keeps its prepared guard.
  ctx.on('session/event', (session, event) => {
    if (session !== agent.session || event.type !== 'turn/end') return
    const data = event.data as { readonly turn?: unknown; readonly reason?: { readonly kind?: string } }
    const reason = data.reason
    if (reason?.kind === 'aborted') {
      // A cancelled turn is classified by what its own requests really did —
      // for every admission this turn still holds open, not only the ones a
      // failed settlement reported.
      for (const view of deps.attempts()) {
        if (view.attempt.sessionId !== agent.session.id || view.status !== 'prepared') continue
        if (view.turn !== data.turn) continue
        const failed = unresolvedFailures.get(view.attempt.attemptId)
        unresolvedFailures.delete(view.attempt.attemptId)
        if (!externalEffectStarted(agent.session, view)) {
          // The canceller owns this one: nothing was sent, so the attempt ends
          // before any effect and the next independent input re-freezes. This
          // close is a real writer in the gate's owner set — a drain waits for
          // it — but it does not wait for a successful barrier the way an
          // association does: a zero-effect close is a statement about what did
          // not happen, and a pause must stay writable when the flush is not.
          trackRouteChain((async () => {
            try {
              await deps.records.stopped(view.attempt, 'the turn was cancelled before its request reached the adapter; nothing was sent')
            } catch {
              // A refused stop leaves the prepared record as the guard: a cold
              // reader re-derives the stop instead of resuming over it.
            }
          })())
          continue
        }
        const settlement = exactSettlementFor(agent.session, view)
        if (settlement !== undefined) {
          // The provider text the cancelled request had already received is a
          // real execution of this admission: associate it by its own facts.
          associateSettlement(view.attempt, { seq: settlement.seq, turn: view.turn, step: view.step })
          continue
        }
        // Its request reached the adapter and this Session cannot prove what
        // became of it: the stop is durable now, under the attempt's own
        // identity, so a cold reader re-derives the same stop. The pause write is
        // a tracked writer like every other one this gate starts.
        trackRouteChain(latchFromFailure(view.attempt, `the cancelled turn's request had already reached the adapter and its outcome cannot be proven (${failed ?? 'the request settled without a provable outcome'}); the Session stays stopped for explicit recovery`))
      }
      if (unresolvedFailures.size === 0) return
    }
    if (reason?.kind === 'error') {
      // An error turn can end before this Session closed the attempt its request
      // waterfall opened. The live log at this moment decides it: a header after
      // the attempt's cut is the medium's own record that a request was
      // dispatched, and its absence proves none was. The verdict becomes a
      // durable pause so the next reader — this process or a cold one — decides
      // from the fold; an attempt a pause already holds keeps its own record,
      // because a second paused write is refused by design.
      // A prepared migration this turn left open is the durable verdict: the
      // projection reads its own `commit-uncertain`, which outranks a pause this
      // branch would add.
      const openMigration = deps.attempts().some(view => view.attempt.sessionId === agent.session.id
        && view.phase === 'migration' && view.status === 'prepared')
      for (const view of deps.attempts()) {
        if (openMigration) break
        if (view.attempt.sessionId !== agent.session.id || view.status !== 'prepared') continue
        if (view.turn !== data.turn) continue
        // The writer that would own this pause is the gate's own lifecycle
        // lease: a Host that stopped accepting, a Member no longer enabled or
        // bound, or a retired handle writes nothing for this turn.
        if (lifecycleStop() !== undefined) continue
        const dispatched = agent.session.ownEvents()
          .some(event => event.seq >= view.sessionCutoffSeq && event.type === 'request/header')
        // A request that really went out is unresolved evidence, not a pause: its
        // attempt must stay `prepared` so the next normal reads the same guard,
        // and only an attempt that provably sent nothing is closed as a pause.
        if (dispatched) continue
        const detail = durableFailureDetail(agent.session, view, `the turn ended with an error before the route admission '${view.attempt.attemptId}' was closed`)
        trackRouteChain((async () => {
          try {
            await deps.records.paused(view.attempt, 'commit-unknown', detail, dispatched)
          } catch {
            // A refused pause leaves the prepared attempt as the guard: the next
            // admission reads that unresolved record, never a resume over it.
          }
        })())
      }
    }
    // Only an admission this Session still holds open can stop it: an entry whose
    // attempt a cancelled turn already closed is a stale notification, not a fact.
    const live = [...unresolvedFailures.entries()].filter(([attemptId]) =>
      deps.attempts().some(view => view.attempt.attemptId === attemptId && view.status === 'prepared'))
    unresolvedFailures.clear()
    if (live.length === 0) return
    const detail = `the route admission's final outcome failed (${live.map(([, failure]) => failure).join('; ')}); the Session stops admitting new normals`
    trackRouteChain(latchFromFailure(undefined, detail))
  })

  /**
   * Cold reconciliation (§13.4-3 / §15.2-5): a dead process may have left the
   * durable Session events ahead of the ledger record that claims them. Every
   * fact a claim needs is durable, so the claim is completed here — never by
   * re-sending a model call — and an unprovable outcome pauses the Session, with
   * the prepared record as the guard.
   *
   * This path has no request payload, so it owns its lifecycle checks instead of
   * borrowing a live one (§18.10): the activation runs while the Member is still
   * enabled and bound to exactly this Agent and Session, and a read, a proof or a
   * write that settles after the Member was suspended, disabled, or re-bound
   * writes nothing and rejects nothing — the next activation reconciles again.
   * The live `retired()` judgment is deliberately not used here: during Host
   * setup the handle is not mounted yet, and a fresh boot is not a retirement.
   */
  /**
   * The activation lease this gate's cold reconciliation (and the Host setup that
   * calls it) runs under (§18.10/§18.11): revocable by durable facts — the Host
   * stopped accepting, the Member is no longer enabled, or the ledger's binding
   * for this Member is no longer this exact Session — and never by a live gate's
   * `retired()` judgment, which during setup has no handle to read and would
   * mistake a fresh boot for a retirement. The Host's own lease must name the
   * ledger binding it captured; the fallback this replaces compared a live agent
   * that may not be mounted yet.
   */
  const activationLease = (sessionId: SessionId): RouteActivationLease => {
    // The same predicate the live guard and the Host run, so a cold claim and a
    // live admission can never disagree about who owns this Member. A mounted
    // handle is the authoritative binding; before this activation publishes one,
    // the Agent it owns is — its liveness read from its own scope, never from the
    // absence of a handle.
    const held = (): boolean => activationLeaseHeld({
      accepting: deps.accepting(),
      enabled: deps.memberState() === 'enabled',
      sessionBinding: deps.sessionBinding(),
      capturedSessionId: sessionId,
      capturedAgent: agent,
      capturedScopeAlive: deps.scopeAlive(agent),
      liveAgent: deps.liveAgent(),
    })
    return { held, scope: () => ({ kind: 'activation', held }) }
  }

  /**
   * Cold reconciliation (§13.4-3 / §15.2-5): a dead process may have left the
   * durable Session events ahead of the ledger record that claims them. Every
   * fact a claim needs is durable, so the claim is completed here — never by
   * re-sending a model call — and an unprovable outcome pauses the Session, with
   * the prepared record as the guard.
   *
   * This path has no request payload, so it runs under its own activation lease
   * rather than a live one (§18.10/§18.11): every read, proof and write is
   * rechecked against the lease when it settles, a lease the Member revoked
   * makes the whole continuation exit silently — no new committed, associated or
   * latch record, no projected diagnostic and no raw rejection — and a read the
   * seam refused is distinguished from a lease that withdrew, so the diagnostic
   * a valid owner writes still carries the reader's own failure cause.
   */
  const reconcileColdClaims = async (): Promise<void> => {
    const lease = activationLease(agent.session.id)
    const scope = lease.scope()
    try {
      await reconcileUnderLease(lease, scope)
    } catch (error) {
      // A read or a projection access that throws after this lease was revoked is
      // consumed here: the activation no longer owns anything, so nothing is
      // written and nothing is rethrown for a successor to classify (§18.11, U3).
      if (!lease.held()) return
      throw error
    }
  }

  /** The reconciliation body, run under one lease from the entry scan to the last latch. */
  const reconcileUnderLease = async (lease: RouteActivationLease, scope: RouteAdmissionScope): Promise<void> => {
    /** Read the original medium under the lease; a revoked lease exits silently. */
    const reconciliationSource = async (): Promise<RouteTransactionSourceResult | undefined> => {
      if (!lease.held()) return undefined
      const loaded = await routeTransactionSource(scope, agent.session.id)
      if (loaded.ok === false && loaded.reason === undefined) return undefined
      // The read awaited: the lease is rechecked after it settles, before any
      // claim is derived from it.
      if (!lease.held()) return undefined
      return loaded
    }
    // An associated label the original Session cannot prove is unknown, and a cold
    // reader has no owner left to ask: it stops the Session here rather than
    // skipping over the label to whatever it would have admitted next. The latch
    // it writes is a new record, so the lease decides before it starts — and the
    // entry scan reads this Session's surface to find one, so the lease decides
    // before the first view is examined rather than after it (§18.11).
    if (!lease.held()) return
    for (const view of deps.attempts()) {
      if (view.attempt.sessionId !== agent.session.id || view.status !== 'associated') continue
      if (!lease.held()) return
      if (associatedProven(agent.session, view)) continue
      if (!lease.held()) return
      const detail = `the route association '${view.attempt.attemptId}' cannot be proven on this Session; the Session stays stopped for explicit recovery`
      await latchFromFailure(view.attempt, detail)
      return
    }
    // This cold reader's own read of the original medium: one seam, one
    // predicate, the same proof the live commit and the reused label consume.
    const loaded = await reconciliationSource()
    // The read awaited: the lease is rechecked before this Session's views are
    // folded and examined against what it returned, so a revoked lease never
    // spends another view on data it no longer owns (§18.11).
    if (!lease.held()) return
    for (const view of deps.attempts()) {
      // A latch may have awaited: no later view is read after the lease went.
      if (!lease.held()) return
      if (view.attempt.sessionId !== agent.session.id || view.status !== 'prepared') continue
      // A revoked lease ends this continuation here: no claim, no pause, no
      // projection of a new diagnostic, and no rejection for the caller to
      // classify (§18.11, U2/U3).
      if (!lease.held()) return
      const transaction = loaded === undefined || !loaded.ok
        ? undefined
        : migrationTransactionOf(loaded.source, view)
      if (transaction !== undefined) {
        // The proof awaited: a suspended, disabled or re-bound Member writes no
        // completion record, and a revoked projection context is consumed here
        // rather than surfacing as a raw rejection (§18.10, H7).
        if (!lease.held()) return
        try {
          await deps.records.committed(view.attempt, { ...transaction, flushParticipated: true })
        } catch {
          // The prepared record is still the guard: the next activation runs
          // this reconciliation again rather than resuming over it.
        }
        // The write awaited: the lease is rechecked before the next view is
        // touched, so a revoked lease never arms a successor record.
        if (!lease.held()) return
        continue
      }
      // A read the seam refused is a real failure with its own cause: a valid
      // owner classifies it by that cause, never by a bare unknown (§18.11, U4).
      if (loaded !== undefined && !loaded.ok && loaded.reason !== undefined) {
        if (!lease.held()) return
        await latchFromFailure(view.attempt, `the route admission '${view.attempt.attemptId}' was prepared and never closed, and this Session cannot prove its outcome (${loaded.reason})`)
        if (!lease.held()) return
        continue
      }
      const settlement = exactSettlementFor(agent.session, view)
      if (settlement !== undefined) {
        // The provider text the cancelled request had already received is a
        // real execution of this admission: associate it by its own facts. The
        // association is a new record, so the lease decides before it starts.
        if (!lease.held()) return
        const header = headerInForceAt(agent.session, settlement.seq)
        if (header === undefined) continue
        try {
          await deps.records.associated(view.attempt, {
            settlementType: settlement.type,
            settlementSeq: settlement.seq,
            headerSeq: header.seq,
            turn: view.turn,
            step: view.step,
          })
        } catch {
          // The prepared record is still the guard: the next activation runs
          // this reconciliation again rather than resuming over it.
        }
        if (!lease.held()) return
        continue
      }
      // The medium proves nothing left this attempt: close it as the zero-effect
      // terminal the live canceller already writes, not as an unknown effect.
      const source = loaded === undefined || !loaded.ok ? undefined : loaded.source
      if (source !== undefined && zeroEffectProven(source, view)) {
        if (!lease.held()) return
        try {
          await deps.records.stopped(view.attempt, 'the admission ended before any external effect: the original medium holds no request, message or compaction after its cut')
        } catch {
          // The prepared record is still the guard: the next activation runs
          // this reconciliation again rather than resuming over it.
        }
        if (!lease.held()) return
        continue
      }
      // Its request reached the adapter and this Session cannot prove what
      // became of it, or the medium holds no complete transaction: the stop is
      // durable now, under the attempt's own identity, so a cold reader
      // re-derives the same stop. The lease still has to hold to start it.
      if (!lease.held()) return
      await latchFromFailure(view.attempt, durableFailureDetail(agent.session, view, `the route admission '${view.attempt.attemptId}' was prepared and never closed, and this Session cannot prove its outcome`))
      if (!lease.held()) return
    }
    // The same medium read decides a pause the fold already holds: an unread
    // medium leaves it `unverified`, never `none`.
    if (!lease.held()) return
    const pausedView = newestPausedAttempt(deps.attempts())
    if (pausedView !== undefined) {
      // A record that carries its own dispatch verdict needs no medium read: the
      // verdict is the proof, and an unread medium proves nothing either way.
      if (pausedView.dispatched !== undefined) {
        pausedEffect = pausedView.dispatched ? 'unknown' : 'none'
      } else {
        const source = loaded === undefined || !loaded.ok ? undefined : loaded.source
        pausedEffect = source === undefined ? 'unverified' : zeroEffectProven(source, pausedView) ? 'none' : 'unknown'
      }
    }
    if (!lease.held()) return
  }

  return {
    preparing: () => preparingNow,
    // A latched Session is a stopped Session: the projection reads one
    // diagnostic, whether it came from a durable pause record or from a failure
    // this process observed after one.
    paused: () => currentPause(),
    reconcile: reconcileColdClaims,
    refreshPause: async () => {
      const pausedView = newestPausedAttempt(deps.attempts())
      if (pausedView === undefined) return
      // The record's own verdict is durable proof either way: a pause that proves
      // nothing was sent needs no medium read, and one that proves a dispatch can
      // never be superseded by a newer target. Only an unknown verdict reads.
      if (pausedView.dispatched !== undefined) {
        pausedEffect = pausedView.dispatched ? 'unknown' : 'none'
        return
      }
      const read = await deps.readStoredSession(agent.session.id)
      const source = read.ok ? transactionSourceOf(agent.session.id, read, deps.messageProjections()) : undefined
      pausedEffect = source === undefined ? 'unverified' : zeroEffectProven(source, pausedView) ? 'none' : 'unknown'
    },
    // The route the last real request ran on, proven by its settlement: a header
    // alone never rewrites it, and a cold boot re-derives it durably.
    lastActual: () => provenRouteOf(agent.session, deps.attempts(), agent.session.id, lastProvenVersion(agent.session, deps.attempts(), agent.session.id)),
    appliedVersion: () => lastProvenVersion(agent.session, deps.attempts(), agent.session.id),
  }
}

export type RoutePauseEffect = 'unverified' | 'none' | 'unknown'

export interface MemberRoutePause {
  readonly detail: string
  readonly effectState: RoutePauseEffect
}

export interface RoutePauseFact {
  readonly detail: string
  readonly attempt: RouteAttemptRef | undefined
  /** Whether the pause's own request had been dispatched; absent means unknown. */
  readonly dispatched?: boolean | undefined
  /** The ledger sequence of the pause record; absent when the fold holds none. */
  readonly pausedSequence?: number | undefined
}

/**
 * Whether a newer accepted target supersedes this pause (§17.3). A pause may be
 * released only when it provably sent nothing *and* the target replacing it was
 * accepted after the pause itself: a pause written under the newest target is a
 * real stop, and a target saved before the failure never asked for anything.
 * Either sequence missing proves no order, so the pause stays — the same verdict
 * for a live gate and for a cold reader.
 */
export function pauseSuperseded(
  fact: RoutePauseFact,
  targetVersion: number,
  targetAcceptedSequence: number | undefined,
  mediumProvedZeroEffect: boolean,
): boolean {
  if (fact.attempt === undefined || !(fact.attempt.targetVersion < targetVersion)) return false
  if (!(fact.dispatched === false || (fact.dispatched === undefined && mediumProvedZeroEffect))) return false
  if (fact.pausedSequence === undefined || targetAcceptedSequence === undefined) return false
  return targetAcceptedSequence > fact.pausedSequence
}

/** The newest pause the fold holds: durable across a restart and a swap; a newer target's verdict is separate. */
export function derivePausedFact(attempts: readonly MemberRouteAttemptView[]): RoutePauseFact | undefined {
  let fact: RoutePauseFact | undefined
  for (const view of attempts) {
    if (view.status !== 'paused' || view.detail === undefined) continue
    fact = { detail: view.detail, attempt: view.attempt, dispatched: view.dispatched, pausedSequence: view.pausedSequence }
  }
  return fact
}

export function newestPausedAttempt(attempts: readonly MemberRouteAttemptView[]): MemberRouteAttemptView | undefined {
  let newest: MemberRouteAttemptView | undefined
  for (const view of attempts) {
    if (view.status !== 'paused' || view.detail === undefined) continue
    newest = view
  }
  return newest
}

/** The newest attempt the fold holds as prepared but never closed. */
export function deriveUnresolvedMigration(attempts: readonly MemberRouteAttemptView[], sessionId: SessionId): MemberRouteAttemptView | undefined {
  let unresolved: MemberRouteAttemptView | undefined
  for (const view of attempts) {
    if (view.attempt.sessionId !== sessionId || view.phase !== 'migration' || view.status !== 'prepared') continue
    unresolved = view
  }
  return unresolved
}

/** Resume a paused Session: explicit recovery (M06) or a generation swap clears the pause. */
export function resumeRouteAdmission(state: MemberRouteAdmissionState, deps: Pick<MemberRouteAdmissionDeps, 'onResume'>): void {
  if (state.paused() === undefined) return
  deps.onResume()
}
