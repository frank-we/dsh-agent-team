import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AgentTeamClientMemberStatus } from '@contexera/dsh-agent-team/types'
import type { TeamSidebarProps } from './slots.ts'
import { TeamMemberAvatar } from './TeamMemberAvatar.tsx'
import type { PresenceFacts } from './TeamPresenceDot.tsx'
import css from './member-row.module.css'

export interface TeamMemberAction {
  readonly label: string
  /** Names the action for assistive tech when the visible label alone does not say which Member it acts on. */
  readonly ariaLabel?: string
  readonly onSelect: () => void
  readonly disabled?: boolean
}

/**
 * The one place a Member's identity is drawn, so identity, tone and truncation cannot drift between surfaces. A fragment, not a
 * row: each surface owns its row element and grid and places this in the first two tracks. The handle spelling is the surface's call.
 */
export function TeamMemberIdentity({ status, presence, name, className, note, t }: {
  readonly status: AgentTeamClientMemberStatus
  /** The reading Workspace's own presence facts, so the dot and the label describe the address this row draws. */
  readonly presence?: PresenceFacts | undefined
  readonly name?: string | undefined
  readonly className?: string | undefined
  /**
   * Lines the calling surface adds under the description when the Member's state in this view needs saying, most
   * important first. A list rather than one string: a row can owe the reader both a failure and a fact, and neither may
   * be dropped for the other.
   */
  readonly note?: readonly string[] | undefined
  readonly t: TeamSidebarProps['t']
}) {
  return <>
    <TeamMemberAvatar status={status} {...(presence === undefined ? {} : { presence })} t={t} />
    <span className={className === undefined ? css.copy : `${css.copy} ${className}`}>
      <strong>{name ?? `@${status.member.handle.replace(/^@/, '')}`}</strong>
      <small>{status.member.description}</small>
      {note?.map(line => <small key={line}>{line}</small>)}
    </span>
  </>
}

/** The action is the row's only chrome; a row without one collapses the trailing track, handing its width to the description. */
export function TeamMemberRow({ status, presence, action, error, className, t }: {
  readonly status: AgentTeamClientMemberStatus
  /**
   * The presence facts of the address this row draws. Required, with no default: a default would silently restore the
   * Member-wide aggregate for whichever surface forgets to pass one, which is the read this channel exists to stop. A
   * surface with no address to speak from passes the aggregate itself and says why.
   */
  readonly presence: PresenceFacts
  readonly action?: TeamMemberAction | undefined
  readonly error?: string | undefined
  readonly className?: string | undefined
  readonly t: TeamSidebarProps['t']
}) {
  return <div className={className === undefined ? css.row : `${css.row} ${className}`} data-team-member-row>
    <TeamMemberIdentity status={status} presence={presence} t={t} />
    {action !== undefined && <Button size="sm" variant="outline" className={css.action} disabled={action.disabled === true} {...(action.ariaLabel === undefined ? {} : { 'aria-label': action.ariaLabel })} onClick={action.onSelect}>{action.label}</Button>}
    {error !== undefined && <p className={css.error} role="alert">{error}</p>}
  </div>
}
