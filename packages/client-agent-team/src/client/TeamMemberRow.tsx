import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AgentTeamClientMemberStatus } from '@contexera/dsh-agent-team/types'
import type { TeamSidebarProps } from './slots.ts'
import { TeamMemberAvatar } from './TeamMemberAvatar.tsx'
import type { MemberExecutionView } from './memberExecution.ts'
import css from './member-row.module.css'

/**
 * The address facts a row draws from: the shape every derived view carries, so a roster status cannot satisfy it —
 * `openable` exists on a view alone. That is what forces a surface with no address to compose through
 * `memberCatalogView` instead of handing the Member-wide aggregate in as if it were this address's answer.
 */
export type RowAddressFacts = Pick<MemberExecutionView, 'presence' | 'diagnostic' | 'capabilityState' | 'openable'>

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
  /** This address's own facts, so the dot, the label and the capability chip describe the address this row draws. */
  readonly presence?: RowAddressFacts | undefined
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
  const capabilityState = presence?.capabilityState
  return <>
    <TeamMemberAvatar status={status} {...(presence === undefined ? {} : { presence })} t={t} />
    <span className={className === undefined ? css.copy : `${css.copy} ${className}`}>
      <strong>{name ?? `@${status.member.handle.replace(/^@/, '')}`}</strong>
      {/* Only a view that named this address carries the field, so its absence is this address having no answer. */}
      {capabilityState === undefined ? null : <span className={css.capability} data-team-member-capability={capabilityState}>{t(capabilityState === 'applied' ? 'capabilityAppliedHere' : 'capabilityPendingHere')}</span>}
      <small>{status.member.description}</small>
      {note?.map(line => <small key={line}>{line}</small>)}
    </span>
  </>
}

/** The action is the row's only chrome; a row without one collapses the trailing track, handing its width to the description. */
export function TeamMemberRow({ status, presence, action, error, className, t }: {
  readonly status: AgentTeamClientMemberStatus
  /**
   * The address facts of the address this row draws. Required, with no default: a default would silently restore the
   * Member-wide aggregate for whichever surface forgets to pass one, which is the read this channel exists to stop. A
   * surface with no address composes `memberCatalogView` instead: the catalog names no Workspace, so its view carries
   * no capability state, and the row keeps silent about this address rather than speaking in borrowed words.
   */
  readonly presence: RowAddressFacts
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
