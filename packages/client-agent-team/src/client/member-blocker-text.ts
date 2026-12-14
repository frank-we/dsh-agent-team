import type { AgentTeamClientMemberStatus, AgentTeamMemberDiagnostic } from '@contexera/dsh-agent-team/types'
import type { TeamKey } from './locales.ts'

/** The copy one blocking reason renders on each of a member row's three exits. */
export interface MemberBlockerCopy {
  readonly title: TeamKey
  readonly panel: TeamKey
  readonly sentence: TeamKey
  readonly next?: TeamKey
}

/** The words each blocking class renders, or nothing when this build has no copy for it. */
export function memberBlockerCopy(blocker: Pick<AgentTeamMemberDiagnostic, 'class' | 'code'>): MemberBlockerCopy | undefined {
  if (blocker.class === 'preset-composition') {
    return { title: 'blockerPresetTitle', panel: 'blockerPreset', sentence: 'routeFailurePresetComposition', next: 'routeFailurePresetCompositionNext' }
  }
  if (blocker.class !== 'route-admission-paused') return undefined
  return blocker.code === 'CAPACITY_UNKNOWN'
    ? { title: 'blockerCapacityTitle', panel: 'blockerCapacity', sentence: 'routeFailureRouteAdmission', next: 'routeFailureRouteAdmissionNext' }
    : { title: 'blockerPausedTitle', panel: 'blockerPaused', sentence: 'routeFailureUnknown' }
}

export function memberBlockers(status: Pick<AgentTeamClientMemberStatus, 'diagnostic' | 'diagnostics'>): readonly AgentTeamMemberDiagnostic[] {
  if (status.diagnostics !== undefined) return status.diagnostics
  return status.diagnostic === undefined ? [] : [status.diagnostic]
}
