/**
 * The Profile section of one Member's editor: the desired revision the Host reports for this Member, the revision
 * history it can be moved to, and what this address actually applied.
 *
 * It is the same authoring service the Profile settings page uses, scoped to one address. The address is a
 * parameter rather than a selection, so this surface cannot drift onto another Member or another Workspace: every
 * read it issues names this Member and this Workspace, and the service drops any answer keyed to something else.
 */
import { useEffect, useSyncExternalStore, useState, type ReactElement } from 'react'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  AgentTeamAgentProfile,
  AgentTeamMemberId,
  AgentTeamProfileRevision,
  AgentTeamProfileRevisionId,
} from '@contexera/dsh-agent-team/types'
import { ProfileCreateDialog } from '../ProfileCreateDialog.tsx'
import { ProfileSurfacePanel } from '../ProfileSurfacePanel.tsx'
import { MemberProfileOverview } from './MemberProfileOverview.tsx'
import type { TeamConversationProps, TeamSidebarProps } from '../slots.ts'
import { submissionOf, versionOfRevision } from './profile-actual-view.ts'
import { desiredRecoveryOf, isSharedProfile } from './profile-authoring.ts'
import type { MemberAddress, MemberPersonalRead, ProfileAuthoringService } from './profile-authoring-service.ts'
import css from './profile.module.css'

export interface MemberProfileSectionProps {
  readonly service: ProfileAuthoringService
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly workspaceNameOf?: (workspaceId: string) => string | undefined
  readonly loadModels?: TeamSidebarProps['loadModels']
  readonly subscribeChanges?: TeamSidebarProps['subscribeChanges']
  readonly onEditPersona?: () => void
  readonly t: TeamConversationProps['t']
}

export function MemberProfileSection({ service, memberId, workspaceId, workspaceNameOf, t, loadModels, subscribeChanges, onEditPersona }: MemberProfileSectionProps) {
  const snapshot = useSyncExternalStore(service.subscribe, service.getSnapshot, service.getSnapshot)
  /** Which profile's revision history is expanded; the rows themselves always come from the Host read. */
  const [openProfileId, setOpenProfileId] = useState<string>()
  const [conflictVersion, setConflictVersion] = useState<number>()
  const [createOpen, setCreateOpen] = useState(false)

  useEffect(() => { void service.loadProfiles() }, [service])
  useEffect(() => {
    void service.loadMembers(workspaceId)
    void service.loadMember({ memberId, workspaceId })
    void service.loadMemberPersonal({ memberId, workspaceId })
    setConflictVersion(undefined)
  }, [service, memberId, workspaceId])
  useEffect(() => {
    if (subscribeChanges === undefined) return
    return subscribeChanges({ kind: 'presence', workspaceId }, () => { void service.loadMember({ memberId, workspaceId }) })
  }, [service, subscribeChanges, memberId, workspaceId])

  const expand = async (profile: AgentTeamAgentProfile): Promise<void> => {
    setOpenProfileId(profile.profileId)
    await service.loadRevisions(profile.profileId)
  }

  const address: MemberAddress = { memberId, workspaceId }
  const submission = snapshot.submission
  const selection = submission.kind === 'selected' ? submission.outcome : undefined
  const selectionRecovery = selection === undefined ? undefined : desiredRecoveryOf(selection)
  const saved = submission.kind === 'settled' ? submissionOf(submission.outcome) : undefined
  const personaSync = snapshot.personaSync
  const member = snapshot.member
  const revisions = snapshot.revisions
  const personal = snapshot.personal
  const sharedTemplates = snapshot.profiles.kind === 'ready' ? snapshot.profiles.profiles.filter(profile => isSharedProfile(profile.profileId)) : []

  /**
   * One Member's personal difference, read from the Host's own head: the recorded persona is shown read-only, and the
   * edit happens in the box this section points to, because a narrow submission would drop every other field.
   */
  const personalArea = (read: Extract<MemberPersonalRead, { kind: 'ready' }>): ReactElement => {
    const origin = read.revision.origin
    const memberLocal = origin.kind === 'member-local' ? origin : undefined
    const difference = memberLocal === undefined ? [] : Object.entries(memberLocal.diff)
    const persona = read.revision.config.persona
    const settledConflict = submission.kind === 'settled' && submission.outcome.kind === 'conflict'
      ? submission.outcome.headVersion
      : undefined
    const headVersion = settledConflict ?? conflictVersion ?? read.profile.headVersion
    return <>
      <p className={css.notice} data-personal-revision={read.revision.revisionId} data-personal-head-version={String(headVersion)}>{`${t('profilePersonalRevision')}: v${headVersion}`}</p>
      {origin.kind === 'adopted-legacy'
        ? <p className={css.notice}>{t('profilePersonalLegacyNote')}</p>
        : memberLocal !== undefined
          ? <p className={css.notice}>{t('profileDesiredLegacySource')}</p>
          : <p className={css.notice}>{`${t('profilePersonalSource')}: `}<span>{t('profilePersonalUnknownSource')}</span></p>}
      {difference.length > 0 && <ul className={css.list}>
        {difference.map(([field, value]) => <li key={field} className={css.row}>
          <span>{field === 'persona' ? t('profileAuthoringPersona') : field}</span>
          <span className={css.rowMeta}>{typeof value === 'string' ? value : JSON.stringify(value)}</span>
        </li>)}
      </ul>}
      <p className={css.notice} data-persona-readonly="">{`${t('profileAuthoringPersona')}: ${persona}`}</p>
      <p className={css.notice}>{t('memberPersonaReadOnly')}</p>
      <p className={css.notice} data-personal-desired-note="">{t('profilePersonalDesiredNote')}</p>
      {onEditPersona !== undefined && <div className={css.actions}>
        <Button size="sm" variant="outline" onClick={onEditPersona}>{t('profilePersonalGoPersona')}</Button>
      </div>}
      {memberLocal !== undefined && !difference.every(([field]) => field === 'persona') && <p className={css.notice}>{t('profilePersonalMixedNote')}</p>}
      {memberLocal === undefined && <>
        <p className={css.notice}>{t('profilePersonaEntryLegacy')}</p>
        <div className={css.actions}>
          <Button variant="outline" onClick={() => { setCreateOpen(true) }}>{t('profileGoCreate')}</Button>
        </div>
      </>}
    </>
  }

  const legacy = member.kind === 'ready' && member.desired.source === 'legacy-synthesis'
  return <section className={css.section} aria-label={t('profileAuthoringTitle')} data-team-profile-authoring="" data-member-profile={memberId}>
    <h3 className={css.groupHeading} data-desired-revision={member.kind === 'ready' ? member.desired.revisionId : undefined}>{t('profileAuthoringDesired')}</h3>
    {member.kind === 'loading' && <p className={css.notice}>{t('profileAuthoringLoading')}</p>}
    {member.kind === 'failed' && <p className={css.failure}>{t('profileAuthoringReadFailed')}: {member.detail}</p>}
    {member.kind === 'ready' && <>
      {member.desired.source === 'legacy-synthesis'
        ? <>
          <p className={css.notice} data-desired-legacy={member.desired.revisionId}>{t('profileDesiredLegacy')}</p>
          <p className={css.notice}>{t('profileDesiredLegacySource')}</p>
        </>
        : null}
      {member.desired.version === undefined && <p className={css.notice}>{t('profileAuthoringNoVersion')}</p>}
      <ProfileSurfacePanel
        workspaceId={String(member.address.workspaceId)}
        desired={member.desired}
        actual={member.actual}
        {...(saved === undefined ? {} : { submission: saved })}
        {...(revisions.kind === 'ready' ? { versionOf: versionOfRevision(revisions.revisions) } : {})}
        t={t}
      />
      <MemberProfileOverview
        overview={snapshot.overview}
        {...(workspaceNameOf === undefined ? {} : { workspaceNameOf })}
        {...(revisions.kind === 'ready' ? { versionOf: versionOfRevision(revisions.revisions) } : {})}
        t={t}
      />
    </>}

    <h3 className={css.groupHeading}>{t('profilePersonalTitle')}</h3>
    <div className={css.group} data-member-personal-profile="">
      {(personal.kind === 'idle' || personal.kind === 'loading') && <p className={css.notice}>{t('profileAuthoringLoading')}</p>}
      {personal.kind === 'failed' && (legacy
        ? <>
          <p className={css.notice}>{t('profilePersonalLegacyTitle')}</p>
          <p className={css.notice}>{t('profilePersonalLegacyNext')}</p>
          <div className={css.actions}>
            <Button variant="outline" onClick={() => { setCreateOpen(true) }}>{t('profileGoCreate')}</Button>
          </div>
        </>
        : <>
          <p className={css.failure}>{t('profilePersonalMissing', { detail: personal.detail })}</p>
          <p className={css.notice}>{t('profilePersonalMissingHarmless')}</p>
          <p className={css.notice}>{t('profilePersonalMissingRetry')}</p>
          <div className={css.actions}>
            <Button size="sm" variant="outline" onClick={() => { void service.loadMemberPersonal(address) }}>{t('profilePersonalReread')}</Button>
          </div>
        </>)}
      {personal.kind === 'ready' && personalArea(personal)}
    </div>

    <h3 className={css.groupHeading}>{t('profileMemberRevisionsTitle')}</h3>
    {snapshot.profiles.kind === 'loading' && <p className={css.notice}>{t('profileAuthoringLoading')}</p>}
    {snapshot.profiles.kind === 'failed' && <p className={css.failure}>{t('profileAuthoringReadFailed')}: {snapshot.profiles.detail}</p>}
    {snapshot.profiles.kind === 'ready' && (sharedTemplates.length === 0
      ? <div className={css.notice}>
        <p>{t('profileMemberEmptyProfiles')}</p>
        <Button variant="outline" onClick={() => { setCreateOpen(true) }}>{t('profileGoCreate')}</Button>
      </div>
      : <ul className={css.list}>
        {sharedTemplates.map(profile => <li key={profile.profileId} className={css.row}>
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
                    disabled={member.kind !== 'ready' || member.desired.version === undefined || submission.kind === 'submitting'}
                    onClick={() => {
                      if (member.kind !== 'ready' || member.desired.version === undefined) return
                      void service.selectDesired(address, revision.revisionId as AgentTeamProfileRevisionId, revision.config.persona)
                    }}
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
    {personaSync.kind === 'stale' && <div className={css.failure} role="alert">
       <p>{t('personaSyncStale')}</p>
       <div className={css.actions}>
         <Button size="sm" variant="outline" onClick={() => { void service.retryPersonaSync() }}>{t('retry')}</Button>
       </div>
     </div>}
     {personaSync.kind === 'conflict' && <div className={css.notice} role="alert">
       <p>{t('personaSyncConflict')}</p>
       <div className={css.actions}>
         <Button size="sm" variant="outline" onClick={() => { void service.overwritePersona() }}>{t('personaSyncOverwrite')}</Button>
         <Button size="sm" variant="outline" onClick={() => { service.keepPersona() }}>{t('personaSyncKeep')}</Button>
       </div>
     </div>}
    <ProfileCreateDialog
      open={createOpen}
      onClose={() => { setCreateOpen(false) }}
      service={service}
      {...(loadModels === undefined ? {} : { loadModels })}
      onCreated={async () => { await service.loadProfiles() }}
      t={t}
    />
  </section>
}
