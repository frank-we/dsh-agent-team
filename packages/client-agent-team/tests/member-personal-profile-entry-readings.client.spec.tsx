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
  AgentTeamClientMemberStatus,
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
  await waitFor(() => { expect(view.container.querySelector('[data-desired-revision]')?.textContent).toContain('rev-personal-1') })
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
