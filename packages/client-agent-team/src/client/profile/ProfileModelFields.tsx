import { useEffect, useId, useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { AgentTeamAgentProfileModel } from '@contexera/dsh-agent-team/types'
import { Button, IconQuestionOutlineRegular, Tooltip, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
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

const modelKey = (provider: string, model: string): string => `${provider}\u0000${model}`

/** The field name's question mark: the help sentence is its own name and the control's description, and the bubble waits for a hover or a focus. */
export function ProfileFieldHelp({ help, id }: {
  readonly help: string
  readonly id: string
}) {
  return <span className={css.helpMark}>
    <span id={id} className={css.helpText}>{help}</span>
    <Tooltip label={help} side="bottom" maxWidth={360}>
      <button type="button" className={css.helpButton} aria-label={help}>
        <IconQuestionOutlineRegular size={12} />
      </button>
    </Tooltip>
  </span>
}

export function ProfileModelFields({ model, onChange, loadModels, t, disabled }: ProfileModelFieldsProps) {
  const [groups, setGroups] = useState<readonly TeamModelProviderGroup[] | undefined>(() => peekCatalogGroups(loadModels))
  const [failure, setFailure] = useState<string>()
  const [reload, setReload] = useState(0)
  const helpId = useId()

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

  // A name two providers both list is not a choice: only then does the row carry its provider's name in front of it.
  const nameCount = new Map<string, number>()
  for (const group of groups ?? []) {
    for (const entry of group.models) nameCount.set(entry.name, (nameCount.get(entry.name) ?? 0) + 1)
  }
  const byKey = new Map<string, { provider: string; id: string; label: string; efforts: readonly { id: string; name: string }[] }>()
  const items: MenuEntry[] = [{ id: '', label: t('profileModelFollowDefault') }]
  for (const group of groups ?? []) {
    for (const entry of group.models) {
      const label = (nameCount.get(entry.name) ?? 0) > 1 ? `${group.name} / ${entry.name}` : entry.name
      byKey.set(modelKey(group.id, entry.id), { provider: group.id, id: entry.id, label, efforts: entry.reasoning?.efforts ?? [] })
      items.push({ id: modelKey(group.id, entry.id), label })
    }
  }
  const selectedKey = model.kind === 'pinned' ? modelKey(model.provider, model.model) : ''
  const chosen = byKey.get(selectedKey)
  const triggerLabel = chosen?.label
    ?? (model.kind === 'pinned' ? `${model.provider} / ${model.model}` : t('profileModelFollowDefault'))
  // Efforts come from the same catalog row the member editor reads; an effort it does not list is still shown as stored.
  const efforts = chosen?.efforts ?? []
  const effortId = model.kind === 'pinned' ? model.reasoningEffort : undefined
  const effortItems: MenuEntry[] = [
    { id: '', label: t('effortFollowDefault') },
    ...efforts.map(effort => ({ id: effort.id, label: effort.name })),
  ]
  const effortLabel = efforts.find(effort => effort.id === effortId)?.name ?? effortId ?? t('effortFollowDefault')

  return <>
    <div className={css.modelRow} data-profile-model-row>
      <div className={css.menuField}>
        <div className={css.labelRow}>
          <span className={css.label}>{t('memberModel')}</span>
          <ProfileFieldHelp help={t('profileHelpModelProvider')} id={helpId} />
        </div>
        <div className={css.menuHost}>
          <SingleMenuField
            label={t('memberModel')}
            items={items}
            selectedId={selectedKey}
            valueLabel={triggerLabel}
            disabled={disabled}
            onSelect={key => {
              const choice = byKey.get(key)
              onChange(choice === undefined
                ? { kind: 'inherit-host-default' }
                : { kind: 'pinned', provider: choice.provider, model: choice.id })
            }}
          />
        </div>
      </div>
      {model.kind === 'pinned' && (efforts.length > 0 || effortId !== undefined) && <div className={css.menuField}>
        <SingleMenuField
          label={t('reasoningEffort')}
          items={effortItems}
          selectedId={effortId ?? ''}
          valueLabel={effortLabel}
          disabled={disabled}
          onSelect={id => {
            // Clearing writes no value, so the revision carries the model's own default — exactly how an unwritten effort reads.
            onChange({ kind: 'pinned', provider: model.provider, model: model.model, ...(id === '' ? {} : { reasoningEffort: id }) })
          }}
        />
      </div>}
    </div>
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
