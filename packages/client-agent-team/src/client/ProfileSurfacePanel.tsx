import type { TeamConversationProps } from './slots.ts'
import {
  addressKey,
  axisKey,
  mayShowApplied,
  submissionKey,
  type ProfileAxisState,
  type ProfileSubmissionState,
} from './profile-surface.ts'
import css from './profile-surface.module.css'

/**
 * The Profile surface as the Human sees it: what this submission did, which address it is describing, and one
 * line per axis state.
 *
 * The address check is structural rather than cosmetic: an address other than the one being rendered gets no
 * axis rows at all, so there is no path where another Workspace's applied state can appear on this screen. The
 * applied banner is likewise gated on every reported axis being applied, because an address that reported
 * nothing has not been applied.
 */
export function ProfileSurfacePanel({ workspaceId, describedWorkspaceId, submission, axes, t }: {
  readonly workspaceId: string
  readonly describedWorkspaceId: string
  readonly submission?: ProfileSubmissionState | undefined
  readonly axes: readonly ProfileAxisState[]
  readonly t: TeamConversationProps['t']
}) {
  const address = addressKey(workspaceId, describedWorkspaceId)
  if (address !== 'profileThisAddress') {
    return <section className={css.panel} data-address="other">
      <p className={css.foreign}>{t('profileOtherAddress')}</p>
    </section>
  }

  return <section className={css.panel} data-address="this">
    {submission !== undefined && <p className={css.submission}>{t(submissionKey(submission))}</p>}
    {mayShowApplied(workspaceId, describedWorkspaceId, axes) && <p className={css.applied}>{t('profileAppliedBanner')}</p>}
    <ul className={css.axes}>
      {axes.length === 0
        ? <li data-axis="unreported">{t(axisKey(undefined))}</li>
        : axes.map((axis, index) => <li key={index} data-axis={axis.kind}>{t(axisKey(axis))}</li>)}
    </ul>
  </section>
}
