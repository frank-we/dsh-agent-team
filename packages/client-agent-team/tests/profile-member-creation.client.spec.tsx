// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, waitFor } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import type { AgentTeamAgentProfile, AgentTeamProfileRevision } from '@contexera/dsh-agent-team/types'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

type Harness = Awaited<ReturnType<typeof runtimeWithTeam>>

/** A shared template and one Member's personal Profile: only the first may seed a new Member. */
const sharedProfile: AgentTeamAgentProfile = {
  profileId: 'profile:shared' as never,
  name: '模板',
  headRevisionId: 'revision:4' as never,
  headVersion: 4,
  createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: 'human',
}
const personalProfile: AgentTeamAgentProfile = {
  ...sharedProfile,
  profileId: 'profile:member:member-1' as never,
  name: '个人',
}
const revisionOf = (id: string, version: number): AgentTeamProfileRevision => ({
  revisionId: id as never,
  profileId: sharedProfile.profileId,
  version,
  name: '模板',
  config: {
    persona: '',
    preset: 'team-member',
    model: { kind: 'pinned', provider: 'runtime-v2-profile-journey', model: 'template-model' },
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
})
const olderRevision = revisionOf('revision:3', 3)
const headRevision = revisionOf('revision:4', 4)

async function openCreation(b: Harness) {
  fireEvent.click(b.view.getByRole('button', { name: '团队' }))
  await b.view.findByText('builder')
  fireEvent.click(b.view.getByRole('button', { name: '添加 Agent' }))
  return { dialog: b.view.getByRole('dialog', { name: '添加 Agent' }) }
}

/** List one shared Profile and its two revisions, the way the Host answers those reads. */
function seedSharedTemplate(b: Harness) {
  b.seedAgentProfiles([sharedProfile, personalProfile], { kind: 'found', profile: sharedProfile, revisions: [olderRevision, headRevision] })
}

/** Choose the Profile source and one concrete older revision, leaving only the name to fill. */
async function chooseRevision(b: Harness, handle: string, revision = olderRevision) {
  fireEvent.change(b.view.getByLabelText('初始配置'), { target: { value: 'profile' } })
  await b.view.findByRole('option', { name: sharedProfile.name })
  fireEvent.change(b.view.getByLabelText('共享 Profile'), { target: { value: sharedProfile.profileId } })
  await b.view.findByRole('option', { name: `v${revision.version} ${revision.name}` })
  fireEvent.change(b.view.getByLabelText('Profile revision'), { target: { value: revision.revisionId } })
  fireEvent.change(b.view.getByLabelText('名称'), { target: { value: handle } })
}

describe('creating a Member from one shared Profile revision', () => {
  it('U1/U2/U3 submits the picked revision as the only configuration and draws the created row from the roster', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    seedSharedTemplate(b)
    await openCreation(b)

    // U1: the shared list is what the dialog offers, and a Member's own personal Profile is never a template.
    fireEvent.change(b.view.getByLabelText('初始配置'), { target: { value: 'profile' } })
    await b.view.findByRole('option', { name: sharedProfile.name })
    expect(b.view.queryByRole('option', { name: personalProfile.name })).toBeNull()
    fireEvent.change(b.view.getByLabelText('共享 Profile'), { target: { value: sharedProfile.profileId } })
    await b.view.findByRole('option', { name: `v${olderRevision.version} ${olderRevision.name}` })
    fireEvent.change(b.view.getByLabelText('Profile revision'), { target: { value: olderRevision.revisionId } })
    fireEvent.change(b.view.getByLabelText('名称'), { target: { value: 'profile-created' } })

    // Hold the answer so the page's mid-flight state is observable: no row may appear before the Host answered.
    const gate = Promise.withResolvers<void>()
    const original = b.addMemberFromProfile.getMockImplementation()!
    b.addMemberFromProfile.mockImplementation(async request => { await gate.promise; return original(request) })
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))

    await waitFor(() => expect(b.addMemberFromProfile).toHaveBeenCalledTimes(1))
    const sent = b.addMemberFromProfile.mock.calls[0]![0]
    // U2: identity, address, Projects and the revision — nothing that would be a second configuration source.
    expect(sent).toStrictEqual({
      requestId: expect.any(String),
      workspaceId: 'w1',
      handle: 'profile-created',
      description: '',
      projectRefs: [],
      profileRevisionId: olderRevision.revisionId,
    })
    expect(b.addMember).not.toHaveBeenCalled()
    expect(b.view.queryAllByText('profile-created')).toHaveLength(0)
    gate.resolve()

    // U3: the Member appears from the roster read this address answers, not from the accepted result.
    await b.view.findByText('profile-created')
    expect(b.members).toHaveBeenLastCalledWith({ workspaceId: 'w1' })
    const notice = await b.view.findByText(/已创建 profile-created/)
    // The page may claim existence, never that the configuration already took effect.
    expect(notice.textContent).toContain('首次工作时应用配置')
    expect(notice.textContent).not.toContain('已生效')
    await b.runtime.dispose()
  })

  it('U4 a refused revision creates nothing, says so, and keeps the draft', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    seedSharedTemplate(b)
    await openCreation(b)
    await chooseRevision(b, 'refused-one')
    const readsBefore = b.members.mock.calls.length
    expect(b.view.queryAllByText('refused-one')).toHaveLength(0)

    b.addMemberFromProfile.mockResolvedValue({ ok: true, value: { kind: 'rejected', reason: 'revision-unavailable' } })
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))

    const alert = await b.view.findByRole('alert')
    expect(alert.textContent).toContain('所选 Profile revision 当前不可用')
    expect(alert.textContent).toContain('没有创建成员')
    // No row, no silent switch back to the manual form, and the roster is re-read behind the refusal.
    expect(b.view.queryAllByText('refused-one')).toHaveLength(0)
    expect((b.view.getByLabelText('名称') as HTMLInputElement).value).toBe('refused-one')
    expect(b.view.getByLabelText('初始配置')).toHaveProperty('value', 'profile')
    expect(b.members.mock.calls.length).toBeGreaterThan(readsBefore)
    expect(b.addMember).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('U6 an empty shared list and a failed read are two different answers, and only the failure offers a retry', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    await openCreation(b)
    b.seedAgentProfiles([personalProfile])
    fireEvent.change(b.view.getByLabelText('初始配置'), { target: { value: 'profile' } })
    // A personal Profile is not a template: the list is empty rather than offering something creation cannot use.
    const empty = await b.view.findByText('还没有可用的共享 Profile revision')
    expect(empty.textContent).not.toContain('读取失败')
    expect(b.view.queryByRole('button', { name: '重新读取' })).toBeNull()

    b.failAgentProfiles('socket closed')
    fireEvent.change(b.view.getByLabelText('初始配置'), { target: { value: 'manual' } })
    fireEvent.change(b.view.getByLabelText('初始配置'), { target: { value: 'profile' } })
    const failed = await b.view.findByText(/读取失败/)
    expect(failed.textContent).toContain('socket closed')
    const calls = b.agentProfiles.mock.calls.length
    fireEvent.click(b.view.getByRole('button', { name: '重新读取' }))
    await waitFor(() => expect(b.agentProfiles.mock.calls.length).toBeGreaterThan(calls))
    await b.runtime.dispose()
  })

  it('U6 choosing a revision leaves one configuration input: the manual model control is disabled, not merely hidden', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    seedSharedTemplate(b)
    const { dialog } = await openCreation(b)
    const modelTrigger = dialog.querySelector('button[aria-label="模型"]') as HTMLButtonElement
    expect(modelTrigger.disabled).toBe(false)
    await chooseRevision(b, 'single-source')

    expect(modelTrigger.disabled).toBe(true)
    // A CSS-hidden control would still be focusable and still submit a value; a disabled one is neither.
    expect(modelTrigger.getAttribute('aria-haspopup')).toBe('menu')
    modelTrigger.focus()
    expect(document.activeElement).not.toBe(modelTrigger)
    await b.runtime.dispose()
  })

  it('U5 the manual path keeps its own request, its route gate and its retry identity', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    await openCreation(b)
    fireEvent.change(b.view.getByLabelText('名称'), { target: { value: 'manual-one' } })
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))
    await waitFor(() => expect(b.addMember).toHaveBeenCalledTimes(1))
    const sent = b.addMember.mock.calls[0]![0]
    expect(sent).toMatchObject({ workspaceId: 'w1', handle: 'manual-one', presetId: 'team-member', projectRefs: [] })
    expect(b.addMemberFromProfile).not.toHaveBeenCalled()

    // An unavailable manual route still blocks the manual submit; it is not allowed to block a Profile creation.
    b.seedRouteCheck({ kind: 'unavailable', detail: 'no adapter' })
    fireEvent.click(b.view.getByRole('button', { name: '添加 Agent' }))
    fireEvent.change(b.view.getByLabelText('名称'), { target: { value: 'blocked-one' } })
    await waitFor(() => expect((b.view.getByRole('button', { name: '创建 Agent' }) as HTMLButtonElement).disabled).toBe(true))
    fireEvent.change(b.view.getByLabelText('初始配置'), { target: { value: 'profile' } })
    await waitFor(() => expect((b.view.getByRole('button', { name: '创建 Agent' }) as HTMLButtonElement).disabled).toBe(true))
    seedSharedTemplate(b)
    fireEvent.change(b.view.getByLabelText('初始配置'), { target: { value: 'manual' } })
    fireEvent.change(b.view.getByLabelText('初始配置'), { target: { value: 'profile' } })
    await chooseRevision(b, 'not-blocked')
    expect((b.view.getByRole('button', { name: '创建 Agent' }) as HTMLButtonElement).disabled).toBe(false)
    await b.runtime.dispose()
  })
})
