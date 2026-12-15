// @vitest-environment jsdom
/**
 * The edit-Agent dialog's unified tool area (M4a＋M4a.1, C0 contract): one catalog read rendered as its six row
 * classes, the three top-level facts (saved intent — proven grants plus adopted legacy intent, effective set,
 * application), and exactly two submission intents — the checkbox `replace` and the explicit baseline-defaults
 * restore.
 *
 * The draft is keyed by **identity**: a kept grant is its `grantRef`, a newly authorized object is its `candidateRef`
 * plus the token the Human clicked, and a damaged record leaves only through its explicit removal action. Names
 * describe rows and decide same-name mutual exclusion — they never merge two rows' state. Every payload assertion
 * reads the narrow Remote's actual request, never a UI state alone.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import type {
  AgentTeamLegacyToolGrant,
  AgentTeamSavedToolSelection,
  AgentTeamToolCandidateRef,
  AgentTeamToolCatalogOption,
  AgentTeamToolGrantRef,
  AgentTeamToolSelectionToken,
} from '@contexera/dsh-agent-team/types'
import { runtimeWithTeam } from './harness.tsx'
import createCss from '../src/client/create.module.css'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

type Bench = Awaited<ReturnType<typeof runtimeWithTeam>>

const candidateRef = (value: string): AgentTeamToolCandidateRef => value as AgentTeamToolCandidateRef
const grantRef = (value: string): AgentTeamToolGrantRef => value as AgentTeamToolGrantRef
const tokenOf = (value: string): AgentTeamToolSelectionToken => value as AgentTeamToolSelectionToken

/** A pool candidate the Human may newly authorize; `baselineDefault` marks it part of the current defaults set.
 * `variant` gives a second candidate its own identity while keeping the display name — the same-name directory the
 * Host may project as two rows. */
const selectable = (name: string, options?: { readonly baselineDefault?: boolean; readonly evidence?: boolean; readonly savedRef?: string; readonly variant?: string }): AgentTeamToolCatalogOption => {
  const variant = options?.variant
  return {
    kind: 'selectable',
    name,
    description: variant === undefined ? `${name} 的描述` : `${name} 的描述（${variant}）`,
    sourceIdentity: { kind: 'pool', rowId: variant === undefined ? `row:${name}` : `row:${name}:${variant}` },
    ...(options?.evidence === true ? { sourceEvidence: { pluginName: `${name}-plugin`, pluginVersion: '1.2.3' } } : {}),
    ...(options?.savedRef === undefined ? {} : { savedGrantRef: grantRef(options.savedRef) }),
    candidateRef: candidateRef(variant === undefined ? `candidate:${name}` : `candidate:${name}:${variant}`),
    token: tokenOf(variant === undefined ? `seed-token:${name}` : `seed-token:${name}:${variant}`),
    baselineDefault: options?.baselineDefault ?? false,
  }
}

const legacyGrants = (grants: readonly { readonly grantRef: string; readonly name: string }[]): readonly AgentTeamLegacyToolGrant[] =>
  grants.map(grant => ({ grantRef: grantRef(grant.grantRef), name: grant.name, declarationDigest: 'digest' }))

const unified = (version: number, names: readonly string[], legacy: readonly { readonly grantRef: string; readonly name: string }[] = []): AgentTeamSavedToolSelection => ({
  authority: 'unified',
  version: version as AgentTeamSavedToolSelection['version'],
  grants: names.map(name => ({
    grantRef: grantRef(`saved:${name}`), name, declarationDigest: 'digest',
    sourceIdentity: { kind: 'pool', rowId: `row:${name}` },
  })),
  legacyGrants: legacyGrants(legacy),
})

async function openEditor(b: Bench): Promise<HTMLElement> {
  await b.view.findByText('builder')
  fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
  fireEvent.click(await within(document.body).findByRole('menuitem', { name: '编辑 Agent' }))
  const dialog = await b.view.findByRole('dialog', { name: /成员详情/ }) as HTMLElement
  // The dialog's accessible name carries the Member handle beside its title; a dropped handle reds here.
  expect(dialog.getAttribute('aria-label')).toMatch(/ · @[^ ]+$/)
  return dialog
}

const toolRegion = (dialog: HTMLElement): HTMLElement => dialog.querySelector('[data-team-tool-selection]') as HTMLElement
const saveButton = (dialog: HTMLElement): HTMLElement => within(dialog).getByRole('button', { name: '保存' }) as HTMLElement
const restoreButton = (dialog: HTMLElement): HTMLElement => within(toolRegion(dialog)).getByRole('button', { name: '恢复当前 baseline 默认值' }) as HTMLElement
const toolCheckbox = (dialog: HTMLElement, name: string): HTMLInputElement => within(dialog).getByRole('checkbox', { name }) as HTMLInputElement
/** One row by its class (and index among that class), so same-named rows of different classes never blur. */
const toolRow = (region: HTMLElement, kind: string, index = 0): HTMLElement =>
  region.querySelectorAll(`[data-tool-row="${kind}"]`)[index] as HTMLElement
const rowCheckbox = (row: HTMLElement): HTMLInputElement => within(row).getByRole('checkbox') as HTMLInputElement

describe('edit-Agent unified tool area', () => {
  it('renders the six row classes and the saved/effective/application facts as separate statements', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([
      { kind: 'required', name: 'shell', description: '始终携带的命令行工具' },
      selectable('todo_write', { evidence: true }),
      { kind: 'incompatible', name: 'heavy_probe', description: '观察到但不可用',
        observedSource: { kind: 'global', pluginEntryId: 'entry-probe' },
        reason: { code: 'required-service-missing', detail: 'observed registration runs no tool-only surface' } },
      { kind: 'legacy', name: 'lost_tool', description: 'adoption 后不可核的旧意图', grantRef: grantRef('tool-grant:lost') },
      { kind: 'saved-unavailable', name: 'old_probe', description: '已保存但已失源', grantRef: grantRef('saved:old_probe'),
        sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'entry-old' }, reason: 'source-missing' },
      { kind: 'corrupt-unavailable', name: 'damaged_grant', description: '损坏的历史记录', grantRef: grantRef('tool-grant:broken'),
        reason: 'unified-source-identity-missing' },
    ])
    b.seedToolState({ saved: unified(4, ['old_probe'], [{ grantRef: 'tool-grant:lost', name: 'lost_tool' }]), effective: { kind: 'unknown' }, application: { kind: 'pending' } })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    // required: stated as always carried, and its own checkbox cannot be revoked.
    await waitFor(() => { expect(toolCheckbox(dialog, 'shell').checked).toBe(true) })
    expect(toolCheckbox(dialog, 'shell').disabled).toBe(true)
    expect(region.textContent).toContain('必保工具：始终携带，不可撤销')
    // selectable: a token-bearing row the Human may newly grant; proven evidence renders as itself.
    expect(toolCheckbox(dialog, 'todo_write').checked).toBe(false)
    expect(toolCheckbox(dialog, 'todo_write').disabled).toBe(false)
    expect(region.textContent).toContain('todo_write-plugin')
    // incompatible: the Host's own reason detail, and no checkbox that could pretend to grant it.
    expect(region.textContent).toContain('observed registration runs no tool-only surface')
    expect(toolCheckbox(dialog, 'heavy_probe').disabled).toBe(true)
    // legacy + saved-unavailable: kept rows that state keep-or-remove only, both checked because both are saved.
    expect(region.textContent).toContain('存量旧授权：仅可保留或移除，不能重新授予')
    expect(toolCheckbox(dialog, 'lost_tool').checked).toBe(true)
    expect(region.textContent).toContain('已保存授权已失源：仅可保留或移除，不能重新授予')
    expect(toolCheckbox(dialog, 'old_probe').checked).toBe(true)
    // corrupt: no checkbox at all — the row carries the explicit removal action instead, and opens untouched.
    expect(within(toolRow(region, 'corrupt-unavailable')).queryByRole('checkbox')).toBeNull()
    expect(within(toolRow(region, 'corrupt-unavailable')).getByRole('button', { name: '移除损坏记录：damaged_grant' })).toBeTruthy()
    expect(region.textContent).toContain('打开不会自动写入；点「移除」并保存后才清理该记录')
    // The three top-level facts stay separate: saved counts both collections, effective refuses to claim a set.
    expect(region.textContent).toContain('已保存 2 项工具授权')
    expect(region.textContent).toContain('当前生效集合无法确认')
    expect(region.textContent).toContain('已保存的选择等待生效')
    await b.runtime.dispose()
  })

  it('names a retryable read failure instead of rendering a silent blank or an empty catalog', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.failToolOptions('catalog read lost')
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    expect((await within(region).findByRole('alert')).textContent).toContain('catalog read lost')
    expect(region.textContent).not.toContain('当前没有可分配的工具')
    b.failToolOptions(undefined)
    fireEvent.click(within(region).getByRole('button', { name: '重试' }))
    await waitFor(() => { expect(toolCheckbox(dialog, 'timer_agent')).toBeTruthy() })
    await b.runtime.dispose()
  })

  it('submits the replace intent: saved names retain their grants, new names grant this read`s tokens', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([{ kind: 'required', name: 'shell', description: '始终携带' },
      selectable('timer_agent', { savedRef: 'saved:timer_agent' }), selectable('timer_agent_run')])
    b.seedToolState({ saved: unified(3, ['timer_agent']), effective: { kind: 'known', grants: [] }, application: { kind: 'pending' } })
    const dialog = await openEditor(b)
    await waitFor(() => { expect(toolCheckbox(dialog, 'timer_agent').checked).toBe(true) })
    fireEvent.click(toolCheckbox(dialog, 'timer_agent_run'))
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    const request = b.submitMemberToolSelection.mock.calls[0]![0]
    expect(request.memberId).toBe('member:builder')
    expect(request.expectedSelectionVersion).toBe(3)
    expect(request.intent).toEqual({ kind: 'replace', selected: [
      { kind: 'retain', grantRef: 'saved:timer_agent' },
      { kind: 'grant', token: 'tool-token:timer_agent_run' },
    ] })
    // A required row is never written as a revocable choice.
    expect(JSON.stringify(request.intent)).not.toContain('shell')
    expect(Object.keys(request).sort()).toEqual(['expectedSelectionVersion', 'intent', 'memberId', 'requestId'])
    expect(b.updateMember).not.toHaveBeenCalled()
    expect(b.view.getByRole('dialog', { name: /成员详情/ }).getAttribute('aria-label')).toMatch(/ · @[^ ]+$/)
    await waitFor(() => { expect(toolRegion(dialog).textContent).toContain('工具选择已保存') })
    await waitFor(() => { expect(toolRegion(dialog).textContent).toContain('已保存 2 项工具授权') })
    await b.runtime.dispose()
  })

  it('answers a version fence with the currently saved selection instead of claiming the save', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)
    await waitFor(() => { expect(toolCheckbox(dialog, 'timer_agent').checked).toBe(false) })
    fireEvent.click(toolCheckbox(dialog, 'timer_agent_run'))
    // Another save landed after this dialog read the version: the Host answers conflict with what is saved now.
    b.seedToolState({ saved: unified(4, ['timer_agent_run']) })
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(toolRegion(dialog).textContent).toContain('工具选择已被另一次保存改动') })
    expect(toolRegion(dialog).textContent).toContain('timer_agent_run')
    expect(toolRegion(dialog).textContent).not.toContain('工具选择已保存')
    expect(b.updateMember).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('renders a closed business refusal as its own sentence, never as a saved selection', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)
    await waitFor(() => { expect(toolCheckbox(dialog, 'timer_agent').checked).toBe(false) })
    fireEvent.click(toolCheckbox(dialog, 'timer_agent_run'))
    b.rejectToolSubmit('unauthorized')
    fireEvent.click(saveButton(dialog))
    const alert = await within(toolRegion(dialog)).findByRole('alert')
    expect(alert.textContent).toContain('没有权限完成这次工具保存')
    expect(toolRegion(dialog).textContent).not.toContain('工具选择已保存')
    await b.runtime.dispose()
  })

  it('saves an empty selection as an explicit clear, and never as a hidden restore of the defaults', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([
      selectable('bash', { baselineDefault: true }),
      { kind: 'saved-unavailable', name: 'vanished_tool', description: '已保存但已失源', grantRef: grantRef('saved:vanished_tool'),
        sourceIdentity: { kind: 'pool', rowId: 'row:vanished_tool' }, reason: 'source-missing' },
    ])
    b.seedToolState({ saved: unified(2, ['vanished_tool']), effective: { kind: 'unknown' } })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(toolCheckbox(dialog, 'vanished_tool').checked).toBe(true) })
    // The empty-set meaning is stated where the Human decides, not inferred after the fact.
    expect(region.textContent).toContain('保存空集会清空全部可管理工具授权')
    fireEvent.click(toolCheckbox(dialog, 'vanished_tool'))
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    const request = b.submitMemberToolSelection.mock.calls[0]![0]
    expect(request.intent).toEqual({ kind: 'replace', selected: [] })
    expect(request.expectedSelectionVersion).toBe(2)
    await b.runtime.dispose()
  })

  it('restores the current baseline defaults as its own intent, sending this read`s revision and complete baseline tokens', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([
      selectable('bash', { baselineDefault: true }),
      selectable('todo_write', { baselineDefault: true }),
      selectable('timer_agent', { savedRef: 'saved:timer_agent' }),
    ])
    b.seedToolState({ saved: unified(5, ['timer_agent'], [{ grantRef: 'tool-grant:lost', name: 'lost_tool' }]) })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(toolCheckbox(dialog, 'timer_agent').checked).toBe(true) })
    // The draft alone submits nothing: restoring is the explicit action beside it.
    expect(b.submitMemberToolSelection).not.toHaveBeenCalled()
    fireEvent.click(restoreButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    const request = b.submitMemberToolSelection.mock.calls[0]![0]
    expect(request.expectedSelectionVersion).toBe(5)
    expect(request.intent).toEqual({
      kind: 'restore-baseline-defaults',
      catalogRevision: 'catalog:r0',
      baselineTokens: ['tool-token:bash', 'tool-token:todo_write'],
    })
    expect(region.textContent).toContain('已恢复当前 baseline 默认值')
    // The re-read carries the restored shape: baseline grants only, and the pool tool is not silently checked.
    await waitFor(() => { expect(region.textContent).toContain('已保存 2 项工具授权') })
    expect(toolCheckbox(dialog, 'timer_agent').checked).toBe(false)
    await b.runtime.dispose()
  })

  it('refuses a restore whose revision no longer matches the catalog the Human saw', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([selectable('bash', { baselineDefault: true })])
    b.seedToolState({ saved: unified(1, []) })
    const dialog = await openEditor(b)
    await waitFor(() => { expect(toolCheckbox(dialog, 'bash')).toBeTruthy() })
    // A directory change minted a new revision after this dialog read: the restore carries the stale one.
    b.rotateToolTokens()
    fireEvent.click(restoreButton(dialog))
    await waitFor(() => { expect(toolRegion(dialog).textContent).toContain('工具选择已被另一次保存改动') })
    expect(toolRegion(dialog).textContent).not.toContain('已恢复当前 baseline 默认值')
    await b.runtime.dispose()
  })

  it('keeps a legacy grant on retain through the replace intent, never granting it a current token', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([
      { kind: 'legacy', name: 'lost_tool', description: 'adoption 后不可核的旧意图', grantRef: grantRef('tool-grant:lost') },
      selectable('timer_agent'),
    ])
    b.seedToolState({ saved: unified(2, [], [{ grantRef: 'tool-grant:lost', name: 'lost_tool' }]) })
    const dialog = await openEditor(b)
    await waitFor(() => { expect(toolCheckbox(dialog, 'lost_tool').checked).toBe(true) })
    // Adding a current tool leaves the kept legacy row as the intent it already is: a retain, never a new token.
    fireEvent.click(toolCheckbox(dialog, 'timer_agent'))
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    const intent = b.submitMemberToolSelection.mock.calls[0]![0].intent
    expect(intent).toEqual({ kind: 'replace', selected: [
      { kind: 'retain', grantRef: 'tool-grant:lost' },
      { kind: 'grant', token: 'tool-token:timer_agent' },
    ] })
    expect(JSON.stringify(intent)).not.toContain('seed-token:lost_tool')
    await b.runtime.dispose()
  })

  it('keeps same-named legacy and selectable rows independent: keeping the old grant never mints a token', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([
      { kind: 'legacy', name: 'timer_agent', description: 'adoption 后不可核的旧意图', grantRef: grantRef('tool-grant:lost') },
      selectable('timer_agent'),
      selectable('other_tool'),
    ])
    b.seedToolState({ saved: unified(2, [], [{ grantRef: 'tool-grant:lost', name: 'timer_agent' }]) })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    // Initial states are per-row: the legacy grant is kept, the same-named current candidate is NOT checked with it.
    await waitFor(() => { expect(rowCheckbox(toolRow(region, 'legacy')).checked).toBe(true) })
    expect(rowCheckbox(toolRow(region, 'selectable', 0)).checked).toBe(false)
    // Keeping the old grant while adding an unrelated tool: the payload retains the legacy grantRef only.
    fireEvent.click(toolCheckbox(dialog, 'other_tool'))
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    expect(b.submitMemberToolSelection.mock.calls[0]![0].intent).toEqual({ kind: 'replace', selected: [
      { kind: 'retain', grantRef: 'tool-grant:lost' },
      { kind: 'grant', token: 'tool-token:other_tool' },
    ] })
    expect(rowCheckbox(toolRow(region, 'legacy')).checked).toBe(true)
    await b.runtime.dispose()
  })

  it('choosing the same-named current object removes the old intent in the same submission and mints only the new grant', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([
      { kind: 'legacy', name: 'timer_agent', description: 'adoption 后不可核的旧意图', grantRef: grantRef('tool-grant:lost') },
      selectable('timer_agent'),
    ])
    b.seedToolState({ saved: unified(2, [], [{ grantRef: 'tool-grant:lost', name: 'timer_agent' }]) })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(rowCheckbox(toolRow(region, 'legacy')).checked).toBe(true) })
    // Clicking the current candidate explicitly replaces the same-named kept intent — by identity, not by name reuse.
    fireEvent.click(rowCheckbox(toolRow(region, 'selectable', 0)))
    expect(rowCheckbox(toolRow(region, 'legacy')).checked).toBe(false)
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    const intent = b.submitMemberToolSelection.mock.calls[0]![0].intent
    expect(intent).toEqual({ kind: 'replace', selected: [{ kind: 'grant', token: 'tool-token:timer_agent' }] })
    expect(JSON.stringify(intent)).not.toContain('tool-grant:lost')
    await b.runtime.dispose()
  })

  it('never swaps a clicked token for a re-read one: the draft carries what the Human saw and lets the Host refuse it', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([selectable('timer_agent')])
    b.seedToolState({ saved: unified(1, []) })
    const dialog = await openEditor(b)
    await waitFor(() => { expect(toolCheckbox(dialog, 'timer_agent')).toBeTruthy() })
    fireEvent.click(toolCheckbox(dialog, 'timer_agent'))
    // A definition change minted new tokens and the real catalog wake re-read them; the draft still carries the clicked token.
    const readsBefore = b.memberToolOptions.mock.calls.length
    b.rotateToolTokens()
    b.publishToolCatalogUpdate()
    await waitFor(() => { expect(b.memberToolOptions.mock.calls.length).toBeGreaterThan(readsBefore) })
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    expect(b.submitMemberToolSelection.mock.calls[0]![0].intent).toEqual({
      kind: 'replace',
      selected: [{ kind: 'grant', token: 'tool-token:timer_agent' }],
    })
    await b.runtime.dispose()
  })

  it('removes a damaged record only through its explicit action, with zero writes on open and every other retain kept', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([
      { kind: 'corrupt-unavailable', name: 'damaged_grant', description: '损坏的历史记录', grantRef: grantRef('tool-grant:broken'),
        reason: 'unified-source-identity-missing' },
      { kind: 'legacy', name: 'lost_tool', description: 'adoption 后不可核的旧意图', grantRef: grantRef('tool-grant:lost') },
    ])
    b.seedToolState({ saved: {
      authority: 'unified',
      version: 2 as AgentTeamSavedToolSelection['version'],
      grants: [{ grantRef: grantRef('tool-grant:broken'), name: 'damaged_grant', declarationDigest: 'digest', sourceIdentity: { kind: 'pool', rowId: 'row:broken' } }],
      legacyGrants: legacyGrants([{ grantRef: 'tool-grant:lost', name: 'lost_tool' }]),
    } })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    const corruptRow = toolRow(region, 'corrupt-unavailable')
    await waitFor(() => { expect(within(corruptRow).getByText('damaged_grant')).toBeTruthy() })
    // Opening writes nothing: the damaged record is neither checked nor removable by any other edit's side effect.
    expect(saveButton(dialog).hasAttribute('disabled')).toBe(true)
    expect(restoreButton(dialog).hasAttribute('disabled')).toBe(true)
    expect(region.textContent).toContain('未决定去留：工具保存暂扣')
    expect(b.submitMemberToolSelection).not.toHaveBeenCalled()
    // The explicit, grantRef-located action is what makes the draft dirty; the valid retain beside it stays kept.
    fireEvent.click(within(corruptRow).getByRole('button', { name: '移除损坏记录：damaged_grant' }))
    expect(region.textContent).toContain('已标记移除：保存后清理该记录')
    expect(saveButton(dialog).hasAttribute('disabled')).toBe(false)
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    const intent = b.submitMemberToolSelection.mock.calls[0]![0].intent
    expect(intent).toEqual({ kind: 'replace', selected: [{ kind: 'retain', grantRef: 'tool-grant:lost' }] })
    expect(JSON.stringify(intent)).not.toContain('tool-grant:broken')
    await b.runtime.dispose()
  })

  it('keeps a same-named corrupt record and a current candidate independent, removing one without touching the other', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([
      { kind: 'corrupt-unavailable', name: 'timer_agent', description: '损坏的历史记录', grantRef: grantRef('tool-grant:broken'),
        reason: 'unified-source-identity-missing' },
      selectable('timer_agent'),
    ])
    b.seedToolState({ saved: {
      authority: 'unified',
      version: 2 as AgentTeamSavedToolSelection['version'],
      grants: [{ grantRef: grantRef('tool-grant:broken'), name: 'timer_agent', declarationDigest: 'digest', sourceIdentity: { kind: 'pool', rowId: 'row:broken' } }],
      legacyGrants: [],
    } })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(within(toolRow(region, 'corrupt-unavailable')).getByText('timer_agent')).toBeTruthy() })
    // The damaged record has no checkbox; the same-named current candidate is its own unchecked row.
    expect(within(toolRow(region, 'corrupt-unavailable')).queryByRole('checkbox')).toBeNull()
    const currentRow = toolRow(region, 'selectable')
    expect(rowCheckbox(currentRow).checked).toBe(false)
    // Choosing the current object does not decide the damaged record: the save stays held until it is removed.
    fireEvent.click(rowCheckbox(currentRow))
    expect(within(toolRow(region, 'corrupt-unavailable')).getByRole('button', { name: '移除损坏记录：timer_agent' })).toBeTruthy()
    expect(saveButton(dialog).hasAttribute('disabled')).toBe(true)
    expect(b.submitMemberToolSelection).not.toHaveBeenCalled()
    fireEvent.click(within(toolRow(region, 'corrupt-unavailable')).getByRole('button', { name: '移除损坏记录：timer_agent' }))
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    const intent = b.submitMemberToolSelection.mock.calls[0]![0].intent
    expect(intent).toEqual({ kind: 'replace', selected: [{ kind: 'grant', token: 'tool-token:timer_agent' }] })
    expect(JSON.stringify(intent)).not.toContain('tool-grant:broken')
    // Write-then-saved: the Host now holds the current grant only; the decided damaged record is gone.
    expect(b.toolSavedGrants()).toEqual([{ grantRef: expect.stringContaining('timer_agent'), name: 'timer_agent' }])
    await b.runtime.dispose()
  })

  it('never clears an undecided damaged record as a side effect: saving is held until every record is decided', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const corrupt = (ref: string, name: string): AgentTeamToolCatalogOption => ({
      kind: 'corrupt-unavailable', name, description: '损坏的历史记录', grantRef: grantRef(ref), reason: 'unified-source-identity-missing',
    })
    b.seedToolOptions([
      corrupt('tool-grant:broken-a', 'damaged_a'),
      corrupt('tool-grant:broken-b', 'damaged_b'),
      selectable('other_tool'),
    ])
    b.seedToolState({ saved: {
      authority: 'unified',
      version: 2 as AgentTeamSavedToolSelection['version'],
      grants: [
        { grantRef: grantRef('tool-grant:broken-a'), name: 'damaged_a', declarationDigest: 'digest', sourceIdentity: { kind: 'pool', rowId: 'row:a' } },
        { grantRef: grantRef('tool-grant:broken-b'), name: 'damaged_b', declarationDigest: 'digest', sourceIdentity: { kind: 'pool', rowId: 'row:b' } },
      ],
      legacyGrants: [],
    } })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(within(toolRow(region, 'corrupt-unavailable', 0)).getByText('damaged_a')).toBeTruthy() })
    // pm`s counterexample: an ordinary edit beside undecided damaged records must produce zero submissions — the save
    // is held with a stated reason, and the submit fake is never reached.
    fireEvent.click(toolCheckbox(dialog, 'other_tool'))
    expect(saveButton(dialog).hasAttribute('disabled')).toBe(true)
    expect(region.textContent).toContain('未决定去留：工具保存暂扣')
    expect(b.submitMemberToolSelection).not.toHaveBeenCalled()
    // One decided record is not enough while the other stands undecided.
    fireEvent.click(within(toolRow(region, 'corrupt-unavailable', 0)).getByRole('button', { name: '移除损坏记录：damaged_a' }))
    expect(saveButton(dialog).hasAttribute('disabled')).toBe(true)
    expect(b.submitMemberToolSelection).not.toHaveBeenCalled()
    // Only when every damaged record carries its explicit removal does the save open — and then the payload omits
    // exactly the decided records and keeps every valid retain.
    fireEvent.click(within(toolRow(region, 'corrupt-unavailable', 1)).getByRole('button', { name: '移除损坏记录：damaged_b' }))
    expect(saveButton(dialog).hasAttribute('disabled')).toBe(false)
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    const intent = b.submitMemberToolSelection.mock.calls[0]![0].intent
    expect(intent).toEqual({ kind: 'replace', selected: [{ kind: 'grant', token: 'tool-token:other_tool' }] })
    expect(JSON.stringify(intent)).not.toContain('tool-grant:broken-a')
    expect(JSON.stringify(intent)).not.toContain('tool-grant:broken-b')
    // The write-then-saved assertion: what the Host now holds is the granted tool only — the decided records are gone.
    expect(b.toolSavedGrants()).toEqual([{ grantRef: expect.stringContaining('other_tool'), name: 'other_tool' }])
    await b.runtime.dispose()
  })

  it('never binds a same-named saved grant to a current candidate without the Host`s explicit row link', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    // The saved grant has no projecting row and the row carries no `savedGrantRef`: the Client must not guess.
    b.seedToolOptions([selectable('timer_agent')])
    b.seedToolState({ saved: unified(2, ['timer_agent']) })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(toolCheckbox(dialog, 'timer_agent')).toBeTruthy() })
    // The current row stands unchecked — the invisible saved grant never shows through it.
    expect(toolCheckbox(dialog, 'timer_agent').checked).toBe(false)
    expect(region.textContent).not.toContain('保留已保存授权')
    // An on-then-off cycle leaves the draft where it started: zero submissions, the old grant untouched and uncontrolled.
    fireEvent.click(toolCheckbox(dialog, 'timer_agent'))
    fireEvent.click(toolCheckbox(dialog, 'timer_agent'))
    expect(saveButton(dialog).hasAttribute('disabled')).toBe(true)
    expect(b.submitMemberToolSelection).not.toHaveBeenCalled()
    // Clicking the candidate may keep the clicked token, but a same-name payload that kept the old grant while
    // granting the current object is a guaranteed Host refusal — so the dialog states the missing link and holds
    // the submission instead of shipping it.
    fireEvent.click(toolCheckbox(dialog, 'timer_agent'))
    expect(toolCheckbox(dialog, 'timer_agent').checked).toBe(true)
    expect(region.textContent).toContain('缺 Host 行关联')
    expect(saveButton(dialog).hasAttribute('disabled')).toBe(true)
    expect(b.submitMemberToolSelection).not.toHaveBeenCalled()
    // The Host`s explicit row link arrives on a re-read: the row's own link replaces the old grant for this clicked
    // candidate — the old ref is left out of the payload and only the token the Human clicked goes out.
    b.seedToolOptions([selectable('timer_agent', { savedRef: 'saved:timer_agent' })])
    b.publishToolCatalogUpdate()
    await waitFor(() => { expect(toolCheckbox(dialog, 'timer_agent').checked).toBe(true) })
    expect(saveButton(dialog).hasAttribute('disabled')).toBe(false)
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    expect(b.submitMemberToolSelection.mock.calls[0]![0].intent).toEqual({
      kind: 'replace',
      selected: [{ kind: 'grant', token: 'tool-token:timer_agent' }],
    })
    // Write-then-saved: the Host holds the current grant only — no same-name pair ever ships.
    expect(b.toolSavedGrants()).toEqual([{ grantRef: expect.stringContaining('timer_agent'), name: 'timer_agent' }])
    await b.runtime.dispose()
  })

  it('revokes a Host-linked saved grant by unchecking its own row: the retain leaves and the write drops it', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([selectable('timer_agent', { savedRef: 'saved:timer_agent' })])
    b.seedToolState({ saved: unified(3, ['timer_agent']) })
    const dialog = await openEditor(b)
    await waitFor(() => { expect(toolCheckbox(dialog, 'timer_agent').checked).toBe(true) })
    // The Host's explicit link is the one revocable path: unchecking the row drops that grant from the draft.
    fireEvent.click(toolCheckbox(dialog, 'timer_agent'))
    expect(saveButton(dialog).hasAttribute('disabled')).toBe(false)
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    expect(b.submitMemberToolSelection.mock.calls[0]![0].intent).toEqual({ kind: 'replace', selected: [] })
    expect(b.submitMemberToolSelection.mock.calls[0]![0].expectedSelectionVersion).toBe(3)
    // Write-then-saved: the linked grant is gone from what the Host now holds.
    expect(b.toolSavedGrants()).toEqual([])
    await b.runtime.dispose()
  })

  it('lets an undecided damaged record ride along a field-only write: the narrow fields never decide its fate', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([
      { kind: 'corrupt-unavailable', name: 'damaged_grant', description: '损坏的历史记录', grantRef: grantRef('tool-grant:broken'),
        reason: 'unified-source-identity-missing' },
    ])
    b.seedToolState({ saved: {
      authority: 'unified',
      version: 2 as AgentTeamSavedToolSelection['version'],
      grants: [{ grantRef: grantRef('tool-grant:broken'), name: 'damaged_grant', declarationDigest: 'digest', sourceIdentity: { kind: 'pool', rowId: 'row:broken' } }],
      legacyGrants: [],
    } })
    const dialog = await openEditor(b)
    await waitFor(() => { expect(within(toolRow(toolRegion(dialog), 'corrupt-unavailable')).getByText('damaged_grant')).toBeTruthy() })
    // Only the Agent fields change: the dialog save stays available — the corrupt gate holds a tool `replace`, not
    // the whole form, and a field write never decides the record.
    fireEvent.change(within(dialog).getByLabelText('名称'), { target: { value: 'builder-corrupt' } })
    expect(saveButton(dialog).hasAttribute('disabled')).toBe(false)
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.updateMember).toHaveBeenCalledTimes(1) })
    expect(b.submitMemberToolSelection).not.toHaveBeenCalled()
    // Write-then-saved: the damaged record is still exactly where it was — untouched by the unrelated save.
    expect(b.toolSavedGrants()).toEqual([{ grantRef: 'tool-grant:broken', name: 'damaged_grant' }])
    expect(within(toolRegion(dialog)).getByRole('button', { name: '移除损坏记录：damaged_grant' })).toBeTruthy()
    await b.runtime.dispose()
  })

  it('keeps the member fields on their own path: a field-only edit never submits a tool selection', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)
    await waitFor(() => { expect(toolCheckbox(dialog, 'timer_agent').checked).toBe(false) })
    fireEvent.change(within(dialog).getByLabelText('名称'), { target: { value: 'builder-two' } })
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.updateMember).toHaveBeenCalledTimes(1) })
    expect(b.submitMemberToolSelection).not.toHaveBeenCalled()
    expect('intent' in b.updateMember.mock.calls[0]![0]).toBe(false)
    await b.runtime.dispose()
  })

  it('holds a clicked candidate that vanished from the catalog instead of a silent save', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(toolCheckbox(dialog, 'timer_agent')).toBeTruthy() })
    // The Human drafts a new grant, and the catalog re-read no longer carries that candidate at all.
    fireEvent.click(toolCheckbox(dialog, 'timer_agent_run'))
    b.seedToolOptions([selectable('timer_agent')])
    b.publishToolCatalogUpdate()
    await waitFor(() => { expect(b.memberToolOptions.mock.calls.length).toBeGreaterThan(1) })
    // The vanished selection stays a visible, removable draft row with its own sentence — never a silent gate.
    expect(await within(region).findByText('所选工具当前不在可授目录中，不能授予：timer_agent_run')).toBeTruthy()
    expect(saveButton(dialog).hasAttribute('disabled')).toBe(true)
    expect(b.submitMemberToolSelection).not.toHaveBeenCalled()
    fireEvent.click(toolCheckbox(dialog, 'timer_agent_run'))
    await waitFor(() => { expect(within(region).queryByText('所选工具当前不在可授目录中，不能授予：timer_agent_run')).toBeNull() })
    await b.runtime.dispose()
  })

  it('re-reads the catalog on a real tool-catalog wake while the dialog stands open, and never on a workspace or presence proxy wake', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(toolCheckbox(dialog, 'timer_agent')).toBeTruthy() })
    await b.changeSubscriptionsReady()
    // The Host reports tool invalidation only on its own `{ kind: 'tool-catalog' }` scope (M4b.1b): a workspace
    // commit or a presence edge moves another domain and must not re-read this catalog.
    const readsBefore = b.memberToolOptions.mock.calls.length
    b.publishWorkspaceUpdate()
    b.publishPresence()
    await b.changeSubscriptionsReady()
    await new Promise(resolve => { setTimeout(resolve, 30) })
    expect(b.memberToolOptions.mock.calls.length).toBe(readsBefore)
    // The real wake arrives: the re-read carries the new catalog, so an open dialog never keeps showing the
    // uninstalled tool as grantable.
    b.seedToolOptions([])
    b.publishToolCatalogUpdate()
    await waitFor(() => { expect(b.memberToolOptions.mock.calls.length).toBeGreaterThan(readsBefore) })
    await waitFor(() => { expect(region.textContent).toContain('当前没有可分配的工具') })
    expect(within(region).queryByRole('checkbox', { name: 'timer_agent' })).toBeNull()
    await b.runtime.dispose()
  })

  it('republishes a pool row through the real channel without auto-selecting it or disturbing a held draft', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(toolCheckbox(dialog, 'timer_agent')).toBeTruthy() })
    await b.changeSubscriptionsReady()
    // The Human clicks a candidate; the catalog then republishes with an added row and rotated tokens.
    fireEvent.click(toolCheckbox(dialog, 'timer_agent_run'))
    b.seedToolOptions([
      ...b.seedToolOptionsSnapshot(),
      selectable('new_pool_tool'),
    ])
    b.rotateToolTokens()
    b.publishToolCatalogUpdate()
    await waitFor(() => { expect(within(region).getByRole('checkbox', { name: 'new_pool_tool' })).toBeTruthy() })
    // The new row arrives unselected (新增项不自动进入 saved), and the Human's own click keeps its intent.
    expect(toolCheckbox(dialog, 'new_pool_tool').checked).toBe(false)
    expect(toolCheckbox(dialog, 'timer_agent_run').checked).toBe(true)
    await b.runtime.dispose()
  })

  it('filters the directory through a keyword search over names and descriptions, and states no match honestly', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([
      selectable('working_directory', { evidence: true }),
      selectable('timer_agent'),
    ])
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(toolCheckbox(dialog, 'working_directory')).toBeTruthy() })
    const search = within(region).getByRole('searchbox', { name: '搜索工具名或来源' }) as HTMLInputElement
    // A real keystroke narrows the rows: the keyword finds its row and drops the others.
    fireEvent.change(search, { target: { value: 'working' } })
    await waitFor(() => { expect(within(region).queryByRole('checkbox', { name: 'timer_agent' })).toBeNull() })
    expect(within(region).getByRole('checkbox', { name: 'working_directory' })).toBeTruthy()
    // No match states itself instead of rendering a silent empty picker.
    fireEvent.change(search, { target: { value: '没有这样的工具' } })
    expect(within(region).queryByRole('checkbox', { name: 'working_directory' })).toBeNull()
    expect(region.textContent).toContain('没有匹配的工具')
    // Clearing restores the full directory; the search never touches the draft.
    fireEvent.change(search, { target: { value: '' } })
    await waitFor(() => { expect(toolCheckbox(dialog, 'timer_agent')).toBeTruthy() })
    expect(region.textContent).not.toContain('没有匹配的工具')
    fireEvent.click(toolCheckbox(dialog, 'working_directory'))
    expect(within(region).getByRole('list', { name: '已选工具' }).textContent).toContain('working_directory')
    fireEvent.change(search, { target: { value: 'timer' } })
    expect(within(region).getByRole('list', { name: '已选工具' }).textContent).toContain('working_directory')
    fireEvent.change(search, { target: { value: '' } })
    await b.runtime.dispose()
  })

  it('shows each drafted tag with its proven origin and carries it into the removal control', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([
      { kind: 'selectable', name: 'read', description: '读文件', sourceIdentity: { kind: 'baseline', presetId: 'standard', pluginEntryId: 'entry-read' },
        candidateRef: candidateRef('candidate:read'), token: tokenOf('seed-token:read'), baselineDefault: false },
      selectable('timer_agent'),
      { kind: 'legacy', name: 'lost_tool', description: 'adoption 后不可核的旧意图', grantRef: grantRef('tool-grant:lost') },
    ])
    b.seedToolState({ saved: unified(2, [], [{ grantRef: 'tool-grant:lost', name: 'lost_tool' }]) })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(toolCheckbox(dialog, 'read')).toBeTruthy() })
    // The baseline row names its preset, the pool row its row id, and a sourceless legacy intent keeps the bare name.
    fireEvent.click(toolCheckbox(dialog, 'read'))
    fireEvent.click(toolCheckbox(dialog, 'timer_agent'))
    const tags = within(region).getByRole('list', { name: '已选工具' })
    expect(tags.textContent).toContain('【read | standard】')
    expect(tags.textContent).toContain('【timer_agent | row:timer_agent】')
    // A legacy intent with no decodable source keeps the bare name: the tag never invents an origin.
    expect(tags.textContent).toContain('lost_tool')
    expect(tags.textContent).not.toContain('【lost_tool')
    expect(within(tags).getByRole('button', { name: '移除 【read | standard】' })).toBeTruthy()
    expect(within(tags).getByRole('button', { name: '移除 【timer_agent | row:timer_agent】' })).toBeTruthy()
    // Removing through the tag edits the draft only: the checkbox clears, the row stays, nothing was submitted.
    fireEvent.click(within(tags).getByRole('button', { name: '移除 【read | standard】' }))
    expect((toolCheckbox(dialog, 'read') as HTMLInputElement).checked).toBe(false)
    expect(within(region).queryByRole('button', { name: '移除 【read | standard】' })).toBeNull()
    expect(b.submitMemberToolSelection).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('keeps a global-layer draft tag honest with its layer wording and a sourceless row bare', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([
      { kind: 'selectable', name: 'bash', description: '全局命令', sourceIdentity: { kind: 'global', pluginEntryId: 'entry-bash' },
        candidateRef: candidateRef('candidate:bash'), token: tokenOf('seed-token:bash'), baselineDefault: false },
      { kind: 'selectable', name: 'unnamed_source', description: '来源缺失的样本', sourceIdentity: { kind: 'pool', rowId: 'row:unnamed' },
        candidateRef: candidateRef('candidate:unnamed'), token: tokenOf('seed-token:unnamed'), baselineDefault: false },
    ])
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(toolCheckbox(dialog, 'bash')).toBeTruthy() })
    fireEvent.click(toolCheckbox(dialog, 'bash'))
    const tags = within(region).getByRole('list', { name: '已选工具' })
    expect(tags.textContent).toContain('【bash | 全局】')
    expect(tags.textContent).not.toContain('【bash | row:')
    await b.runtime.dispose()
  })

  it('keeps the directory keyword across a read failure and its retry: the search state lives at the component top', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([selectable('working_directory', { evidence: true }), selectable('timer_agent')])
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(toolCheckbox(dialog, 'working_directory')).toBeTruthy() })
    const search = within(region).getByRole('searchbox', { name: '搜索工具名或来源' }) as HTMLInputElement
    fireEvent.change(search, { target: { value: 'working' } })
    await waitFor(() => { expect(within(region).queryByRole('checkbox', { name: 'timer_agent' })).toBeNull() })
    // The failed face is the one render where this field's fiber carries no hook at all — and it is reachable in
    // the open dialog through a failed read. The field must survive the round-trip: the search state is a
    // top-level hook, so a failed→ready cycle never resets it. (A catalog wake alone never faces the failure —
    // the read only lands ready or failed.)
    b.failToolOptions('catalog read lost')
    b.publishToolCatalogUpdate()
    await b.changeSubscriptionsReady()
    await waitFor(() => { expect(within(region).getByRole('button', { name: '重试' })).toBeTruthy() })
    expect(within(region).queryByRole('searchbox', { name: '搜索工具名或来源' })).toBeNull()
    b.failToolOptions(undefined)
    fireEvent.click(within(region).getByRole('button', { name: '重试' }))
    await waitFor(() => { expect(toolCheckbox(dialog, 'working_directory')).toBeTruthy() })
    const restored = within(region).getByRole('searchbox', { name: '搜索工具名或来源' }) as HTMLInputElement
    expect(restored.value).toBe('working')
    await b.runtime.dispose()
  })

  it('names a saved-unavailable retained tag from its recorded sourceIdentity instead of dropping the origin', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([
      { kind: 'saved-unavailable', name: 'old_probe', description: '已保存但已失源', grantRef: grantRef('saved:old_probe'),
        sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'entry-old' }, reason: 'source-missing' },
    ])
    b.seedToolState({ saved: unified(2, ['old_probe']), effective: { kind: 'unknown' }, application: { kind: 'pending' } })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(toolCheckbox(dialog, 'old_probe').checked).toBe(true) })
    // The retained grant is drafted from open: its tag keeps the recorded preset origin even though the row itself
    // can no longer be served by that source.
    const tags = within(region).getByRole('list', { name: '已选工具' })
    expect(tags.textContent).toContain('【old_probe | team-member】')
    expect(within(tags).getByRole('button', { name: '移除 【old_probe | team-member】' })).toBeTruthy()
    // Removing through the tag edits the draft only: the row clears, nothing was submitted.
    fireEvent.click(within(tags).getByRole('button', { name: '移除 【old_probe | team-member】' }))
    expect((toolCheckbox(dialog, 'old_probe') as HTMLInputElement).checked).toBe(false)
    expect(b.submitMemberToolSelection).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('keeps the catalog honest on a failed tool-catalog stream: the re-read lands after recovery', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(toolCheckbox(dialog, 'timer_agent')).toBeTruthy() })
    await b.changeSubscriptionsReady()
    // An invalidation the dialog never saw must not leave the open rows as if they were current: the failed
    // dispatch is answered by a read whose outcome is whatever the Host answers now — the failed read face when
    // the transport is down, the fresh catalog once the stream recovers.
    b.seedToolOptions([])
    b.failChanges('tool catalog stream lost')
    await waitFor(() => { expect(region.textContent).not.toContain('timer_agent 的描述') })
    b.recoverChanges()
    await b.changeSubscriptionsReady()
    await waitFor(() => { expect(region.textContent).toContain('当前没有可分配的工具') })
    expect(within(region).queryByRole('checkbox', { name: 'timer_agent' })).toBeNull()
    await b.runtime.dispose()
  })

  it('lays every row out block-wise: the name, its description and each fact line are separate blocks of the row', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([
      selectable('todo_write', { evidence: true }),
      { kind: 'saved-unavailable', name: 'old_probe', description: '已保存但已失源', grantRef: grantRef('saved:old_probe'),
        sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'entry-old' }, reason: 'source-missing' },
    ])
    b.seedToolState({ saved: unified(3, ['old_probe']), effective: { kind: 'unknown' }, application: { kind: 'pending' } })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(toolCheckbox(dialog, 'todo_write')).toBeTruthy() })
    // Structure only — the computed geometry is the browser lane's (`team-agent-tool-row-layout.e2e.ts`). What this
    // holds is the shape the layout needs: one text container per row, the name as its own block, and every fact line
    // a child of that container. Inline siblings would let the name and its description share a baseline again.
    const rows = Array.from(region.querySelectorAll('[data-tool-row]'))
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      const text = row.lastElementChild as HTMLElement
      expect(text.className).toBe(createCss.toolText)
      const name = text.firstElementChild as HTMLElement
      expect(name.className).toBe(createCss.toolName)
      expect(name.textContent).not.toBe('')
      // The name is the container's first child, so nothing can precede it on that line.
      expect(text.childNodes[0]).toBe(name)
      const facts = Array.from(text.children).slice(1)
      expect(facts.length).toBeGreaterThan(0)
      for (const fact of facts) expect(fact.tagName).toBe('SMALL')
    }
    await b.runtime.dispose()
  })
})

/**
 * The same-name directory (card 70, Client half): the Host may project two candidates under one name, and the Client
 * must keep them two rows — two checkboxes, two draft entries — then hold the one-definition-per-name rule in the
 * draft so a same-name pair never reaches the ledger that would refuse it whole.
 */
describe('same-name directory rows', () => {
  it('renders two same-named candidates as two independent rows, each with its own checkbox and description', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([selectable('timer_agent', { variant: 'official' }), selectable('timer_agent', { variant: 'team' })])
    b.seedToolState({ saved: unified(1, []) })
    // A name-keyed row list makes React collapse the pair onto one key and say so; that report is the observable proof
    // that the two rows below are two rows rather than one row drawn twice.
    const reported: string[] = []
    const original = console.error
    console.error = (...args: unknown[]): void => { reported.push(args.map(String).join(' ')); original(...args) }
    try {
      const dialog = await openEditor(b)
      const region = toolRegion(dialog)
      await waitFor(() => { expect(region.querySelectorAll('[data-tool-row="selectable"]').length).toBe(2) })
      // Two rows, not one row drawn twice: each candidate's own description proves which row is which.
      expect(toolRow(region, 'selectable', 0).textContent).toContain('timer_agent 的描述（official）')
      expect(toolRow(region, 'selectable', 1).textContent).toContain('timer_agent 的描述（team）')
      // Both are grantable, and they are separate controls: checking one leaves the other untouched.
      expect(rowCheckbox(toolRow(region, 'selectable', 0)).disabled).toBe(false)
      expect(rowCheckbox(toolRow(region, 'selectable', 1)).disabled).toBe(false)
      fireEvent.click(rowCheckbox(toolRow(region, 'selectable', 0)))
      expect(rowCheckbox(toolRow(region, 'selectable', 0)).checked).toBe(true)
      expect(rowCheckbox(toolRow(region, 'selectable', 1)).checked).toBe(false)
    } finally {
      console.error = original
    }
    expect(reported.filter(text => text.includes('same key'))).toEqual([])
    await b.runtime.dispose()
  })

  it('keeps one definition per name in the draft: checking the second same-named row displaces the first', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedToolOptions([selectable('timer_agent', { variant: 'official' }), selectable('timer_agent', { variant: 'team' })])
    b.seedToolState({ saved: unified(1, []) })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(region.querySelectorAll('[data-tool-row="selectable"]').length).toBe(2) })
    // Check the first, then the second: a second click is the Human changing their mind, not asking for two grants.
    fireEvent.click(rowCheckbox(toolRow(region, 'selectable', 0)))
    fireEvent.click(rowCheckbox(toolRow(region, 'selectable', 1)))
    expect(rowCheckbox(toolRow(region, 'selectable', 0)).checked).toBe(false)
    expect(rowCheckbox(toolRow(region, 'selectable', 1)).checked).toBe(true)
    // The draft carries exactly one grant, and it is the second row's own token — the displaced one left no trace.
    const tags = within(region).getByRole('list', { name: '已选工具' })
    expect(tags.querySelectorAll('[role="listitem"]').length).toBe(1)
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    expect(b.submitMemberToolSelection.mock.calls[0]![0].intent).toEqual({
      kind: 'replace',
      selected: [{ kind: 'grant', token: 'tool-token:timer_agent#2' }],
    })
    // Write-then-saved: one definition under that name, and it is the second candidate's source.
    expect(b.toolSavedGrants()).toEqual([{ grantRef: expect.stringContaining('timer_agent'), name: 'timer_agent' }])
    await b.runtime.dispose()
  })

  it('keeps an undecided same-name payload off the wire: a linked row plus a same-named candidate never ships both', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    // One same-named candidate carries the Host's own link to the saved grant; the other is a fresh candidate.
    b.seedToolOptions([
      selectable('timer_agent', { variant: 'official', savedRef: 'saved:timer_agent' }),
      selectable('timer_agent', { variant: 'team' }),
    ])
    b.seedToolState({ saved: unified(2, ['timer_agent']) })
    const dialog = await openEditor(b)
    const region = toolRegion(dialog)
    await waitFor(() => { expect(region.querySelectorAll('[data-tool-row="selectable"]').length).toBe(2) })
    // The linked row starts checked (its grant is saved); clicking the other same-named candidate must displace it.
    expect(rowCheckbox(toolRow(region, 'selectable', 0)).checked).toBe(true)
    fireEvent.click(rowCheckbox(toolRow(region, 'selectable', 1)))
    expect(rowCheckbox(toolRow(region, 'selectable', 0)).checked).toBe(false)
    fireEvent.click(saveButton(dialog))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    const intent = b.submitMemberToolSelection.mock.calls[0]![0].intent
    expect(intent).toEqual({ kind: 'replace', selected: [{ kind: 'grant', token: 'tool-token:timer_agent#2' }] })
    // Neither the old grant nor the first candidate's token rode along: the ledger sees one definition, not a pair.
    expect(JSON.stringify(intent)).not.toContain('saved:timer_agent')
    expect(JSON.stringify(intent)).not.toContain('tool-token:timer_agent"')
    await b.runtime.dispose()
  })
  it('states an un-distinguishable pair as its own conflict, never as a taken name', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    // The Host's verdict for two candidates it cannot tell apart: two rows, one code, no token, no way to choose.
    const unDiscernible = (): AgentTeamToolCatalogOption => ({
      kind: 'incompatible',
      name: 'timer_agent',
      description: '同名且可核信息相同',
      observedSource: { kind: 'pool', rowId: 'row:same' },
      reason: { code: 'definition-conflict' as never, detail: 'two candidates share this name and the same proven facts' },
    })
    b.seedToolOptions([
      unDiscernible(),
      unDiscernible(),
      // The positive control: the taken-name verdict is renderable in this same list, so the negatives below are not
      // passing because that sentence is missing from the build.
      { kind: 'incompatible', name: 'shell', description: '这个名字本 Member 已带着',
        observedSource: { kind: 'global', pluginEntryId: 'entry-shell' },
        reason: { code: 'duplicate-name', detail: 'this Member already carries shell' } },
    ])
    const reported: string[] = []
    const original = console.error
    console.error = (...args: unknown[]): void => { reported.push(args.map(String).join(' ')); original(...args) }
    try {
      const dialog = await openEditor(b)
      const region = toolRegion(dialog)
      // Two identical rows stay two rows: nothing the user can see tells them apart, so only their arrival order can.
      await waitFor(() => { expect(region.querySelectorAll('[data-tool-row="incompatible"]').length).toBe(3) })
      const first = toolRow(region, 'incompatible', 0)
      const second = toolRow(region, 'incompatible', 1)
      const control = toolRow(region, 'incompatible', 2)
      // The un-discernible pair says what happened, and neither row borrows the taken-name sentence.
      expect(first.textContent).toContain('分不出该授予哪一个')
      expect(second.textContent).toContain('分不出该授予哪一个')
      expect(first.textContent).not.toContain('与其他工具重名')
      expect(second.textContent).not.toContain('与其他工具重名')
      // The control proves that sentence is in this list when it belongs there, so the two negatives above mean
      // "not this verdict", never "sentence absent from the build".
      expect(control.textContent).toContain('与其他工具重名')
      // Neither row offers a choice: the pair cannot be granted, and pretending otherwise is what this card removes.
      expect(rowCheckbox(first).disabled).toBe(true)
      expect(rowCheckbox(second).disabled).toBe(true)
    } finally {
      console.error = original
    }
    expect(reported.filter(text => text.includes('same key'))).toEqual([])
    await b.runtime.dispose()
  })
})
