/**
 * The Profile section of one Member's editor: the desired revision the Host reports for this Member, the revision
 * history it can be moved to, and what this address actually applied.
 *
 * It is the same authoring service the Profile settings page uses, scoped to one address. The address is a
 * parameter rather than a selection, so this surface cannot drift onto another Member or another Workspace: every
 * read it issues names this Member and this Workspace, and the service drops any answer keyed to something else.
 */
import { useEffect, useSyncExternalStore, useState } from 'react'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  AgentTeamAgentProfile,
  AgentTeamMemberId,
  AgentTeamProfileRevisionId,
} from '@contexera/dsh-agent-team/types'
import { ProfileSurfacePanel } from '../ProfileSurfacePanel.tsx'
import { MemberProfileOverview } from './MemberProfileOverview.tsx'
import type { TeamConversationProps } from '../slots.ts'
import { submissionOf } from './profile-actual-view.ts'
import { desiredRecoveryOf } from './profile-authoring.ts'
import type { MemberAddress, ProfileAuthoringService } from './profile-authoring-service.ts'
import css from './profile.module.css'

export interface MemberProfileSectionProps {
  readonly service: ProfileAuthoringService
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly t: TeamConversationProps['t']
}

export function MemberProfileSection({ service, memberId, workspaceId, t }: MemberProfileSectionProps) {
  const snapshot = useSyncExternalStore(service.subscribe, service.getSnapshot, service.getSnapshot)
  /** Which profile's revision history is expanded; the rows themselves always come from the Host read. */
  const [openProfileId, setOpenProfileId] = useState<string>()

  useEffect(() => { void service.loadProfiles() }, [service])
  useEffect(() => {
    void service.loadMember({ memberId, workspaceId })
  }, [service, memberId, workspaceId])

  const expand = async (profile: AgentTeamAgentProfile): Promise<void> => {
    setOpenProfileId(profile.profileId)
    await service.loadRevisions(profile.profileId)
  }

  const address: MemberAddress = { memberId, workspaceId }
  const submission = snapshot.submission
  const selection = submission.kind === 'selected' ? submission.outcome : undefined
  const selectionRecovery = selection === undefined ? undefined : desiredRecoveryOf(selection)
  const saved = submission.kind === 'settled' ? submissionOf(submission.outcome) : undefined
  const member = snapshot.member
  const revisions = snapshot.revisions

  return <section className={css.section} aria-label={t('profileAuthoringTitle')} data-team-profile-authoring="" data-member-profile={memberId}>
    <h3 className={css.groupHeading}>{t('profileAuthoringDesired')}</h3>
    {member.kind === 'loading' && <p className={css.notice}>{t('profileAuthoringLoading')}</p>}
    {member.kind === 'failed' && <p className={css.failure}>{t('profileAuthoringReadFailed')}: {member.detail}</p>}
    {member.kind === 'ready' && <>
      <p className={css.notice} data-desired-revision={member.desired.revisionId}>
        {`${t('profileAuthoringDesired')}: ${member.desired.revisionId} (${member.desired.source})`}
      </p>
      {member.desired.version === undefined && <p className={css.notice}>{t('profileAuthoringNoVersion')}</p>}
      <ProfileSurfacePanel
        workspaceId={String(member.address.workspaceId)}
        desired={member.desired}
        actual={member.actual}
        {...(saved === undefined ? {} : { submission: saved })}
        t={t}
      />
      <MemberProfileOverview overview={snapshot.overview} t={t} />
    </>}

    <h3 className={css.groupHeading}>{t('profileAuthoringRevisions')}</h3>
    {snapshot.profiles.kind === 'loading' && <p className={css.notice}>{t('profileAuthoringLoading')}</p>}
    {snapshot.profiles.kind === 'failed' && <p className={css.failure}>{t('profileAuthoringReadFailed')}: {snapshot.profiles.detail}</p>}
    {snapshot.profiles.kind === 'ready' && (snapshot.profiles.profiles.length === 0
      ? <p className={css.notice}>{t('profileAuthoringEmptyProfiles')}</p>
      : <ul className={css.list}>
        {snapshot.profiles.profiles.map(profile => <li key={profile.profileId} className={css.row}>
          <span>{profile.name}</span>
          <span className={css.rowMeta}>{`v${profile.headVersion}`}</span>
          <Button onClick={() => { void expand(profile) }}>{t('profileAuthoringEdit')}</Button>
          {openProfileId === profile.profileId && revisions.kind === 'ready' && revisions.profile.profileId === profile.profileId && (
            revisions.revisions.length === 0
              ? <p className={css.notice}>{t('profileAuthoringEmptyRevisions')}</p>
              : <ul className={css.list}>
                {revisions.revisions.map(revision => <li key={revision.revisionId} className={css.row}>
                  <span>{`v${revision.version}`}</span>
                  <span className={css.rowMeta}>{revision.name}</span>
                  <Button
                    disabled={member.kind !== 'ready' || submission.kind === 'submitting'}
                    onClick={() => { void service.selectDesired(address, revision.revisionId as AgentTeamProfileRevisionId) }}
                  >{t('profileAuthoringSelect')}</Button>
                </li>)}
              </ul>
          )}
          {openProfileId === profile.profileId && revisions.kind === 'failed' && (
            <p className={css.failure}>{t('profileAuthoringReadFailed')}: {revisions.detail}</p>
          )}
        </li>)}
      </ul>)}

    {selection !== undefined && <p className={css.notice}>
      {selection.kind === 'accepted' || selection.kind === 'unchanged' ? t('profileAuthoringSelected') : ''}
    </p>}
    {selectionRecovery !== undefined && <p className={css.failure}>{t(selectionRecovery)}</p>}
  </section>
}
