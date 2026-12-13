// @vitest-environment jsdom
/**
 * The authoring surface as the Human sees it, driven by Host answers only.
 *
 * What is asserted here is the separation the card exists for: a refused save shows the next action and never the
 * saved line, and the two columns are separate surfaces whose own state is the only state they paint.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {
  AgentTeamAgentProfile,
  AgentTeamMemberDesiredProfileResult,
  AgentTeamProfileActual,
  AgentTeamProfileRevision,
  AgentTeamRequestId,
} from '@contexera/dsh-agent-team/types'
import { zh } from '../src/client/locales.ts'
import type { TeamNavigationSnapshot } from '../src/client/navigation.ts'
import { ProfileAuthoringSection, type ProfileAuthoringProps } from '../src/client/profile/ProfileAuthoringSection.tsx'
import {
  ProfileAuthoringService,
  type ProfileAuthoringRemote,
} from '../src/client/profile/profile-authoring-service.ts'

// The locale reader substitutes `{name}` placeholders; a bench that read the raw template would assert on `{version}`.
const t = ((key: keyof typeof zh, vars?: Record<string, string | number>) => {
  const raw = String(zh[key])
  return vars === undefined ? raw : raw.replace(/\{(\w+)\}/g, (_match, name: string) => String(vars[name] ?? ''))
}) as ProfileAuthoringProps['t']
function ok<T>(value: T): RemoteResult<T> { return { ok: true, value } }
const workspaceId = 'ws-a' as WorkspaceId

afterEach(cleanup)

// jsdom ships no ResizeObserver; the shipped Tooltip measures its bubble with one and stays out of sight until it answers.
class ResizeObserverStub {
  constructor(private readonly report: (entries: unknown[]) => void) {}
  observe(target: Element): void { this.report([{ target, borderBoxSize: [{ inlineSize: 200, blockSize: 20 }] }]) }
  unobserve(): void {}
  disconnect(): void {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub)

const profile: AgentTeamAgentProfile = {
  profileId: 'profile-1' as never,
  name: '审阅者',
  headRevisionId: 'rev-4' as never,
  headVersion: 4,
  createdAt: '2026-11-29T00:00:00.000Z',
  createdBy: 'human',
}

/** The revision the edit starts from is older than the head, so the fence's source is observable. */
const revision: AgentTeamProfileRevision = {
  revisionId: 'rev-4' as never,
  profileId: 'profile-1' as never,
  version: 3,
  name: '审阅者',
  config: {
    persona: 'p',
    preset: 'team-member',
    model: { kind: 'inherit-host-default' },
    skills: { kind: 'unrestricted' },
    tools: { kind: 'unrestricted' },
    permissions: { shell: { kind: 'unset' }, fileWrite: { kind: 'unset' }, network: { kind: 'unset' } },
    delegation: { kind: 'unset' },
    concurrency: { maxParallelAttempts: { kind: 'unset' } },
    budget: { maxTokensPerAttempt: { kind: 'unset' }, maxAttemptsPerTask: { kind: 'unset' } },
    memoryPolicy: { autoPublish: { kind: 'unset' }, requireConfirmation: { kind: 'unset' } },
  },
  origin: { kind: 'authored' },
  createdAt: '2026-11-29T00:00:00.000Z',
  createdBy: 'human',
}

const desired: AgentTeamMemberDesiredProfileResult = { source: 'durable', revisionId: 'rev-4' as never, version: 4 }

const actual = (fields: AgentTeamProfileActual['fields']): AgentTeamProfileActual => ({
  key: { memberId: 'm-a' as never, workspaceId },
  desired: { revisionId: 'rev-4' as never, source: 'durable' },
  application: { kind: 'applied', revisionId: 'rev-4' as never },
  fields,
})

interface RecordedCall { readonly name: string; readonly request?: unknown }

function remote(options: {
  readonly submit?: 'rejected' | 'closed'
  readonly reject?: 'preset-unavailable' | 'name-conflict'
  readonly profiles?: readonly AgentTeamAgentProfile[]
} = {}, calls: RecordedCall[] = []): ProfileAuthoringRemote {
  return {
    agentProfiles: async () => ok({ profiles: options.profiles ?? [profile] }),
    agentProfileRevisions: async () => ok({ kind: 'found', profile, revisions: [revision] }),
    memberDesiredProfile: async () => ok(desired),
    memberProfileActual: async () => ok(actual([{ field: 'model', state: 'applied' }, { field: 'tools', state: 'not-enforced' }])),
    members: async () => ok([{ member: { memberId: 'm-a' as never, sessionId: 's-1' as never, workspaceId, handle: '@worker', description: '', presetId: 'team-member', state: 'enabled' }, availability: 'active', presence: 'available', capabilityState: 'applied', workspaceIds: [workspaceId], sessions: [] }] as never),
    submitAgentProfile: async (request) => { calls.push({ name: 'submitAgentProfile', request }); return options.submit === 'closed'
      ? ({ ok: false, error: { message: 'carrier closed' } } as never)
      : ok({ kind: 'rejected', reason: options.reject ?? 'preset-unavailable' }) },
    submitMemberProfile: async () => ok({ kind: 'rejected', reason: 'member-unavailable' }),
    setMemberDesiredProfile: async (request) => { calls.push({ name: 'setMemberDesiredProfile', request }); return ok({ kind: 'unchanged', desired: { memberId: 'm-a' as never, revisionId: 'rev-4' as never, version: 4, updatedAt: '2026-11-29T01:00:00.000Z' } }) },
    updateMember: async request => { calls.push({ name: 'updateMember', request }); return ok({ receipt: {} as never, status: {} as never }) },
  }
}

const snapshot: TeamNavigationSnapshot = { mode: 'team', workspaceId }
const navigation = {
  getSnapshot: (): TeamNavigationSnapshot => snapshot,
  subscribe: () => () => {},
}

const loadModels = async () => ok({ groups: [{ id: 'provider-a', name: '供应商 A', models: [{ id: 'model-a', name: '模型 A' }] }] })
const workspaceNameOf = () => 'Alpha'

const mount = (
  service: ProfileAuthoringService,
  overrides: Partial<Pick<ProfileAuthoringProps, 'navigation' | 'workspaceNameOf'>> = {},
) =>
  render(<ProfileAuthoringSection {...({ service, navigation, loadModels, workspaceNameOf, t, ...overrides } as unknown as ProfileAuthoringProps)} />)

const navigationOf = (snapshot: TeamNavigationSnapshot) => ({
  getSnapshot: (): TeamNavigationSnapshot => snapshot,
  subscribe: () => () => {},
})

/** The left column's row buttons, in Host order. */
const rowsOf = (view: { readonly container: HTMLElement }): HTMLElement[] =>
  Array.from(view.container.querySelectorAll('[data-profile-row]')) as HTMLElement[]
const openRow = (row: HTMLElement): void => { fireEvent.click(row.querySelector('span')!) }

describe('the surface renders Host answers', () => {
  it('lists the profiles the read returned', async () => {
    const service = new ProfileAuthoringService(remote(), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    await waitFor(() => { expect(view.getByText('审阅者')).toBeTruthy() })
    expect(view.getByText('v4')).toBeTruthy()
  })
})

describe('a refused save is never shown as a save', () => {
  it('shows the next action and no saved line when the Host refuses the preset', async () => {
    const service = new ProfileAuthoringService(remote(), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    fireEvent.click(view.getByRole('button', { name: zh.profileAuthoringNew }))
    fireEvent.change(view.getByLabelText(zh.profileAuthoringName), { target: { value: '新档' } })
    fireEvent.change(view.getByLabelText(zh.profileAuthoringPersona), { target: { value: '人设' } })
    fireEvent.change(view.getByLabelText(zh.profileAuthoringPreset), { target: { value: 'nope' } })
    fireEvent.click(view.getByRole('button', { name: zh.profileAuthoringSave }))
    await waitFor(() => { expect(view.getByText(zh.profileRecoveryPresetUnavailable)).toBeTruthy() })
    expect(view.queryByText(zh.profileSavedNotApplied)).toBeNull()
  })

  it('tells the Human the call did not arrive rather than reporting a refusal', async () => {
    const service = new ProfileAuthoringService(remote({ submit: 'closed' }), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    fireEvent.click(view.getByRole('button', { name: zh.profileAuthoringNew }))
    fireEvent.change(view.getByLabelText(zh.profileAuthoringName), { target: { value: '新档' } })
    fireEvent.change(view.getByLabelText(zh.profileAuthoringPersona), { target: { value: '人设' } })
    fireEvent.change(view.getByLabelText(zh.profileAuthoringPreset), { target: { value: 'team-member' } })
    fireEvent.click(view.getByRole('button', { name: zh.profileAuthoringSave }))
    await waitFor(() => { expect(view.getByText(zh.profileRecoveryFailed)).toBeTruthy() })
    expect(view.queryByText(zh.profileSavedNotApplied)).toBeNull()
    expect(view.queryByText(zh.profileRejected)).toBeNull()
  })
})

describe('the page calls the Host with the fence the read reported', () => {
  it('submits an edit with the head version from the read, never a local counter', async () => {
    const calls: RecordedCall[] = []
    const service = new ProfileAuthoringService(remote({}, calls), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    await waitFor(() => { expect(view.getByText('审阅者')).toBeTruthy() })
    openRow(rowsOf(view)[0]!)
    await waitFor(() => { expect(view.getByLabelText(zh.profileAuthoringPersona)).toBeTruthy() })
    fireEvent.change(view.getByLabelText(zh.profileAuthoringPersona), { target: { value: '改过的人设' } })
    fireEvent.click(view.getByRole('button', { name: zh.profileAuthoringSave }))
    await waitFor(() => { expect(calls.some(call => call.name === 'submitAgentProfile')).toBe(true) })
    const request = calls.find(call => call.name === 'submitAgentProfile')!.request as { expectedVersion: number; profileId: string; config: { persona: string } }
    expect(request.expectedVersion).toBe(4)
    expect(request.profileId).toBe('profile-1')
    expect(request.config.persona).toBe('改过的人设')
  })
})

describe('the page puts the Profile list beside the selected Profile form', () => {
  it('marks the chosen row and titles the editor with the same Profile', async () => {
    const service = new ProfileAuthoringService(remote(), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    await waitFor(() => { expect(view.getByText('审阅者')).toBeTruthy() })
    const list = view.container.querySelector('[data-profile-list]')
    const editor = view.container.querySelector('[data-profile-editor]')
    expect(list).not.toBeNull()
    expect(editor).not.toBeNull()
    // Two seats, not one stack: neither column contains the other.
    expect(list!.contains(editor)).toBe(false)
    expect(editor!.contains(list)).toBe(false)
    expect(list!.querySelectorAll('[aria-current="true"]')).toHaveLength(0)
    openRow(rowsOf(view)[0]!)
    await waitFor(() => { expect(list!.querySelectorAll('[aria-current="true"]')).toHaveLength(1) })
    // One Profile on both sides: the selected row's name is the editor's title, not a second lookup.
    expect(list!.querySelector('[aria-current="true"]')!.textContent).toContain('审阅者')
    await waitFor(() => {
      expect(editor!.querySelector('[data-profile-editor-title]')!.getAttribute('data-profile-editor-title')).toBe('审阅者')
    })
  })
})

describe('help lives behind the question mark', () => {
  it('shows the sentence on hover and on keyboard focus, and never before', async () => {
    const service = new ProfileAuthoringService(remote(), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    fireEvent.click(view.getByRole('button', { name: zh.profileAuthoringNew }))
    const persona = view.getByLabelText(zh.profileAuthoringPersona)
    const described = view.getByText(zh.profileHelpPersona)
    // Nothing is painted before it is asked for: no bubble, and the hint no longer sits under the field.
    expect(view.queryByRole('tooltip')).toBeNull()
    expect(persona.getAttribute('aria-describedby')).toBe(described.id)
    expect(described.id).not.toBe('')
    // The mark is named by the sentence it shows, so a pointer and a screen reader hear the same thing.
    const mark = view.getByRole('button', { name: zh.profileHelpPersona })
    expect(mark.textContent).toBe('')
    fireEvent.mouseOver(mark)
    await waitFor(() => { expect(view.getByRole('tooltip').textContent).toBe(zh.profileHelpPersona) })
    fireEvent.mouseOut(mark)
    await waitFor(() => { expect(view.queryByRole('tooltip')).toBeNull() })
    // A keyboard user gets the same sentence: pointer-only help leaves them outside.
    fireEvent.focus(mark)
    await waitFor(() => { expect(view.getByRole('tooltip').textContent).toBe(zh.profileHelpPersona) })
  })
})

describe('the left list is a selector, not a label', () => {
  const secondProfile: AgentTeamAgentProfile = { ...profile, profileId: 'profile-2' as never, headVersion: 1, name: '另一个' }
  const secondRevision: AgentTeamProfileRevision = { ...revision, revisionId: 'rev-2' as never, profileId: 'profile-2' as never, version: 1, name: '另一个', config: { ...revision.config, persona: 'p2' } }

  const twoProfiles = (): ProfileAuthoringRemote => ({
    ...remote(),
    agentProfiles: async () => ok({ profiles: [profile, secondProfile] }),
    agentProfileRevisions: async request => ok({
      kind: 'found',
      profile: request.profileId === secondProfile.profileId ? secondProfile : profile,
      revisions: request.profileId === secondProfile.profileId ? [secondRevision] : [revision],
    }),
  })

  it('loads the clicked Profile into the right column and moves the selection to the second one', async () => {
    const service = new ProfileAuthoringService(twoProfiles(), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    await waitFor(() => { expect(view.container.querySelectorAll('[data-profile-row]').length).toBe(2) })
    const rows = rowsOf(view)
    const nameField = (): HTMLInputElement => view.container.querySelector('form input') as HTMLInputElement

    // A row is a target: clicking its body opens that Profile's form, not only its Edit button.
    openRow(rows[0]!)
    await waitFor(() => { expect(nameField()?.value).toBe('审阅者') })
    expect(rows[0]!.getAttribute('aria-selected')).toBe('true')
    expect(rows[1]!.getAttribute('aria-selected')).toBe('false')

    // The second row must swap the object: a test that only proves "a click did something" would pass on a no-op.
    openRow(rows[1]!)
    await waitFor(() => { expect(nameField()?.value).toBe('另一个') })
    expect(rows[1]!.getAttribute('aria-selected')).toBe('true')
    expect(rows[0]!.getAttribute('aria-selected')).toBe('false')
  })

  it('drops a dirty draft to the Host value when the row is switched away and back', async () => {
    const service = new ProfileAuthoringService(twoProfiles(), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    await waitFor(() => { expect(view.container.querySelectorAll('[data-profile-row]').length).toBe(2) })
    const rows = rowsOf(view)
    const persona = (): HTMLTextAreaElement => view.getByLabelText(zh.profileAuthoringPersona) as HTMLTextAreaElement

    openRow(rows[0]!)
    await waitFor(() => { expect(persona().value).toBe('p') })
    fireEvent.change(persona(), { target: { value: '脏改' } })
    expect(persona().value).toBe('脏改')

    // The only exit is the next row: it re-reads the Host revision and rebuilds the draft from it.
    openRow(rows[1]!)
    await waitFor(() => { expect(persona().value).toBe('p2') })

    // Back on the same row, the field holds the Host value again — not the dirty local one.
    openRow(rows[0]!)
    await waitFor(() => { expect(persona().value).toBe('p') })
  })
})

describe('the card removes the duplicate entries without taking the capability', () => {
  const twoRevisionRemote = (): ProfileAuthoringRemote => ({
    ...remote(),
    agentProfileRevisions: async () => ok({
      kind: 'found',
      profile,
      revisions: [
        { ...revision, revisionId: 'rev-1' as never, version: 1, name: '审阅者' },
        { ...revision, revisionId: 'rev-3' as never, version: 3, name: '审阅者' },
      ],
    }),
  })

  it('drops the row edit button; the row itself is the edit entry', async () => {
    const service = new ProfileAuthoringService(remote(), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    await waitFor(() => { expect(view.getByText('审阅者')).toBeTruthy() })
    expect(view.queryByRole('button', { name: zh.profileAuthoringEdit })).toBeNull()
    // Positive control: the row still opens the form, so the removal did not take the edit path with it.
    openRow(rowsOf(view)[0]!)
    await waitFor(() => { expect(view.getByLabelText(zh.profileAuthoringName)).toBeTruthy() })
  })

  it('drops the two column titles', async () => {
    const service = new ProfileAuthoringService(remote(), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    await waitFor(() => { expect(view.getByText('审阅者')).toBeTruthy() })
    expect(view.queryByRole('heading', { name: zh.profileAuthoringTitle })).toBeNull()
    expect(view.queryByRole('heading', { name: zh.profileAuthoringProfiles })).toBeNull()
    // Positive control: the section keeps its own accessible name, so the page is still named for assistive tech.
    expect(view.getByRole('region', { name: zh.profileAuthoringTitle })).toBeTruthy()
  })

  it('drops the cancel-edit button', async () => {
    const service = new ProfileAuthoringService(remote(), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    await waitFor(() => { expect(view.getByText('审阅者')).toBeTruthy() })
    openRow(rowsOf(view)[0]!)
    await waitFor(() => { expect(view.getByLabelText(zh.profileAuthoringPersona)).toBeTruthy() })
    expect(view.queryByRole('button', { name: zh.profileAuthoringCancel })).toBeNull()
    // Positive control: the save button is still the form's one submission door.
    expect(view.getByRole('button', { name: zh.profileAuthoringSave })).toBeTruthy()
  })

  it('lists the revision history newest first', async () => {
    const service = new ProfileAuthoringService(twoRevisionRemote(), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    await waitFor(() => { expect(view.getByText('审阅者')).toBeTruthy() })
    openRow(rowsOf(view)[0]!)
    await waitFor(() => { expect(view.getByText(zh.profileAuthoringRevisions)).toBeTruthy() })
    const items = Array.from(view.container.querySelector('[data-profile-editor]')!.querySelectorAll('li'))
    await waitFor(() => { expect(items.length).toBe(2) })
    expect(items[0]!.textContent).toContain('v3')
    expect(items[1]!.textContent).toContain('v1')
  })

  it('drops the members block from the Profile page', async () => {
    const service = new ProfileAuthoringService(remote(), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    await waitFor(() => { expect(view.getByText('审阅者')).toBeTruthy() })
    expect(view.queryByText(zh.profileAuthoringMembersPurpose)).toBeNull()
    expect(view.queryByRole('button', { name: '@worker' })).toBeNull()
  })

  it('drops the set-as-target-version entry from the Profile page', async () => {
    const service = new ProfileAuthoringService(remote(), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    await waitFor(() => { expect(view.getByText('审阅者')).toBeTruthy() })
    openRow(rowsOf(view)[0]!)
    await waitFor(() => { expect(view.getByText(zh.profileAuthoringRevisions)).toBeTruthy() })
    expect(view.queryByRole('button', { name: zh.profileAuthoringSelect })).toBeNull()
  })
})

describe('a name another shared Profile already carries', () => {
  const sibling: AgentTeamAgentProfile = { ...profile, profileId: 'profile-2' as never, headRevisionId: 'rev-9' as never, headVersion: 1, name: '第二位' }
  const duplicate: AgentTeamAgentProfile = { ...profile, profileId: 'profile-3' as never, headRevisionId: 'rev-8' as never, headVersion: 1, name: '审阅者' }
  const takenBy = (name: string): string => t('profileAuthoringNameTaken', { name })

  it('shows the sentence under the field once the field is left, and greys a new Profile save', async () => {
    const service = new ProfileAuthoringService(remote({ profiles: [profile, sibling] }), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    await waitFor(() => { expect(view.getByText('审阅者')).toBeTruthy() })
    fireEvent.click(view.getByRole('button', { name: zh.profileAuthoringNew }))
    const name = view.getByLabelText(zh.profileAuthoringName)
    fireEvent.change(name, { target: { value: '第二位' } })
    // Nothing is said while the Human is still typing the name.
    expect(view.container.querySelector('[data-profile-name-taken]')).toBeNull()
    fireEvent.blur(name, { target: { value: '第二位' } })
    await waitFor(() => { expect(view.getByText(takenBy('第二位'))).toBeTruthy() })
    expect(view.queryByText(zh.profileAuthoringSaveBlockedByTakenName)).toBeTruthy()
    expect(view.getByRole('button', { name: zh.profileAuthoringSave }).hasAttribute('disabled')).toBe(true)
  })

  it('greys a rename onto a taken name, and lets the same edit save under its own name again', async () => {
    const service = new ProfileAuthoringService(remote({ profiles: [profile, sibling] }), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    await waitFor(() => { expect(view.getByText('审阅者')).toBeTruthy() })
    openRow(rowsOf(view)[0]!)
    await waitFor(() => { expect(view.getByLabelText(zh.profileAuthoringName)).toBeTruthy() })
    const name = view.getByLabelText(zh.profileAuthoringName)
    fireEvent.change(name, { target: { value: '第二位' } })
    fireEvent.blur(name, { target: { value: '第二位' } })
    await waitFor(() => { expect(view.getByText(takenBy('第二位'))).toBeTruthy() })
    expect(view.getByRole('button', { name: zh.profileAuthoringSave }).hasAttribute('disabled')).toBe(true)

    // Back to the name its own head revision carries: not a rename, so the save is offered again.
    fireEvent.change(name, { target: { value: '审阅者' } })
    fireEvent.blur(name, { target: { value: '审阅者' } })
    await waitFor(() => { expect(view.getByRole('button', { name: zh.profileAuthoringSave }).hasAttribute('disabled')).toBe(false) })
    expect(view.container.querySelector('[data-profile-name-taken]')).toBeNull()
  })

  it('keeps two Profiles that already share a name editable under that name', async () => {
    const service = new ProfileAuthoringService(remote({ profiles: [profile, duplicate] }), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    await waitFor(() => { expect(view.getAllByText('审阅者').length).toBe(2) })
    openRow(rowsOf(view)[0]!)
    await waitFor(() => { expect(view.getByLabelText(zh.profileAuthoringName)).toBeTruthy() })
    const name = view.getByLabelText(zh.profileAuthoringName)
    fireEvent.change(view.getByLabelText(zh.profileAuthoringPersona), { target: { value: 'still editable' } })
    fireEvent.blur(name, { target: { value: '审阅者' } })
    expect(view.container.querySelector('[data-profile-name-taken]')).toBeNull()
    expect(view.getByRole('button', { name: zh.profileAuthoringSave }).hasAttribute('disabled')).toBe(false)
  })

  it('does not count a Member-local copy as occupying the shared name', async () => {
    const personal: AgentTeamAgentProfile = { ...profile, profileId: 'profile:member:m-a' as never, name: '本地副本' }
    const service = new ProfileAuthoringService(remote({ profiles: [profile, personal] }), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    await waitFor(() => { expect(view.getByText('审阅者')).toBeTruthy() })
    fireEvent.click(view.getByRole('button', { name: zh.profileAuthoringNew }))
    const name = view.getByLabelText(zh.profileAuthoringName)
    fireEvent.change(name, { target: { value: '本地副本' } })
    fireEvent.blur(name, { target: { value: '本地副本' } })
    expect(view.container.querySelector('[data-profile-name-taken]')).toBeNull()
    expect(view.getByRole('button', { name: zh.profileAuthoringSave }).hasAttribute('disabled')).toBe(false)
  })

  it('carries the Host refusal into the same sentence, never as a save', async () => {
    const service = new ProfileAuthoringService(remote({ reject: 'name-conflict' }), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    fireEvent.click(view.getByRole('button', { name: zh.profileAuthoringNew }))
    fireEvent.change(view.getByLabelText(zh.profileAuthoringName), { target: { value: '占用的名字' } })
    fireEvent.change(view.getByLabelText(zh.profileAuthoringPersona), { target: { value: '人设' } })
    fireEvent.change(view.getByLabelText(zh.profileAuthoringPreset), { target: { value: 'team-member' } })
    fireEvent.click(view.getByRole('button', { name: zh.profileAuthoringSave }))
    await waitFor(() => { expect(view.getByText(takenBy('占用的名字'))).toBeTruthy() })
    expect(view.getByText(zh.profileAuthoringSaveBlockedByTakenName)).toBeTruthy()
    expect(view.getByText(zh.profileRejected)).toBeTruthy()
    expect(view.queryByText(zh.profileSavedNotApplied)).toBeNull()
  })
})

describe('the preset field says it has to be typed by hand', () => {
  it('keeps both sentences on screen and offers no list it cannot fill', () => {
    const service = new ProfileAuthoringService(remote(), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    fireEvent.click(view.getByRole('button', { name: zh.profileAuthoringNew }))
    // The deployment exposes no installed-preset list, so the field is a text box: both halves of the honest
    // sentence stand beside it, and the pointer half is a conditional ("when Settings has that page").
    const preset = view.getByLabelText(zh.profileAuthoringPreset)
    expect(preset.tagName).toBe('INPUT')
    const manual = view.container.querySelector('[data-preset-entry-manual]')
    expect(manual).not.toBeNull()
    expect(manual!.textContent).toContain(zh.presetEntryManual)
    expect(manual!.textContent).toContain(zh.presetEntryManualWhere)
    // No dropdown this field cannot populate, and the old half that promised one is gone.
    expect(view.queryAllByRole('menuitem')).toEqual([])
    expect(view.container.textContent).not.toContain('离线填写')
    expect(zh.profileHelpPreset).not.toContain('Agent 预设')
  })
})
