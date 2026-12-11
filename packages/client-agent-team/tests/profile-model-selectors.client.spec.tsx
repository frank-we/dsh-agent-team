// @vitest-environment jsdom
/**
 * The Profile form's model cells read the Host-scoped catalog the member editor already opens: one model menu with
 * 「不指定（沿用默认）」 as an explicit row, and one reasoning-effort menu beside it. Nothing here can name a model the
 * catalog does not list, and a name two providers both list carries its provider in front of it.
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
/** Two providers list the same model name, so the row label alone cannot say which one a click picks. */
const catalog: Groups = [
  { id: 'provider-a', name: '供应商 A', models: [{ id: 'model-a', name: '模型 A' }, { id: 'model-dup', name: '同名模型' }] },
  { id: 'provider-b', name: '供应商 B', models: [{ id: 'model-dup', name: '同名模型' }] },
]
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
  it('offers one model menu, with the explicit default first and every provider behind it', async () => {
    const view = mount()
    const model = view.getByLabelText(zh.memberModel, { exact: true })
    expect(model.textContent).toContain(zh.profileModelFollowDefault)
    model.click()
    await waitFor(() => { expect(view.getByRole('menuitem', { name: '模型 A' })).toBeTruthy() })
    // One box means one choice: the provider row the form used to ask for first is gone.
    expect(view.queryByLabelText(zh.profileAuthoringModelProvider, { exact: true })).toBeNull()
    expect(view.queryByText(zh.profileAuthoringModelName)).toBeNull()
    view.getByRole('menuitem', { name: '模型 A' }).click()
    await waitFor(() => { expect(draftModel(view)).toStrictEqual({ kind: 'pinned', provider: 'provider-a', model: 'model-a' }) })
  })

  it('names a model two providers both list, and writes the provider that row belongs to', async () => {
    const view = mount()
    view.getByLabelText(zh.memberModel, { exact: true }).click()
    await waitFor(() => { expect(view.getByRole('menuitem', { name: '供应商 B / 同名模型' })).toBeTruthy() })
    // Both rows are on the list and each says where it comes from; a bare 「同名模型」 would name neither.
    expect(view.getByRole('menuitem', { name: '供应商 A / 同名模型' })).toBeTruthy()
    expect(view.queryByRole('menuitem', { name: '同名模型' })).toBeNull()
    view.getByRole('menuitem', { name: '供应商 B / 同名模型' }).click()
    await waitFor(() => { expect(draftModel(view)).toStrictEqual({ kind: 'pinned', provider: 'provider-b', model: 'model-dup' }) })
  })

  it('keeps a stored model readable when the catalog no longer lists it', async () => {
    const view = mount(catalog, { kind: 'pinned', provider: 'provider-gone', model: 'model-gone' })
    await waitFor(() => { expect(view.getByLabelText(zh.memberModel, { exact: true }).textContent).toContain('provider-gone / model-gone') })
  })

  it('cannot pin a model when the catalog is empty', async () => {
    const view = mount([])
    await waitFor(() => { expect(view.getByText(zh.profileModelProviderNone)).toBeTruthy() })
    view.getByLabelText(zh.memberModel, { exact: true }).click()
    await waitFor(() => { expect(view.getAllByRole('menuitem')).toHaveLength(1) })
    expect(view.getByRole('menuitem', { name: zh.profileModelFollowDefault })).toBeTruthy()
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
    await waitFor(() => { expect(view.getByLabelText(zh.memberModel, { exact: true }).textContent).toBe('模型 A') })
    expect(view.queryByLabelText(zh.reasoningEffort, { exact: true })).toBeNull()
  })
})
