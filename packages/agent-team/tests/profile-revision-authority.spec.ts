import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import AgentTeam from '../src/index.ts'
import * as agentTeamInvariant from '../src/invariant.ts'
import { provideAgentPresetStub, provideLoaderStub, provideQuietTokenMeter } from './helpers/team-host-fixture.ts'
import type { AgentTeamMemberId } from '../src/types.ts'

/**
 * The read authority answers for the Member row it can see, not for a process-local copy of it.
 * Every cell therefore drives a real `addMember` through the Host's own entry: a fixture that
 * pre-loads the ledger at boot answers for a different projection, and one that activates the
 * Member answers only after a refresh has already run — both would agree with a second store.
 */
const cleanups: Array<() => Promise<void>> = []
const alpha = WorkspaceId('workspace:alpha')

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

async function harness(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  ctx.provide('workspaceRegistry', {
    get: (id: WorkspaceId) => id === alpha ? { id, path: process.cwd(), attachSession: async () => {}, archiveSession: async () => {} } : undefined,
    list: () => [{ id: alpha, path: process.cwd() }],
    archiveSession: async () => {},
  })
  ctx.provide('agents', {
    create: async () => { throw new Error('unused') },
    resume: async () => { throw new Error('unused') },
    currentInitiator: () => undefined,
  })
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'mock', model: 'mock' }) })
  provideAgentPresetStub(ctx)
  ctx.provide('tools', { schemas: () => [] })
  ctx.provide('sessionPersistence', { list: async () => [], stat: async () => undefined })
  provideQuietTokenMeter(ctx)
  await ctx.plugin(agentTeamInvariant)
  await ctx.plugin(SessionProjectionRegistry)
  provideLoaderStub(ctx)
  const fiber = await ctx.plugin(AgentTeam)
  cleanups.push(async () => { await fiber.dispose(); await facility.closeAll() })
  return ctx
}

/** The Member row the members view reports for a handle: the id lives under `row.member`, not on the row. */
async function rowOf(ctx: Context, handle: string) {
  const rows = await ctx.agentTeam.membersForClient({ workspaceId: alpha })
  const row = rows.find(candidate => candidate.member.handle === handle)
  expect(row, `the members view must report '${handle}'`).toBeDefined()
  return row!
}

describe('profile revision read authority', () => {
  it('answers for a Member that was added but never activated, and says it is not live', async () => {
    const ctx = await harness()
    await ctx.agentTeam.addMember({
      requestId: 'member-quiet' as never, workspaceId: alpha,
      handle: 'quiet', description: '', presetId: 'team-member', projectRefs: [],
    })
    const row = await rowOf(ctx, 'quiet')
    // A live row would have gone through the removed refresh, so only an unavailable row proves
    // the read stands on its own; the assertion is explicit rather than inferred from "not booted".
    expect(row.availability).toBe('unavailable')

    const revision = ctx.agentTeam.profileRevisionOf(row.member.memberId)
    expect(revision).toBeDefined()
    // The synthesis projects a Profile for this Member, so its identity is that Member's profile.
    expect(revision?.profileId).toBe(`profile:${row.member.memberId}`)
    expect(revision?.revisionId).toBeTruthy()
  })

  it('answers undefined for a Member this ledger never held', async () => {
    const ctx = await harness()
    expect(() => ctx.agentTeam.profileRevisionOf('member:nobody' as AgentTeamMemberId)).not.toThrow()
    expect(ctx.agentTeam.profileRevisionOf('member:nobody' as AgentTeamMemberId)).toBeUndefined()
  })

  it('reads each Member through its own row, so a differing row gives a differing config', async () => {
    const ctx = await harness()
    // Two Members that differ only in a field the synthesis carries over: if the read answered from
    // one shared copy, both would report the same config and this cell would stay green.
    for (const [handle, presetId] of [['first', 'team-member'], ['second', 'other-preset']] as const) {
      await ctx.agentTeam.addMember({
        requestId: `member-${handle}` as never, workspaceId: alpha,
        handle, description: '', presetId, projectRefs: [],
      })
    }
    const first = await rowOf(ctx, 'first')
    const second = await rowOf(ctx, 'second')
    expect(first.member.memberId).not.toBe(second.member.memberId)
    const firstRevision = ctx.agentTeam.profileRevisionOf(first.member.memberId)
    const secondRevision = ctx.agentTeam.profileRevisionOf(second.member.memberId)
    expect(firstRevision?.profileId).toBe(`profile:${first.member.memberId}`)
    expect(secondRevision?.profileId).toBe(`profile:${second.member.memberId}`)
    expect(firstRevision?.config.preset).toBe('team-member')
    expect(secondRevision?.config.preset).toBe('other-preset')
  })

  it('answers from the row that is there now, not from a copy taken earlier', async () => {
    const ctx = await harness()
    await ctx.agentTeam.addMember({
      requestId: 'member-edit' as never, workspaceId: alpha,
      handle: 'editable', description: '', presetId: 'team-member',
      model: { provider: 'mock', model: 'one' }, projectRefs: [],
    })
    const row = await rowOf(ctx, 'editable')
    const memberId = row.member.memberId
    // The first read must already reflect the created row, so a later difference cannot be
    // explained by "the first read was empty and only the second one worked".
    expect(ctx.agentTeam.profileRevisionOf(memberId)?.config.model).toMatchObject({ model: 'one' })

    // A durable edit through the Host's own entry. Nothing refreshes a copy any more, so the
    // next read has to see the new row; a cached projection would still answer 'one'.
    await ctx.agentTeam.updateMember({
      requestId: 'member-edit-2' as never, memberId,
      handle: 'editable', description: '', model: { provider: 'mock', model: 'two' },
    })
    expect(ctx.agentTeam.profileRevisionOf(memberId)?.config.model).toMatchObject({ model: 'two' })
  })

  it('answers for an archived Member from the row that is still there', async () => {
    const ctx = await harness()
    await ctx.agentTeam.addMember({
      requestId: 'member-archived' as never, workspaceId: alpha,
      handle: 'archived', description: '', presetId: 'team-member', projectRefs: [],
    })
    const row = await rowOf(ctx, 'archived')
    const memberId = row.member.memberId

    // Archival keeps the row and only moves its state; the durable fold re-sets the same member
    // record, so a reader that answers from the row must keep answering for it. The call itself
    // can reject on an unrelated effect convergence in this harness, so the state below is read
    // back rather than assumed from the call's outcome.
    await ctx.agentTeam.archiveMember({ requestId: 'member-archived-2' as never, memberId })
      .catch(() => undefined)
    const archived = await rowOf(ctx, 'archived')
    expect(archived.member.state).toBe('archived')

    const revision = ctx.agentTeam.profileRevisionOf(memberId)
    expect(revision, 'an archived Member keeps its row, so the read still answers for it').toBeDefined()
    expect(revision?.profileId).toBe(`profile:${memberId}`)
  })

  it('keeps the legacy projection the existing consumers read', async () => {
    const ctx = await harness()
    await ctx.agentTeam.addMember({
      requestId: 'member-legacy' as never, workspaceId: alpha,
      handle: 'legacy', description: '', presetId: 'team-member',
      model: { provider: 'mock', model: 'kept' }, projectRefs: [],
    })
    const row = await rowOf(ctx, 'legacy')
    const revision = ctx.agentTeam.profileRevisionOf(row.member.memberId)
    expect(revision).toBeDefined()

    // These are the facts the pre-existing consumers observe from a legacy synthesis. They are
    // asserted here rather than left to the three consumer specs alone: a green run of those only
    // proves nothing broke, while pinning the shape here proves this read would report a change.
    const config = revision!.config
    expect(config.preset).toBe('team-member')
    expect(config.model).toMatchObject({ kind: 'pinned', provider: 'mock', model: 'kept' })
    expect(config.persona).toBe('')
    // The adoption contract keeps the narrowing axes `unset`, never `false`/`0`: a synthesized
    // `revoked` or a zero budget would be a real policy, not an absence of one.
    expect(config.permissions.shell).toStrictEqual({ kind: 'unset' })
    expect(config.permissions.fileWrite).toStrictEqual({ kind: 'unset' })
    expect(config.permissions.network).toStrictEqual({ kind: 'unset' })
    expect(config.budget.maxTokensPerAttempt).toStrictEqual({ kind: 'unset' })
    expect(config.budget.maxAttemptsPerTask).toStrictEqual({ kind: 'unset' })
    expect(config.concurrency.maxParallelAttempts).toStrictEqual({ kind: 'unset' })
    expect(config.memoryPolicy.autoPublish).toStrictEqual({ kind: 'unset' })
    expect(config.memoryPolicy.requireConfirmation).toStrictEqual({ kind: 'unset' })
    expect(config.delegation).toStrictEqual({ kind: 'unset' })
    expect(revision!.origin).toBeDefined()
  })
})
