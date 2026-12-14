import type { AgentTeamProfileActual } from '@contexera/dsh-agent-team/types'
import type { TeamConversationProps } from './slots.ts'
import {
  addressKey,
  applicationKey,
  applicationSummary,
  axisKey,
  personaNoteKey,
  recordNote,
  submissionKey,
  targetCompareKey,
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
  const version = versionOf?.(String(application.revisionId))
  const axes = axesOf(actual)
  const summary = applicationSummary(desired, application, axes.length)
  const targetVersion = versionOf?.(desired.revisionId)
  const compare = targetCompareKey(desired, application, targetVersion, version)
  const record = recordNote(application, axes.length)
  const persona = personaNoteKey(axes)

  return <section className={css.panel} data-address="this">
    {submission !== undefined && <p className={css.submission}>{t(submissionKey(submission))}</p>}
    {summary !== undefined && <p className={summary === 'profileTargetApplied' ? css.applied : css.incomplete}>{t(summary)}</p>}
    {compare !== undefined && <p className={css.incomplete} data-profile-compare="">{t('profileTargetCompare', { target: String(targetVersion), actual: String(version) })}</p>}
    <p className={css.application} data-profile-application={application.kind}>
      <span className={css.applicationLabel}>{t(applicationKey(application))}</span>
      {version === undefined ? null : ` · ${t('profileOverviewVersion', { version })}`}
    </p>
    {record !== undefined && <p className={css.application} data-profile-record="">{t(record)}</p>}
    <ul className={css.axes}>
      {axes.length === 0
        ? <li data-axis="unreported">{t(axisKey(undefined))}</li>
        : axes.map((axis, index) => <li key={index}>
          <span className={css.axisName}>{t(axis.label)}</span>
          <span data-axis={axis.state.kind}>{t(axisKey(axis.state))}</span>
        </li>)}
    </ul>
    {persona !== undefined && <p className={css.incomplete} data-profile-persona="">{t(persona)}</p>}
  </section>
}
