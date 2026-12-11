import { useEffect, useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { AgentTeamAgentProfileModel } from '@contexera/dsh-agent-team/types'
import { Button, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import { peekCatalogGroups, sharedCatalog } from '../TeamMemberEditor.tsx'
import type { TeamSidebarProps, TeamModelProviderGroup } from '../slots.ts'
import { SingleMenuField } from '../single-menu-field.tsx'
import css from './profile.module.css'

/** The Profile form's model cells: the catalog the member editor reads is the only source, so nothing unlisted is nameable. */
export type ProfileModelFieldsProps = {
  readonly model: AgentTeamAgentProfileModel
  readonly onChange: (model: AgentTeamAgentProfileModel) => void
  readonly loadModels: TeamSidebarProps['loadModels']
  readonly t: PropsLocale<'team'>['t']
  readonly disabled: boolean
}

export function ProfileModelFields({ model, onChange, loadModels, t, disabled }: ProfileModelFieldsProps) {
  const [groups, setGroups] = useState<readonly TeamModelProviderGroup[] | undefined>(() => peekCatalogGroups(loadModels))
  const [failure, setFailure] = useState<string>()
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let mounted = true
    let pending: ReturnType<TeamSidebarProps['loadModels']>
    try {
      pending = sharedCatalog(loadModels)
    } catch (error) {
      // A synchronously refused read (an undeclared remote, a dead scope) is the same retryable failure.
      setFailure(error instanceof Error ? error.message : String(error))
      return
    }
    void pending.then(
      result => {
        if (!mounted) return
        if (result.ok) {
          setGroups(result.value.groups)
          setFailure(undefined)
        } else {
          setFailure(result.error.message)
        }
      },
      (error: unknown) => { if (mounted) setFailure(error instanceof Error ? error.message : String(error)) },
    )
    return () => { mounted = false }
  }, [loadModels, reload])

  const provider = model.kind === 'pinned' ? model.provider : ''
  const providerItems: MenuEntry[] = [
    { id: '', label: t('profileModelFollowDefault') },
    ...(groups ?? []).map(group => ({ id: group.id, label: group.name })),
  ]
  const providerName = groups?.find(group => group.id === provider)?.name
  const models = groups?.find(group => group.id === provider)?.models ?? []
  const modelItems: MenuEntry[] = models.map(entry => ({ id: entry.id, label: entry.name }))
  const modelName = models.find(entry => entry.id === (model.kind === 'pinned' ? model.model : ''))?.name
  // Efforts come from the same catalog row the member editor reads; an effort it does not list is still shown as stored.
  const efforts = models.find(entry => entry.id === (model.kind === 'pinned' ? model.model : ''))?.reasoning?.efforts ?? []
  const effortId = model.kind === 'pinned' ? model.reasoningEffort : undefined
  const effortItems: MenuEntry[] = [
    { id: '', label: t('effortFollowDefault') },
    ...efforts.map(effort => ({ id: effort.id, label: effort.name })),
  ]
  const effortName = efforts.find(effort => effort.id === effortId)?.name

  return <>
    <div className={css.field}>
      <SingleMenuField
        label={t('profileAuthoringModelProvider')}
        items={providerItems}
        selectedId={provider}
        valueLabel={provider === '' ? t('profileModelFollowDefault') : providerName ?? provider}
        disabled={disabled}
        onSelect={id => {
          onChange(id === '' ? { kind: 'inherit-host-default' } : { kind: 'pinned', provider: id, model: '' })
        }}
      />
      <small className={css.hint}>{t('profileHelpModelProvider')}</small>
    </div>
    {model.kind === 'pinned' && <div className={css.field}>
      <SingleMenuField
        label={t('profileAuthoringModelName')}
        items={modelItems}
        selectedId={model.model}
        valueLabel={modelName ?? (model.model === '' ? t('profileModelNoModels') : model.model)}
        disabled={disabled || models.length === 0}
        onSelect={id => { onChange({ kind: 'pinned', provider: model.provider, model: id }) }}
      />
      {models.length === 0 && <small className={css.hint} role="status">{t('profileModelNoModels')}</small>}
      {(efforts.length > 0 || effortId !== undefined) && <SingleMenuField
        label={t('reasoningEffort')}
        items={effortItems}
        selectedId={effortId ?? ''}
        valueLabel={effortName ?? effortId ?? t('effortFollowDefault')}
        disabled={disabled}
        onSelect={id => {
          // Clearing writes no value, so the revision carries the model's own default — exactly how an unwritten effort reads.
          onChange({ kind: 'pinned', provider: model.provider, model: model.model, ...(id === '' ? {} : { reasoningEffort: id }) })
        }}
      />}
    </div>}
    {groups === undefined && failure === undefined && <p className={css.notice}>{t('profileModelLoading')}</p>}
    {failure !== undefined && <p className={css.failure} role="alert">
      {t('profileModelLoadFailed', { message: failure })}
      {' '}
      <Button size="sm" variant="outline" disabled={disabled} onClick={() => { setFailure(undefined); setReload(token => token + 1) }}>
        {t('retry')}
      </Button>
    </p>}
    {groups !== undefined && groups.length === 0 && <p className={css.notice}>{t('profileModelProviderNone')}</p>}
  </>
}
