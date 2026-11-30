import { describe, expect, it } from 'vitest'
import type { AgentTeamClientMemberStatus, AgentTeamMemberId } from '@contexera/dsh-agent-team/types'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { rosterAddressKey, rosterMember } from '../src/client/refs.ts'

const originAddress = 'workspace:00000000-0000-4000-8000-00000000aaaa' as WorkspaceId
const readingAddress = 'workspace:00000000-0000-4000-8000-00000000bbbb' as WorkspaceId
const thirdAddress = 'workspace:00000000-0000-4000-8000-00000000cccc' as WorkspaceId
const memberRef = 'member:00000000-0000-4000-8000-000000000001' as AgentTeamMemberId
const session = (workspaceId: WorkspaceId, sessionId: string, state: 'active' | 'suspended' = 'active') =>
  ({ workspaceId, sessionId: sessionId as unknown as SessionId, state, started: true })

function row(overrides: Partial<AgentTeamClientMemberStatus> = {}): AgentTeamClientMemberStatus {
  return {
    member: {
      memberId: memberRef,
      sessionId: 'session-origin-1' as unknown as SessionId,
      workspaceId: originAddress,
      handle: 'tars',
      description: 'tars work',
      presetId: 'team-member',
      state: 'enabled',
    },
    availability: 'active',
    capabilityState: 'applied',
    presence: 'available',
    workspaceIds: [originAddress, readingAddress],
    sessions: [session(originAddress, 'session-origin-1'), session(readingAddress, 'session-here-1')],
    execution: { workspaceId: readingAddress, started: true, availability: 'active', presence: 'working' },
    ...overrides,
  } as AgentTeamClientMemberStatus
}

const keyOf = (status: AgentTeamClientMemberStatus): string => rosterAddressKey(status, readingAddress)
const withoutExecution = (status: AgentTeamClientMemberStatus): AgentTeamClientMemberStatus => {
  const { execution: _execution, ...rest } = status
  return rest as AgentTeamClientMemberStatus
}
const memberAtReadingAddress = (status: AgentTeamClientMemberStatus) => rosterMember([status], undefined, 'Human', memberRef, readingAddress)
const base = row()
const thereSession = (patch: Record<string, unknown>): AgentTeamClientMemberStatus => row({
  sessions: [{ ...base.sessions[0]!, ...patch }, base.sessions[1]!],
})
const hereSession = (patch: Record<string, unknown>): AgentTeamClientMemberStatus => row({
  sessions: [base.sessions[0]!, { ...base.sessions[1]!, ...patch }],
})
const hereExecution = (patch: Record<string, unknown>): AgentTeamClientMemberStatus => row({
  execution: { workspaceId: readingAddress, started: true, availability: 'active', presence: 'working', ...patch },
})

describe('rosterAddressKey: this address re-keys its row, another address does not', () => {
  it('moves when this address replaces its Session, and the resolved Member moves with it', () => {
    const moved = hereSession({ sessionId: 'session-here-2' })
    expect(keyOf(moved)).not.toBe(keyOf(base))
    expect(memberAtReadingAddress(moved)).not.toEqual(memberAtReadingAddress(base))
  })
  it('moves when this address stops offering a Session, so the chip stops being openable', () => {
    const closed = hereExecution({ availability: 'suspended', presence: 'unavailable' })
    expect(keyOf(closed)).not.toBe(keyOf(base))
    expect(memberAtReadingAddress(closed)).not.toEqual(memberAtReadingAddress(base))
  })
  it('moves when the Member lifecycle leaves \u0060enabled\u0060, so the row stops offering a Session', () => {
    const suspended = row({ member: { ...base.member, state: 'suspended' }, availability: 'suspended', execution: { workspaceId: readingAddress, started: true, availability: 'suspended', presence: 'unavailable' } })
    expect(keyOf(suspended)).not.toBe(keyOf(base))
    expect(memberAtReadingAddress(suspended)).not.toEqual(memberAtReadingAddress(base))
  })
  it('stays byte-identical when the Member is renamed, so identity still re-keys the row', () => {
    const renamed = row({ member: { ...base.member, handle: 'vega' } })
    expect(keyOf(renamed)).not.toBe(keyOf(base))
    expect(memberAtReadingAddress(renamed)).not.toEqual(memberAtReadingAddress(base))
  })
  it('stays byte-identical when another address replaces or suspends its Session', () => {
    for (const moved of [thereSession({ sessionId: 'session-origin-2' }), thereSession({ state: 'suspended' })]) {
      expect(keyOf(moved)).toBe(keyOf(base))
      expect(memberAtReadingAddress(moved)).toEqual(memberAtReadingAddress(base))
    }
  })
  it('stays byte-identical when another address gains a Session row', () => {
    const grown = row({ sessions: [...base.sessions, session(thirdAddress, 'session-third-1')] })
    expect(keyOf(grown)).toBe(keyOf(base))
    expect(memberAtReadingAddress(grown)).toEqual(memberAtReadingAddress(base))
  })
  it('stays byte-identical when the aggregate folds another address\u2019s runtime failure', () => {
    for (const folded of [
      row({ availability: 'unavailable', presence: 'error' }),
      row({ availability: 'unavailable', presence: 'unavailable', diagnostic: { class: 'runtime' as const, detail: 'origin address failed' } }),
    ]) {
      expect(keyOf(folded)).toBe(keyOf(base))
      expect(memberAtReadingAddress(folded)).toEqual(memberAtReadingAddress(base))
    }
  })
  it('ignores an execution projection that belongs to another address', () => {
    const foreign = row({ execution: { workspaceId: thirdAddress, started: true, availability: 'active', presence: 'working' } })
    const absent = withoutExecution(row())
    expect(keyOf(foreign)).toBe(keyOf(absent))
    expect(memberAtReadingAddress(foreign)).toEqual(memberAtReadingAddress(absent))
  })
  it('is a pure function of its input', () => {
    expect(keyOf(row())).toBe(keyOf(row()))
  })
})
