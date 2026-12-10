import type { AgentTeamProfileActual } from '@contexera/dsh-agent-team/types'
import type { TeamConversationProps } from './slots.ts'
import {
  addressKey,
  applicationKey,
  applicationSummary,
  axisKey,
  submissionKey,
  type ProfileSubmissionState,
  type ProfileTargetState,
} from './profile-surface.ts'
import { applicationOf, axesOf } from './profile/profile-actual-view.ts'
import css from './profile-surface.module.css'

/**
 * The Profile surface as the Human sees it: what this submission did, which address it is describing, the revision
 * that address's application record names, one line per reported field, and the one sentence the record supports.
 *
 * The address check is structural rather than cosmetic: an address other than the one being rendered gets no
 * application line and no axis rows at all, so there is no path where another Workspace's applied state can appear
 * on this screen. The sentence above the axes reads the application record, not a sum of field states: fields that
 * happen to be applied say nothing about whether this address reached the target the Human selected.
 */
export function ProfileSurfacePanel({ workspaceId, desired, actual, submission, versionOf, t }: {
  readonly workspaceId: string
  readonly desired: ProfileTargetState
  readonly actual: AgentTeamProfileActual
  readonly submission?: ProfileSubmissionState | undefined
  readonly versionOf?: (revisionId: string) => number | undefined
  readonly t: TeamConversationProps['t']
}) {
  const address = addressKey(workspaceId, String(actual.key.workspaceId))
  if (address !== 'profileThisAddress') {
    return <section className={css.panel} data-address="other">
      <p className={css.foreign}>{t('profileOtherAddress')}</p>
    </section>
  }

  const application = applicationOf(actual)
  const axes = axesOf(actual)
  const summary = applicationSummary(desired, application, axes.length)

  return <section className={css.panel} data-address="this">
    {submission !== undefined && <p className={css.submission}>{t(submissionKey(submission))}</p>}
    {summary !== undefined && <p className={summary === 'profileTargetApplied' ? css.applied : css.incomplete}>{t(summary)}</p>}
    <p className={css.application} data-profile-application={application.kind}>
      <span className={css.applicationLabel}>{t(applicationKey(application))}</span>
      {versionOf?.(String(application.revisionId)) === undefined
        ? null
        : ` · ${t('profileOverviewVersion', { version: versionOf(String(application.revisionId)) ?? 0 })}`}
    </p>
    <ul className={css.axes}>
      {axes.length === 0
        ? <li data-axis="unreported">{t(axisKey(undefined))}</li>
        : axes.map((axis, index) => <li key={index}>
          <span className={css.axisName}>{t(axis.label)}</span>
          <span data-axis={axis.state.kind}>{t(axisKey(axis.state))}</span>
        </li>)}
    </ul>
  </section>
}
