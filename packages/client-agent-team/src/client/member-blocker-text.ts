import type { AgentTeamClientMemberStatus, AgentTeamMemberDiagnostic } from '@contexera/dsh-agent-team/types'
import type { TeamKey } from './locales.ts'

/** The one phrase a class speaks when it has no step to grade. */
const SINGLE_PHRASE: Partial<Record<AgentTeamMemberDiagnostic['class'], TeamKey>> = {
  'runtime': 'blockerRuntime',
  'activation': 'blockerActivation',
  'rollover': 'blockerRollover',
  'notification-stopped': 'blockerNotificationStopped',
}

/** The copy one blocking reason renders on each of a member row's three exits. */
export interface MemberBlockerCopy {
  readonly title: TeamKey
  readonly panel: TeamKey
  readonly sentence: TeamKey
  readonly next?: TeamKey
}

export function memberBlockerCopy(blocker: Pick<AgentTeamMemberDiagnostic, 'class' | 'code'>): MemberBlockerCopy | undefined {
  if (blocker.class === 'preset-composition') {
    return { title: 'blockerPresetTitle', panel: 'blockerPreset', sentence: 'routeFailurePresetComposition', next: 'routeFailurePresetCompositionNext' }
  }
  // @pm's one-phrase classes: no step to name and no next step to grade, so all three exits say the same thing.
  const single = SINGLE_PHRASE[blocker.class]
  if (single !== undefined) return { title: single, panel: single, sentence: single }
  if (blocker.class !== 'route-admission-paused') return undefined
  return blocker.code === 'CAPACITY_UNKNOWN'
    ? { title: 'blockerCapacityTitle', panel: 'blockerCapacity', sentence: 'routeFailureRouteAdmission', next: 'routeFailureRouteAdmissionNext' }
    : { title: 'blockerPausedTitle', panel: 'blockerPaused', sentence: 'routeFailureUnknown' }
}

export function memberBlockers(status: Pick<AgentTeamClientMemberStatus, 'diagnostic' | 'diagnostics'>): readonly AgentTeamMemberDiagnostic[] {
  if (status.diagnostics !== undefined) return status.diagnostics
  return status.diagnostic === undefined ? [] : [status.diagnostic]
}
