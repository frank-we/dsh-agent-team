// @vitest-environment jsdom
/**
 * 188: the two Profile confusions the Human hit on 3191.
 *
 * - An empty shared list is a next step, not a dead end: the row opens the in-place 「新建 Profile」 form and the
 *   just-created version is what the Add dialog then selects.
 * - A legacy personal configuration is not a read failure: only a genuinely missing entity may render
 *   `profile-unavailable`, and it must say the Member still works.
 *
 * Copy rules pinned here: no `desired` / `actual` / `legacy-synthesis` / `address` in user text, and no uuid as a
 * row head (the Workspace name heads the overview row, the id rides its `title`).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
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
import { MemberProfileSection } from '../src/client/profile/MemberProfileSection.tsx'
import { ProfileAuthoringService, type ProfileAuthoringRemote } from '../src/client/profile/profile-authoring-service.ts'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

const t = ((key: keyof typeof zh, params?: Readonly<Record<string, string | number>>) =>
  zh[key].replace(/\{(\w+)\}/gu, (_, name: string) => String(params?.[name] ?? ''))) as Parameters<typeof MemberProfileSection>[0]['t']
const ok = <T,>(value: T): RemoteResult<T> => ({ ok: true, value })
const workspaceId = 'ws-a' as WorkspaceId
const memberId = 'm-a' as never

const profile: AgentTeamAgentProfile = {
  profileId: 'profile-1' as never,
  name: '审阅者',
  headRevisionId: 'rev-4' as never,
  headVersion: 4,
  createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: 'human',
}
const revision: AgentTeamProfileRevision = {
  revisionId: 'rev-4' as never,
  profileId: 'profile-1' as never,
  version: 4,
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
  createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: 'human',
}
const actual: AgentTeamProfileActual = {
  key: { memberId, workspaceId },
  desired: { revisionId: 'rev-4' as never, source: 'durable' },
  application: { kind: 'applied', revisionId: 'rev-4' as never },
  fields: [{ field: 'model', state: 'applied' }],
}
const durable: AgentTeamMemberDesiredProfileResult = { source: 'durable', revisionId: 'rev-4' as never, version: 4 }
const legacy: AgentTeamMemberDesiredProfileResult = { source: 'legacy-synthesis', revisionId: 'rev-legacy' as never }

/** The Host sides this section reads: a desired row, this address's record, the personal read and the list. */
function remote(options: {
  readonly desired: AgentTeamMemberDesiredProfileResult
  readonly personal: () => Promise<RemoteResult<unknown>>
  readonly profiles?: readonly AgentTeamAgentProfile[]
}): ProfileAuthoringRemote {
  return {
    agentProfiles: async () => ok({ profiles: options.profiles ?? [] }),
    agentProfileRevisions: async (request) => request.profileId === 'profile-1' as never
      ? ok({ kind: 'found', profile, revisions: [revision] })
      : options.personal() as never,
    memberDesiredProfile: async () => ok(options.desired),
    memberProfileActual: async () => ok(actual),
    members: async () => ok([]),
    submitAgentProfile: async () => ok({ kind: 'rejected', reason: 'preset-unavailable' }),
    submitMemberProfile: async () => ok({ kind: 'rejected', reason: 'member-unavailable' }),
    setMemberDesiredProfile: async () => ok({ kind: 'rejected', reason: 'member-unavailable' }),
     updateMember: async () => ok({ receipt: {} as never, status: {} as never }),
  } as ProfileAuthoringRemote
}

const mount = (service: ProfileAuthoringService) =>
  render(<MemberProfileSection service={service} memberId={memberId} workspaceId={workspaceId} workspaceNameOf={() => 'Alpha'} t={t} />)

const missingPersonal = async () => ok({ kind: 'rejected', reason: 'profile-unavailable' }) as never

/** No English state-machine terms in what the reader can see. */
function expectNoMachineTerms(text: string): void {
  for (const term of ['desired', 'actual', 'legacy-synthesis', 'address'] as const) {
    expect(text.toLowerCase(), `user copy leaks ${term}`).not.toContain(term)
  }
}

describe('188 legacy configuration is not a read failure', () => {
  it('reads a legacy-synthesis desired as human copy, not as a failed personal read', async () => {
    const service = new ProfileAuthoringService(remote({ desired: legacy, personal: missingPersonal }), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    expect(await view.findByText(/旧式配置/u)).toBeTruthy()
    expect(view.getByText(/来源：这个成员原来的个人配置/u)).toBeTruthy()
    // The failed read belongs to the synthesized id, not to a deleted entity: it must not render as 读取失败.
    expect(view.queryByText(/读取失败/u)).toBeNull()
    expect(view.queryByText(/profile-unavailable/u)).toBeNull()
    // The legacy branch and the empty 「Profile 与版本」 list each offer the same next step.
    expect(view.getAllByRole('button', { name: zh.profileGoCreate }).length).toBeGreaterThan(0)
    // P2: the desired row names the legacy configuration without the machine term or a uuid at the head.
    const line = view.container.querySelector('[data-desired-legacy]')?.textContent ?? ''
    expect(line).toContain('历史个人配置（自动生成，没有版本号）')
    expect(line).not.toContain('rev-legacy')
    expectNoMachineTerms(view.container.textContent ?? '')
  })

  it('opens the in-place create form from the legacy branch', async () => {
    const service = new ProfileAuthoringService(remote({ desired: legacy, personal: missingPersonal }), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    fireEvent.click(await view.findByRole('button', { name: zh.profileGoCreate }))
    const dialog = await view.findByRole('dialog', { name: zh.profileAuthoringNew })
    expect(dialog).toBeTruthy()
  })

  it('still names a genuinely missing entity with the Host code, and says the Member works', async () => {
    const service = new ProfileAuthoringService(remote({ desired: durable, personal: missingPersonal }), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    expect(await view.findByText(/个人配置读不到/u)).toBeTruthy()
    // E5: the diagnostic code survives for a真缺失 answer, as a parenthetical rather than the headline.
    expect(view.getByText(/profile-unavailable/u)).toBeTruthy()
    expect(view.getByText(/这不影响这个成员能不能用/u)).toBeTruthy()
    expect(view.getByRole('button', { name: zh.profilePersonalReread })).toBeTruthy()
    expect(view.queryByText(/旧式配置/u)).toBeNull()
  })
})

describe('188 the Add-Agent empty list is a next step', () => {
  it('offers the in-place create form and selects the version it just created', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    b.seedAgentProfiles([], { kind: 'rejected', reason: 'profile-unavailable' })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')
    fireEvent.click(b.view.getByRole('button', { name: '添加 Agent' }))
    const addDialog = await b.view.findByRole('dialog', { name: '添加 Agent' })
    fireEvent.click(within(addDialog).getByRole('button', { name: '初始配置' }))
    fireEvent.click(await b.view.findByRole('menuitem', { name: '使用 Profile 版本' }))

    // P1: the empty list has a next step; the button opens our own form, not a dead end.
    expect(await b.view.findByText(/还没有共享 Profile/u)).toBeTruthy()
    fireEvent.click(b.view.getByRole('button', { name: zh.profileGoCreate }))
    const createDialog = await b.view.findByRole('dialog', { name: zh.profileAuthoringNew })

    const created: AgentTeamAgentProfile = { ...profile, profileId: 'profile:new' as never, name: '孩子英语', headRevisionId: 'rev:new' as never, headVersion: 1 }
    const createdRevision: AgentTeamProfileRevision = { ...revision, revisionId: 'rev:new' as never, profileId: 'profile:new' as never, version: 1, name: '孩子英语' }
    b.agentProfiles.mockImplementation(async () => ({ ok: true as const, value: { profiles: [created] } }))
    b.agentProfileRevisions.mockImplementation(async () => ({ ok: true as const, value: { kind: 'found' as const, profile: created, revisions: [createdRevision] } }))
    b.submitAgentProfile.mockResolvedValue({ ok: true, value: { kind: 'accepted', profile: created, revision: createdRevision, receipt: {} } } as never)

    fireEvent.change(within(createDialog).getByLabelText(zh.profileAuthoringName), { target: { value: '孩子英语' } })
    fireEvent.click(within(createDialog).getByRole('button', { name: zh.profileAuthoringSave }))

    // Backfill: the new Profile and its first version are what the Add dialog now holds.
    await waitFor(() => { expect(b.view.queryByRole('dialog', { name: zh.profileAuthoringNew })).toBeNull() })
    expect((b.view.getByRole('button', { name: '共享 Profile' }) as HTMLButtonElement).textContent).toContain('孩子英语')
    expect((b.view.getByRole('button', { name: '版本' }) as HTMLButtonElement).textContent).toContain('v1')
    await b.runtime.dispose()
  })
})

describe('197 the member list holds templates only', () => {
  it('⒟ never lists this Member own personal Profile beside the shared ones', async () => {
    const personal = { ...profile, profileId: `profile:member:${String(memberId)}` as never, name: '成员个人' }
    const service = new ProfileAuthoringService(remote({ desired: durable, personal: missingPersonal, profiles: [profile, personal] }), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    const list = await view.findByText('审阅者')
    const rows = Array.from(list.closest('ul')!.querySelectorAll('li'))
    const ids = rows.map(row => row.querySelector('span')?.textContent ?? '')
    expect(ids).toContain('审阅者')
    // The list is templates alone: this Member's own personal Profile is not a template to adopt from here.
    expect(ids.some(id => id.includes('个人'))).toBe(false)
    expect(list.closest('ul')!.querySelectorAll('li').length).toBe(1)
  })
})
