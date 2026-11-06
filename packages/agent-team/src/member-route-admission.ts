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
import { toolPairingBalancedAfter, toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction'
import type { SessionSeq } from '@deepseek-ai/dsh-session'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { isDeepStrictEqual } from 'node:util'
import { MEMBER_OUTPUT_RESERVE, MEMBER_SUMMARY_TOKENS } from './member-compaction.ts'
import type { AgentTeamModelSelection } from './types.ts'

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
  /** The resolved configuration diverged from the frozen route (provider/model/effort); never send a diverged route. */
  | { readonly kind: 'route-diverged' }
  /** The route change has no safe migration path, or the capacity is unknown or insufficient; the Session pauses for explicit recovery. */
  | { readonly kind: 'migration-unsafe'; readonly detail: string }

/** The error a stopped admission carries; the Host recognizes it and records no runtime failure. */
export class MemberRouteAdmissionStop extends Error {
  constructor(readonly stop: MemberRouteStop) {
    super(`agent-team: route admission stopped (${stop.kind})`)
    this.name = 'MemberRouteAdmissionStop'
  }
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
}

/** The public compaction surface a route migration may use inside an open turn. */
export interface RouteMigrationEngine {
  compactRegion(start: SessionSeq, end: SessionSeq, agent: Agent, signal?: AbortSignal): Promise<unknown>
  /** Route the migration's summary call to an explicit selection; consumed by the next summarize. */
  setSummaryRoute(route: AgentTeamModelSelection): void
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
 * Whether a successful compaction has already been committed after the last
 * real ordinary request's header — the durable signal that this route change's
 * migration already ran (S15/18-C3: a committed compaction is not repeated).
 * A failed compaction close (the `error` field on `compaction/end`) does not
 * count: the migration did not complete.
 */
export function migrationCommittedAfterLastRequest(agent: Agent): boolean {
  let lastHeaderSeq: number | undefined
  let lastSuccessEndSeq: number | undefined
  for (const event of agent.session.ownEvents()) {
    if (event.type === 'request/header') lastHeaderSeq = event.seq
    else if (event.type === 'compaction/end' && event.data.error === undefined) lastSuccessEndSeq = event.seq
  }
  return lastHeaderSeq !== undefined && lastSuccessEndSeq !== undefined && lastSuccessEndSeq > lastHeaderSeq
}

/** The durable route of the last real ordinary request, read from the Session's persisted request header. */
export function durableActualRoute(agent: Agent): AgentTeamModelSelection | null {
  const header = agent.session.requestHeader()
  if (header === undefined) return null
  const { provider, model, reasoningEffort } = header.config
  return reasoningEffort === undefined ? { provider, model } : { provider, model, reasoningEffort }
}

/** Whether a surface seq is still a live node (not shadowed by a replacement). */
function surfaceHas(session: Parameters<typeof toolPairingBalancedBefore>[0], seq: SessionSeq): boolean {
  return session.surface.nodes.includes(seq)
}

/** The observable state of one Member's admission gate; the projection consumes it read-only. */
export interface MemberRouteAdmissionState {
  /** A route migration (or other safe preparation) is running for this Member. */
  preparing(): boolean
  /** The Session's new normal is paused for explicit recovery, with its diagnostic. */
  paused(): string | undefined
  /** The route of the last real ordinary request proven from the durable header. */
  lastActual(): AgentTeamModelSelection | null
  /** The version the last proven request was prepared under; undefined when none is associated yet. */
  appliedVersion(): number | undefined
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
  let pausedDetail: string | undefined
  let proven: { readonly version: number; readonly route: AgentTeamModelSelection } | undefined

  const restoreInput = (messages: readonly UserMessage[], signal: AbortSignal): void => {
    // A cancelled or retiring admission's inbox semantics belong to the
    // canceller: splicing would resurrect input the cancel already disposed,
    // or park retired input on a successor's queue.
    if (messages.length === 0 || signal.aborted || deps.retired()) return
    agent.inbox.splice('next-turn', 0, 0, [...messages])
  }

  const resolvedRoute = (intent: AgentTeamModelSelection | null): AgentTeamModelSelection =>
    intent ?? deps.hostDefault()

  // Prepend: capture the claimed input so a stopped admission can put it back.
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    claimed = decision.kind === 'enter' ? decision.messages : []
    return decision
  }, { prepend: true })

  ctx.on('agent/request', async (payload, next) => {
    // A paused Session admits no new normal: the input goes back to the
    // pending Inbox and the step stops before any preparation runs.
    if (pausedDetail !== undefined) {
      restoreInput(claimed, payload.signal)
      throw new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail: pausedDetail })
    }
    if (deps.retired()) return next()
    // Freeze per admission from the durable facts: one request, one snapshot.
    const { intent, version } = deps.target()
    const frozen: MemberRouteFrozen = { targetVersion: version, route: resolvedRoute(intent) }
    const stopOnVersion = (): MemberRouteAdmissionStop | undefined => {
      const fresh = deps.target()
      if (fresh.version === frozen.targetVersion) return undefined
      return new MemberRouteAdmissionStop({ kind: 'target-version-changed', fromVersion: frozen.targetVersion, toVersion: fresh.version })
    }
    const early = stopOnVersion()
    if (early !== undefined) {
      restoreInput(claimed, payload.signal)
      throw early
    }
    // Route change against the durable actual: migrate safely first. A forced
    // migration summarizing the paired range is the only path; without one the
    // Session pauses instead of switching models directly. The trigger reads
    // provider/model only — an effort-only change is not a route change.
    const actual = durableActualRoute(agent)
    if (actual !== null && !sameRoute(actual, frozen.route)) {
      preparingNow = true
      try {
        const engine = deps.engineFor()
        // Read the meter through the engine's own scope when one is mounted:
        // the preset group isolates its `compaction` service, so this scoped
        // context's property read may not resolve the meter the engine's
        // `compactRegion` will re-measure with. One meter, one measurement.
        const engineCtx = engine === undefined ? undefined : (engine as { ctx?: Context }).ctx
        const meter = engineCtx !== undefined && engineCtx.get('tokenMeter') !== undefined
          ? engineCtx.get('tokenMeter')!
          : ctx.get('tokenMeter')
        if (meter === undefined) {
          const detail = 'the token meter is unavailable; the migration capacity cannot be metered'
          pausedDetail = detail
          deps.onPause(detail)
          restoreInput(claimed, payload.signal)
          throw new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail })
        }
        // S15/18-C3: a successful compaction committed after the last request
        // header means this route change's migration already ran — the summary
        // checkpoint is durable on the surface, and the migration must not be
        // repeated. The admission proceeds directly to the post-migration
        // normal review and the re-frozen request.
        const alreadyCommitted = migrationCommittedAfterLastRequest(agent)
        const measurement = meter.measure(agent.session, agent.session.requestHeader())
        const range = alreadyCommitted ? null : selectRouteMigrationRange(agent.session, measurement)
        if (!alreadyCommitted && (engine === undefined || range === null || !routeMigrationRangeSafe(agent.session, range))) {
          const detail = engine === undefined
            ? 'no compaction engine is mounted for the route migration'
            : range === null ? 'no safe compactable history range exists for the route migration' : 'the selected migration range is not a balanced replacement target'
          pausedDetail = detail
          deps.onPause(detail)
          restoreInput(claimed, payload.signal)
          throw new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail })
        }
        // Summary-input metering scoped to the actual summary envelope: the
        // region's priced nodes (under the candidate route's own header) plus
        // the system head, the tools overhead (the meter's total minus its
        // per-node sum), and a conservative instruction margin. Approved new
        // route first; the still-approved old actual route is the only
        // fallback; unknown or insufficient capacity on both fails closed.
        const header = agent.session.requestHeader()
        const headerFor = (route: AgentTeamModelSelection) => ({
          config: { provider: route.provider, model: route.model },
          ...(header?.tools === undefined ? {} : { tools: header.tools }),
        })
        const rangeStartIdx = range === null ? 0 : agent.session.surface.nodes.indexOf(range.start)
        const rangeEndIdx = range === null ? 0 : agent.session.surface.nodes.indexOf(range.end)
        const systemHeadTokens = rangeStartIdx > 0 ? measurement.nodes[0]?.tokens ?? 0 : 0
        const capacityFor = async (route: AgentTeamModelSelection) => {
          const capacity = await deps.routeCapacity(route, payload.signal)
          if (!capacity.known || capacity.contextWindow === undefined) return undefined
          const measured = meter.measure(agent.session, headerFor(route))
          const allNodeTokens = measured.nodes.reduce((total, node) => total + node.tokens, 0)
          const toolsTokens = Math.max(0, measured.totalTokens - allNodeTokens)
          const regionTokens = range === null ? 0 : measured.nodes
            .slice(rangeStartIdx, rangeEndIdx + 1)
            .filter(node => surfaceHas(agent.session, node.seq))
            .reduce((total, node) => total + node.tokens, 0)
          // MEMBER_OUTPUT_RESERVE doubles as the instruction margin: the
          // compaction instruction is bounded well under this reserve.
          const summaryInput = regionTokens + systemHeadTokens + toolsTokens + MEMBER_OUTPUT_RESERVE
          return summaryInput + MEMBER_SUMMARY_TOKENS <= capacity.contextWindow ? route : undefined
        }
        const summaryRoute = await capacityFor(frozen.route) ?? await capacityFor(actual)
        if (summaryRoute === undefined) {
          const detail = 'the summary capacity is unknown or insufficient on both the approved new route and the still-approved old route'
          pausedDetail = detail
          deps.onPause(detail)
          restoreInput(claimed, payload.signal)
          throw new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail })
        }
        if (!alreadyCommitted) {
          engine!.setSummaryRoute(summaryRoute)
          await engine!.compactRegion(range!.start, range!.end, agent, payload.signal)
          // Assembly–admission consistency (S03): this step's assembly captured
          // the pre-migration route (the loop assembles before the request
          // waterfall), so this step's prompt was built for the old route's
          // model. Silently stitching the new route onto the old prompt would
          // mismatch the assembly variables; the admission ends here — the
          // claimed input returns to the pending Inbox and the next turn
          // re-assembles on the migrated surface under the durable target.
          // The migration's compaction is already durable: the next admission
          // sees `migrationCommittedAfterLastRequest` and skips re-compaction.
          restoreInput(claimed, payload.signal)
          throw new MemberRouteAdmissionStop({ kind: 'route-diverged' })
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
          pausedDetail = error instanceof Error ? error.message : String(error)
          deps.onPause(pausedDetail)
          restoreInput(claimed, payload.signal)
        }
        throw error
      } finally {
        preparingNow = false
      }
    }
    const late = stopOnVersion()
    if (late !== undefined) {
      restoreInput(claimed, payload.signal)
      throw late
    }
    const resolved = await next()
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
    const post = stopOnVersion()
    if (post !== undefined) {
      restoreInput(claimed, payload.signal)
      throw post
    }
    // The request is admitted under the frozen version; the durable header this
    // request appends is its real-route proof, observed by the Host below.
    proven = { version: frozen.targetVersion, route: { ...frozen.route } }
    return resolved
  }, { prepend: true })

  // A completed ordinary request appends its durable header; that header is the
  // route proof the projection reads. The config match keeps the association
  // honest: only a request that really went out under the frozen route proves it.
  ctx.on('session/event', (session, event) => {
    if (session !== agent.session || event.type !== 'request/header') return
    if (proven === undefined) return
    const { provider, model } = event.data.header.config
    if (provider === proven.route.provider && model === proven.route.model) {
      proven = { ...proven, route: durableActualRoute(agent) ?? proven.route }
    } else {
      proven = undefined
    }
  })

  return {
    preparing: () => preparingNow,
    paused: () => pausedDetail,
    lastActual: () => durableActualRoute(agent),
    appliedVersion: () => {
      const actual = durableActualRoute(agent)
      if (actual === null || proven === undefined) return undefined
      return sameRoute(actual, proven.route) ? proven.version : undefined
    },
  }
}

/** Resume a paused Session: explicit recovery (M06) or a generation swap clears the pause. */
export function resumeRouteAdmission(state: MemberRouteAdmissionState, deps: Pick<MemberRouteAdmissionDeps, 'onResume'>): void {
  if (state.paused() === undefined) return
  deps.onResume()
}
