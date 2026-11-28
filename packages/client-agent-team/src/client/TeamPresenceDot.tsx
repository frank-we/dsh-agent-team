import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AgentTeamClientMemberStatus } from '@contexera/dsh-agent-team/types'
import type { TeamSidebarProps } from './slots.ts'
import { TeamStateDot } from './TeamStateDot.tsx'
import type { TeamStateDotState } from './TeamStateDot.tsx'
import css from './presence.module.css'

/** The narrow shape a row's dot needs: the address's presence and its own diagnostic, from either a status or a view. */
export type PresenceFacts = Pick<AgentTeamClientMemberStatus, 'presence' | 'diagnostic'>

export function presenceLabel(status: PresenceFacts, t: TeamSidebarProps['t']): string {
  const label = status.presence === 'available' ? t('statusAvailable')
    : status.presence === 'working' ? t('statusWorking')
      : status.presence === 'error' ? t('statusError') : t('statusUnavailable')
  return status.diagnostic === undefined ? label : `${label}: ${diagnosticText(status)}`
}

export function diagnosticText(status: Pick<AgentTeamClientMemberStatus, 'diagnostic'>): string {
  const diagnostic = status.diagnostic
  if (diagnostic === undefined) return ''
  return diagnostic.location === undefined ? diagnostic.detail : `${diagnostic.detail} (${diagnostic.location.path})`
}

export function restartOffered(status: PresenceFacts): boolean {
  return status.diagnostic?.class !== 'rollover'
}

export function presenceDotState(presence: PresenceFacts['presence']): TeamStateDotState {
  return presence === 'available' ? 'done' : presence === 'working' ? 'ongoing' : presence === 'error' ? 'error' : 'quiet'
}

export function TeamPresenceDot({ status, t }: {
  readonly status: PresenceFacts
  readonly t: TeamSidebarProps['t']
}) {
  const label = presenceLabel(status, t)
  return (
    <Tooltip label={label} delayMs={300}>
      <span className={css.target} role="img" aria-label={label}>
        <TeamStateDot state={presenceDotState(status.presence)} />
      </span>
    </Tooltip>
  )
}
