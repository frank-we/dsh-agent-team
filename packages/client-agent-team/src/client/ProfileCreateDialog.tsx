import { useState } from 'react'
import type { AgentTeamAgentProfile, AgentTeamProfileRevision } from '@contexera/dsh-agent-team/types'
import { Button, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TeamConversationProps, TeamSidebarProps } from './slots.ts'
import { ProfileModelFields } from './profile/ProfileModelFields.tsx'
import { draftOf, recoveryOf, type ProfileDraft } from './profile/profile-authoring.ts'
import type { ProfileAuthoringService } from './profile/profile-authoring-service.ts'
import createCss from './create.module.css'
import profileCss from './profile/profile.module.css'

/**
 * The in-place 「新建 Profile」 form the add-Agent dialog and a Member's Profile section both host: the same create
 * request the settings page sends, with the new profile and revision handed back so the host selects what it built.
 */
export function ProfileCreateDialog({ open, onClose, service, onCreated, loadModels, t }: {
  readonly open: boolean
  readonly onClose: () => void
  readonly service: ProfileAuthoringService
  readonly onCreated: (profile: AgentTeamAgentProfile, revision: AgentTeamProfileRevision) => Promise<void> | void
  /** The Host catalog the settings page's own form reads; without it this dialog cannot offer the same one-pick model cell. */
  readonly loadModels?: TeamSidebarProps['loadModels']
  readonly t: TeamConversationProps['t']
}) {
  const [draft, setDraft] = useState<ProfileDraft>(() => draftOf({ kind: 'new' }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const close = (): void => {
    if (busy) return
    setError(undefined)
    setDraft(draftOf({ kind: 'new' }))
    onClose()
  }

  const submit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (busy || draft.name.trim() === '') return
    setBusy(true)
    setError(undefined)
    try {
      const outcome = await service.save({ kind: 'new' }, { ...draft, name: draft.name.trim() })
      if (outcome.kind === 'accepted' || outcome.kind === 'unchanged') {
        setDraft(draftOf({ kind: 'new' }))
        await onCreated(outcome.profile, outcome.revision)
        onClose()
        return
      }
      const recovery = recoveryOf(outcome)
      setError(recovery === undefined ? t('profileRejected') : t(recovery))
    } finally {
      setBusy(false)
    }
  }

  return <Modal
    open={open}
    onClose={close}
    title={t('profileAuthoringNew')}
    closeLabel={t('close')}
    contentClassName={createCss.dialogContent!}
    footer={<><Button variant="outline" disabled={busy} onClick={close}>{t('cancel')}</Button><Button type="submit" form="team-profile-create-form" variant="primary" disabled={busy || draft.name.trim() === ''}>{busy ? t('profileAuthoringSaving') : t('profileAuthoringSave')}</Button></>}
  >
    <form id="team-profile-create-form" className={createCss.form} onSubmit={event => { void submit(event) }}>
      <label className={createCss.field}><span>{t('profileAuthoringName')}</span><Input className={createCss.input!} value={draft.name} disabled={busy} autoFocus onChange={event => { setDraft({ ...draft, name: event.target.value }) }} /></label>
      <label className={createCss.field}><span>{t('profileAuthoringPersona')}</span><textarea className={profileCss.personaInput} rows={3} value={draft.persona} disabled={busy} onChange={event => { setDraft({ ...draft, persona: event.target.value }) }} /></label>
      <label className={createCss.field}><span>{t('profileAuthoringPreset')}</span><Input className={createCss.input!} value={draft.preset} disabled={busy} onChange={event => { setDraft({ ...draft, preset: event.target.value }) }} /></label>
      {loadModels === undefined
        ? <>
          <label className={createCss.field}><span>{t('profileAuthoringModelProvider')}</span><Input className={createCss.input!} value={draft.model.kind === 'pinned' ? draft.model.provider : ''} disabled={busy} onChange={event => {
            const provider = event.target.value
            setDraft({ ...draft, model: provider === '' ? { kind: 'inherit-host-default' } : { kind: 'pinned', provider, model: draft.model.kind === 'pinned' ? draft.model.model : '' } })
          }} /></label>
          {draft.model.kind === 'pinned' && <label className={createCss.field}><span>{t('profileAuthoringModelName')}</span><Input className={createCss.input!} value={draft.model.model} disabled={busy} onChange={event => { setDraft({ ...draft, model: { kind: 'pinned', provider: draft.model.kind === 'pinned' ? draft.model.provider : '', model: event.target.value } }) }} /></label>}
        </>
        : <ProfileModelFields
          model={draft.model}
          onChange={model => { setDraft({ ...draft, model }) }}
          loadModels={loadModels}
          disabled={busy}
          t={t}
        />}
      <p className={createCss.notice}>{t('profileCreateHint')}</p>
      {error !== undefined && <p className={createCss.error} role="alert">{error}</p>}
    </form>
  </Modal>
}
