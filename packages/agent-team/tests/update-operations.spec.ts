import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { pathToFileURL } from 'node:url'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Storage from '@deepseek-ai/dsh-storage'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import AgentTeam from '../src/index.ts'
import { AgentTeamLedger } from '../src/ledger.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import * as agentTeamInvariant from '../src/invariant.ts'
import { provideAgentPresetStub, provideLoaderStub, provideQuietTokenMeter } from './helpers/team-host-fixture.ts'
import { installOwnerToolGateway } from './helpers/owner-tool-gateway.ts'
import type { AgentTeamProjectRef, AgentTeamOperation, AgentTeamOperationId, AgentTeamRequestId } from '../src/types.ts'

const cleanups: Array<() => Promise<void>> = []
const alpha = WorkspaceId('workspace:alpha')
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

async function harness(pool = new MemoryMediaPool()): Promise<{ readonly ctx: Context; readonly facility: DomainFacility }> {
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL('./').href
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  ctx.provide('workspaceRegistry', {
    get: (id: WorkspaceId) => id === alpha ? { id, path: process.cwd(), attachSession: async () => {}, archiveSession: async () => {} } : undefined,
    list: () => [{ id: alpha, path: process.cwd() }],
    archiveSession: async () => {},
  })
  ctx.provide('agents', { create: async () => { throw new Error('unused') }, resume: async () => { throw new Error('unused') }, currentInitiator: () => undefined })
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'mock', model: 'mock' }) })
  provideAgentPresetStub(ctx)
  // The Host composes its approved source rows through the real Tools service:
  // a Host with no registry cannot publish them, so this one mounts the real one.
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  ctx.provide('sessionPersistence', { list: async () => [] })
  provideQuietTokenMeter(ctx)
  await ctx.plugin(agentTeamInvariant)
  await ctx.plugin(SessionProjectionRegistry)
  // The Host publishes its approved source rows through the real Loader, so a
  // Host that reads a catalog needs one: an empty stub fails composition.
  await ctx.plugin(Loader)
  let fiber
  try { fiber = await ctx.plugin(AgentTeam) } catch (error) { console.log('PROBE mount error:', error instanceof Error ? error.message : String(error)); throw error }
  cleanups.push(async () => { await fiber.dispose(); await facility.closeAll() })
  return { ctx, facility }
}

function ledgerAtBoot(facility: DomainFacility): AgentTeamLedger {
  return new AgentTeamLedger(facility.get('agent_team')!.table('operations') as unknown as KvTable<AgentTeamOperationId, AgentTeamOperation>)
}

/** A media pool preloaded with stored operations, standing in for Host restart. */
function storedPool(records: Array<[string, unknown]>): MemoryMediaPool {
  const pool = new MemoryMediaPool()
  pool.versions.set('agent_team', agentTeamDomainSpec.version)
  pool.media.set('agent_team', { tables: new Map([['operations', new Map(records)]]), global: null })
  return pool
}

async function seedMember(ctx: Context, projectRef: AgentTeamProjectRef, label: string) {
  return ctx.agentTeam.addMember({
    requestId: requestId(`${label}-add`), workspaceId: alpha,
    handle: label, description: `${label} member`, presetId: 'team-member',
    projectRefs: [projectRef],
  })
}

describe('Agent Team display-fact updates', () => {
  it('renames a Project durably, resolves retries by request id, and replays cleanly', async () => {
    const { ctx, facility } = await harness()
    const created = await ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })

    // The rename keeps the Project's immutable identity facts intact.
    const renamed = await ctx.agentTeam.updateProject({ requestId: requestId('rename'), workspaceId: alpha, projectRef: created.project.projectRef, name: 'platform', description: 'Infrastructure work' })
    expect(renamed.project.name).toBe('platform')
    expect(renamed.project.description).toBe('Infrastructure work')
    expect(renamed.project.projectRef).toBe(created.project.projectRef)
    expect(renamed.project.createdAtSequence).toBe(created.project.createdAtSequence)

    // Same request id with the same payload resolves without a second record;
    // reusing it with different content collides loudly instead.
    const retried = await ctx.agentTeam.updateProject({ requestId: requestId('rename'), workspaceId: alpha, projectRef: created.project.projectRef, name: 'platform', description: 'Infrastructure work' })
    expect(retried.project.name).toBe('platform')
    await expect(ctx.agentTeam.updateProject({ requestId: requestId('rename'), workspaceId: alpha, projectRef: created.project.projectRef, name: 'other', description: 'Infrastructure work' })).rejects.toThrow(/was reused with a different operation or payload/)

    const view = await ctx.agentTeam.view({ workspaceId: alpha, topLevelOnly: true, limit: 10 })
    expect(view.projects.find(project => project.projectRef === created.project.projectRef)?.name).toBe('platform')

    // A cold replay accepts the update record and reproduces the projection.
    const replayed = ledgerAtBoot(facility)
    expect(() => replayed.validate()).not.toThrow()
    const replayView = replayed.view({ workspaceId: alpha, topLevelOnly: true })
    expect(replayView.projects.find(project => project.projectRef === created.project.projectRef)).toMatchObject({ name: 'platform', description: 'Infrastructure work' })

    // Blank display facts and unknown refs are rejected before any record lands;
    // clearing the description is a legal edit, matching optional creation.
    await expect(ctx.agentTeam.updateProject({ requestId: requestId('blank-name'), workspaceId: alpha, projectRef: created.project.projectRef, name: '   ', description: 'x' })).rejects.toThrow(/name must not be empty/)
    await expect(ctx.agentTeam.updateProject({ requestId: requestId('unknown-ref'), workspaceId: alpha, projectRef: 'project:missing' as AgentTeamProjectRef, name: 'x', description: 'y' })).rejects.toThrow(/unknown Project ref/)
    const cleared = await ctx.agentTeam.updateProject({ requestId: requestId('clear-description'), workspaceId: alpha, projectRef: created.project.projectRef, name: 'platform', description: '' })
    expect(cleared.project.description).toBe('')
    const replayedCleared = ledgerAtBoot(facility)
    expect(() => replayedCleared.validate()).not.toThrow()
    expect(replayedCleared.view({ workspaceId: alpha, topLevelOnly: true }).projects.find(project => project.projectRef === created.project.projectRef)).toMatchObject({ name: 'platform', description: '' })
  })

  it('creates a Project with an empty description and no initial Members', async () => {
    const { ctx } = await harness()
    const created = await ctx.agentTeam.createProject({ requestId: requestId('bare-project'), workspaceId: alpha, name: 'ops', description: '' })
    expect(created.project.description).toBe('')
    expect(created.memberIds).toEqual([])
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('edits Member facts with handle uniqueness, model pinning, and replay validation', async () => {
    const { ctx, facility } = await harness()
    const created = await ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const builder = await seedMember(ctx, created.project.projectRef, 'builder')
    const reviewer = await seedMember(ctx, created.project.projectRef, 'reviewer')

    // One durable edit renames the handle, updates the description, and pins
    // a per-Member model while identity and memory paths stay untouched.
    const edited = await ctx.agentTeam.updateMember({ requestId: requestId('edit-builder'), memberId: builder.status.member.memberId, handle: 'architect', description: 'System design owner', model: { provider: 'mock', model: 'pinned' } })
    expect(edited.status.member.handle).toBe('architect')
    expect(edited.status.member.model).toEqual({ provider: 'mock', model: 'pinned' })
    expect(edited.status.member.presetId).toBe(builder.status.member.presetId)
    expect(edited.status.member.sessionId).toBe(builder.status.member.sessionId)
    expect(edited.status.member.privateMemoryPath).toBe(builder.status.member.privateMemoryPath)

    // Handle uniqueness covers every other live Member, case-insensitively;
    // keeping one's own handle is not a collision.
    await expect(ctx.agentTeam.updateMember({ requestId: requestId('collide'), memberId: reviewer.status.member.memberId, handle: 'ARCHITECT', description: 'x' })).rejects.toThrow(/is already active in Workspace/)
    const kept = await ctx.agentTeam.updateMember({ requestId: requestId('keep-handle'), memberId: builder.status.member.memberId, handle: 'architect', description: 'Designs systems' })
    expect(kept.status.member.description).toBe('Designs systems')

    // An absent model clears any override back to Host-default inheritance.
    const cleared = await ctx.agentTeam.updateMember({ requestId: requestId('clear-model'), memberId: builder.status.member.memberId, handle: 'architect', description: 'Designs systems', model: null })
    expect(cleared.status.member.model).toBeUndefined()

    // Retry semantics mirror every other op: same payload replays, drift collides.
    const retried = await ctx.agentTeam.updateMember({ requestId: requestId('clear-model'), memberId: builder.status.member.memberId, handle: 'architect', description: 'Designs systems', model: null })
    expect(retried.status.member.model).toBeUndefined()
    await expect(ctx.agentTeam.updateMember({ requestId: requestId('clear-model'), memberId: builder.status.member.memberId, handle: 'architect', description: 'Changed after commit' })).rejects.toThrow(/was reused with a different operation or payload/)
    // Clearing the description is a legal edit, matching optional creation.
    const clearedDescription = await ctx.agentTeam.updateMember({ requestId: requestId('clear-description'), memberId: builder.status.member.memberId, handle: 'architect', description: '' })
    expect(clearedDescription.status.member.description).toBe('')

    // A pinned reasoning effort rides the model selection and clears with it.
    const pinned = await ctx.agentTeam.updateMember({ requestId: requestId('pin-effort'), memberId: builder.status.member.memberId, handle: 'architect', description: 'Designs systems', model: { provider: 'mock', model: 'pinned', reasoningEffort: 'high' as ReasoningEffortId } })
    expect(pinned.status.member.model).toEqual({ provider: 'mock', model: 'pinned', reasoningEffort: 'high' })
    // A cold replay must preserve a selected effort; this is the path used by
    // Host restart before any Member can be activated again.
    const replayedWithEffort = ledgerAtBoot(facility)
    expect(() => replayedWithEffort.validate()).not.toThrow()
    expect(replayedWithEffort.getMember(builder.status.member.memberId)?.model).toEqual({ provider: 'mock', model: 'pinned', reasoningEffort: 'high' })
    const unpinned = await ctx.agentTeam.updateMember({ requestId: requestId('unpin-effort'), memberId: builder.status.member.memberId, handle: 'architect', description: 'Designs systems', model: null })
    expect(unpinned.status.member.model).toBeUndefined()

    // A removed Member freezes against further edits, including its old handle.
    await ctx.agentTeam.removeMember({ requestId: requestId('remove-reviewer'), memberId: reviewer.status.member.memberId })
    await expect(ctx.agentTeam.updateMember({ requestId: requestId('edit-inactive'), memberId: reviewer.status.member.memberId, handle: 'reviewer2', description: 'x' })).rejects.toThrow(/is inactive and can no longer be edited/)

    const replayed = ledgerAtBoot(facility)
    expect(() => replayed.validate()).not.toThrow()
    const stored = replayed.listMembers().find(member => member.memberId === builder.status.member.memberId)
    expect(stored).toMatchObject({ handle: 'architect', description: 'Designs systems' })
    expect(stored?.model).toBeUndefined()
    expect(replayed.listMembers().find(member => member.memberId === reviewer.status.member.memberId)?.state).toBe('inactive')
  })

  it('carries Member capabilities through lifecycle operations, edits, replay, and Host restart', async () => {
    const { ctx, facility } = await harness()
    const owner = await installOwnerToolGateway(ctx)
    const created = await ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const capabilities = {
      tools: { allow: ['bash', 'read', 'web-search'] },
      skills: { allow: ['code-review'] },
    } as const
    const added = await ctx.agentTeam.addMember({
      requestId: requestId('capabilities-add'), workspaceId: alpha, handle: 'builder', description: 'Builds changes',
      presetId: 'team-member', projectRefs: [created.project.projectRef], capabilities,
    })
    const memberId = added.status.member.memberId
    expect(added.status.member.capabilities).toEqual(capabilities)
    // Creation mints the unified authority: the tools allow is the creation
    // filter, not a second writable surface beside the selection.
    expect(added.status.member.toolSelection).toEqual({ authority: 'unified', version: 1, grants: [], legacyGrants: [] })

    // This empty-baseline fixture offers no selectable row, so the current
    // authority answers through the real Gateway with an unchanged empty intent.
    const read = await owner.read(memberId)
    expect(read.saved.version).toBe(1)
    const unchanged = await owner.submit({ requestId: requestId('empty-authority'), memberId,
      expectedSelectionVersion: read.saved.version, intent: { kind: 'replace', selected: [] } })
    expect(unchanged).toMatchObject({ kind: 'unchanged', selectionVersion: 1 })

    // The old tools writer no longer takes effect: a clearing write is refused
    // and appends nothing at all.
    const table = facility.get('agent_team')!.table('operations')
    const beforeOldWrite = table.size
    await expect(ctx.agentTeam.updateMember({ requestId: requestId('clear-tools-old-writer'), memberId,
      handle: 'builder', description: 'Still builds', capabilities: null }))
      .rejects.toMatchObject({ refusal: 'tool-selection-required' })
    expect(table.size).toBe(beforeOldWrite)

    // Skills keep their own partial-update path: echo tools byte-for-byte,
    // never mutate them.
    const skillsCleared = await ctx.agentTeam.updateMember({ requestId: requestId('clear-skills'), memberId,
      handle: 'builder', description: 'Still builds', capabilities: { tools: capabilities.tools } })
    expect(skillsCleared.status.member.capabilities).toEqual({ tools: capabilities.tools })
    const skillsPinned = await ctx.agentTeam.updateMember({ requestId: requestId('pin-skills'), memberId,
      handle: 'builder', description: 'Still builds',
      capabilities: { tools: capabilities.tools, skills: { allow: ['code-review'] } } })
    expect(skillsPinned.status.member.capabilities).toEqual(capabilities)
    await expect(ctx.agentTeam.updateMember({ requestId: requestId('blank-skill'), memberId,
      handle: 'builder', description: 'Still builds',
      capabilities: { tools: capabilities.tools, skills: { allow: ['   '] } } })).rejects.toThrow(/must not be empty/)

    // An unknown creation allow name stays a replayable creation filter: it
    // grants nothing and warns about nothing.
    const hostile = await ctx.agentTeam.addMember({
      requestId: requestId('drift-add'), workspaceId: alpha, handle: 'drift', description: 'Old ledger entry',
      presetId: 'team-member', projectRefs: [], capabilities: { tools: { allow: ['tool-renamed-away'] } },
    })
    expect(hostile.status.member.capabilities).toEqual({ tools: { allow: ['tool-renamed-away'] } })
    expect(hostile.status.member.toolSelection).toMatchObject({ authority: 'unified', version: 1, grants: [] })
    expect(hostile.status.capabilityWarnings).toBeUndefined()

    // capabilities is durable intent: suspend/resume carries it verbatim
    const suspended = await ctx.agentTeam.suspendMember({ requestId: requestId('f-a-suspend'), memberId })
    expect(suspended.status.member.capabilities).toEqual(capabilities)
    const resumed = await ctx.agentTeam.resumeMember({ requestId: requestId('f-a-resume'), memberId })
    expect(resumed.status.member.capabilities).toEqual(capabilities)

    const cold = ledgerAtBoot(facility)
    expect(() => cold.validate()).not.toThrow()
    expect(cold.getMember(memberId)).toMatchObject({ capabilities, toolSelection: {
      authority: 'unified', version: 1, grants: [], legacyGrants: [],
    } })
    expect(cold.getMember(hostile.status.member.memberId)?.capabilities).toEqual({ tools: { allow: ['tool-renamed-away'] } })

    // Host restart: the durable intent replays unchanged, warnings still absent.
    const records = [...facility.get('agent_team')!.table('operations').entries()] as Array<[string, unknown]>
    const revived = await harness(storedPool(records))
    const restored = revived.ctx.agentTeam.membersForClient({ workspaceId: alpha }).find(status => status.member.memberId === memberId)
    expect(restored?.member.capabilities).toEqual(capabilities)
    expect(restored?.capabilityWarnings).toBeUndefined()
    expect(() => ledgerAtBoot(revived.facility).validate()).not.toThrow()
  })
})

describe('AgentTeam updateMember is a partial update (issue #43 #10)', () => {
  it('keeps an omitted override, clears on null, and updates on an explicit value', async () => {
    const { ctx } = await harness()
    const added = await ctx.agentTeam.addMember({
      requestId: requestId('partial-add'), workspaceId: alpha, handle: 'builder', description: 'Builds',
      presetId: 'team-member', projectRefs: [],
      model: { provider: 'mock', model: 'pinned' },
      capabilities: { skills: { allow: ['alpha'] } },
    })
    const memberId = added.status.member.memberId

    // Omitted fields keep what the Member has; only the handle changes.
    const handleOnly = await ctx.agentTeam.updateMember({
      requestId: requestId('partial-handle'), memberId, handle: 'architect', description: 'Builds',
    })
    expect(handleOnly.status.member.handle).toBe('architect')
    expect(handleOnly.status.member.model).toEqual({ provider: 'mock', model: 'pinned' })
    expect(handleOnly.status.member.capabilities).toEqual({ skills: { allow: ['alpha'] } })

    // An explicit value replaces the override.
    const replaced = await ctx.agentTeam.updateMember({
      requestId: requestId('partial-replace'), memberId, handle: 'architect', description: 'Builds',
      model: { provider: 'mock', model: 'other' },
    })
    expect(replaced.status.member.model).toEqual({ provider: 'mock', model: 'other' })
    expect(replaced.status.member.capabilities).toEqual({ skills: { allow: ['alpha'] } })

    // Explicit null clears only the named field.
    const cleared = await ctx.agentTeam.updateMember({
      requestId: requestId('partial-clear'), memberId, handle: 'architect', description: 'Builds',
      model: null,
    })
    expect(cleared.status.member.model).toBeUndefined()
    expect(cleared.status.member.capabilities).toEqual({ skills: { allow: ['alpha'] } })
  })
})
