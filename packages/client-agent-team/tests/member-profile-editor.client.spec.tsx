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
import { MemberProfileSection } from '../src/client/profile/MemberProfileSection.tsx'
import {
  ProfileAuthoringService,
  type ProfileAuthoringRemote,
} from '../src/client/profile/profile-authoring-service.ts'

const t = ((key: keyof typeof zh) => zh[key]) as Parameters<typeof MemberProfileSection>[0]['t']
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
    // The row is keyed by the revision the Host reported, and it names the source the same answer carried.
    const line = view.container.querySelector('[data-desired-revision]')
    expect(line?.getAttribute('data-desired-revision')).toBe('rev-4')
    expect(line?.textContent).toContain('durable')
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
    expect(view.queryByText(zh.profileAppliedBanner)).toBeNull()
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
