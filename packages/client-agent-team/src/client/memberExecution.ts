import type { AgentTeamClientExecutionStatus, AgentTeamClientMemberStatus, AgentTeamMemberDiagnostic } from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'

/**
 * One Member row as the page in this Workspace may draw it: the global lifecycle decides identity and menu actions, the
 * address's own projection decides the dot, the failure line, and whether a Session here may be opened. Composing them
 * once, here, is what keeps the row and the chip from inventing two different answers for the same Member.
 */
export interface MemberExecutionView {
  /** The Member's global lifecycle, which outranks every local fact. */
  readonly globalAvailability: AgentTeamClientMemberStatus['member']['state']
  /** What this Workspace may say about execution; `unavailable` when no projection arrived for it. */
  readonly availability: AgentTeamClientExecutionStatus['availability']
  readonly presence: AgentTeamClientExecutionStatus['presence']
  /** This address's failure only; another Workspace's diagnostic is never borrowed to explain this row. */
  readonly diagnostic?: AgentTeamMemberDiagnostic
  /** The Session this Workspace holds, absent when it holds none. */
  readonly sessionId?: AgentTeamClientMemberStatus['sessions'][number]['sessionId']
  /** Whether the row may open that Session: a live address with a Session, never an optimistic guess. */
  readonly openable: boolean
}

/**
 * Project one roster row into the page's Workspace. The lifecycle comes from the Member's own state, not from the
 * aggregate: that aggregate folds one address's runtime into a Member-wide word, which is why a Member that is down in A
 * must not read as unavailable in B. A projection that arrived for another Workspace is ignored rather than trusted —
 * the field names its address, so a mismatched read is a missing read, and the row says it does not know this address
 * instead of falling back to the origin aggregate. Only a roster read that never named a Workspace (no projection at
 * all) keeps the aggregate it was loaded with.
 */
export function memberExecutionView(status: AgentTeamClientMemberStatus, workspaceId: WorkspaceId): MemberExecutionView {
  const sessionId = status.sessions.find(session => session.workspaceId === workspaceId)?.sessionId
  if (status.member.state !== 'enabled') {
    // A global lifecycle fact is not a local failure: the row reports the lifecycle and offers no Session here.
    return { globalAvailability: status.member.state, availability: globalAvailabilityOf(status.member.state), presence: 'unavailable', openable: false }
  }
  const scoped = status.execution?.workspaceId === workspaceId ? status.execution : undefined
  if (scoped === undefined) {
    // No projection at all is the global catalog read, which still speaks in the aggregate's words; a projection naming
    // another Workspace is this address having no answer, which is not the same thing.
    return status.execution === undefined
      ? {
        globalAvailability: status.member.state,
        availability: status.availability === 'active' ? 'active' : 'unavailable',
        presence: status.presence,
        ...(status.diagnostic === undefined ? {} : { diagnostic: status.diagnostic }),
        ...(sessionId === undefined ? {} : { sessionId }),
        openable: status.availability === 'active' && sessionId !== undefined,
      }
      : { globalAvailability: status.member.state, availability: 'unavailable', presence: 'unavailable', openable: false }
  }
  const diagnostic = scoped.diagnostic
  return {
    globalAvailability: status.member.state,
    availability: scoped.availability,
    presence: scoped.presence,
    ...(diagnostic === undefined ? {} : { diagnostic }),
    ...(sessionId === undefined ? {} : { sessionId }),
    openable: scoped.availability === 'active' && sessionId !== undefined,
  }
}

/** A Member's own lifecycle in the execution vocabulary: only `suspended` and `archived` have a local-looking word. */
function globalAvailabilityOf(state: AgentTeamClientMemberStatus['member']['state']): AgentTeamClientExecutionStatus['availability'] {
  if (state === 'suspended') return 'suspended'
  if (state === 'archived') return 'retired'
  return 'unavailable'
}
