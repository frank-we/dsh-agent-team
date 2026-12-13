import { useEffect, useId, useSyncExternalStore, useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  AgentTeamAgentProfile,
  AgentTeamProfileRevision,
} from '@contexera/dsh-agent-team/types'
import { ProfileFieldHelp, ProfileModelFields } from './ProfileModelFields.tsx'
import type { TeamNavigationSource } from '../slots.ts'
import { recoveryOf, draftOf, nameConflictOf, type ProfileDraft, type ProfileDraftBase } from './profile-authoring.ts'
import { submissionOf } from './profile-actual-view.ts'
import type { ProfileAuthoringService, ProfileAuthoringSnapshot } from './profile-authoring-service.ts'
import css from './profile.module.css'

/**
 * The Profile authoring surface: the list paints the left column, the selected Profile's form the right one, and a
 * failed save leaves the list and the revision history exactly as the last read reported them.
 */
export interface ProfileAuthoringInjected {
  readonly service: ProfileAuthoringService
  /** The Host-scoped model catalog the member editor also reads; the Profile form picks from the same rows. */
  readonly loadModels: import('../slots.ts').TeamSidebarProps['loadModels']
  /** The Workspace's own title, so the member list can say which Workspace it lists; absent until the roster reads. */
  readonly workspaceNameOf: (workspaceId: string) => string | undefined
  /** The Team's own navigation: the Workspace it shows is the only address whose applied state this page describes. */
  readonly navigation: TeamNavigationSource
}

export type ProfileAuthoringProps = PropsRuntime<'settings.section'> & PropsLocale<'team'> & ProfileAuthoringInjected

function useSnapshot(service: ProfileAuthoringService): ProfileAuthoringSnapshot {
  return useSyncExternalStore(service.subscribe, service.getSnapshot, service.getSnapshot)
}

const latestRevision = (revisions: readonly AgentTeamProfileRevision[]): AgentTeamProfileRevision | undefined =>
  revisions.reduce<AgentTeamProfileRevision | undefined>(
    (head, revision) => head === undefined || revision.version > head.version ? revision : head,
    undefined,
  )

/** Newest first: the list is a history, and the version the Host just made current belongs at the top. */
const newestFirst = (revisions: readonly AgentTeamProfileRevision[]): readonly AgentTeamProfileRevision[] =>
  [...revisions].sort((left, right) => right.version - left.version)

export function ProfileAuthoringSection({ service, loadModels, t }: ProfileAuthoringProps) {
  const snapshot = useSnapshot(service)
  const [base, setBase] = useState<ProfileDraftBase>()
  const [draft, setDraft] = useState<ProfileDraft>()
  const [selectedProfileId, setSelectedProfileId] = useState<string>()
  const [nameSettled, setNameSettled] = useState<string>()
  const baseId = useId()
  const nameId = `${baseId}-name`
  const personaId = `${baseId}-persona`
  const presetId = `${baseId}-preset`

  useEffect(() => { void service.loadProfiles() }, [service])

  const startNew = (): void => {
    setSelectedProfileId(undefined)
    setNameSettled(undefined)
    const next: ProfileDraftBase = { kind: 'new' }
    setBase(next)
    setDraft(draftOf(next))
  }

  const startEdit = async (profile: AgentTeamAgentProfile): Promise<void> => {
    setSelectedProfileId(profile.profileId)
    setNameSettled(undefined)
    await service.loadRevisions(profile.profileId)
    const read = service.getSnapshot().revisions
    const revision = read.kind === 'ready' ? latestRevision(read.revisions) : undefined
    if (revision === undefined) return
    const next: ProfileDraftBase = { kind: 'revision', profile, revision }
    setBase(next)
    setDraft(draftOf(next))
  }

  const submission = snapshot.submission
  const outcome = submission.kind === 'settled' ? submission.outcome : undefined
  const recovery = outcome === undefined ? undefined : recoveryOf(outcome)
  const saved = outcome === undefined ? undefined : submissionOf(outcome)
  const editingTitle = base === undefined ? undefined : base.kind === 'new' ? t('profileAuthoringNew') : base.profile.name
  const nameTaken = base === undefined || draft === undefined ? undefined
    : nameConflictOf(base, draft, snapshot.profiles.kind === 'ready' ? snapshot.profiles.profiles : [])
  const showNameTaken = draft !== undefined && ((nameTaken !== undefined && nameSettled === draft.name)
    || (outcome?.kind === 'rejected' && outcome.reason === 'name-conflict'))
  const selectedId = base?.kind === 'revision' ? base.profile.profileId : undefined

  return <section className={`${css.section} ${css.page}`} aria-label={t('profileAuthoringTitle')}>
    <div className={css.profileColumns}>
      <div className={css.profileList} data-profile-list>
        {snapshot.profiles.kind === 'loading' && <p className={css.notice}>{t('profileAuthoringLoading')}</p>}
        {snapshot.profiles.kind === 'failed' && <p className={css.failure}>{t('profileAuthoringReadFailed')}: {snapshot.profiles.detail}</p>}
        {snapshot.profiles.kind === 'ready' && (snapshot.profiles.profiles.length === 0
          ? <p className={css.notice}>{t('profileAuthoringEmptyProfiles')}</p>
          : <ul className={css.list}>
            {snapshot.profiles.profiles.map(profile => <li
              key={profile.profileId}
              className={`${css.row} ${css.profileRow}`}
              aria-current={selectedId === profile.profileId ? 'true' : undefined}
              aria-selected={selectedProfileId === profile.profileId}
              data-profile-row={profile.profileId}
            >
              <button type="button" className={css.rowSelect} aria-selected={selectedProfileId === profile.profileId || undefined} onClick={() => { void startEdit(profile) }}>
                <span className={css.rowName}>{profile.name}</span>
                <span className={css.rowMeta}>{`v${profile.headVersion}`}</span>
              </button>
            </li>)}
          </ul>)}
        <div className={css.actions}>
          <Button variant="outline" onClick={startNew}>{t('profileAuthoringNew')}</Button>
        </div>
      </div>

      <div className={css.profileForm} data-profile-editor>
        {draft !== undefined && base !== undefined && <form
          className={css.block}
          onSubmit={event => { event.preventDefault(); void service.save(base, draft) }}
        >
          <h3 className={css.editorTitle} data-profile-editor-title={editingTitle}>{editingTitle}</h3>
          <div className={css.field}>
            <div className={css.labelRow}><label className={css.label} htmlFor={nameId}>{t('profileAuthoringName')}</label></div>
            <Input
              id={nameId}
              value={draft.name}
              aria-describedby={showNameTaken ? `${baseId}-name-taken` : undefined}
              onChange={event => { setNameSettled(undefined); setDraft({ ...draft, name: event.target.value }) }}
              onBlur={event => { setNameSettled(event.target.value) }}
            />
            {showNameTaken && <p className={css.failure} id={`${baseId}-name-taken`} data-profile-name-taken>
              {t('profileAuthoringNameTaken', { name: nameTaken?.name ?? draft.name })}
            </p>}
          </div>
          <div className={css.field}>
            <div className={css.labelRow}>
              <label className={css.label} htmlFor={personaId}>{t('profileAuthoringPersona')}</label>
              <ProfileFieldHelp help={t('profileHelpPersona')} id={`${baseId}-persona-help`} />
            </div>
            <textarea
              id={personaId}
              className={css.personaInput}
              aria-describedby={`${baseId}-persona-help`}
              rows={3}
              value={draft.persona}
              onChange={event => { setDraft({ ...draft, persona: event.target.value }) }}
            />
          </div>
          <div className={css.field}>
            <div className={css.labelRow}>
              <label className={css.label} htmlFor={presetId}>{t('profileAuthoringPreset')}</label>
              <ProfileFieldHelp help={t('profileHelpPreset')} id={`${baseId}-preset-help`} />
            </div>
            <Input
              id={presetId}
              aria-describedby={`${baseId}-preset-help`}
              value={draft.preset}
              onChange={event => { setDraft({ ...draft, preset: event.target.value }) }}
            />
          </div>
          <p className={css.notice} data-preset-entry-manual>{`${t('presetEntryManual')} ${t('presetEntryManualWhere')}`}</p>
          <ProfileModelFields
            model={draft.model}
            onChange={model => { setDraft({ ...draft, model }) }}
            loadModels={loadModels}
            disabled={submission.kind === 'submitting'}
            t={t}
          />
          <p className={css.notice}>{draft.model.kind === 'inherit-host-default' ? t('profileAuthoringModelInherit') : ''}</p>
          <div className={css.actions}>
            <Button variant="outline" type="submit" disabled={submission.kind === 'submitting' || (draft.model.kind === 'pinned' && draft.model.model === '') || nameTaken !== undefined}>
              {submission.kind === 'submitting' ? t('profileAuthoringSaving') : t('profileAuthoringSave')}
            </Button>
            {nameTaken !== undefined && <span className={css.notice} data-profile-save-blocked>{t('profileAuthoringSaveBlockedByTakenName')}</span>}
          </div>
          {saved !== undefined && <p className={css.notice}>{t(saved.kind === 'rejected' ? 'profileRejected' : saved.kind === 'conflict' ? 'profileConflict' : saved.kind === 'unchanged' ? 'profileUnchanged' : 'profileSavedNotApplied')}</p>}
          {recovery !== undefined && <p className={css.failure}>{t(recovery)}</p>}
        </form>}

        {snapshot.revisions.kind === 'ready' && <div className={css.block}>
          <h3 className={css.groupHeading}>{t('profileAuthoringRevisions')}</h3>
          {snapshot.revisions.revisions.length === 0
            ? <p className={css.notice}>{t('profileAuthoringEmptyRevisions')}</p>
            : <ul className={css.list}>
              {newestFirst(snapshot.revisions.revisions).map(revision => <li key={revision.revisionId} className={css.row}>
                <span>{`v${revision.version}`}</span>
                <span className={css.rowMeta}>{revision.name}</span>
              </li>)}
            </ul>}
        </div>}
      </div>
    </div>
  </section>
}
