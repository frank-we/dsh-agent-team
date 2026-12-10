import { useId, useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { SegmentedTabs, type SegmentedTab } from '@deepseek-ai/dsh-client-ui-primitives'
import { TeamSettingsSection, type TeamSettingsInjected } from './TeamSettingsSection.tsx'
import { ProfileAuthoringSection, type ProfileAuthoringInjected } from './profile/ProfileAuthoringSection.tsx'
import css from './team-settings-page.module.css'

/** The Team page: one navigation row, two panels — 【主设置】 rows, then the Profile surface that used to be a page. */
export type TeamSettingsPageProps =
  & PropsRuntime<'settings.section'>
  & PropsLocale<'team'>
  & TeamSettingsInjected
  & ProfileAuthoringInjected

type TeamSettingsTab = 'main' | 'profile'

export function teamSettingsTabs(t: PropsLocale<'team'>['t'], baseId: string): readonly [SegmentedTab<TeamSettingsTab>, SegmentedTab<TeamSettingsTab>] {
  return [
    { value: 'main', label: t('teamSettingsTabMain'), id: `${baseId}-main-tab`, panelId: `${baseId}-main-panel` },
    { value: 'profile', label: t('teamSettingsTabProfile'), id: `${baseId}-profile-tab`, panelId: `${baseId}-profile-panel` },
  ]
}

export function TeamSettingsPage(props: TeamSettingsPageProps) {
  const { t } = props
  const [tab, setTab] = useState<TeamSettingsTab>('main')
  const baseId = useId()
  const items = teamSettingsTabs(t, baseId)
  const active = items.find(item => item.value === tab) ?? items[0]
  return <div className={css.page} data-team-settings-tab={tab}>
    <SegmentedTabs className={css.tabs} items={items} value={tab} onChange={setTab} label={t('teamSettingsTabs')} />
    <div className={css.panel} role="tabpanel" id={active.panelId} aria-labelledby={active.id}>
      {tab === 'main' ? <TeamSettingsSection {...props} /> : <ProfileAuthoringSection {...props} />}
    </div>
  </div>
}
