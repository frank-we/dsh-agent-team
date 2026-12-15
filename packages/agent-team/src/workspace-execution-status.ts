import type { Agent } from '@deepseek-ai/dsh-agent'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { ExecutionDiagnosticSlots } from './execution-diagnostics.ts'
import type {
  AgentTeamClientExecutionStatus,
  AgentTeamClientSessionReset,
  AgentTeamMemberBlocker,
  AgentTeamMemberDiagnostic,
  AgentTeamMemberDiagnosticSlot,
  AgentTeamMemberId,
  AgentTeamWorkspaceExecutionBinding,
} from './types.ts'

export interface WorkspaceExecutionFacts {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly memberState: 'enabled' | 'suspended' | 'inactive' | 'archived'
  readonly binding: AgentTeamWorkspaceExecutionBinding | undefined
  readonly actualStatus: Agent['status'] | undefined
  readonly rollover: boolean
  readonly diagnostics: ExecutionDiagnosticSlots | undefined
  readonly noticeStop: string | undefined
  readonly lastReset?: AgentTeamClientSessionReset
}

type LocalFact = { readonly entry: AgentTeamMemberDiagnostic; readonly slot: AgentTeamMemberDiagnosticSlot }

export function projectWorkspaceExecution(facts: WorkspaceExecutionFacts): AgentTeamClientExecutionStatus {
  const status = projectExecution(facts)
  return facts.lastReset === undefined ? status : Object.freeze({ ...status, lastReset: facts.lastReset })
}

function projectExecution(facts: WorkspaceExecutionFacts): AgentTeamClientExecutionStatus {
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
    const failure = facts.diagnostics?.activation
    return failure === undefined
      ? Object.freeze({ workspaceId: facts.workspaceId, started: false, availability: 'not-started' as const, presence: 'unavailable' as const })
      : Object.freeze({ workspaceId: facts.workspaceId, started: false, availability: 'not-started' as const, presence: 'error' as const, diagnostic: failure })
  }
  // A discarded execution is a terminal fact about this address, not a failure: no retry brings it back.
  if (binding.state === 'discarded') {
    return Object.freeze({ workspaceId: facts.workspaceId, started, availability: 'discarded' as const, presence: 'unavailable' as const })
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
  const local = localFactOf(facts.diagnostics)
  const stop: LocalFact | undefined = facts.noticeStop === undefined
    ? undefined
    : { entry: Object.freeze({ class: 'notification-stopped' as const, detail: facts.noticeStop }), slot: 'notification-stopped' }
  const diagnostic = local?.entry ?? stop?.entry
  const all = local === undefined || stop === undefined
    ? undefined
    : Object.freeze([blockerOf(facts, local, 'slot'), blockerOf(facts, stop, 'projection')])
  const presence = diagnostic !== undefined && diagnostic.class !== 'notification-stopped'
    ? 'error' as const
    : facts.actualStatus === 'running' ? 'working' as const : 'available' as const
  return diagnostic === undefined
    ? Object.freeze({ workspaceId: facts.workspaceId, started, availability: 'active' as const, presence })
    : Object.freeze({ workspaceId: facts.workspaceId, started, availability: 'active' as const, presence, diagnostic, ...(all === undefined ? {} : { diagnostics: all }) })
}

const ROLLOVER_DETAIL = 'context rollover in progress'

function globalAvailabilityOf(state: WorkspaceExecutionFacts['memberState']): AgentTeamClientExecutionStatus['availability'] {
  if (state === 'suspended') return 'suspended'
  if (state === 'archived') return 'retired'
  return 'unavailable'
}

function blockerOf(facts: WorkspaceExecutionFacts, fact: LocalFact, origin: 'slot' | 'projection'): AgentTeamMemberBlocker {
  return Object.freeze({ ...fact.entry, memberId: facts.memberId, workspaceId: facts.workspaceId, slot: fact.slot, origin })
}

function localFactOf(diagnostics: ExecutionDiagnosticSlots | undefined): LocalFact | undefined {
  if (diagnostics === undefined) return undefined
  if (diagnostics.runtime !== undefined) return { entry: Object.freeze({ class: 'runtime' as const, detail: diagnostics.runtime }), slot: 'runtime' }
  if (diagnostics.routePause !== undefined) return { entry: diagnostics.routePause, slot: 'routePause' }
  // A budget stop is this address's compaction giving up, which an operator can
  // act on before a turn-level cancellation.
  if (diagnostics.compactionBudget !== undefined) return { entry: diagnostics.compactionBudget, slot: 'compactionBudget' }
  if (diagnostics.preTurnCancellation !== undefined) return { entry: diagnostics.preTurnCancellation, slot: 'preTurnCancellation' }
  if (diagnostics.capabilityApply !== undefined) return { entry: diagnostics.capabilityApply, slot: 'capabilityApply' }
  return undefined
}
