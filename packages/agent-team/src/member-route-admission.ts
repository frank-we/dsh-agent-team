/**
 * Member route admission — the Host-side request-preparation gate (M05).
 *
 * Every ordinary request a Team Member sends passes one gate here. At the
 * first step of a turn the gate freezes the durable facts that own the route:
 * the accepted target version and the resolved provider/model/effort. The
 * freeze holds for the whole turn, so a target saved mid-turn cannot change
 * the route of requests already in flight; it applies from the next turn.
 *
 * The route a request will actually use is decided against the durable last
 * actual route — the Member Session's own persisted request header — never
 * against `selection.current` or the derived echo. When the resolved route
 * differs from that actual route, a safe tool-paired history compaction runs
 * inside the open turn before any new-route normal request is admitted; a
 * migration that cannot run safely pauses the Session's new normal instead of
 * switching models directly.
 *
 * The gate owns the failure contract of M05 segment one: a target version
 * that changes while a request is being prepared stops that admission and
 * puts the claimed input back into the pending Inbox unchanged; a migration
 * without a safe range pauses the Session and keeps the input. Neither path
 * rolls back the accepted target, retries automatically, or invents a third
 * route.
 *
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ModelSelectionRef } from '@deepseek-ai/dsh-agent'
import { toolPairingBalancedAfter, toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction'
import type { SessionSeq } from '@deepseek-ai/dsh-session'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { AgentTeamModelSelection } from './types.ts'

/** Routes equal on the fields a provider request actually carries. */
export function sameRoute(left: AgentTeamModelSelection, right: AgentTeamModelSelection): boolean {
  return left.provider === right.provider && left.model === right.model
}

/** One turn's frozen admission facts: the target version and route every request of the turn uses. */
export interface MemberRouteFrozen {
  readonly targetVersion: number
  readonly route: AgentTeamModelSelection
}

/** Why a stopped admission did not send its request; the input stays pending either way. */
export type MemberRouteStop =
  /** The accepted target version changed while this admission was preparing; the next admission re-reads. */
  | { readonly kind: 'target-version-changed'; readonly fromVersion: number; readonly toVersion: number }
  /** The resolved route no longer matches the turn's frozen route; never send a diverged route. */
  | { readonly kind: 'route-diverged' }
  /** The route change has no safe migration path; the Session pauses for explicit recovery. */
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
}

/** Minimum recent history the migration keeps verbatim; the summarizer must not consume the working tail. */
export const ROUTE_MIGRATION_RETAIN_TOKENS = 16_384

/**
 * Select the safe tool-paired range a route migration may compact: recent
 * history from the first non-system surface node up to a balanced boundary,
 * keeping at least the retained tail. `null` when no safe range exists —
 * the caller must block instead of inventing one.
 */
export function selectRouteMigrationRange(
  session: Parameters<typeof toolPairingBalancedBefore>[0],
  measurement: { readonly nodes: readonly { readonly seq: SessionSeq; readonly tokens: number }[] },
  retainTokens: number = ROUTE_MIGRATION_RETAIN_TOKENS,
): { readonly start: SessionSeq; readonly end: SessionSeq } | null {
  const surfaceNodes = session.surface.nodes
  if (surfaceNodes.length === 0 || surfaceNodes.length !== measurement.nodes.length) return null
  const head = session.eventAt(surfaceNodes[0]!)
  const firstIdx = head?.type === 'system/message' ? 1 : 0
  let keepFromIdx = surfaceNodes.length
  let accumulated = 0
  for (let index = surfaceNodes.length - 1; index >= 0; index -= 1) {
    accumulated += measurement.nodes[index]?.tokens ?? 0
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

/** The durable route of the last real ordinary request, read from the Session's persisted request header. */
export function durableActualRoute(agent: Agent): AgentTeamModelSelection | null {
  const header = agent.session.requestHeader()
  if (header === undefined) return null
  const { provider, model, reasoningEffort } = header.config
  return reasoningEffort === undefined ? { provider, model } : { provider, model, reasoningEffort }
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
  let frozen: MemberRouteFrozen | undefined
  let lastTurn: number | undefined
  let preparingNow = false
  let pausedDetail: string | undefined
  let proven: { readonly version: number; readonly route: AgentTeamModelSelection } | undefined

  const restoreInput = (messages: readonly UserMessage[]): void => {
    if (messages.length === 0) return
    agent.inbox.splice('next-turn', 0, 0, [...messages])
  }

  const resolvedRoute = (intent: AgentTeamModelSelection | null): AgentTeamModelSelection =>
    intent ?? deps.hostDefault()

  // Prepend: capture the claimed input so a stopped admission can put it back.
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    claimed = decision.kind === 'enter' ? decision.messages : []
    if (payload.turn !== lastTurn) {
      lastTurn = payload.turn
      frozen = undefined
      preparingNow = false
    }
    return decision
  }, { prepend: true })

  // Prepend (after the harness's own assembly listener registered earlier): hold
  // the turn's frozen route over a mid-turn echo write, so later saves apply
  // from the next turn instead of splitting the surfaces mid-request.
  ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
    const result = await next()
    if (frozen !== undefined && selection.assembled !== undefined && !sameRoute(selection.assembled, frozen.route)) {
      selection.assembled = { ...frozen.route }
    }
    return result
  }, { prepend: true })

  ctx.on('agent/request', async (payload, next) => {
    if (payload.turn !== lastTurn) {
      lastTurn = payload.turn
      frozen = undefined
    }
    // A paused Session admits no new normal: the input goes back to the
    // pending Inbox and the step stops before any preparation runs.
    if (pausedDetail !== undefined) {
      restoreInput(claimed)
      throw new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail: pausedDetail })
    }
    if (deps.retired()) return next()
    // Freeze once per turn from the durable facts.
    if (frozen === undefined) {
      const { intent, version } = deps.target()
      frozen = { targetVersion: version, route: resolvedRoute(intent) }
    }
    // A target version that moved while this request was in preparation stops
    // this admission; the input stays pending and the next preparation re-reads.
    const stopOnVersion = (): MemberRouteAdmissionStop | undefined => {
      const { version } = deps.target()
      if (version === frozen?.targetVersion) return undefined
      return new MemberRouteAdmissionStop({ kind: 'target-version-changed', fromVersion: frozen?.targetVersion ?? 0, toVersion: version })
    }
    const early = stopOnVersion()
    if (early !== undefined) {
      frozen = undefined
      restoreInput(claimed)
      throw early
    }
    // Route change against the durable actual: migrate safely first. A forced
    // migration summarizing the paired range is the only path; without one the
    // Session pauses instead of switching models directly.
    const actual = durableActualRoute(agent)
    if (actual !== null && !sameRoute(actual, frozen.route)) {
      preparingNow = true
      try {
        const engine = deps.engineFor()
        const measurement = ctx.tokenMeter.measure(agent.session)
        const range = selectRouteMigrationRange(agent.session, measurement)
        if (engine === undefined || range === null || !routeMigrationRangeSafe(agent.session, range)) {
          const detail = engine === undefined
            ? 'no compaction engine is mounted for the route migration'
            : range === null ? 'no safe compactable history range exists for the route migration' : 'the selected migration range is not a balanced replacement target'
          pausedDetail = detail
          deps.onPause(detail)
          frozen = undefined
          restoreInput(claimed)
          throw new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail })
        }
        await engine.compactRegion(range.start, range.end, agent, payload.signal)
      } finally {
        preparingNow = false
      }
    }
    const late = stopOnVersion()
    if (late !== undefined) {
      frozen = undefined
      restoreInput(claimed)
      throw late
    }
    const resolved = await next()
    // The outgoing configuration must be the frozen route itself; the harness
    // applies the assembly snapshot, which the gate holds at the frozen value.
    if (!sameRoute(resolved, frozen.route)) {
      frozen = undefined
      restoreInput(claimed)
      throw new MemberRouteAdmissionStop({ kind: 'route-diverged' })
    }
    const post = stopOnVersion()
    if (post !== undefined) {
      frozen = undefined
      restoreInput(claimed)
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
