import type { CSSProperties } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AgentTeamClientMemberStatus } from '@contexera/dsh-agent-team/types'
import type { TeamSidebarProps } from './slots.ts'
import { memberHue } from './team-formatters.ts'
import { presenceDotState, presenceLabel, type PresenceFacts } from './TeamPresenceDot.tsx'
import { TeamStateDot } from './TeamStateDot.tsx'
import css from './sidebar.module.css'

export function TeamMemberAvatar({ status, presence, t }: {
  readonly status: AgentTeamClientMemberStatus
  /** The reading Workspace's own presence facts; absent only where the surface has no address to speak from. */
  readonly presence?: PresenceFacts | undefined
  readonly t: TeamSidebarProps['t']
}) {
  const facts = presence ?? status
  const label = presenceLabel(facts, t)
  const state = presenceDotState(facts.presence)
  return (
    <Tooltip label={label} delayMs={300}>
      <span
        className={css.agentAvatar}
        style={{ '--team-avatar-hue': memberHue(status.member.memberId) } as CSSProperties}
        role="img"
        aria-label={label}
      >
        {status.member.handle.replace('@', '').slice(0, 1).toUpperCase()}
        <span className={css.agentAvatarBadge} aria-hidden="true">
          <TeamStateDot state={state} />
        </span>
      </span>
    </Tooltip>
  )
}
