// @vitest-environment jsdom
/**
 * The Profile form's model cells read the Host-scoped catalog the member editor already opens: a provider menu and a
 * model menu, with 「不指定（沿用默认）」 as an explicit row. Nothing here can name a provider or model the catalog does
 * not list — with an empty catalog there is no way to pin one, which is the red condition the card names.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { useState } from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { AgentTeamAgentProfileModel } from '@contexera/dsh-agent-team/types'
import { zh } from '../src/client/locales.ts'
import type { TeamModelCatalog, TeamSidebarProps } from '../src/client/slots.ts'
import { ProfileModelFields } from '../src/client/profile/ProfileModelFields.tsx'

const t = ((key: keyof typeof zh) => zh[key]) as TeamSidebarProps['t']
const ok = <T,>(value: T): RemoteResult<T> => ({ ok: true, value })

afterEach(cleanup)

type Effort = { readonly id: string; readonly name: string }
type Groups = readonly {
  id: string
  name: string
  models: readonly { id: string; name: string; reasoning?: { efforts: readonly Effort[] } }[]
}[]
const catalog: Groups = [{ id: 'provider-a', name: '供应商 A', models: [{ id: 'model-a', name: '模型 A' }] }]
/** The same provider, with one model whose adapter exposes two efforts. */
const effortCatalog: Groups = [{
  id: 'provider-a',
  name: '供应商 A',
  models: [{ id: 'model-a', name: '模型 A', reasoning: { efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高' }] } }],
}]

/** A field-level bench: the picker reports every choice and the bench keeps the draft the form would hold. */
function Harness({ initial, groups }: { initial: AgentTeamAgentProfileModel; groups: Groups }) {
  const [model, setModel] = useState<AgentTeamAgentProfileModel>(initial)
  const loadModels: TeamSidebarProps['loadModels'] = async () => ok({ groups } as unknown as TeamModelCatalog)
  return <>
    <ProfileModelFields model={model} onChange={setModel} loadModels={loadModels} disabled={false} t={t} />
    <p data-model={JSON.stringify(model)} />
  </>
}

const mount = (groups: Groups = catalog, initial: AgentTeamAgentProfileModel = { kind: 'inherit-host-default' }) =>
  render(<Harness initial={initial} groups={groups} />)
const draftModel = (view: ReturnType<typeof mount>): unknown =>
  JSON.parse(view.container.querySelector('[data-model]')!.getAttribute('data-model')!)

describe('the Profile form picks its model from the Host catalog', () => {
  it('offers the explicit default first and the catalog rows behind it', async () => {
    const view = mount()
    const provider = view.getByLabelText(zh.profileAuthoringModelProvider, { exact: true })
    expect(provider.textContent).toContain(zh.profileModelFollowDefault)
    provider.click()
    await waitFor(() => { expect(view.getByRole('menuitem', { name: '供应商 A' })).toBeTruthy() })
    view.getByRole('menuitem', { name: '供应商 A' }).click()
    await waitFor(() => { expect(draftModel(view)).toStrictEqual({ kind: 'pinned', provider: 'provider-a', model: '' }) })
    view.getByLabelText(zh.profileAuthoringModelName, { exact: true }).click()
    await waitFor(() => { expect(view.getByRole('menuitem', { name: '模型 A' })).toBeTruthy() })
    view.getByRole('menuitem', { name: '模型 A' }).click()
    await waitFor(() => { expect(draftModel(view)).toStrictEqual({ kind: 'pinned', provider: 'provider-a', model: 'model-a' }) })
  })

  it('cannot pin a model when the catalog is empty', async () => {
    const view = mount([])
    view.getByLabelText(zh.profileAuthoringModelProvider, { exact: true }).click()
    await waitFor(() => { expect(view.getAllByRole('menuitem')).toHaveLength(1) })
    expect(view.getByRole('menuitem', { name: zh.profileModelFollowDefault })).toBeTruthy()
    // No provider row exists, so a pinned model cannot be reached at all; the draft keeps the inherit default.
    expect(view.queryByLabelText(zh.profileAuthoringModelName, { exact: true })).toBeNull()
    view.getByRole('menuitem', { name: zh.profileModelFollowDefault }).click()
    await waitFor(() => { expect(draftModel(view)).toStrictEqual({ kind: 'inherit-host-default' }) })
  })

  it('writes the chosen effort into the pinned model and clears it back to no value', async () => {
    const view = mount(effortCatalog, { kind: 'pinned', provider: 'provider-a', model: 'model-a' })
    // The cell appears with the catalog answer, not before it.
    const effort = await waitFor(() => view.getByLabelText(zh.reasoningEffort, { exact: true }))
    expect(effort.textContent).toContain(zh.effortFollowDefault)
    effort.click()
    await waitFor(() => { expect(view.getByRole('menuitem', { name: '高' })).toBeTruthy() })
    view.getByRole('menuitem', { name: '高' }).click()
    await waitFor(() => {
      expect(draftModel(view)).toStrictEqual({ kind: 'pinned', provider: 'provider-a', model: 'model-a', reasoningEffort: 'high' })
    })
    // Clearing is an absent field, not a placeholder value: the revision then carries the model's own default.
    view.getByLabelText(zh.reasoningEffort, { exact: true }).click()
    await waitFor(() => { expect(view.getByRole('menuitem', { name: zh.effortFollowDefault })).toBeTruthy() })
    view.getByRole('menuitem', { name: zh.effortFollowDefault }).click()
    await waitFor(() => {
      expect(draftModel(view)).toStrictEqual({ kind: 'pinned', provider: 'provider-a', model: 'model-a' })
    })
  })

  it('shows a stored effort the catalog does not list instead of hiding it behind a default', async () => {
    const view = mount(effortCatalog, { kind: 'pinned', provider: 'provider-a', model: 'model-a', reasoningEffort: 'extreme' })
    // The form that wrote the value can still name it, and can replace or clear it.
    await waitFor(() => { expect(view.getByLabelText(zh.reasoningEffort, { exact: true }).textContent).toContain('extreme') })
    view.getByLabelText(zh.reasoningEffort, { exact: true }).click()
    await waitFor(() => { expect(view.getByRole('menuitem', { name: '低' })).toBeTruthy() })
    view.getByRole('menuitem', { name: '低' }).click()
    await waitFor(() => {
      expect(draftModel(view)).toStrictEqual({ kind: 'pinned', provider: 'provider-a', model: 'model-a', reasoningEffort: 'low' })
    })
  })

  it('offers no effort cell for a model whose adapter exposes none', async () => {
    const view = mount(catalog, { kind: 'pinned', provider: 'provider-a', model: 'model-a' })
    // Prove the catalog answered first: an absent cell before the answer would pass this test for the wrong reason.
    await waitFor(() => { expect(view.getByLabelText(zh.profileAuthoringModelName, { exact: true }).textContent).toBe('模型 A') })
    expect(view.queryByLabelText(zh.reasoningEffort, { exact: true })).toBeNull()
  })
})
