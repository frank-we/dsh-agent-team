// @vitest-environment jsdom
/**
 * The Team settings page as one navigation row with two panels: 【主设置】 keeps the settings rows, 【Profile】 carries
 * the Profile surface that used to be a page of its own.
 *
 * The two panels are stubbed here — what this bench owns is the tab strip itself: both labels come from the one Team
 * dictionary, the first panel is the one shown, and activating the second swaps the panel without leaving the page.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { zh } from '../src/client/locales.ts'
import { teamSettingsTabs, type TeamSettingsPageProps } from '../src/client/TeamSettingsPage.tsx'

vi.mock('../src/client/TeamSettingsSection.tsx', () => ({ TeamSettingsSection: () => <div data-panel="main-stub" /> }))
vi.mock('../src/client/profile/ProfileAuthoringSection.tsx', () => ({ ProfileAuthoringSection: () => <div data-panel="profile-stub" /> }))

const { TeamSettingsPage } = await import('../src/client/TeamSettingsPage.tsx')

const t = ((key: keyof typeof zh) => zh[key]) as TeamSettingsPageProps['t']

afterEach(cleanup)

const mount = () => render(<TeamSettingsPage {...({ t } as unknown as TeamSettingsPageProps)} />)

describe('the Team settings page', () => {
  it('names both panels from the Team dictionary', () => {
    const items = teamSettingsTabs(t, 'base')
    expect(items.map(item => item.value)).toStrictEqual(['main', 'profile'])
    expect(items.map(item => item.label)).toStrictEqual([zh.teamSettingsTabMain, zh.teamSettingsTabProfile])
    expect(new Set(items.map(item => item.panelId)).size).toBe(2)
  })

  it('opens on the settings rows and swaps to the Profile panel on the tab', async () => {
    const view = mount()
    const tabs = view.getAllByRole('tab')
    expect(tabs.map(tab => tab.textContent)).toStrictEqual([zh.teamSettingsTabMain, zh.teamSettingsTabProfile])
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true')
    expect(view.container.querySelector('[data-panel="main-stub"]')).not.toBeNull()
    view.getByRole('tab', { name: zh.teamSettingsTabProfile }).click()
    await waitFor(() => { expect(view.container.querySelector('[data-panel="profile-stub"]')).not.toBeNull() })
    expect(view.container.querySelector('[data-panel="main-stub"]')).toBeNull()
    expect(view.getByRole('tab', { name: zh.teamSettingsTabProfile }).getAttribute('aria-selected')).toBe('true')
  })
})
