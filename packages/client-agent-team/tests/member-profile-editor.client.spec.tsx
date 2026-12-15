// @vitest-environment jsdom
/**
 * The Member editor's Profile section, driven by Host answers only.
 *
 * What this file pins is the difference between this section and the settings page: the address is a parameter, so
 * the section asks the Host about this Member and this Workspace and renders nothing else. A selection shows the
 * answer the Host gave, and a read failure leaves the section saying it failed rather than showing a borrowed green.
 */
import { afterEach, describe, expect, it } from 'vitest'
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
import { MemberProfileOverview } from '../src/client/profile/MemberProfileOverview.tsx'
import { MemberProfileSection } from '../src/client/profile/MemberProfileSection.tsx'
import {
  ProfileAuthoringService,
  type ProfileAuthoringRemote,
} from '../src/client/profile/profile-authoring-service.ts'

// Placeholders are substituted the way the locale reader does; a raw template would assert on `{version}`.
const t = ((key: keyof typeof zh, vars?: Record<string, string | number>) => {
  const raw = String(zh[key])
  return vars === undefined ? raw : raw.replace(/\{(\w+)\}/g, (_match, name: string) => String(vars[name] ?? ''))
}) as Parameters<typeof MemberProfileSection>[0]['t']
const ok = <T,>(value: T): RemoteResult<T> => ({ ok: true, value })
const workspaceId = 'ws-a' as WorkspaceId
const otherWorkspaceId = 'ws-b' as WorkspaceId
const memberId = 'm-a' as never

afterEach(cleanup)

const profile: AgentTeamAgentProfile = {
  profileId: 'profile-1' as never,
  name: '审阅者',
  headRevisionId: 'rev-4' as never,
  headVersion: 4,
  createdAt: '2026-11-29T00:00:00.000Z',
  createdBy: 'human',
}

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

/** The applied state this Workspace reported; its key is what the surface checks the address against. */
const actual = (fields: AgentTeamProfileActual['fields'], at: WorkspaceId = workspaceId): AgentTeamProfileActual => ({
  key: { memberId, workspaceId: at },
  desired: { revisionId: 'rev-4' as never, source: 'durable' },
  application: { kind: 'applied', revisionId: 'rev-4' as never },
  fields,
})

interface RecordedCall { readonly name: string; readonly request?: unknown }

function remote(options: {
  readonly desired?: () => Promise<RemoteResult<AgentTeamMemberDesiredProfileResult>>
  readonly actual?: () => Promise<RemoteResult<AgentTeamProfileActual>>
} = {}, calls: RecordedCall[] = []): ProfileAuthoringRemote {
  return {
    agentProfiles: async () => ok({ profiles: [profile] }),
    agentProfileRevisions: async () => ok({ kind: 'found', profile, revisions: [revision] }),
    memberDesiredProfile: async (request) => {
      calls.push({ name: 'memberDesiredProfile', request })
      return options.desired?.() ?? ok(desired)
    },
    memberProfileActual: async (request) => {
      calls.push({ name: 'memberProfileActual', request })
      return options.actual?.() ?? ok(actual([{ field: 'model', state: 'applied' }, { field: 'tools', state: 'not-enforced' }]))
    },
    members: async () => ok([]),
    // Both record: without the push a count of zero would be true whether or not this section ever writes.
    submitAgentProfile: async (request) => {
      calls.push({ name: 'submitAgentProfile', request })
      return ok({ kind: 'rejected', reason: 'preset-unavailable' })
    },
    submitMemberProfile: async (request) => {
      calls.push({ name: 'submitMemberProfile', request })
      return ok({ kind: 'rejected', reason: 'member-unavailable' })
    },
    setMemberDesiredProfile: async (request) => {
      calls.push({ name: 'setMemberDesiredProfile', request })
      return ok({ kind: 'accepted', desired: { memberId, revisionId: 'rev-3' as never, version: 5, updatedAt: '2026-11-29T01:00:00.000Z' } } as never)
    },
    updateMember: async request => { calls.push({ name: 'updateMember', request }); return ok({ receipt: {} as never, status: {} as never }) },
  }
}

const mount = (service: ProfileAuthoringService) =>
  render(<MemberProfileSection service={service} memberId={memberId} workspaceId={workspaceId} t={t} />)

describe('the section reads this address and no other', () => {
  it('asks the Host for the Member and the Workspace it was mounted with', async () => {
    const calls: RecordedCall[] = []
    const service = new ProfileAuthoringService(remote({}, calls), () => 'req-1' as AgentTeamRequestId)
    mount(service)
    await waitFor(() => { expect(calls.some(call => call.name === 'memberDesiredProfile')).toBe(true) })
    const desiredCall = calls.find(call => call.name === 'memberDesiredProfile')!.request as { memberId: string }
    const actualCall = calls.find(call => call.name === 'memberProfileActual')!.request as { memberId: string; workspaceId: string }
    expect(desiredCall.memberId).toBe(memberId)
    expect(actualCall.memberId).toBe(memberId)
    expect(actualCall.workspaceId).toBe(workspaceId)
  })

  it('renders the desired revision and its source from the Host read', async () => {
    const service = new ProfileAuthoringService(remote(), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    await waitFor(() => { expect(view.container.querySelector('[data-desired-revision]')).toBeTruthy() })
    // The block is keyed by the revision the Host reported; the duplicate version row is gone, so the heading
    // carries the read point and the number appears only on the personal-version line.
    const block = view.container.querySelector('[data-desired-revision]')
    expect(block?.getAttribute('data-desired-revision')).toBe('rev-4')
    expect(block?.textContent).not.toContain('v4')
    expect(block?.textContent).not.toContain('durable')
    expect(view.getByRole('heading', { name: zh.profileAuthoringDesired })).toBeTruthy()
  })

  it('shows a foreign address as foreign rather than borrowing its green', async () => {
    // The Host answers with another Workspace's applied state: the surface must not present it as this one's.
    const service = new ProfileAuthoringService(
      remote({ actual: async () => ok(actual([{ field: 'model', state: 'applied' }], otherWorkspaceId)) }),
      () => 'req-1' as AgentTeamRequestId,
    )
    const view = mount(service)
    await waitFor(() => { expect(view.getByText(zh.profileOtherAddress)).toBeTruthy() })
    expect(view.queryByText(zh.profileTargetApplied)).toBeNull()
  })

  it('reports a failed read instead of an empty success', async () => {
    const service = new ProfileAuthoringService(
      remote({ desired: async () => ({ ok: false, error: { message: 'no member' } } as never) }),
      () => 'req-1' as AgentTeamRequestId,
    )
    const view = mount(service)
    await waitFor(() => { expect(view.getByText(new RegExp(zh.profileAuthoringReadFailed))).toBeTruthy() })
    expect(view.getByText(/no member/)).toBeTruthy()
  })
})

describe('selecting a revision submits the fence the read reported', () => {
  it('sends the version from the Host read and shows the answer, not the click', async () => {
    const calls: RecordedCall[] = []
    const service = new ProfileAuthoringService(remote({}, calls), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    await waitFor(() => { expect(view.getByText('审阅者')).toBeTruthy() })
    fireEvent.click(view.getByRole('button', { name: zh.profileAuthoringEdit }))
    await waitFor(() => { expect(view.getAllByRole('button', { name: zh.profileAuthoringSelect }).length).toBe(1) })
    fireEvent.click(view.getAllByRole('button', { name: zh.profileAuthoringSelect })[0]!)
    await waitFor(() => { expect(calls.some(call => call.name === 'setMemberDesiredProfile')).toBe(true) })
    const request = calls.find(call => call.name === 'setMemberDesiredProfile')!.request as {
      memberId: string
      revisionId: string
      expectedDesiredVersion: number
    }
    expect(request.memberId).toBe(memberId)
    expect(request.revisionId).toBe('rev-4')
    // The fence is the version the read reported, not a local counter.
    expect(request.expectedDesiredVersion).toBe(4)
    await waitFor(() => { expect(view.getByText(zh.profileAuthoringSelected)).toBeTruthy() })
  })
})

describe('the section writes only through the Member-scoped path', () => {
  it('never reaches a Team-wide profile writer', async () => {
    const calls: RecordedCall[] = []
    const service = new ProfileAuthoringService(remote({}, calls), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    // Positive control: the same recorder does see this section write, through the address-scoped path. Without
    // it, "no Team-wide write" would also hold if nothing was recorded at all.
    await waitFor(() => { expect(view.getByText('审阅者')).toBeTruthy() })
    fireEvent.click(view.getByRole('button', { name: zh.profileAuthoringEdit }))
    await waitFor(() => { expect(view.getAllByRole('button', { name: zh.profileAuthoringSelect }).length).toBe(1) })
    fireEvent.click(view.getAllByRole('button', { name: zh.profileAuthoringSelect })[0]!)
    await waitFor(() => { expect(calls.filter(call => call.name === 'setMemberDesiredProfile')).toHaveLength(1) })
    // The negative half: selecting a revision for this Member must not revise a Team-wide profile.
    expect(calls.filter(call => call.name === 'submitAgentProfile')).toHaveLength(0)
    expect(calls.filter(call => call.name === 'submitMemberProfile')).toHaveLength(0)
  })
})

describe('the application record is stated for this address, not borrowed from the desired row', () => {
  it('labels the applied record and every incomplete state from the Host answer alone', async () => {
    const target: AgentTeamMemberDesiredProfileResult = { source: 'durable', revisionId: 'rev-new' as never, version: 5 }
    let answer: AgentTeamProfileActual = {
      key: { memberId, workspaceId },
      desired: { revisionId: 'rev-new' as never, source: 'durable' },
      application: { kind: 'applied', revisionId: 'rev-old' as never },
      fields: [{ field: 'model', state: 'applied' }, { field: 'persona', state: 'unconfigured' }],
    }
    const service = new ProfileAuthoringService(
      remote({ desired: async () => ok(target), actual: async () => ok(answer) }),
      () => 'req-1' as AgentTeamRequestId,
    )
    const view = mount(service)
    const applicationLine = () => view.container.querySelector('[data-profile-application]')
    const lineText = () => applicationLine()?.textContent ?? ''
    await waitFor(() => { expect(applicationLine()).toBeTruthy() })
    // The desired row keeps naming the target; the application line names the record the Host reported.
    expect(view.container.querySelector('[data-desired-revision]')?.getAttribute('data-desired-revision')).toBe('rev-new')
    expect(lineText()).toBe('本工作区实际在用')
    expect(lineText()).not.toContain('rev-old')
    expect(lineText()).not.toContain('rev-new')
    expect(view.queryByText('本工作区已应用目标版本')).toBeNull()
    expect(view.queryByText('目标已保存，但本工作区未完全应用')).toBeNull()
    // Same legal fixture: the Host applied the current target even though one field stays unconfigured. The
    // application record, not the axis list, is what the success sentence reads.
    answer = { ...answer, application: { kind: 'applied', revisionId: 'rev-new' as never } }
    await service.loadMember({ memberId, workspaceId })
    await waitFor(() => { expect(view.getByText('本工作区已应用目标版本')).toBeTruthy() })
    // Same address failed on one field: no success sentence, and the failed field is named next to its state.
    answer = {
      ...answer,
      application: { kind: 'failed', revisionId: 'rev-new' as never, code: 'capability-apply-failed', detail: 'tools failed' },
      fields: [{ field: 'tools', state: 'failed' }],
    }
    await service.loadMember({ memberId, workspaceId })
    await waitFor(() => { expect(view.getByText('目标已保存，但本工作区未完全应用')).toBeTruthy() })
    expect(lineText()).toContain('应用失败的版本')
    expect(lineText()).not.toContain('本工作区实际在用')
    expect(view.getByText('应用失败').closest('li')?.textContent).toContain('工具')
    expect(view.queryByText('本工作区已应用目标版本')).toBeNull()
    // A pending application with field records is incomplete too, under its own version label.
    answer = {
      ...answer,
      application: { kind: 'pending', revisionId: 'rev-new' as never, reason: 'awaiting-retry' },
      fields: [{ field: 'tools', state: 'pending' }],
    }
    await service.loadMember({ memberId, workspaceId })
    await waitFor(() => { expect(lineText()).toContain('已保存的版本') })
    expect(view.getByText('目标已保存，但本工作区未完全应用')).toBeTruthy()
    // Pending with no field records at all has nothing to report: unreported, not failed.
    answer = { ...answer, fields: [] }
    await service.loadMember({ memberId, workspaceId })
    await waitFor(() => { expect(view.getByText('这个工作区还没回报')).toBeTruthy() })
    expect(view.queryByText('目标已保存，但本工作区未完全应用')).toBeNull()
    // A foreign answer keys no application line and no axis: the other-address line is all this address shows.
    answer = { ...answer, key: { memberId, workspaceId: otherWorkspaceId } }
    await service.loadMember({ memberId, workspaceId })
    await waitFor(() => { expect(view.getByText(zh.profileOtherAddress)).toBeTruthy() })
    expect(view.container.querySelector('[data-profile-application]')).toBeNull()
    expect(view.container.querySelector('[data-axis]')).toBeNull()
  })

  it('never says the target was saved from a legacy-synthesis read alone', async () => {
    const answer: AgentTeamProfileActual = {
      key: { memberId, workspaceId },
      desired: { revisionId: 'rev-new' as never, source: 'legacy-synthesis' },
      application: { kind: 'failed', revisionId: 'rev-new' as never, code: 'capability-apply-failed', detail: 'tools failed' },
      fields: [{ field: 'tools', state: 'failed' }],
    }
    const service = new ProfileAuthoringService(
      remote({
        desired: async () => ok({ source: 'legacy-synthesis', revisionId: 'rev-new' as never }),
        actual: async () => ok(answer),
      }),
      () => 'req-1' as AgentTeamRequestId,
    )
    const view = mount(service)
    await waitFor(() => { expect(view.getByText('本工作区未完全应用')).toBeTruthy() })
    expect(view.queryByText('目标已保存，但本工作区未完全应用')).toBeNull()
  })
})

describe('the overview reports every participating address, not only this one', () => {
  it('collects both rows, shows the partial sentence, and never a global success', async () => {
    const a = actual([{ field: 'model', state: 'applied' }], workspaceId)
    const b = {
      ...actual([{ field: 'tools', state: 'failed' }], otherWorkspaceId),
      application: { kind: 'failed', revisionId: desired.revisionId, code: 'capability-apply-failed', detail: 'tools failed' },
    } as AgentTeamProfileActual
    const calls: RecordedCall[] = []
    const r: ProfileAuthoringRemote = {
      ...remote({}, calls),
      members: async () => ok([{ member: { memberId }, workspaceIds: [workspaceId, otherWorkspaceId], sessions: [] }] as never),
      memberProfileActual: async request => {
        calls.push({ name: 'memberProfileActual', request })
        return ok(request.workspaceId === workspaceId ? a : b)
      },
    }
    const service = new ProfileAuthoringService(r, () => 'req-overview' as AgentTeamRequestId)
    const view = mount(service)
    const overview = () => view.container.querySelector('[data-profile-overview]')
    const row = (id: string) => overview()?.querySelector(`[data-profile-workspace="${id}"]`)
    await waitFor(() => expect(overview()).toBeTruthy())
    await waitFor(() => expect(overview()!.textContent).toContain('目标已保存，但部分工作区未应用'))
    // A row names its revision by version, never by the raw revision id the Host stores.
    expect(overview()!.textContent).not.toContain('profile-revision:')
    expect(row(String(workspaceId))?.textContent).toContain('本工作区实际在用')
    expect(row(String(otherWorkspaceId))?.textContent).toContain('应用失败的版本')
    expect(row(String(otherWorkspaceId))?.textContent).toContain('工具')
    expect(view.queryByText('全局已应用')).toBeNull()
    view.unmount()
    // Fresh mount for each legal B answer: the same remote shape, one changed row.
    const cases = [
      { actual: { ...b, fields: [], application: { kind: 'pending', revisionId: desired.revisionId, reason: 'no-live-execution' } }, word: '还没回报', partial: false },
      { actual: { ...a, key: b.key, application: { kind: 'applied', revisionId: 'rev-old' as never } }, word: '本工作区实际在用', partial: true },
    ] as const
    for (const entry of cases) {
      const next = new ProfileAuthoringService(
        { ...r, memberProfileActual: async request => ok(request.workspaceId === workspaceId ? a : entry.actual as AgentTeamProfileActual) },
        () => 'req-case' as AgentTeamRequestId,
      )
      const seen = mount(next)
      await waitFor(() => expect(seen.container.querySelector(`[data-profile-workspace="${String(otherWorkspaceId)}"]`)?.textContent).toContain(entry.word))
      const text = seen.container.querySelector('[data-profile-overview]')!.textContent!
      expect(text.includes('目标已保存，但部分工作区未应用')).toBe(entry.partial)
      if (!entry.partial) expect(seen.container.querySelector(`[data-profile-workspace="${String(otherWorkspaceId)}"]`)?.textContent).not.toContain('应用失败')
      seen.unmount()
    }
    const closedResult = { ok: false, error: { message: 'carrier closed' } } as RemoteResult<never>
    const failing = new ProfileAuthoringService(
      { ...r, memberProfileActual: async request => request.workspaceId === workspaceId ? ok(a) : closedResult },
      () => 'req-fail' as AgentTeamRequestId,
    )
    const failedView = mount(failing)
    await waitFor(() => expect(failedView.container.querySelector(`[data-profile-workspace="${String(otherWorkspaceId)}"]`)?.textContent).toContain('这个工作区没有回答（读取失败）'))
    expect(failedView.container.querySelector(`[data-profile-workspace="${String(workspaceId)}"]`)?.textContent).toContain('本工作区实际在用')
    expect(failedView.container.querySelector('[data-profile-overview]')!.textContent).not.toContain('目标已保存，但部分工作区未应用')
    failedView.unmount()
    const legacy = new ProfileAuthoringService(
      { ...r, memberDesiredProfile: async () => ok({ source: 'legacy-synthesis', revisionId: desired.revisionId }) },
      () => 'req-legacy' as AgentTeamRequestId,
    )
    const legacyView = mount(legacy)
    await waitFor(() => expect(legacyView.container.querySelector('[data-profile-overview]')?.textContent).toContain('部分工作区未应用'))
    expect(legacyView.container.querySelector('[data-profile-overview]')!.textContent).not.toContain('目标已保存')
    legacyView.unmount()
  })

  it('treats a foreign-keyed answer as that row read failure, never as another row', async () => {
    const a = actual([{ field: 'model', state: 'applied' }], workspaceId)
    const wrongKey = actual([{ field: 'tools', state: 'failed' }], workspaceId)
    const r: ProfileAuthoringRemote = {
      ...remote({}),
      members: async () => ok([{ member: { memberId }, workspaceIds: [workspaceId, otherWorkspaceId], sessions: [] }] as never),
      memberProfileActual: async request => ok(request.workspaceId === workspaceId ? a : wrongKey),
    }
    const service = new ProfileAuthoringService(r, () => 'req-key' as AgentTeamRequestId)
    const view = mount(service)
    const row = (id: string) => view.container.querySelector(`[data-profile-workspace="${id}"]`)
    await waitFor(() => expect(row(String(otherWorkspaceId))?.textContent).toContain('这个工作区没有回答（读取失败）'))
    expect(row(String(workspaceId))?.textContent).toContain('本工作区实际在用')
    expect(row(String(workspaceId))?.textContent).not.toContain('应用失败的版本')
  })
})

describe('a row names its address only when the name is known', () => {
  it('prints no name rather than claiming one it does not have', () => {
    const overview = {
      kind: 'ready',
      address: { memberId: 'm-a' as never, workspaceId },
      targetRevisionId: 'rev-4' as never,
      targetSource: 'durable',
      records: [{ key: { memberId: 'm-a' as never, workspaceId }, kind: 'ready', application: { kind: 'applied', revisionId: 'rev-4' as never }, axes: [] }],
    } as never
    const unknown = render(<MemberProfileOverview overview={overview} t={t} />)
    const unknownRow = unknown.container.querySelector('[data-profile-workspace]')!
    // The row and its record stay on screen; only the name it cannot read is absent.
    expect(unknownRow.textContent).toContain('本工作区实际在用')
    expect(unknownRow.textContent).not.toContain(zh.profileWorkspaceNameUnknown)
    unknown.unmount()
    const named = render(<MemberProfileOverview overview={overview} workspaceNameOf={() => 'Alpha'} t={t} />)
    expect(named.container.querySelector('[data-profile-workspace]')!.textContent).toContain('Alpha')
    named.unmount()
  })
})

describe('a record names its revision by version when the revision list maps it', () => {
  it('writes the version and never the raw id, and leaves an unmapped record unversioned', async () => {
    const overview = {
      kind: 'ready',
      address: { memberId: 'm-a' as never, workspaceId },
      targetRevisionId: 'rev-4' as never,
      targetSource: 'durable',
      records: [
        { key: { memberId: 'm-a' as never, workspaceId }, kind: 'ready', application: { kind: 'applied', revisionId: 'rev-4' as never }, axes: [] },
        { key: { memberId: 'm-a' as never, workspaceId: otherWorkspaceId }, kind: 'ready', application: { kind: 'applied', revisionId: 'rev-unknown' as never }, axes: [] },
      ],
    } as never
    const mapped = render(<MemberProfileOverview overview={overview} versionOf={id => (id === 'rev-4' ? 4 : undefined)} t={t} />)
    const rows = mapped.container.querySelectorAll('[data-profile-workspace]')
    expect(rows[0]?.textContent).toContain('版本 v4')
    expect(rows[1]?.textContent).toContain('本工作区实际在用')
    expect(rows[1]?.textContent).not.toContain('版本 v')
    expect(mapped.container.textContent).not.toContain('profile-revision:')
    mapped.unmount()
  })
})

describe('a legacy target with no version offers no fence to submit on', () => {
  const expandAndFindSelect = async (view: ReturnType<typeof mount>) => {
    fireEvent.click(view.getByText(zh.profileAuthoringEdit))
    return await view.findByRole('button', { name: zh.profileAuthoringSelect })
  }

  it('keeps the select button disabled and sends no request, instead of failing silently', async () => {
    const calls: RecordedCall[] = []
    const service = new ProfileAuthoringService(
      remote({ desired: async () => ok({ source: 'legacy-synthesis', revisionId: 'rev-x' as never } as never) }, calls),
      () => 'req-1' as AgentTeamRequestId,
    )
    const view = mount(service)
    await waitFor(() => { expect(view.getByText(zh.profileAuthoringNoVersion)).toBeTruthy() })
    const select = await expandAndFindSelect(view) as HTMLButtonElement
    expect(select.disabled).toBe(true)
    fireEvent.click(select)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(calls.some(call => call.name === 'setMemberDesiredProfile')).toBe(false)
    // Positive control: the same button on a durable target with a version is enabled, so the cell is not green
    // because the button is always disabled.
    cleanup()
    const durableCalls: RecordedCall[] = []
    const durable = new ProfileAuthoringService(remote({}, durableCalls), () => 'req-1' as AgentTeamRequestId)
    const durableView = mount(durable)
    await waitFor(() => { expect(durableView.getByText(zh.profileAuthoringDesired)).toBeTruthy() })
    const enabled = await expandAndFindSelect(durableView) as HTMLButtonElement
    expect(enabled.disabled).toBe(false)
  })
})

describe('a settled profile application is re-read, never inferred', () => {
  it('reads the Host again only when the presence change names this Workspace', async () => {
    const calls: RecordedCall[] = []
    const listeners: Array<{ scope: { kind: string; workspaceId?: string }; fire: () => void }> = []
    const subscribe = (scope: { kind: string; workspaceId?: string }, listener: () => void) => {
      listeners.push({ scope, fire: listener })
      return () => { listeners.splice(listeners.findIndex(entry => entry.fire === listener), 1) }
    }
    const service = new ProfileAuthoringService(remote({}, calls), () => 'req-1' as AgentTeamRequestId)
    const view = render(<MemberProfileSection
      service={service}
      memberId={memberId}
      workspaceId={workspaceId}
      subscribeChanges={subscribe as never}
      t={t}
    />)
    await waitFor(() => { expect(calls.some(call => call.name === 'memberProfileActual')).toBe(true) })
    const readsBefore = calls.filter(call => call.name === 'memberProfileActual').length
    expect(listeners).toHaveLength(1)
    expect(listeners[0]?.scope).toStrictEqual({ kind: 'presence', workspaceId })
    // The event itself carries no values; the listener is a read trigger and nothing else.
    listeners[0]?.fire()
    await waitFor(() => {
      expect(calls.filter(call => call.name === 'memberProfileActual').length).toBe(readsBefore + 1)
      expect(calls.filter(call => call.name === 'memberDesiredProfile').length).toBeGreaterThan(1)
    })
    // Positive control: without the signal nothing re-reads, so the cell is not green on a timer.
    const readsAfter = calls.filter(call => call.name === 'memberProfileActual').length
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(calls.filter(call => call.name === 'memberProfileActual').length).toBe(readsAfter)
    view.unmount()
  })
})
