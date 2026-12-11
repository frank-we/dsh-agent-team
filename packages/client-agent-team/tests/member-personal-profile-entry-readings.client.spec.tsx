// @vitest-environment jsdom
/**
 * 144 取数卡 · 原Member编辑区（MemberProfileSection）现状观察。
 *
 * 只回答：这个现成入口里，Human 能编辑什么、每次用户动作实际发出哪条 Remote call、
 * 个人 revision 的来源（origin.sourceRevisionId）与差异（diff）是否被页面消费显示。
 * 缺编辑入口在这里是观察结果而不是产品断言：缺入口时本 spec 依然绿，判定为「用户动作未可用」。
 * 全部输入为固定合法 Host 形状：个人 profile id 为 profile:m-a、Desired 指个人 rev-personal-1 且 version=1、
 * origin 为 { kind:'member-local', memberId, sourceRevisionId:'rev-shared-1', diff:{persona:'PERSONAL_144'} }。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {
  AgentTeamAgentProfile,
  AgentTeamAgentProfileConfig,
  AgentTeamAgentProfileRevisionsResult,
  AgentTeamClientMemberStatus,
  AgentTeamMemberDesiredProfileResult,
  AgentTeamProfileActual,
  AgentTeamProfileRevision,
  AgentTeamRequestId,
  AgentTeamSubmitMemberProfileWireResult,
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
const memberId = 'm-a' as never
const sharedProfileId = 'profile-shared' as never
const personalProfileId = 'profile:m-a' as never
const sharedV1Id = 'rev-shared-1' as never
const sharedV2Id = 'rev-shared-2' as never
const personalRevisionId = 'rev-personal-1' as never
const personalPersona = 'PERSONAL_144'

const baseConfig: AgentTeamAgentProfileConfig = {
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
}

const sharedProfile: AgentTeamAgentProfile = {
  profileId: sharedProfileId,
  name: '审阅者',
  headRevisionId: sharedV2Id,
  headVersion: 2,
  createdAt: '2026-12-04T00:00:00.000Z',
  createdBy: 'human',
}

const personalProfile: AgentTeamAgentProfile = {
  profileId: personalProfileId,
  name: '审阅者·个人',
  headRevisionId: personalRevisionId,
  headVersion: 1,
  createdAt: '2026-12-04T00:00:00.000Z',
  createdBy: 'human',
}

const sharedV1: AgentTeamProfileRevision = {
  revisionId: sharedV1Id,
  profileId: sharedProfileId,
  version: 1,
  name: '审阅者',
  config: { ...baseConfig },
  origin: { kind: 'authored' },
  createdAt: '2026-12-04T00:00:00.000Z',
  createdBy: 'human',
}

const sharedV2: AgentTeamProfileRevision = {
  revisionId: sharedV2Id,
  profileId: sharedProfileId,
  version: 2,
  name: '审阅者',
  config: { ...baseConfig, persona: 'SHARED_V2' },
  origin: { kind: 'authored' },
  createdAt: '2026-12-04T00:30:00.000Z',
  createdBy: 'human',
}

const personalRevision: AgentTeamProfileRevision = {
  revisionId: personalRevisionId,
  profileId: personalProfileId,
  version: 1,
  name: '审阅者·个人',
  config: { ...baseConfig, persona: personalPersona },
  origin: { kind: 'member-local', memberId, sourceRevisionId: sharedV1Id, diff: { persona: personalPersona } },
  createdAt: '2026-12-04T01:00:00.000Z',
  createdBy: 'human',
}

const desired: AgentTeamMemberDesiredProfileResult = { source: 'durable', revisionId: personalRevisionId, version: 1 }

const actual: AgentTeamProfileActual = {
  key: { memberId, workspaceId },
  desired: { revisionId: personalRevisionId, source: 'durable' },
  application: { kind: 'applied', revisionId: personalRevisionId },
  fields: [{ field: 'persona', state: 'applied' }],
}

const memberStatus: AgentTeamClientMemberStatus = {
  member: {
    memberId,
    workspaceId,
    handle: 're-a',
    description: '144 fixture member',
    presetId: 'team-member',
    state: 'enabled',
  },
  availability: 'active',
  presence: 'available',
  capabilityState: 'applied',
  workspaceIds: [workspaceId],
  sessions: [],
}

interface RecordedCall { readonly name: string; readonly request?: unknown }

/** Every read and write records its actual request; writes answer with a closed real-shape union member. */
function remoteWithRealRowsAndRecorder(calls: RecordedCall[]): ProfileAuthoringRemote {
  return {
    agentProfiles: async () => {
      calls.push({ name: 'agentProfiles' })
      return ok({ profiles: [sharedProfile, personalProfile] })
    },
    agentProfileRevisions: async (request) => {
      calls.push({ name: 'agentProfileRevisions', request })
      return request.profileId === personalProfileId
        ? ok({ kind: 'found', profile: personalProfile, revisions: [personalRevision] })
        : ok({ kind: 'found', profile: sharedProfile, revisions: [sharedV2, sharedV1] })
    },
    memberDesiredProfile: async (request) => {
      calls.push({ name: 'memberDesiredProfile', request })
      return ok(desired)
    },
    memberProfileActual: async (request) => {
      calls.push({ name: 'memberProfileActual', request })
      return ok(actual)
    },
    members: async (request) => {
      calls.push({ name: 'members', request })
      return ok([memberStatus])
    },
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
      return ok({
        kind: 'accepted',
        desired: { memberId, revisionId: personalRevisionId, version: 2, updatedAt: '2026-12-04T02:00:00.000Z' },
        receipt: { operationId: 'op-1' as never, requestId: request.requestId, sequence: 1, occurredAt: '2026-12-04T02:00:00.000Z' },
      })
    },
    updateMember: async request => { calls.push({ name: 'updateMember', request }); return ok({ receipt: {} as never, status: {} as never }) },
  }
}

const describeControl = (element: Element) => {
  const node = element as HTMLElement
  return {
    tag: node.tagName.toLowerCase(),
    type: node.getAttribute('type'),
    name: node.getAttribute('name'),
    text: node.textContent?.trim().slice(0, 80),
    disabled: node.tagName === 'BUTTON' ? (node as HTMLButtonElement).disabled : undefined,
  }
}

const mount = (service: ProfileAuthoringService) =>
  render(<MemberProfileSection service={service} memberId={memberId} workspaceId={workspaceId} t={t} />)

const expandPersonalRow = async (view: ReturnType<typeof mount>) => {
  await waitFor(() => { expect(view.container.querySelector('[data-desired-revision]')?.getAttribute('data-desired-revision')).toBe('rev-personal-1') })
  const personalRow = view.getByText('审阅者·个人').closest('li')!
  fireEvent.click(within(personalRow).getByRole('button', { name: zh.profileAuthoringEdit }))
  await waitFor(() => { expect(within(personalRow).getAllByRole('button', { name: zh.profileAuthoringSelect })).toHaveLength(1) })
  return personalRow
}

afterEach(cleanup)

describe('144 原Member区现状观察', () => {
  it('记录控件、每次用户动作的Remote calls、来源与差异可见性（缺入口不判产品红）', async () => {
    const calls: RecordedCall[] = []
    const service = new ProfileAuthoringService(remoteWithRealRowsAndRecorder(calls), () => 'req-1' as AgentTeamRequestId)
    const view = mount(service)
    const personalRow = await expandPersonalRow(view)
    const observation = {
      controls: [...view.container.querySelectorAll('input,textarea,select,button')].map(describeControl),
      text: view.container.textContent,
      calls: calls.map(call => ({ name: call.name, request: call.request })),
      sourceShown: personalRow.textContent?.includes('rev-shared-1') ?? false,
      diffShown: personalRow.textContent?.includes(personalPersona) ?? false,
      sourceShownAnywhere: view.container.textContent?.includes('rev-shared-1') ?? false,
      diffShownAnywhere: view.container.textContent?.includes(personalPersona) ?? false,
    }
    console.log('144-entry-reading', JSON.stringify(observation))
    const before = calls.length
    fireEvent.click(within(personalRow).getByRole('button', { name: zh.profileAuthoringSelect }))
    await waitFor(() => { expect(calls.slice(before).some(call => call.name === 'setMemberDesiredProfile')).toBe(true) })
    console.log('144-entry-calls-after-select', JSON.stringify(calls.slice(before)))
    expect(calls.filter(call => call.name === 'submitMemberProfile')).toHaveLength(0)
    expect(calls.filter(call => call.name === 'submitAgentProfile')).toHaveLength(0)
  })
})

describe('144 仪器正控：同一录制器记到选Desired的真实payload', () => {
  it('setMemberDesiredProfile carries the member, the personal revision and the fence the read reported', async () => {
    const calls: RecordedCall[] = []
    const service = new ProfileAuthoringService(remoteWithRealRowsAndRecorder(calls), () => 'req-2' as AgentTeamRequestId)
    const view = mount(service)
    const personalRow = await expandPersonalRow(view)
    fireEvent.click(within(personalRow).getByRole('button', { name: zh.profileAuthoringSelect }))
    await waitFor(() => { expect(calls.filter(call => call.name === 'setMemberDesiredProfile')).toHaveLength(1) })
    const request = calls.find(call => call.name === 'setMemberDesiredProfile')!.request as {
      memberId: string
      revisionId: string
      expectedDesiredVersion: number
    }
    expect(request.memberId).toBe('m-a')
    expect(request.revisionId).toBe('rev-personal-1')
    expect(request.expectedDesiredVersion).toBe(1)
    expect(view.getByText(zh.profileAuthoringSelected)).toBeTruthy()
  })
})

const realReceipt146 = { operationId: 'op-146' as never, requestId: 'req-146' as never, sequence: 9, occurredAt: '2026-12-04T09:00:00.000Z' }

const personalHead146: AgentTeamProfileRevision = {
  ...personalRevision,
  version: 7,
  config: { ...personalRevision.config, persona: 'PERSONAL_OLD' },
  origin: { kind: 'member-local', memberId, sourceRevisionId: sharedV1Id, diff: { persona: 'PERSONAL_OLD' } },
}

const ownHead146: AgentTeamAgentProfile = {
  ...personalProfile,
  headVersion: 7,
  headRevisionId: personalHead146.revisionId,
}

const desired146: AgentTeamMemberDesiredProfileResult = { source: 'durable', revisionId: personalHead146.revisionId, version: 3 }

const oldActual146: AgentTeamProfileActual = {
  key: { memberId, workspaceId },
  desired: { revisionId: personalHead146.revisionId, source: 'durable' },
  application: { kind: 'applied', revisionId: personalHead146.revisionId },
  fields: [{ field: 'persona', state: 'applied' }],
}

const newOwnRevision146: AgentTeamProfileRevision = {
  ...personalHead146,
  revisionId: 'rev-personal-2' as never,
  version: 8,
  config: { ...personalHead146.config, persona: 'PERSONAL_NEW' },
  origin: { kind: 'member-local', memberId, sourceRevisionId: sharedV1Id, diff: { persona: 'PERSONAL_NEW' } },
}

const newOwnHead146: AgentTeamAgentProfile = {
  ...ownHead146,
  headVersion: 8,
  headRevisionId: newOwnRevision146.revisionId,
}

interface Remote146Overrides {
  readonly memberDesiredProfile?: (request: AgentTeamMemberDesiredProfileResult) => Promise<RemoteResult<AgentTeamMemberDesiredProfileResult>>
  readonly submitMemberProfile?: (request: unknown) => Promise<RemoteResult<AgentTeamSubmitMemberProfileWireResult>>
  readonly origin?: AgentTeamProfileRevision['origin']
}

function remote146(calls: RecordedCall[], overrides: Remote146Overrides = {}): ProfileAuthoringRemote {
  const base = remoteWithRealRowsAndRecorder(calls)
  return {
    ...base,
    agentProfileRevisions: async (request) => request.profileId === personalProfileId
      ? ok({ kind: 'found', profile: ownHead146, revisions: [{ ...personalHead146, ...(overrides.origin === undefined ? {} : { origin: overrides.origin }) }] })
      : base.agentProfileRevisions(request),
    memberDesiredProfile: async (request) => {
      calls.push({ name: 'memberDesiredProfile', request })
      return overrides.memberDesiredProfile !== undefined ? overrides.memberDesiredProfile(desired146) : ok(desired146)
    },
    memberProfileActual: async (request) => {
      calls.push({ name: 'memberProfileActual', request })
      return ok(oldActual146)
    },
    submitMemberProfile: async (request) => {
      calls.push({ name: 'submitMemberProfile', request })
      return overrides.submitMemberProfile !== undefined ? overrides.submitMemberProfile(request) : ok({ kind: 'rejected', reason: 'member-unavailable' })
    },
  }
}

const mount146 = (service: ProfileAuthoringService) =>
  render(<MemberProfileSection service={service} memberId={memberId} workspaceId={workspaceId} t={t} />)

const personalAreaOf = (view: ReturnType<typeof mount146>) => {
  const area = view.container.querySelector('[data-member-personal-profile]')
  expect(area).toBeTruthy()
  return within(area as HTMLElement)
}

const openPersonalEditor = async (view: ReturnType<typeof mount146>) => {
  const area = personalAreaOf(view)
  await waitFor(() => { expect(area.getByText(zh.profileDesiredLegacySource, { exact: true })).toBeTruthy() })
  fireEvent.click(area.getByRole('button', { name: '编辑个人人设' }))
  return area
}

const actualRecordTextOf = (view: ReturnType<typeof mount146>) =>
  view.container.querySelector('[data-profile-application]')?.textContent ?? ''

describe('146 固定红例：原Member区个人persona编辑/保存/来源（实现前必须红）', () => {
  it('主例：保存走submitMemberProfile带captured个人headVersion与来源；未接受不动Desired/actual，接受后同处见新revision与来源/差异', async () => {
    const calls: RecordedCall[] = []
    const held = Promise.withResolvers<RemoteResult<AgentTeamSubmitMemberProfileWireResult>>()
    let desiredNow: AgentTeamMemberDesiredProfileResult = desired146
    const service = new ProfileAuthoringService(remote146(calls, {
      memberDesiredProfile: async () => ok(desiredNow),
      submitMemberProfile: async () => held.promise,
    }), () => 'req-146' as AgentTeamRequestId)
    const view = mount146(service)
    const area = await openPersonalEditor(view)
    fireEvent.change(area.getByLabelText('个人人设', { exact: true }), { target: { value: 'PERSONAL_NEW' } })
    fireEvent.click(area.getByRole('button', { name: '保存个人配置' }))
    await waitFor(() => { expect(calls.filter(call => call.name === 'submitMemberProfile')).toHaveLength(1) })
    expect(calls.find(call => call.name === 'submitMemberProfile')!.request).toMatchObject({
      memberId: 'm-a',
      expectedVersion: 7,
      sourceRevisionId: 'rev-shared-1',
      name: '审阅者·个人',
      persona: 'PERSONAL_NEW',
    })
    expect(calls.filter(call => call.name === 'submitAgentProfile')).toHaveLength(0)
    expect(view.container.querySelector('[data-desired-revision]')?.getAttribute('data-desired-revision')).toBe('rev-personal-1')
    const heldMember = service.getSnapshot().member
    expect(heldMember.kind).toBe('ready')
    if (heldMember.kind !== 'ready') throw new Error('held save lost the original Member read')
    expect(heldMember.actual).toEqual(oldActual146)
    desiredNow = { source: 'durable', revisionId: newOwnRevision146.revisionId, version: 4 }
    held.resolve(ok({ kind: 'accepted', profile: newOwnHead146, revision: newOwnRevision146, receipt: realReceipt146 }))
    await waitFor(() => { expect(view.container.querySelector('[data-desired-revision]')?.getAttribute('data-desired-revision')).toBe('rev-personal-2') })
    expect(area.getByText(zh.profileDesiredLegacySource, { exact: true })).toBeTruthy()
    expect(area.getByText('PERSONAL_NEW', { exact: true })).toBeTruthy()
    expect(area.getByText('人设', { exact: true })).toBeTruthy()
    expect(actualRecordTextOf(view)).toBe('本工作区实际在用')
    expect(view.container.querySelector('[data-member-personal-profile]')?.textContent ?? '')
      .not.toContain('profile-revision:')
    const profilesRead = service.getSnapshot().profiles
    const sharedRow = profilesRead.kind === 'ready'
      ? profilesRead.profiles.find(profile => profile.profileId === sharedProfileId)
      : undefined
    expect(sharedRow).toStrictEqual(sharedProfile)
  })

  it('拒绝保存保持草稿、原Desired/actual与来源', async () => {
    const calls: RecordedCall[] = []
    const service = new ProfileAuthoringService(remote146(calls), () => 'req-146' as AgentTeamRequestId)
    const view = mount146(service)
    const area = await openPersonalEditor(view)
    fireEvent.change(area.getByLabelText('个人人设', { exact: true }), { target: { value: 'PERSONAL_NEW' } })
    fireEvent.click(area.getByRole('button', { name: '保存个人配置' }))
    await waitFor(() => { expect(calls.filter(call => call.name === 'submitMemberProfile')).toHaveLength(1) })
    expect(area.getByLabelText('个人人设', { exact: true })).toBeTruthy()
    expect((area.getByLabelText('个人人设', { exact: true }) as HTMLTextAreaElement).value).toBe('PERSONAL_NEW')
    expect(area.getByText(zh.profileDesiredLegacySource, { exact: true })).toBeTruthy()
    expect(area.getByText('PERSONAL_OLD', { exact: true })).toBeTruthy()
    expect(view.container.querySelector('[data-desired-revision]')?.getAttribute('data-desired-revision')).toBe('rev-personal-1')
  })

  it('传输失败保持草稿与原事实', async () => {
    const calls: RecordedCall[] = []
    const service = new ProfileAuthoringService(remote146(calls, {
      submitMemberProfile: async () => ({ ok: false, error: { message: 'carrier down' } } as never),
    }), () => 'req-146' as AgentTeamRequestId)
    const view = mount146(service)
    const area = await openPersonalEditor(view)
    fireEvent.change(area.getByLabelText('个人人设', { exact: true }), { target: { value: 'PERSONAL_NEW' } })
    fireEvent.click(area.getByRole('button', { name: '保存个人配置' }))
    await waitFor(() => { expect(calls.filter(call => call.name === 'submitMemberProfile')).toHaveLength(1) })
    expect((area.getByLabelText('个人人设', { exact: true }) as HTMLTextAreaElement).value).toBe('PERSONAL_NEW')
    expect(view.container.querySelector('[data-desired-revision]')?.getAttribute('data-desired-revision')).toBe('rev-personal-1')
  })

  it('冲突保留草稿并显示Host报的个人headVersion', async () => {
    const calls: RecordedCall[] = []
    const service = new ProfileAuthoringService(remote146(calls, {
      submitMemberProfile: async () => ok({ kind: 'conflict', profile: ownHead146, headVersion: 8 }),
    }), () => 'req-146' as AgentTeamRequestId)
    const view = mount146(service)
    const area = await openPersonalEditor(view)
    fireEvent.change(area.getByLabelText('个人人设', { exact: true }), { target: { value: 'PERSONAL_NEW' } })
    fireEvent.click(area.getByRole('button', { name: '保存个人配置' }))
    await waitFor(() => { expect(calls.filter(call => call.name === 'submitMemberProfile')).toHaveLength(1) })
    expect((area.getByLabelText('个人人设', { exact: true }) as HTMLTextAreaElement).value).toBe('PERSONAL_NEW')
    // The Host's reported head is the number the personal-version line prints, and the attribute keeps the read point.
    expect(area.getByText(/个人版本[:：]\s*v8/)).toBeTruthy()
    expect(view.container.querySelector('[data-personal-head-version]')?.getAttribute('data-personal-head-version')).toBe('8')
  })

  it('取消编辑零写且回到原persona显示', async () => {
    const calls: RecordedCall[] = []
    const service = new ProfileAuthoringService(remote146(calls), () => 'req-146' as AgentTeamRequestId)
    const view = mount146(service)
    const area = await openPersonalEditor(view)
    fireEvent.change(area.getByLabelText('个人人设', { exact: true }), { target: { value: 'PERSONAL_NEW' } })
    fireEvent.click(area.getByRole('button', { name: '取消编辑' }))
    expect(calls.filter(call => call.name === 'submitMemberProfile')).toHaveLength(0)
    expect(calls.filter(call => call.name === 'submitAgentProfile')).toHaveLength(0)
    expect((area.getByLabelText('个人人设', { exact: true }) as HTMLTextAreaElement).value).toBe('PERSONAL_OLD')
  })

  it('个人head答复晚于切Member不写新址', async () => {
    const calls: RecordedCall[] = []
    const heldRevisions = Promise.withResolvers<RemoteResult<AgentTeamAgentProfileRevisionsResult>>()
    const otherMemberId = 'm-b' as never
    const revisionB: AgentTeamProfileRevision = {
      ...newOwnRevision146,
      profileId: 'profile:m-b' as never,
      config: { ...newOwnRevision146.config, persona: 'PERSONAL_NEW_B' },
      origin: { kind: 'member-local', memberId: otherMemberId, sourceRevisionId: sharedV1Id, diff: { persona: 'PERSONAL_NEW_B' } },
    }
    const ownHeadB: AgentTeamAgentProfile = {
      ...ownHead146,
      profileId: 'profile:m-b' as never,
      headVersion: 8,
      headRevisionId: revisionB.revisionId,
    }
    const rosterB: AgentTeamClientMemberStatus = {
      ...memberStatus,
      member: { ...memberStatus.member, memberId: otherMemberId, handle: 're-b' },
      workspaceIds: [workspaceId],
    }
    const base = remoteWithRealRowsAndRecorder(calls)
    const service = new ProfileAuthoringService({
      ...base,
      agentProfileRevisions: async (request) => {
        calls.push({ name: 'agentProfileRevisions', request })
        if (request.profileId === personalProfileId) return heldRevisions.promise
        if (request.profileId === 'profile:m-b' as never) return ok({ kind: 'found', profile: ownHeadB, revisions: [revisionB] })
        return base.agentProfileRevisions(request)
      },
      memberDesiredProfile: async (request) => {
        calls.push({ name: 'memberDesiredProfile', request })
        return request.memberId === otherMemberId
          ? ok({ source: 'durable', revisionId: revisionB.revisionId, version: 4 })
          : ok(desired146)
      },
      memberProfileActual: async (request) => {
        calls.push({ name: 'memberProfileActual', request })
        return request.memberId === otherMemberId
          ? ok({ ...oldActual146, key: { memberId: otherMemberId, workspaceId }, desired: { revisionId: revisionB.revisionId, source: 'durable' }, application: { kind: 'applied', revisionId: revisionB.revisionId } })
          : ok(oldActual146)
      },
      members: async (request) => {
        calls.push({ name: 'members', request })
        return ok([memberStatus, rosterB])
      },
    }, () => 'req-146' as AgentTeamRequestId)
    const view = mount146(service)
    view.rerender(<MemberProfileSection service={service} memberId={otherMemberId} workspaceId={workspaceId} t={t} />)
    await waitFor(() => { expect(calls.filter(call => call.name === 'agentProfileRevisions' && (call.request as { profileId: string }).profileId === personalProfileId)).toHaveLength(1) })
    await waitFor(() => { expect(calls.filter(call => call.name === 'memberDesiredProfile' && (call.request as { memberId: string }).memberId === 'm-b')).toHaveLength(1) })
    await waitFor(() => { expect(personalAreaOf(view).getByText('PERSONAL_NEW_B', { exact: true })).toBeTruthy() })
    heldRevisions.resolve(ok({ kind: 'found', profile: ownHead146, revisions: [personalHead146] }))
    await waitFor(() => { expect(personalAreaOf(view).queryByText('PERSONAL_NEW_B', { exact: true })).toBeTruthy() })
    const areaB = personalAreaOf(view)
    expect(areaB.queryByText('PERSONAL_OLD', { exact: true })).toBeNull()
    expect(areaB.queryByText('PERSONAL_NEW_B', { exact: true })).toBeTruthy()
  })

  it('草稿打开时共享历史变化不改captured source与fence', async () => {
    const calls: RecordedCall[] = []
    const service = new ProfileAuthoringService(remote146(calls), () => 'req-146' as AgentTeamRequestId)
    const view = mount146(service)
    const area = await openPersonalEditor(view)
    fireEvent.click(view.getByText('审阅者', { exact: true }).closest('li')!.querySelector('button')!)
    await waitFor(() => { expect(calls.filter(call => call.name === 'agentProfileRevisions' && (call.request as { profileId: string }).profileId === 'profile-shared')).toHaveLength(1) })
    fireEvent.click(area.getByRole('button', { name: '保存个人配置' }))
    await waitFor(() => { expect(calls.filter(call => call.name === 'submitMemberProfile')).toHaveLength(1) })
    expect(calls.find(call => call.name === 'submitMemberProfile')!.request).toMatchObject({
      expectedVersion: 7,
      sourceRevisionId: 'rev-shared-1',
    })
  })

  it('真实diff含非persona字段时禁止保存且零writer', async () => {
    const calls: RecordedCall[] = []
    const mixedOrigin: AgentTeamProfileRevision['origin'] = { kind: 'member-local', memberId, sourceRevisionId: sharedV1Id, diff: { persona: 'PERSONAL_OLD', preset: 'team-member' } }
    const service = new ProfileAuthoringService(remote146(calls, { origin: mixedOrigin }), () => 'req-146' as AgentTeamRequestId)
    const view = mount146(service)
    const area = personalAreaOf(view)
    await waitFor(() => { expect(area.getByText('PERSONAL_OLD', { exact: true })).toBeTruthy() })
    expect(area.queryByRole('button', { name: '编辑个人人设' })).toBeNull()
    expect(area.getByText('team-member', { exact: true })).toBeTruthy()
    expect(calls.filter(call => call.name === 'submitMemberProfile')).toHaveLength(0)
  })

  it('个人origin为legacy时显示未知来源且不可编辑', async () => {
    const calls: RecordedCall[] = []
    const legacyOrigin: AgentTeamProfileRevision['origin'] = { kind: 'adopted-legacy', legacyRevisionId: 'rev-legacy-1' }
    const service = new ProfileAuthoringService(remote146(calls, { origin: legacyOrigin }), () => 'req-146' as AgentTeamRequestId)
    const view = mount146(service)
    const area = personalAreaOf(view)
    // The legacy origin keeps its own line, in words, and the id it used to print is gone.
    await waitFor(() => { expect(area.getAllByText(zh.profilePersonaEntryLegacy, { exact: true }).length).toBeGreaterThanOrEqual(1) })
    expect(area.queryByText(/来源未知/)).toBeNull()
    expect(view.container.textContent ?? '').not.toContain('profile-revision:')
    expect(area.queryByRole('button', { name: '编辑个人人设' })).toBeNull()
  })
})

describe('197 the difference state keeps its own contrast', () => {
  it('⒞ lists the difference when the member-local revision records one, and never prints the retired sentence', async () => {
    const view = mount146(new ProfileAuthoringService(remote146([]), () => 'req-146' as AgentTeamRequestId))
    await openPersonalEditor(view)
    // The recorded difference is the visible counterpart of the silent state: the list replaces the retired sentence.
    expect(view.container.textContent ?? '').toContain('PERSONAL_OLD')
    expect(view.container.textContent ?? '').not.toContain('没有差异')
    expect(view.container.textContent ?? '').not.toContain('个人版本号')
    await view.unmount()
  })
})
