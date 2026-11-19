import { describe, expect, it, vi } from 'vitest'
import type { AgentTeamArchiveMemberRequest, AgentTeamLeaveWorkspaceRequest, AgentTeamMemberId, AgentTeamRequestId } from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { archiveKey, departuresOf, withDepartures, withdrawKey } from '../src/client/departures.ts'

/**
 * The departure coordinator is the only place that owns a Member departure's identity and promise, so these cases
 * pin the seam the row and the panel are built on: one call per departure, the retry identity a settled failure
 * leaves behind, and keys that keep two different departures apart.
 */

const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId
const memberId = (value: string): AgentTeamMemberId => value as AgentTeamMemberId
const workspaceId = (value: string): WorkspaceId => value as WorkspaceId
const archiveOf = (id: string, key: string): AgentTeamArchiveMemberRequest => ({ requestId: requestId(id), memberId: memberId(key) } as unknown as AgentTeamArchiveMemberRequest)
const withdrawOf = (id: string, workspace: string, key: string): AgentTeamLeaveWorkspaceRequest =>
  ({ requestId: requestId(id), workspaceId: workspaceId(workspace), memberId: memberId(key) } as unknown as AgentTeamLeaveWorkspaceRequest)
const ok = (): { readonly ok: true; readonly value: object } => ({ ok: true, value: {} })
const refused = (): { readonly ok: false; readonly error: { readonly message: string } } => ({ ok: false, error: { message: 'offline' } })

/** A call whose answers the case controls, so several submissions can be observed against one flight. */
function deferredCall<Req extends { readonly requestId: AgentTeamRequestId }>(): {
  readonly call: (request: Req) => Promise<{ readonly ok: boolean }>
  readonly mock: ReturnType<typeof vi.fn>
  readonly settle: (outcome: 'ok' | 'refused' | 'throw') => void
} {
  let settle: ((outcome: 'ok' | 'refused' | 'throw') => void) | undefined
  const mock = vi.fn((_request: Req) => new Promise<{ readonly ok: boolean }>((resolve, reject) => {
    settle = (outcome) => {
      if (outcome === 'ok') resolve(ok())
      else if (outcome === 'refused') resolve(refused())
      else reject(new Error('transport died'))
    }
  }))
  return { call: mock as unknown as (request: Req) => Promise<{ readonly ok: boolean }>, mock, settle: outcome => { settle?.(outcome) } }
}

describe('departure coordinator', () => {
  it('answers a second submission for the same Member with the flight already running', async () => {
    const owner = {}
    const remote = deferredCall<AgentTeamArchiveMemberRequest>()
    const archive = withDepartures<AgentTeamArchiveMemberRequest, { readonly ok: boolean }>(owner, remote.call, archiveKey)
    const first = archive(archiveOf('r1', 'member:builder'))
    const second = archive(archiveOf('r2', 'member:builder'))
    expect(second).toBe(first)
    expect(remote.mock).toHaveBeenCalledTimes(1)
    // Wait for the call's executor to have run before settling it.
    await Promise.resolve()
    remote.settle('ok')
    await expect(first).resolves.toEqual(ok())
    expect(remote.mock).toHaveBeenCalledTimes(1)
  })

  // A settled flight owns no identity: the coordinator never rewrites the caller's id, so a caller that arrives
  // with no flight running starts under its own. The confirmation window is what replays a retry (see the client
  // spec); the superseded case asserted the opposite and was the reachable false success of #110 round two.
  it('lets a settled failure free the key, so the next submission keeps its own identity', async () => {
    const owner = {}
    const remote = deferredCall<AgentTeamArchiveMemberRequest>()
    const archive = withDepartures<AgentTeamArchiveMemberRequest, { readonly ok: boolean }>(owner, remote.call, archiveKey)
    const first = archive(archiveOf('r1', 'member:builder'))
    await Promise.resolve()
    remote.settle('refused')
    await expect(first).resolves.toEqual(refused())
    void archive(archiveOf('r2', 'member:builder'))
    expect(remote.mock).toHaveBeenCalledTimes(2)
    expect(remote.mock.mock.calls[1]![0].requestId).toBe('r2')
  })

  it('surfaces a synchronous throw as a settled rejection and frees the key', async () => {
    const owner = {}
    const throwing = vi.fn((_request: AgentTeamArchiveMemberRequest) => { throw new Error('transport died') })
    const archive = withDepartures<AgentTeamArchiveMemberRequest, { readonly ok: boolean }>(owner, throwing as never, archiveKey)
    await expect(archive(archiveOf('r1', 'member:builder'))).rejects.toThrow('transport died')
    // Nothing is left in flight: a fresh submission takes its own identity instead of joining a dead one.
    expect(departuresOf(archive as never)!.flight(archiveKey({ memberId: 'member:builder' }))).toBeUndefined()
    void archive(archiveOf('r2', 'member:builder'))
    expect(throwing.mock.calls[1]![0].requestId).toBe('r2')
  })

  it('never folds a withdraw into an archive, or one Workspace into another', async () => {
    const owner = {}
    const archiveRemote = deferredCall<AgentTeamArchiveMemberRequest>()
    const withdrawRemote = deferredCall<AgentTeamLeaveWorkspaceRequest>()
    const archive = withDepartures<AgentTeamArchiveMemberRequest, { readonly ok: boolean }>(owner, archiveRemote.call, archiveKey)
    const withdraw = withDepartures<AgentTeamLeaveWorkspaceRequest, { readonly ok: boolean }>(owner, withdrawRemote.call, withdrawKey)
    void archive(archiveOf('a1', 'member:builder'))
    void withdraw(withdrawOf('w1', 'w1', 'member:builder'))
    void withdraw(withdrawOf('w2', 'w2', 'member:builder'))
    expect(archiveRemote.mock).toHaveBeenCalledTimes(1)
    // Two Workspaces mean two departures: the same Member leaving w1 says nothing about w2.
    expect(withdrawRemote.mock).toHaveBeenCalledTimes(2)
  })

  it('exposes the running flight and the coordinator that a remounted row needs', async () => {
    const owner = {}
    const remote = deferredCall<AgentTeamArchiveMemberRequest>()
    const archive = withDepartures<AgentTeamArchiveMemberRequest, { readonly ok: boolean }>(owner, remote.call, archiveKey)
    const departures = departuresOf(archive as never)
    expect(departures).toBeDefined()
    expect(departures!.flight(archiveKey({ memberId: 'member:builder' }))).toBeUndefined()
    const flightStart = Date.now()
    void archive(archiveOf('r1', 'member:builder'))
    const flight = departures!.flight(archiveKey({ memberId: 'member:builder' }))!
    expect(flight.requestId).toBe('r1')
    expect(flight.startedAt).toBeGreaterThanOrEqual(flightStart)
    await Promise.resolve()
    remote.settle('ok')
    await flight.promise
    // A settled flight leaves nothing to adopt.
    expect(departures!.flight(archiveKey({ memberId: 'member:builder' }))).toBeUndefined()
  })

  it('gives every Client instance its own coordinator', () => {
    const first = withDepartures<AgentTeamArchiveMemberRequest, { readonly ok: boolean }>({}, deferredCall<AgentTeamArchiveMemberRequest>().call, archiveKey)
    const second = withDepartures<AgentTeamArchiveMemberRequest, { readonly ok: boolean }>({}, deferredCall<AgentTeamArchiveMemberRequest>().call, archiveKey)
    // Two mounts of the Client (a reload, a second page) must not share request identity.
    expect(departuresOf(first as never)).not.toBe(departuresOf(second as never))
  })
})