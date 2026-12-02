import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Group from '@deepseek-ai/cordis-plugin-group'
import Storage from '@deepseek-ai/dsh-storage'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import ToolRuntime, { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { pathToFileURL } from 'node:url'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import AgentTeam from '../src/index.ts'
import { AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import { ToolSourcePool, type ToolSourceRow } from '../src/tool-source-pool.ts'
import type { StoredAgentTeamMember, AgentTeamAgentMember, AgentTeamMemberId, AgentTeamToolSelectionVersion } from '../src/types.ts'
import { storedMember } from '../src/types/entities.ts'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import { provideAgentPresetStub, provideQuietTokenMeter } from './helpers/team-host-fixture.ts'
import { changeBaseline, nextChange } from './helpers/change-stream.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })
const alpha = WorkspaceId('workspace:alpha')

async function harness() {
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL('./').href
  await ctx.plugin(Loader)
  ctx.loader.builtins.group = Group
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  ctx.provide('workspaceRegistry', { get: () => undefined, list: () => [] })
  ctx.provide('agents', { create: async () => { throw new Error('unused') }, resume: async () => { throw new Error('unused') } })
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'mock', model: 'mock' }) })
  provideAgentPresetStub(ctx)
  ctx.provide('sessionPersistence', { list: async () => [] })
  provideQuietTokenMeter(ctx)
  await ctx.plugin(SessionProjectionRegistry)
  const fiber = await ctx.plugin(AgentTeam)
  cleanups.push(async () => { await fiber.dispose(); await facility.closeAll(); await ctx.fiber.dispose() })
  return ctx
}

const requestId = (value: string) => value as never
const version = (value: number): AgentTeamToolSelectionVersion => value as AgentTeamToolSelectionVersion
function ledgerOf(team: AgentTeam): AgentTeamLedger {
  return (team as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
}
async function legacyMember(team: AgentTeam, label: string): Promise<AgentTeamAgentMember> {
  const ledger = ledgerOf(team)
  const member: StoredAgentTeamMember = storedMember({ memberId: `member:${label}` as AgentTeamMemberId, workspaceId: alpha, handle: label, description: '', presetId: 'team-member', privateMemoryPath: `/tmp/${label}`,
    state: 'enabled', capabilities: { tools: { allow: [] } } }, `session:${label}` as never)
  await ledger.addMember({ requestId: requestId(`add-${label}`), actor: agentTeamHumanActor(), member, sessionId: member.sessionId,
    workspaceId: alpha, handle: label, description: '', presetId: 'team-member', projectRefs: [] })
  return member
}

async function staysPendingAcrossMacrotask(promise: Promise<unknown>, ms = 15): Promise<boolean> {
  let settled = false
  void promise.then(() => { settled = true }, () => { settled = true })
  await new Promise(resolve => setTimeout(resolve, ms))
  return !settled
}

const row = (): ToolSourceRow => ({ id: 'epoch-row',
  name: pathToFileURL(new URL('./helpers/optional-row-fixture.mjs', import.meta.url).pathname).href })

describe('tool catalog change epoch', () => {
  it('isolates its epoch from projection waiters and coalesces to the latest value', async () => {
    const ctx = await harness()
    const team = ctx.agentTeam
    const pool = (team as unknown as { toolSourcePool: ToolSourcePool }).toolSourcePool
    const catalogBaseline = await changeBaseline(team, { kind: 'tool-catalog' })
    const projectionBaseline = await changeBaseline(team)
    // The Host publishes its approved source rows once during initialization,
    // so the first catalog epoch a reader observes is 1, not 0.
    expect(catalogBaseline.version).toBe(1)
    const catalog = nextChange(team, { kind: 'tool-catalog' })
    const scopeLess = nextChange(team)
    const workspace = nextChange(team, { kind: 'workspace', workspaceId: alpha })
    const presence = nextChange(team, { kind: 'presence', workspaceId: alpha })
    const project = nextChange(team, { kind: 'project', projectRef: 'project:catalog-unrelated' as never })
    const thread = nextChange(team, { kind: 'thread', threadRef: 'thread:catalog-unrelated' as never })
    await pool.publish(await pool.prepare([row()]))
    expect((await catalog).version).toBe(2)
    expect((await changeBaseline(team)).version).toBe(projectionBaseline.version)
    expect(await staysPendingAcrossMacrotask(scopeLess)).toBe(true)
    expect(await staysPendingAcrossMacrotask(workspace)).toBe(true)
    expect(await staysPendingAcrossMacrotask(presence)).toBe(true)
    expect(await staysPendingAcrossMacrotask(project)).toBe(true)
    expect(await staysPendingAcrossMacrotask(thread)).toBe(true)

    const controller = new AbortController()
    const iterator = team.changes({ scope: { kind: 'tool-catalog' } }, controller.signal)[Symbol.asyncIterator]()
    await iterator.next()
    await pool.publish(await pool.prepare([row()]))
    await pool.publish(await pool.prepare([row()]))
    expect(await iterator.next()).toMatchObject({ done: false, value: { version: 4 } })
    controller.abort()
    await iterator.return?.()
  })

  it('advances for committed adoption and replace, but not replay, unchanged, conflict, or rejection', async () => {
    const ctx = await harness()
    const team = ctx.agentTeam
    const ledger = ledgerOf(team)
    const member = await legacyMember(team, 'epoch-selection')
    const baseline = await changeBaseline(team, { kind: 'tool-catalog' })
    const invalidate = (team as unknown as { invalidateToolCatalog(): void }).invalidateToolCatalog.bind(team)
    const adoption = nextChange(team, { kind: 'tool-catalog' })
    const adopted = await ledger.adoptMemberToolSelection({ requestId: requestId('epoch-adopt'), actor: agentTeamHumanActor(),
      memberId: member.memberId, expectedSelectionVersion: version(0), allowSnapshot: [],
      baseline: { outcome: 'complete', grants: [] }, grants: [], legacyGrants: [] })
    expect(adopted.committed).toBe(true)
    invalidate()
    expect((await adoption).version).toBe(baseline.version + 1)
    const afterAdoption = await changeBaseline(team, { kind: 'tool-catalog' })
    const replay = await ledger.adoptMemberToolSelection({ requestId: requestId('epoch-adopt'), actor: agentTeamHumanActor(),
      memberId: member.memberId, expectedSelectionVersion: version(0), allowSnapshot: [],
      baseline: { outcome: 'complete', grants: [] }, grants: [], legacyGrants: [] })
    expect(replay.committed).toBe(false)
    expect((await changeBaseline(team, { kind: 'tool-catalog' })).version).toBe(afterAdoption.version)

    const stored = ledger.getMember(member.memberId)!
    if (stored.toolSelection?.authority !== 'unified') throw new Error('fixture did not adopt')
    const original = (team as unknown as { optionalTools: { resolveSubmission: (...args: unknown[]) => unknown } }).optionalTools.resolveSubmission
    const tools = (team as unknown as { optionalTools: { resolveSubmission: (...args: unknown[]) => unknown } }).optionalTools
    let resolutions = 0
    const epochGrant = { grantRef: 'tool-grant:epoch' as never, name: 'epoch_tool', declarationDigest: 'e'.repeat(64),
      sourceIdentity: { kind: 'global' as const, pluginEntryId: 'epoch-entry' } }
    tools.resolveSubmission = () => ({ kind: 'resolved',
      grants: resolutions++ === 0 ? [epochGrant] : ledger.getMember(member.memberId)!.toolSelection!.grants,
      legacyGrants: [] })
    try {
      const changed = nextChange(team, { kind: 'tool-catalog' })
      const result = await (team as unknown as { commitToolSelection(request: unknown): Promise<{ kind: string }> }).commitToolSelection({
        requestId: requestId('epoch-replace'), memberId: member.memberId, expectedSelectionVersion: stored.toolSelection.version,
        intent: { kind: 'replace', selected: [] },
      })
      expect(result.kind).toBe('accepted')
      expect((await changed).version).toBe(afterAdoption.version + 1)
      const afterReplace = await changeBaseline(team, { kind: 'tool-catalog' })
      const unchanged = await (team as unknown as { commitToolSelection(request: unknown): Promise<{ kind: string }> }).commitToolSelection({
        requestId: requestId('epoch-unchanged'), memberId: member.memberId, expectedSelectionVersion: version(stored.toolSelection.version + 1),
        intent: { kind: 'replace', selected: [] },
      })
      expect(unchanged.kind).toBe('unchanged')
      const conflict = await (team as unknown as { commitToolSelection(request: unknown): Promise<{ kind: string }> }).commitToolSelection({
        requestId: requestId('epoch-replace'), memberId: member.memberId, expectedSelectionVersion: version(stored.toolSelection.version + 1),
        intent: { kind: 'replace', selected: [{ kind: 'retain', grantRef: epochGrant.grantRef }] },
      })
      expect(conflict.kind).toBe('conflict')
      const rejected = await (team as unknown as { commitToolSelection(request: unknown): Promise<{ kind: string }> }).commitToolSelection({
        requestId: requestId('epoch-rejected'), memberId: member.memberId, expectedSelectionVersion: version(0),
        intent: { kind: 'replace', selected: [] },
      })
      expect(rejected.kind).toBe('rejected')
      expect((await changeBaseline(team, { kind: 'tool-catalog' })).version).toBe(afterReplace.version)
    } finally { tools.resolveSubmission = original }
  })

  it('rejects a catalog scope carrying any ref or catalog payload', async () => {
    const ctx = await harness()
    await expect(changeBaseline(ctx.agentTeam, { kind: 'tool-catalog', workspaceId: alpha } as never)).rejects.toThrow(/accepts no ref or payload/)
    await expect(changeBaseline(ctx.agentTeam, { kind: 'tool-catalog', options: [] } as never)).rejects.toThrow(/accepts no ref or payload/)
  })

  it('advances only after publish or a real global definition add/remove/replacement', async () => {
    const ctx = await harness()
    const team = ctx.agentTeam
    const pool = (team as unknown as { toolSourcePool: ToolSourcePool }).toolSourcePool
    const baseline = await changeBaseline(team, { kind: 'tool-catalog' })
    const prepared = await pool.prepare([row()])
    expect((await changeBaseline(team, { kind: 'tool-catalog' })).version).toBe(baseline.version)
    await pool.discardDraft()
    expect((await changeBaseline(team, { kind: 'tool-catalog' })).version).toBe(baseline.version)
    const published = nextChange(team, { kind: 'tool-catalog' })
    await pool.publish(await pool.prepare([row()]))
    expect((await published).version).toBe(baseline.version + 1)
    const poolRemoved = nextChange(team, { kind: 'tool-catalog' })
    await pool.dispose()
    expect((await poolRemoved).version).toBe(baseline.version + 2)

    const first = defineContentToolFixture({ name: 'epoch_global', description: 'epoch', parameters: {},
      execute: async () => [{ type: 'text', text: 'ok' }] })
    const added = nextChange(team, { kind: 'tool-catalog' })
    const offFirst = ctx.tools.register(first)
    expect((await added).version).toBe(baseline.version + 3)
    const removed = nextChange(team, { kind: 'tool-catalog' })
    offFirst()
    expect((await removed).version).toBe(baseline.version + 4)
    const replacement = defineContentToolFixture({ name: 'epoch_global', description: 'replacement', parameters: {},
      execute: async () => [{ type: 'text', text: 'replacement' }] })
    const replaced = nextChange(team, { kind: 'tool-catalog' })
    const offReplacement = ctx.tools.register(replacement)
    expect((await replaced).version).toBe(baseline.version + 5)
    offReplacement()
  })
})
