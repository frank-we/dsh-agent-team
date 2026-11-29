import { describe, expect, it } from 'vitest'
import type {
  AgentTeamProject,
  AgentTeamProjectRef,
  AgentTeamClientMemberStatus,
  AgentTeamMemberId,
} from '@contexera/dsh-agent-team/types'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { rosterProjectName, rosterMember, rosterSessionKey } from '../src/client/refs.ts'

const workspaceId = 'workspace:00000000-0000-4000-8000-000000000000' as WorkspaceId

function project(projectRef: string, name: string, state: AgentTeamProject['state'] = 'active'): AgentTeamProject {
  return {
    projectRef: projectRef as AgentTeamProjectRef,
    workspaceId,
    name,
    description: `${name} work`,
    createdAtSequence: 1,
    state,
  }
}

function status(memberId: string, handle: string, availability: AgentTeamClientMemberStatus['availability']): AgentTeamClientMemberStatus {
  return {
    member: {
      memberId: memberId as AgentTeamMemberId,
      sessionId: `session-${handle}` as unknown as SessionId,
      workspaceId,
      handle,
      description: `${handle} work`,
      presetId: 'team-member',
      state: 'enabled',
    },
    availability,
    capabilityState: availability === 'active' ? 'applied' : 'pending',
    presence: 'available',
    workspaceIds: [workspaceId],
    sessions: [{ workspaceId, sessionId: `session-${handle}` as unknown as SessionId, state: 'active', started: true }],
    // A Workspace read answers with the address's own projection; the chip reads openability from it.
    execution: {
      workspaceId,
      started: true,
      availability: availability === 'active' ? 'active' : 'unavailable',
      presence: 'available',
    },
  }
}

describe('rosterProjectName', () => {
  const projects = [project('project:11111111-2222-4333-8333-111111111111', '工程'), project('project:11112222-2222-4333-8333-222222222222', '发布')]
  it('names full and unambiguous abbreviated refs', () => {
    expect(rosterProjectName(projects, 'project:11111111-2222-4333-8333-111111111111' as AgentTeamProjectRef)).toBe('工程')
    expect(rosterProjectName(projects, 'project:111122' as AgentTeamProjectRef)).toBe('发布')
  })
  it('leaves unknown, ambiguous, and archived projects unresolved', () => {
    expect(rosterProjectName(projects, 'project:99999999-2222-4333-8333-999999999999' as AgentTeamProjectRef)).toBeUndefined()
    expect(rosterProjectName(projects, 'project:1111' as AgentTeamProjectRef)).toBeUndefined()
    const archived = [project('project:33333333-2222-4333-8333-333333333333', '旧项目', 'archived')]
    expect(rosterProjectName(archived, 'project:33333333-2222-4333-8333-333333333333' as AgentTeamProjectRef)).toBeUndefined()
  })
})

describe('rosterSessionKey', () => {
  it('moves when any Workspace\u2019s Session moves, so a content-keyed memo cannot go stale', () => {
    const base = status('member:one', 'tars', 'active')
    expect(rosterSessionKey(base)).toBe(rosterSessionKey({ ...base, sessions: [...base.sessions] }))
    // A Session appearing in a second Workspace leaves member.sessionId untouched; the key must still move.
    const grown = { ...base, sessions: [...base.sessions, { workspaceId: 'workspace:beta' as WorkspaceId, sessionId: 'session-beta' as unknown as SessionId, state: 'active' as const, started: true }] }
    expect(rosterSessionKey(grown)).not.toBe(rosterSessionKey(base))
    // So must a swap inside one Workspace, and a state change with the same Session id.
    expect(rosterSessionKey({ ...base, sessions: [{ ...base.sessions[0]!, sessionId: 'session-next' as unknown as SessionId }] }))
      .not.toBe(rosterSessionKey(base))
    expect(rosterSessionKey({ ...base, sessions: [{ ...base.sessions[0]!, state: 'suspended' as const }] }))
      .not.toBe(rosterSessionKey(base))
  })
})

describe('rosterMember', () => {
  const members = [
    status('member:6e8a5b10-df16-4ec0-943a-63738010953f', 'tars', 'active'),
    status('member:6e8a99aa-d55a-40a0-b931-9f5b563feeba', 'ferry', 'suspended'),
  ]
  const humanMemberId = 'member:00000000-0000-4000-8000-000000000001' as AgentTeamMemberId
  it('resolves active members as openable with their session', () => {
    expect(rosterMember(members, humanMemberId, 'Human', 'member:6e8a5b10-df16-4ec0-943a-63738010953f' as AgentTeamMemberId, workspaceId)).toEqual({
      memberId: 'member:6e8a5b10-df16-4ec0-943a-63738010953f',
      handle: 'tars',
      sessionId: 'session-tars',
      openable: true,
    })
  })
  it('resolves suspended members as labelled but not openable, and the human without a session', () => {
    expect(rosterMember(members, humanMemberId, 'Human', 'member:6e8a99aa-d55a-40a0-b931-9f5b563feeba' as AgentTeamMemberId, workspaceId)).toEqual({
      memberId: 'member:6e8a99aa-d55a-40a0-b931-9f5b563feeba',
      handle: 'ferry',
      openable: false,
    })
    expect(rosterMember(members, humanMemberId, 'Human', humanMemberId, workspaceId)).toEqual({
      memberId: humanMemberId,
      handle: 'Human',
      openable: false,
    })
  })
  it('opens the Session of the Workspace being read, never another Workspace\u2019s', () => {
    const beta = 'workspace:00000000-0000-4000-8000-0000000000bb' as WorkspaceId
    const memberId = 'member:6e8a5b10-df16-4ec0-943a-63738010953f' as AgentTeamMemberId
    const inAlpha = status(memberId, 'tars', 'active')
    const spanning = [{
      ...inAlpha,
      workspaceIds: [workspaceId, beta],
      sessions: [
        { workspaceId, sessionId: 'session-tars-in-alpha' as unknown as SessionId, state: 'active' as const, started: true },
        { workspaceId: beta, sessionId: 'session-tars-in-beta' as unknown as SessionId, state: 'active' as const, started: true },
      ],
    }]
    // The same Member read in each address carries that address's projection, as the Host answers it.
    const readIn = (workspace: WorkspaceId) => [{ ...spanning[0]!, execution: { ...inAlpha.execution!, workspaceId: workspace } }]
    // Each Workspace's body links to its own conversation.
    expect(rosterMember(readIn(workspaceId), humanMemberId, 'Human', memberId, workspaceId)?.sessionId).toBe('session-tars-in-alpha')
    expect(rosterMember(readIn(beta), humanMemberId, 'Human', memberId, beta)?.sessionId).toBe('session-tars-in-beta')
    // A Workspace with no Session keeps the chip as plain text instead of linking into another Workspace.
    const alphaOnly = [{ ...readIn(beta)[0]!, sessions: spanning[0]!.sessions.slice(0, 1) }]
    expect(rosterMember(alphaOnly, humanMemberId, 'Human', memberId, beta)).toEqual({
      memberId, handle: 'tars', openable: false,
    })
  })
  it('leaves unknown and ambiguous member refs unresolved', () => {
    expect(rosterMember(members, humanMemberId, 'Human', 'member:99999999-0000-4000-8000-000000000000' as AgentTeamMemberId, workspaceId)).toBeUndefined()
    expect(rosterMember(members, humanMemberId, 'Human', 'member:6e8a' as AgentTeamMemberId, workspaceId)).toBeUndefined()
  })
})
