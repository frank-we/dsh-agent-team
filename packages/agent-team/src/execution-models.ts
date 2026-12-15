/**
 * The model selection and route admission one live execution owns, by Member and
 * Workspace, with the projection derived from those refs: two Workspaces of one
 * Member are two executions, and the one with no Agent must not answer with the
 * other's. Nothing here creates an Agent, judges eligibility or persists a byte.
 * @module
 */
import type { Agent, ModelSelectionRef } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { isDeepStrictEqual } from 'node:util'
import type { WorkspaceExecutionKey } from './workspace-execution-owners.ts'
import { derivePausedFact, deriveUnresolvedMigration, pauseSuperseded } from './member-route-admission.ts'
import type { MemberRouteAdmissionState, MemberRouteAttemptView } from './member-route-admission.ts'
import type {
  AgentTeamMemberId, AgentTeamMemberModelIntent, AgentTeamMemberModelTargetResult, AgentTeamMemberRoutePauseStage, AgentTeamTargetVersion,
} from './types.ts'

/** The refs one execution owns. A selection's `current` setter stays live; nothing here may be replaced by a caller. */
export interface ExecutionModelRefs {
  readonly agent: Agent
  readonly selection?: ModelSelectionRef
  readonly admission?: MemberRouteAdmissionState
}

/** The moment that produced this install: activation's admission, or its later selection, for one Agent. */
export type ExecutionModelInstall =
  | { readonly selection: ModelSelectionRef; readonly admission?: never }
  | { readonly admission: MemberRouteAdmissionState; readonly selection?: never }

/** What a projection reads: the durable target facts and this address's own history. */
export interface ExecutionModelProjectionFacts {
  readonly target: AgentTeamMemberModelIntent
  readonly targetVersion: AgentTeamTargetVersion
  readonly targetAcceptedSequence: number | undefined
  readonly actualAgent: Agent | undefined
  readonly currentSessionId: SessionId | undefined
  readonly attempts: readonly MemberRouteAttemptView[]
}

/** One address's record: its own key, the exact Agent, and what that Agent installed. */
interface ExecutionModelRecord {
  readonly key: WorkspaceExecutionKey
  readonly agent: Agent
  readonly selection?: ModelSelectionRef
  readonly admission?: MemberRouteAdmissionState
}

function addressOf(key: WorkspaceExecutionKey): string {
  return `${key.memberId}\u0000${key.workspaceId}`
}

function refsOf(record: ExecutionModelRecord): ExecutionModelRefs {
  return Object.freeze({
    agent: record.agent,
    ...(record.selection === undefined ? {} : { selection: record.selection }),
    ...(record.admission === undefined ? {} : { admission: record.admission }),
  })
}

export class ExecutionModels {
  private readonly byAddress = new Map<string, ExecutionModelRecord>()

  /** Same key and Agent complete one record; another Agent is a new generation inheriting nothing. */
  install(key: WorkspaceExecutionKey, agent: Agent, value: ExecutionModelInstall): ExecutionModelRefs {
    const address = addressOf(key)
    const existing = this.byAddress.get(address)
    const base: ExecutionModelRecord = existing?.agent === agent
      ? existing
      : { key: Object.freeze({ memberId: key.memberId, workspaceId: key.workspaceId }), agent }
    const record: ExecutionModelRecord = value.selection !== undefined
      ? { ...base, selection: value.selection }
      : { ...base, admission: value.admission }
    this.byAddress.set(address, record)
    return refsOf(record)
  }

  /** The address names the execution and the Agent the generation; an absent Agent gets nothing. */
  read(key: WorkspaceExecutionKey, actualAgent: Agent | undefined): ExecutionModelRefs | undefined {
    if (actualAgent === undefined) return undefined
    const record = this.byAddress.get(addressOf(key))
    if (record === undefined || record.agent !== actualAgent) return undefined
    return refsOf(record)
  }

  /**
   * Every state but the target facts comes from this address's refs: no selection
   * makes the echo unknowable (`null` included), no admission proves nothing ran.
   */
  project(key: WorkspaceExecutionKey, facts: ExecutionModelProjectionFacts): AgentTeamMemberModelTargetResult {
    const refs = this.read(key, facts.actualAgent)
    return Object.freeze({
      target: facts.target,
      targetVersion: facts.targetVersion,
      echo: deriveEcho(refs?.selection, facts.target),
      application: deriveApplication(refs?.admission, facts),
      // The durable header of the last real ordinary request at this address.
      lastActual: refs?.admission?.lastActual() ?? null,
    })
  }

  /** Drop the record only while it holds this exact Agent: a successor already filed here keeps its own refs. */
  forgetExact(key: WorkspaceExecutionKey, agent: Agent): void {
    const address = addressOf(key)
    if (this.byAddress.get(address)?.agent !== agent) return
    this.byAddress.delete(address)
  }

  /** Every address one Member owns, then every address: the Member exit and the Host exit. */
  forgetMember(memberId: AgentTeamMemberId): void {
    for (const [address, record] of this.byAddress) {
      if (record.key.memberId === memberId) this.byAddress.delete(address)
    }
  }

  disposeAll(): void {
    this.byAddress.clear()
  }
}

/** Derived, never stored: an unreached selection is `failed`, `null` on a live one `confirmed`. */
function deriveEcho(selection: ModelSelectionRef | undefined, target: AgentTeamMemberModelIntent): AgentTeamMemberModelTargetResult['echo'] {
  if (selection?.current === undefined) return Object.freeze({ kind: 'pending' })
  if (target === null) return Object.freeze({ kind: 'confirmed' })
  if (isDeepStrictEqual(selection.current, target)) return Object.freeze({ kind: 'confirmed' })
  return Object.freeze({
    kind: 'failed',
    code: 'selection-echo-refused',
    detail: `session selection '${selection.current.provider}/${selection.current.model}' does not reflect the accepted target '${target.provider}/${target.model}'`,
  })
}

/**
 * Order: this address's pause, a preparation, an unresolved migration on its Session,
 * then what a real request proved; `null` cannot make absence `idle`.
 */
function deriveApplication(
  admission: MemberRouteAdmissionState | undefined,
  facts: ExecutionModelProjectionFacts,
): AgentTeamMemberModelTargetResult['application'] {
  const paused = admission === undefined
    ? coldPause(facts.attempts, facts.targetVersion, facts.targetAcceptedSequence)
    : admission.paused()
  if (paused !== undefined) {
    return Object.freeze({
      kind: 'paused', code: 'preparation-failed',
      detail: paused.detail, effectState: paused.effectState, stage: routePauseStage(paused.stage),
    })
  }
  if (admission?.preparing() === true) return Object.freeze({ kind: 'preparing' })
  if (facts.currentSessionId !== undefined) {
    const unresolved = deriveUnresolvedMigration(facts.attempts, facts.currentSessionId)
    if (unresolved !== undefined) {
      return Object.freeze({
        kind: 'paused', code: 'commit-uncertain', effectState: 'unknown',
        stage: 'ROUTE_ADMISSION_PAUSED',
        detail: `the route admission '${unresolved.attempt.attemptId}' was prepared and never closed; its commit outcome cannot be proven, so the Session stays stopped for explicit recovery`,
      })
    }
  }
  if (admission === undefined) return Object.freeze({ kind: 'pending' })
  if (facts.target === null) return Object.freeze({ kind: 'idle' })
  const provenVersion = admission.appliedVersion()
  const provenRoute = admission.lastActual() ?? null
  return provenVersion !== undefined && provenVersion === facts.targetVersion
    && provenRoute !== null && isDeepStrictEqual(provenRoute, facts.target)
    ? Object.freeze({ kind: 'applied' })
    : Object.freeze({ kind: 'pending' })
}

/** The stage a paused application reports: the fold holds a raw string, so a value outside the closed set — or a missing one — reads as the fallback, never a guess from `detail`. */
function routePauseStage(stage: string | undefined): AgentTeamMemberRoutePauseStage {
  switch (stage) {
    case 'capacity-unknown':
    case 'summary-failed':
    case 'commit-unknown':
    case 'normal-capacity':
    case 'target-changed':
    case 'retired':
      return stage
    default:
      return 'ROUTE_ADMISSION_PAUSED'
  }
}

/** The pause a reader without a live gate reports; `unverified` claims nothing about the request. */
function coldPause(
  attempts: readonly MemberRouteAttemptView[],
  targetVersion: number,
  targetAcceptedSequence: number | undefined,
): { readonly detail: string; readonly effectState: 'unverified' | 'none'; readonly stage?: string | undefined } | undefined {
  const fact = derivePausedFact(attempts)
  if (fact === undefined) return undefined
  if (pauseSuperseded(fact, targetVersion, targetAcceptedSequence, false)) return undefined
  return { detail: fact.detail, effectState: fact.dispatched === false ? 'none' : 'unverified', ...(fact.stage === undefined ? {} : { stage: fact.stage }) }
}