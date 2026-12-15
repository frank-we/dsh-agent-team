import { describe, expect, it } from 'vitest'
import { TYPERT } from '../lib/typert.host.js'
import remote from '../lib/typert.remote-client.js'

interface GeneratedInvocation {
  readonly method: string
}

interface GeneratedHost {
  readonly invocations: readonly GeneratedInvocation[]
}

interface GeneratedRemote {
  readonly descriptors: readonly GeneratedCodecInvocation[]
}

interface GeneratedCodecInvocation {
  readonly method: string
  readonly result: { create(): { parse(value: unknown): unknown } }
}

const EXPECTED_REMOTE_METHODS = [
  'abandonMemberSession',
  'addMember',
  'addMemberFromProfile',
  'addProjectOwner',
  'agentProfileRevisions',
  'agentProfiles',
  'archiveMember',
  'archiveProject',
  'changeAttention',
  'changeTask',
  'changes',
  'checkMemberModelRoute',
  'checkpointSpawn',
  'createProject',
  'discardExecution',
  'environment',
  'getAttachment',
  'getHumanAvatar',
  'grantMemberManagement',
  'humanProfile',
  'inbox',
  'joinWorkspace',
  'leaveWorkspace',
  'mainStreamHistory',
  'managementGrants',
  'memberAdoptedPersona',
  'memberDesiredProfile',
  'memberMemory',
  'memberMemoryFile',
  'memberModelTarget',
  'memberProfileActual',
  'memberToolOptions',
  'members',
  'postMainMessage',
  'projectLatestThreads',
  'projectLatestThreadsState',
  'promoteThread',
  'putAttachment',
  'putHumanAvatar',
  'readMainStream',
  'readMessage',
  'readTaskArtifacts',
  'readThread',
  'recordTaskArtifact',
  'recordTaskAttempt',
  'recordTaskCheckpoint',
  'recordTaskRejection',
  'recoverMember',
  'removeHumanAvatar',
  'removeProjectOwner',
  'reply',
  'resolveMessageRefs',
  'resolveTaskRefs',
  'resolveThreadRefs',
  'revokeMemberManagement',
  'setHumanProfile',
  'setMemberDesiredProfile',
  'startThread',
  'submitAgentProfile',
  'submitMemberModelTarget',
  'submitMemberProfile',
  'submitMemberToolSelection',
  'taskBoard',
  'threadHistory',
  'threadObservations',
  'transferTask',
  'updateMember',
  'updateProject',
  'view',
  'writeTaskWhiteboard',
]

describe('Agent Team generated Typert boundary', () => {
  it('publishes exactly the intended Agent Team Client boundary', () => {
    const host = TYPERT as GeneratedHost
    const client = remote as unknown as GeneratedRemote
    const hostMethods = host.invocations.map(invocation => invocation.method)
    const clientMethods = client.descriptors.map(invocation => invocation.method)
    expect([...hostMethods].sort()).toEqual(EXPECTED_REMOTE_METHODS)
    expect([...clientMethods].sort()).toEqual(EXPECTED_REMOTE_METHODS)
  })

  it('carries a Member memory read failure through the Client result codec instead of stripping it', () => {
    const client = remote as unknown as GeneratedRemote
    const descriptor = client.descriptors.find(invocation => invocation.method === 'memberMemory')
    if (descriptor === undefined) throw new Error('the memberMemory descriptor is missing from the generated Remote')
    const answer = {
      memberId: 'member:7d1f0000-0000-4000-8000-000000000001',
      entries: [],
      truncated: false,
      unreadable: [{ path: 'notes', kind: 'dir', reason: 'permission', code: 'EACCES' }],
    }
    const parsed = descriptor.result.create().parse(answer) as typeof answer
    expect(parsed.unreadable, 'a codec without the field parses it away and the Client sees an empty folder').toEqual(answer.unreadable)
    expect(parsed.truncated).toBe(false)
  })
})
