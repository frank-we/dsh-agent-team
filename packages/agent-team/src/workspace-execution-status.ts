import type { Agent } from '@deepseek-ai/dsh-agent'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { ExecutionDiagnosticSlots } from './execution-diagnostics.ts'
import type {
  AgentTeamClientExecutionStatus,
  AgentTeamWorkspaceExecutionBinding,
} from './types.ts'

/**
 * The facts one address may speak from, gathered by the Host read Adapter: this Workspace's own Binding, the exact live
 * Agent that address holds (already qualified, so `undefined` means "no actual execution here", never "read another
 * address"), and the five diagnostics filed under this same key.
 */
export interface WorkspaceExecutionFacts {
  readonly workspaceId: WorkspaceId
  /** The Member's global lifecycle, which outranks every local fact and is never replaced by one. */
  readonly memberState: 'enabled' | 'suspended' | 'inactive' | 'archived'
  readonly binding: AgentTeamWorkspaceExecutionBinding | undefined
  /** The exact Agent whose own Session is this address's current active Binding; absent when there is none. */
  readonly actualStatus: Agent['status'] | undefined
  /**
   * True while this address's live handle still runs the generation its Binding has already replaced. The commit window
   * owns that fact and says so here, because the Binding alone cannot tell a swap in progress from an Agent that is gone.
   */
  readonly rollover: boolean
  readonly diagnostics: ExecutionDiagnosticSlots | undefined
}

/**
 * One Member's execution in one Workspace, as the Client is allowed to see it. Pure: every input is a fact someone else
 * observed under this key, so two Workspaces reading the same Member get different answers only because their facts
 * differ, and no answer here can be produced by borrowing another address's state.
 *
 * The rules, in order:
 * 1. A Member that is not `enabled` reports its global state and nothing local — a suspended Member is not a local failure.
 * 2. No Binding and no activation failure is `not-started`: no Session is invented, no other address's presence copied.
 * 3. A Binding without a live actual Agent is `unavailable`; an in-flight swap says `rollover` rather than naming the
 *    replacement Session as ready to open.
 * 4. A live actual Agent answers `working`/`available` from its own status, and only this key's diagnostics ride along.
 */
export function projectWorkspaceExecution(facts: WorkspaceExecutionFacts): AgentTeamClientExecutionStatus {
  const started = facts.binding !== undefined
  if (facts.memberState !== 'enabled') {
    return Object.freeze({
      workspaceId: facts.workspaceId,
      started,
      availability: globalAvailabilityOf(facts.memberState),
      presence: 'unavailable' as const,
    })
  }
  const binding = facts.binding
  if (binding === undefined) {
    // An activation failure is a second fact standing beside "this address never started": the row owes the reader both.
    const failure = facts.diagnostics?.activation
    return failure === undefined
      ? Object.freeze({ workspaceId: facts.workspaceId, started: false, availability: 'not-started' as const, presence: 'unavailable' as const })
      : Object.freeze({ workspaceId: facts.workspaceId, started: false, availability: 'not-started' as const, presence: 'error' as const, diagnostic: failure })
  }
  if (binding.state === 'retired') {
    return Object.freeze({ workspaceId: facts.workspaceId, started, availability: 'retired' as const, presence: 'unavailable' as const })
  }
  if (binding.state === 'suspended') {
    return Object.freeze({ workspaceId: facts.workspaceId, started, availability: 'suspended' as const, presence: 'unavailable' as const })
  }
  if (facts.actualStatus === undefined) {
    const diagnostic = facts.rollover
      ? Object.freeze({ class: 'rollover' as const, detail: ROLLOVER_DETAIL })
      : facts.diagnostics?.activation
    return diagnostic === undefined
      ? Object.freeze({ workspaceId: facts.workspaceId, started, availability: 'unavailable' as const, presence: 'unavailable' as const })
      : Object.freeze({ workspaceId: facts.workspaceId, started, availability: 'unavailable' as const, presence: 'unavailable' as const, diagnostic })
  }
  const diagnostic = localDiagnosticOf(facts.diagnostics)
  const presence = facts.actualStatus === 'running' ? 'working' as const : 'available' as const
  return diagnostic === undefined
    ? Object.freeze({ workspaceId: facts.workspaceId, started, availability: 'active' as const, presence })
    : Object.freeze({ workspaceId: facts.workspaceId, started, availability: 'active' as const, presence, diagnostic })
}

const ROLLOVER_DETAIL = 'context rollover in progress'

/** The Member's own global state, spelled in the execution vocabulary. Only `suspended` is a local-looking word here. */
function globalAvailabilityOf(state: WorkspaceExecutionFacts['memberState']): AgentTeamClientExecutionStatus['availability'] {
  if (state === 'suspended') return 'suspended'
  if (state === 'archived') return 'retired'
  return 'unavailable'
}

/**
 * The one diagnostic this address shows, by the priority the row already had: a live runtime failure outranks a pause,
 * a pause outranks a cancelled pre-turn, and a failed capability apply is the last thing a running Member owes.
 */
function localDiagnosticOf(diagnostics: ExecutionDiagnosticSlots | undefined) {
  if (diagnostics === undefined) return undefined
  if (diagnostics.runtime !== undefined) return Object.freeze({ class: 'runtime' as const, detail: diagnostics.runtime })
  if (diagnostics.routePause !== undefined) return diagnostics.routePause
  if (diagnostics.preTurnCancellation !== undefined) return diagnostics.preTurnCancellation
  if (diagnostics.capabilityApply !== undefined) return diagnostics.capabilityApply
  return undefined
}
