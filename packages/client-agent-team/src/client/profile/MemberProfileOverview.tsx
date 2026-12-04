/**
 * Every participating address of one Member, as one read collected them: the record each address reported, or the
 * read that did not answer. It is read-only and issues no Remote call of its own — the facts are already in the
 * authoring Module's short-lived snapshot.
 *
 * Three things this surface never does: it never fills a failed read in as a pending or failed application, it never
 * says the Profile is applied at every address (no read here proves that), and it states the partial sentence only
 * from a record that is known to miss the target.
 */
import type { TeamConversationProps } from '../slots.ts'
import { applicationKey, axisKey, overviewSummary } from '../profile-surface.ts'
import type { OverviewRead } from './profile-authoring-service.ts'
import css from './profile.module.css'

export function MemberProfileOverview({ overview, t }: {
  readonly overview: OverviewRead
  readonly t: TeamConversationProps['t']
}) {
  if (overview.kind === 'idle') return null
  const partial = overview.kind === 'ready'
    ? overviewSummary({ revisionId: String(overview.targetRevisionId), source: overview.targetSource }, overview.records)
    : undefined
  const target = overview.targetRevisionId === undefined ? undefined : String(overview.targetRevisionId)
  return <section className={css.overview} data-profile-overview="" aria-label={t('profileOverviewTitle')}>
    <h3 className={css.groupHeading}>{t('profileOverviewTitle')}</h3>
    {target !== undefined && <p className={css.notice} data-profile-overview-target={target}>
      {`${t('profileAuthoringDesired')}: ${target}`}
    </p>}
    {overview.kind === 'loading' && <p className={css.notice}>{t('profileOverviewLoading')}</p>}
    {overview.kind === 'failed' && <p className={css.failure}>
      {t('profileOverviewIncompleteRead')}{overview.detail === undefined || overview.detail === '' ? '' : `: ${overview.detail}`}
    </p>}
    {overview.kind === 'ready' && <>
      {partial !== undefined && <p className={css.notice}>{t(partial)}</p>}
      <ul className={css.overviewRows}>
        {overview.records.map(record => <li key={record.key.workspaceId} className={css.overviewRow} data-profile-workspace={record.key.workspaceId}>
          <span className={css.overviewAddress}>{record.key.workspaceId}</span>
          {record.kind === 'read-failure'
            ? <span className={css.overviewFailure}>{t('profileOverviewReadFailed')}</span>
            : <>
              <span className={css.overviewRecord} data-profile-record={record.application.kind}>
                <span>{t(applicationKey(record.application))}</span>
                {`: ${record.application.revisionId}`}
              </span>
              <ul className={css.overviewFields}>
                {record.axes.length === 0
                  ? <li data-profile-field="unreported">{t(axisKey(undefined))}</li>
                  : record.axes.map((axis, index) => <li key={index}>
                    <span>{t(axis.label)}</span>
                    <span data-profile-field={axis.state.kind}>{t(axisKey(axis.state))}</span>
                  </li>)}
              </ul>
            </>}
        </li>)}
      </ul>
    </>}
  </section>
}
