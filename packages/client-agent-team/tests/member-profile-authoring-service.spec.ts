/**
 * The authoring service's non-optimism, driven without React.
 *
 * Two facts are asserted here that a component test cannot see: a displayed desired profile only ever comes from a
 * Host answer, and an answer that arrives after the surface moved to another address is dropped rather than shown
 * under the new one. Both fail silently in production — the screen simply shows a value that is true somewhere else.
 */
import { describe, expect, it, vi } from 'vitest'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {
  AgentTeamAgentProfile,
  AgentTeamMemberDesiredProfileResult,
  AgentTeamMemberId,
  AgentTeamProfileActual,
  AgentTeamProfileRevision,
  AgentTeamRequestId,
} from '@contexera/dsh-agent-team/types'
import {
  ProfileAuthoringService,
  type MemberAddress,
  type ProfileAuthoringRemote,
} from '../src/client/profile/profile-authoring-service.ts'

const ok = <T>(value: T): RemoteResult<T> => ({ ok: true, value })
const closed: RemoteResult<never> = { ok: false, error: { message: 'carrier closed' } as never }

const workspace = (id: string): WorkspaceId => id as WorkspaceId
const member = (id: string): AgentTeamMemberId => id as AgentTeamMemberId

const memberA: MemberAddress = { memberId: member('m-a'), workspaceId: workspace('ws-a') }
const memberB: MemberAddress = { memberId: member('m-b'), workspaceId: workspace('ws-b') }

const profile = (version: number): AgentTeamAgentProfile => ({
  profileId: 'profile-1' as never,
  name: 'Reviewer',
  headRevisionId: `rev-${version}` as never,
  headVersion: version,
  createdAt: '2026-11-29T00:00:00.000Z',
  createdBy: 'human',
})

const revision = (version: number): AgentTeamProfileRevision => ({
  revisionId: `rev-${version}` as never,
  profileId: 'profile-1' as never,
  version,
  name: 'Reviewer',
  config: {
    persona: 'persona',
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
})

const desired = (revisionId: string, version: number | undefined): AgentTeamMemberDesiredProfileResult => ({
  source: version === undefined ? 'legacy-synthesis' : 'durable',
  revisionId: revisionId as never,
  ...(version === undefined ? {} : { version }),
})

const actual = (address: MemberAddress): AgentTeamProfileActual => ({
  key: { memberId: address.memberId, workspaceId: address.workspaceId },
  desired: { revisionId: 'rev-1' as never, source: 'durable' },
  application: { kind: 'applied', revisionId: 'rev-1' as never },
  fields: [{ field: 'model', state: 'applied' }],
})

interface Stub {
  readonly remote: ProfileAuthoringRemote
  readonly calls: { readonly name: string }[]
  readonly deferred: Map<string, { resolve: (value: unknown) => void; entered?: () => void }>
}

/** A remote whose Member reads answer on command, so a superseded answer can be made to land late. */
function stub(options: {
  readonly desired?: AgentTeamMemberDesiredProfileResult
  readonly actual?: AgentTeamProfileActual
  readonly selection?: 'accepted' | 'closed'
} = {}): Stub {
  const calls: { name: string }[] = []
  const deferred = new Map<string, { resolve: (value: unknown) => void; entered?: () => void }>()
  const note = (name: string): void => { calls.push({ name }) }
  const remote: ProfileAuthoringRemote = {
    agentProfiles: async () => { note('agentProfiles'); return ok({ profiles: [profile(4)] }) },
    agentProfileRevisions: async () => { note('agentProfileRevisions'); return ok({ kind: 'found', profile: profile(4), revisions: [revision(4), revision(3)] }) },
    memberDesiredProfile: async request => {
      note(`memberDesiredProfile:${request.memberId}`)
      const answer = options.desired ?? desired('rev-4', 4)
      if (!deferred.has(String(request.memberId))) return ok(answer)
      deferred.get(String(request.memberId))!.entered?.()
      return new Promise(resolve => { deferred.get(String(request.memberId))!.resolve = value => { resolve(value as RemoteResult<AgentTeamMemberDesiredProfileResult>) } }) as never
    },
    memberProfileActual: async request => {
      note(`memberProfileActual:${String(request.workspaceId)}`)
      const answer = options.actual ?? actual({ memberId: request.memberId, workspaceId: request.workspaceId })
      if (!deferred.has(String(request.workspaceId))) return ok(answer)
      deferred.get(String(request.workspaceId))!.entered?.()
      return new Promise(resolve => { deferred.get(String(request.workspaceId))!.resolve = value => { resolve(value as RemoteResult<AgentTeamProfileActual>) } }) as never
    },
    members: async () => { note('members'); return ok([]) },
    submitAgentProfile: async request => {
      note(`submitAgentProfile:${request.expectedVersion}`)
      return ok({ kind: 'accepted', profile: profile(5), revision: revision(5), receipt: { operationId: 'op' } as never })
    },
    submitMemberProfile: async () => {
      note('submitMemberProfile')
      return ok({ kind: 'rejected', reason: 'member-unavailable' })
    },
    setMemberDesiredProfile: async request => {
      note(`setMemberDesiredProfile:${request.expectedDesiredVersion}`)
      if (options.selection === 'closed') return closed as never
      return ok({ kind: 'accepted', desired: { memberId: request.memberId, revisionId: 'rev-3' as never, version: 9, updatedAt: '2026-11-29T01:00:00.000Z' }, receipt: { operationId: 'op' } as never })
    },
    updateMember: async request => {
      note(`updateMember:${request.description}`)
      return ok({ receipt: { operationId: 'op' as never, requestId: request.requestId, sequence: 1, occurredAt: '2026-11-29T01:00:00.000Z' }, status: {} as never })
    },
  }
  return { remote, calls, deferred }
}

const build = (s: Stub): ProfileAuthoringService =>
  new ProfileAuthoringService(s.remote, () => 'req-1' as AgentTeamRequestId)

/**
 * A Member read whose answers stay in flight until the test resolves them. `entered` resolves only when a read
 * actually took the held branch, so a test can detach the hold after the request exists instead of guessing a
 * number of microtask flushes.
 */
function hold(s: Stub, key: string): { resolve: (value: unknown) => void; entered: Promise<void> } {
  let signalEntered = (): void => {}
  const entered = new Promise<void>(resolve => { signalEntered = resolve })
  const entry: { resolve: (value: unknown) => void; entered?: () => void } = { resolve: (_value: unknown): void => {}, entered: signalEntered }
  s.deferred.set(key, entry)
  return { resolve: value => { entry.resolve(value) }, entered }
}

describe('a displayed desired profile only comes from a Host answer', () => {
  it('installs the desired row the Host returned, not the revision that was asked for', async () => {
    const s = stub()
    const service = build(s)
    await service.loadMember(memberA)
    const attempt = await service.selectDesired(memberA, 'rev-7' as never)
    expect(attempt.kind).toBe('settled')
    const read = service.getSnapshot().member
    expect(read.kind).toBe('ready')
    if (read.kind !== 'ready') return
    expect(read.desired.revisionId).toBe('rev-3')
    expect(read.desired.version).toBe(9)
  })

  it('leaves the desired row standing when the selection call never arrives', async () => {
    const s = stub({ selection: 'closed' })
    const service = build(s)
    await service.loadMember(memberA)
    await service.selectDesired(memberA, 'rev-7' as never)
    const read = service.getSnapshot().member
    expect(read.kind).toBe('ready')
    if (read.kind !== 'ready') return
    expect(read.desired.revisionId).toBe('rev-4')
    expect(read.desired.version).toBe(4)
    expect(service.getSnapshot().submission).toEqual({ kind: 'selected', outcome: { kind: 'failed', detail: 'carrier closed' } })
    // A failed selection never publishes the attempted revision as the overview's target.
    const overviewTarget = (service.getSnapshot() as { overview?: { targetRevisionId?: unknown } }).overview
    expect(overviewTarget?.targetRevisionId).toBe('rev-4')
  })

  it('refuses to fence a selection the Host gave no version for, without calling the write at all', async () => {
    const s = stub({ desired: desired('rev-4', undefined) })
    const service = build(s)
    await service.loadMember(memberA)
    const attempt = await service.selectDesired(memberA, 'rev-7' as never)
    expect(attempt.kind).toBe('no-fence')
    expect(s.calls.some(call => call.name.startsWith('setMemberDesiredProfile'))).toBe(false)
  })
})

describe('an answer for another address is dropped, not shown under this one', () => {
  it('keeps the newly selected address when the previous address answers late', async () => {
    const s = stub()
    const service = build(s)
    const lateDesired = hold(s, 'm-a')
    // Awaiting the *first* read after releasing it is what makes the dropped answer observable: a fixed number of
    // microtask flushes would let the cell pass whether or not the guard exists.
    const pending = service.loadMember(memberA)
    await service.loadMember(memberB)
    lateDesired.resolve(ok(desired('rev-99', 99)))
    await pending
    const read = service.getSnapshot().member
    expect(read.kind).toBe('ready')
    if (read.kind !== 'ready') return
    expect(read.address).toEqual(memberB)
    expect(read.desired.revisionId).toBe('rev-4')
    expect(read.actual.key.workspaceId).toBe(workspace('ws-b'))
  })
})

describe('a save adopts only what the Host answered', () => {
  it('installs the returned revision and leaves the fence to the head the read reported', async () => {
    const s = stub()
    const service = build(s)
    await service.loadProfiles()
    const outcome = await service.save(
      { kind: 'revision', profile: profile(4), revision: revision(3) },
      { name: 'Reviewer', persona: 'edited', preset: 'team-member', model: { kind: 'inherit-host-default' } },
    )
    expect(outcome.kind).toBe('accepted')
    expect(s.calls.some(call => call.name === 'submitAgentProfile:4')).toBe(true)
    const profiles = service.getSnapshot().profiles
    expect(profiles.kind).toBe('ready')
    if (profiles.kind !== 'ready') return
    expect(profiles.profiles[0]?.headVersion).toBe(5)
  })

  it('leaves the list untouched when the Host refuses the submission', async () => {
    const s = stub()
    const service = build(s)
    await service.loadProfiles()
    const before = service.getSnapshot().profiles
    const outcome = await service.saveMemberPersonal({
      address: memberA, sourceRevisionId: 'rev-4' as never, expectedVersion: 1,
      draft: { name: 'Local', persona: 'local', preset: 'team-member', model: { kind: 'inherit-host-default' } },
    })
    expect(outcome).toEqual({ kind: 'rejected', reason: 'member-unavailable' })
    expect(service.getSnapshot().profiles).toBe(before)
  })
})

describe('Profile adoption synchronizes the Member persona as a separate second step', () => {
  function adoption(options: { readonly description: string; readonly update?: 'accepted' | 'closed' }) {
    const base = stub()
    const calls = base.calls
    const remote: ProfileAuthoringRemote = {
      ...base.remote,
      members: async () => ok([{
        member: { memberId: memberA.memberId, handle: '@reviewer', description: options.description },
        workspaceIds: [memberA.workspaceId],
        sessions: [],
      }] as never),
      updateMember: async request => {
        calls.push({ name: `updateMember:${request.description}` })
        if (options.update === 'closed') return closed as never
        return ok({ receipt: { operationId: 'member-op' as never, requestId: request.requestId, sequence: 1, occurredAt: '2026-11-29T01:00:00.000Z' }, status: {} as never })
      },
    }
    return { service: new ProfileAuthoringService(remote, () => 'req-1' as AgentTeamRequestId), calls }
  }

  it('adopts first, then writes an equal Member persona without a prompt', async () => {
    const a = adoption({ description: 'persona' })
    await a.service.loadMembers(memberA.workspaceId)
    await a.service.loadMember(memberA)
    const attempt = await a.service.selectDesired(memberA, 'rev-7' as never, 'persona')
    expect(attempt.kind).toBe('settled')
    expect(a.calls.map(call => call.name).filter(name => name.startsWith('setMember') || name.startsWith('updateMember'))).toEqual([
      'setMemberDesiredProfile:4', 'updateMember:persona',
    ])
    expect(a.service.getSnapshot().personaSync).toEqual({ kind: 'idle' })
  })

  it('shows stale after the second step fails and retries only that step', async () => {
    const a = adoption({ description: '', update: 'closed' })
    await a.service.loadMembers(memberA.workspaceId)
    await a.service.loadMember(memberA)
    await a.service.selectDesired(memberA, 'rev-7' as never, 'persona')
    expect(a.service.getSnapshot().personaSync).toMatchObject({ kind: 'stale', persona: 'persona' })
    await a.service.retryPersonaSync()
    expect(a.calls.filter(call => call.name.startsWith('setMemberDesiredProfile'))).toHaveLength(1)
    expect(a.calls.filter(call => call.name.startsWith('updateMember'))).toHaveLength(2)
  })

  it('exposes a conflict after adopt, then overwrite writes the Profile persona', async () => {
    const a = adoption({ description: 'member edit' })
    await a.service.loadMembers(memberA.workspaceId)
    await a.service.loadMember(memberA)
    await a.service.selectDesired(memberA, 'rev-7' as never, 'persona')
    expect(a.service.getSnapshot().personaSync).toMatchObject({ kind: 'conflict', persona: 'persona' })
    await a.service.overwritePersona()
    expect(a.calls.filter(call => call.name.startsWith('updateMember'))).toEqual([{ name: 'updateMember:persona' }])
    expect(a.service.getSnapshot().personaSync).toEqual({ kind: 'idle' })
  })

  it('keeps both values on the explicit keep choice', async () => {
    const a = adoption({ description: 'member edit' })
    await a.service.loadMembers(memberA.workspaceId)
    await a.service.loadMember(memberA)
    await a.service.selectDesired(memberA, 'rev-7' as never, 'persona')
    a.service.keepPersona()
    expect(a.calls.filter(call => call.name.startsWith('updateMember'))).toHaveLength(0)
    expect(a.service.getSnapshot().personaSync).toEqual({ kind: 'idle' })
  })
})
describe('a read that fails is its own state', () => {
  it('reports the failure instead of an empty ready list', async () => {
    const s = stub()
    const remote: ProfileAuthoringRemote = {
      ...s.remote,
      agentProfiles: async () => closed,
    }
    const service = new ProfileAuthoringService(remote, () => 'req-1' as AgentTeamRequestId)
    await service.loadProfiles()
    expect(service.getSnapshot().profiles).toEqual({ kind: 'failed', detail: 'carrier closed' })
  })

  it('notifies subscribers once per committed change', async () => {
    const s = stub()
    const service = build(s)
    const listener = vi.fn()
    const stop = service.subscribe(listener)
    await service.loadProfiles()
    expect(listener).toHaveBeenCalled()
    stop()
    const seen = listener.mock.calls.length
    await service.loadProfiles()
    expect(listener.mock.calls.length).toBe(seen)
  })
})
describe('an overview answers only the collection it was started for', () => {
  // Each requested address gets a legal participating row for the member that owns it, never a borrowed one.
  const withAddresses = (s: Stub, requestId: string): ProfileAuthoringService =>
    new ProfileAuthoringService(
      {
        ...s.remote,
        members: async request => ok([{
          member: { memberId: request.workspaceId === workspace('ws-a') ? member('m-a') : member('m-b') },
          workspaceIds: [workspace('ws-a'), workspace('ws-b')],
          sessions: [],
        }] as never),
      },
      () => requestId as AgentTeamRequestId,
    )
  type OverviewShape = {
    readonly kind?: string
    readonly address?: unknown
    readonly targetRevisionId?: unknown
    readonly records?: readonly {
      readonly key: { readonly workspaceId: WorkspaceId }
      readonly kind?: string
      readonly application?: { readonly kind: string; readonly revisionId?: string }
      readonly detail?: string
    }[]
  }
  const overviewOf = (service: ProfileAuthoringService): OverviewShape | undefined =>
    (service.getSnapshot() as { overview?: OverviewShape }).overview

  it('keeps the newly selected member when a previous collection answers late', async () => {
    const s = stub()
    const service = withAddresses(s, 'req-overview')
    const lateActual = hold(s, 'ws-a')
    const stale = service.loadMember(memberA)
    await lateActual.entered
    // Detaching the hold only after the read claimed it lets the second collection answer for real while the
    // stale one is still in flight; a fixed number of microtask flushes would hide the guard either way.
    s.deferred.delete('ws-a')
    await service.loadMember(memberB)
    lateActual.resolve(ok({
      ...actual({ memberId: member('m-a'), workspaceId: workspace('ws-a') }),
      application: { kind: 'failed', revisionId: 'rev-4' as never, code: 'capability-apply-failed', detail: 'tools failed' },
    }))
    await stale
    const read = service.getSnapshot().member
    expect(read.kind).toBe('ready')
    if (read.kind !== 'ready') return
    expect(read.address).toEqual(memberB)
    const overview = overviewOf(service)
    expect(overview).toBeDefined()
    expect(overview!.address).toEqual(memberB)
    const fresh = overview!.records!.find(record => record.key.workspaceId === workspace('ws-a'))
    expect(fresh?.application?.kind).toBe('applied')
  })

  it('keeps the Host-accepted target when a selection lands while the overview is still being read', async () => {
    const s = stub()
    const service = withAddresses(s, 'req-target')
    const lateActual = hold(s, 'ws-b')
    const collecting = service.loadMember(memberA)
    // The overview read state exists from the moment the collection starts, while this address's row is still held.
    expect(overviewOf(service)).toBeDefined()
    await lateActual.entered
    s.deferred.delete('ws-b')
    await vi.waitFor(() => expect(service.getSnapshot().member.kind).toBe('ready'))
    const attempt = await service.selectDesired(memberA, 'rev-7' as never)
    expect(attempt.kind).toBe('settled')
    // The released answer carries the world as it was before the selection: a real failed record under the old target.
    lateActual.resolve(ok({
      ...actual({ memberId: member('m-a'), workspaceId: workspace('ws-b') }),
      application: { kind: 'failed', revisionId: 'rev-4' as never, code: 'capability-apply-failed', detail: 'tools failed' },
    }))
    await collecting
    await vi.waitFor(() => expect(overviewOf(service)?.targetRevisionId).toBe('rev-3'))
    const row = vi.waitFor(() => {
      const record = overviewOf(service)!.records!.find(entry => entry.key.workspaceId === workspace('ws-b'))
      expect(record?.application?.kind).toBe('applied')
      expect(record?.application?.revisionId).toBe('rev-1')
    })
    await row
  })

  it('collects the other addresses while this address row reports its own read failure', async () => {
    const s = stub()
    const remote: ProfileAuthoringRemote = {
      ...s.remote,
      members: async request => ok([{
        member: { memberId: request.workspaceId === workspace('ws-a') ? member('m-a') : member('m-b') },
        workspaceIds: [workspace('ws-a'), workspace('ws-b')],
        sessions: [],
      }] as never),
      memberProfileActual: async request => request.workspaceId === workspace('ws-a')
        ? closed
        : ok(actual({ memberId: member('m-a'), workspaceId: workspace('ws-b') })),
    }
    const service = new ProfileAuthoringService(remote, () => 'req-current-fail' as AgentTeamRequestId)
    await service.loadMember(memberA)
    // This address keeps its own read failure as the Member state; the other address is still collected.
    const read = service.getSnapshot().member
    expect(read.kind).toBe('failed')
    const overview = overviewOf(service)
    expect(overview?.kind).toBe('ready')
    const other = overview?.records?.find(record => record.key.workspaceId === workspace('ws-b'))
    expect(other?.kind).toBe('record')
    expect(other?.application?.kind).toBe('applied')
    const own = overview?.records?.find(record => record.key.workspaceId === workspace('ws-a'))
    expect(own?.kind).toBe('read-failure')
    expect(own?.detail).toContain('carrier closed')
  })
})
