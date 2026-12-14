import { originSessionFor } from './helpers/member-session.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { bootMemberHarness, requestId, type MemberBootResult } from './helpers/member-boot.ts'
import { state as rowState } from './helpers/optional-row-state.mjs'
import AgentTeam from '../src/index.ts'
import { AgentTeamLedger, agentTeamHumanActor, AgentTeamToolCapabilityWriteRefusedError } from '../src/ledger.ts'
import { observerFor } from '../src/tool-source-observation.ts'
import type { StoredAgentTeamMember, AgentTeamAgentMember, AgentTeamMemberId, AgentTeamToolSelectionVersion } from '../src/types.ts'
import { storedMember } from '../src/types/entities.ts'

const harnesses: MemberBootResult[] = []
afterEach(async () => { for (const harness of harnesses.splice(0)) await harness.dispose() })
const version = (value: number): AgentTeamToolSelectionVersion => value as AgentTeamToolSelectionVersion

function owner(ctx: Context) {
  const signal = new AbortController().signal
  return ctx.extend({ invocation: {
    request: { namespace: 'agentTeam', method: 'submitMemberToolSelection', args: {} }, service: 'agentTeam', signal,
    peer: { id: 'tool-orchestration-owner', ctx, principal: { kind: 'owner' }, signal, interactions: 'none', dispose: async () => {} },
    async * uplink() {},
  } }).agentTeam
}

async function customPreset(harness: MemberBootResult, id: string): Promise<() => Promise<void>> {
  return harness.ctx.agentPresets.register({ id, plugins: [
    { id: 'member-context', name: '@contexera/dsh-agent-team/member-context' },
    { id: 'member-time-context', name: '@contexera/dsh-agent-team/member-time-context' },
    { id: 'team-tools', name: '@contexera/dsh-agent-team/tools' },
    { id: 'baseline-row', name: pathToFileURL(resolve('packages/agent-team/tests/helpers/optional-row-fixture.mjs')).href },
  ] })
}

async function waitApplied(team: ReturnType<typeof owner>, memberId: AgentTeamMemberId, selectionVersion: number): Promise<void> {
  await vi.waitFor(async () => {
    const options = await team.memberToolOptions({ memberId })
    expect(options.saved.version).toBe(selectionVersion)
    expect(options.application.kind).toBe('applied')
  })
}

describe('Member tool creation and startup orchestration', () => {
  it('creates from exact Loader baseline facts and revokes the actual live tool under unified authority', async () => {
    const harness = await bootMemberHarness()
    harnesses.push(harness)
    const unregister = await customPreset(harness, 'orchestration-preset')
    try {
      rowState.calls.length = 0
      const added = await harness.ctx.agentTeam.addMember({ requestId: requestId('orchestration-create'), workspaceId: harness.workspaceId,
        handle: 'orchestration-create', description: '', presetId: 'orchestration-preset', projectRefs: [],
        capabilities: { tools: { allow: ['optional_probe'] } } })
      const memberId = added.status.member.memberId
      const selection = added.status.member.toolSelection
      if (selection?.authority !== 'unified') throw new Error('creation did not establish unified authority')
      expect(selection.grants).toHaveLength(1)
      expect(selection.grants[0]).toMatchObject({ name: 'optional_probe',
        sourceIdentity: { kind: 'baseline', presetId: 'orchestration-preset', pluginEntryId: 'baseline-row' } })
      expect(selection.grants.some(grant => grant.name === 'working_directory')).toBe(false)
      const agent = harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, added.status.member))!
      const team = owner(harness.ctx)
      await waitApplied(team, memberId, 1)
      const before = await agent.ctx.tools.execute({ callId: 'orchestration-before' as never, name: 'optional_probe', arguments: {}, agent,
        signal: new AbortController().signal })
      expect(before.isError).toBe(false)
      const saved = await team.submitMemberToolSelection({ requestId: requestId('orchestration-revoke'), memberId,
        expectedSelectionVersion: version(1), intent: { kind: 'replace', selected: [] } })
      expect(saved.kind).toBe('accepted')
      await waitApplied(team, memberId, 2)
      const after = await agent.ctx.tools.execute({ callId: 'orchestration-after' as never, name: 'optional_probe', arguments: {}, agent,
        signal: new AbortController().signal })
      expect(after.isError).toBe(true)
      expect((await team.memberToolOptions({ memberId })).effective).toEqual({ kind: 'known', grants: [] })
    } finally { await unregister() }
  })

  it('publishes the exact baseline proof for restore-default and mints the ref it persists', async () => {
    const harness = await bootMemberHarness()
    harnesses.push(harness)
    const unregister = await customPreset(harness, 'restore-proof-preset')
    try {
      const added = await harness.ctx.agentTeam.addMember({ requestId: requestId('restore-proof-create'), workspaceId: harness.workspaceId,
        handle: 'restore-proof-create', description: '', presetId: 'restore-proof-preset', projectRefs: [],
        capabilities: { tools: { allow: ['optional_probe'] } } })
      const memberId = added.status.member.memberId
      const agent = harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, added.status.member))!
      const team = owner(harness.ctx)
      await waitApplied(team, memberId, 1)
      expect((await team.submitMemberToolSelection({ requestId: requestId('restore-proof-clear'), memberId,
        expectedSelectionVersion: version(1), intent: { kind: 'replace', selected: [] } })).kind).toBe('accepted')
      await waitApplied(team, memberId, 2)
      const read = await team.memberToolOptions({ memberId })
      const baselineTokens = read.options.flatMap(option => option.kind === 'selectable' && option.baselineDefault ? [option.token] : [])
      const restored = await team.submitMemberToolSelection({ requestId: requestId('restore-proof-submit'), memberId,
        expectedSelectionVersion: version(2), intent: { kind: 'restore-baseline-defaults',
          catalogRevision: read.catalogRevision, baselineTokens } })
      expect(restored.kind).toBe('accepted')
      await waitApplied(team, memberId, 3)
      const options = await team.memberToolOptions({ memberId })
      if (options.saved.authority !== 'unified') throw new Error('restore lost unified authority')
      // A baseline ref is declarative, never durable: the first time a default
      // enters the selection it is minted fresh, and only a later restore that
      // already holds that same grant keeps the ref it has.
      expect(options.saved.grants.map(grant => grant.name).sort()).toEqual(['optional_extra', 'optional_probe'])
      expect(options.saved.grants.every(grant => /^tool-grant:[0-9a-f-]{36}$/.test(grant.grantRef))).toBe(true)
      const minted = options.saved.grants.map(grant => grant.grantRef).sort()
      const reread = await team.memberToolOptions({ memberId })
      const again = await team.submitMemberToolSelection({ requestId: requestId('restore-proof-again'), memberId,
        expectedSelectionVersion: version(3), intent: { kind: 'restore-baseline-defaults',
          catalogRevision: reread.catalogRevision,
          baselineTokens: reread.options.flatMap(option => option.kind === 'selectable' && option.baselineDefault ? [option.token] : []) } })
      // A second restore of grants this Member already holds changes nothing,
      // so the refs it minted above are the ones that stay.
      expect(again.kind).toBe('unchanged')
      const stable = await team.memberToolOptions({ memberId })
      if (stable.saved.authority !== 'unified') throw new Error('restore lost unified authority')
      expect(stable.saved.grants.map(grant => grant.grantRef).sort()).toEqual(minted)
      expect((await agent.ctx.tools.execute({ callId: 'restore-proof-call' as never, name: 'optional_probe', arguments: {}, agent,
        signal: new AbortController().signal })).isError).toBe(false)
      // Dropping the defaults and restoring them again mints once more instead
      // of re-registering the refs the first restore wrote: the ledger holds
      // each of them exactly once.
      const cleared = await team.submitMemberToolSelection({ requestId: requestId('restore-proof-clear-again'), memberId,
        expectedSelectionVersion: version(3), intent: { kind: 'replace', selected: [] } })
      expect(cleared.kind).toBe('accepted')
      await waitApplied(team, memberId, 4)
      const afterClear = await team.memberToolOptions({ memberId })
      const rerestored = await team.submitMemberToolSelection({ requestId: requestId('restore-proof-twice'), memberId,
        expectedSelectionVersion: version(4), intent: { kind: 'restore-baseline-defaults',
          catalogRevision: afterClear.catalogRevision,
          baselineTokens: afterClear.options.flatMap(option => option.kind === 'selectable' && option.baselineDefault ? [option.token] : []) } })
      expect(rerestored.kind).toBe('accepted')
      await waitApplied(team, memberId, 5)
      const reregistered = await team.memberToolOptions({ memberId })
      if (reregistered.saved.authority !== 'unified') throw new Error('restore lost unified authority')
      expect(reregistered.saved.grants.map(grant => grant.grantRef).sort()).not.toEqual(minted)
      expect(() => (harness.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger().validate()).not.toThrow()
    } finally { await unregister() }
  })

  it('replays a startup adoption without appending again and keeps the adopted baseline callable', async () => {
    const harness = await bootMemberHarness()
    harnesses.push(harness)
    await customPreset(harness, 'startup-adoption-preset')
    const host = harness.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }
    const ledger = host.requireLedger()
    const presetId = 'startup-adoption-preset'
    await using lease = await harness.ctx.agentPresets.acquireScope(presetId)
    const definitions = harness.ctx.tools.schemas(lease.key).flatMap(({ name }) => {
      const definition = harness.ctx.tools.get(name, lease.key)
      if (definition === undefined || name !== 'optional_probe' || definition === harness.ctx.tools.get(name)) return []
      const record = observerFor()?.sourceOf(definition)
      return record?.scope === lease.key && record.entryId !== undefined ? [{ name, definition, entryId: record.entryId }] : []
    })
    const adoptedRow = definitions[0]
    if (adoptedRow === undefined) throw new Error('team-member preset exposed no observed manageable baseline row')
    const declarationDigest = (await import('../src/tool-adoption-resolver.ts')).declarationDigestOf(adoptedRow.definition)
    const member: StoredAgentTeamMember = storedMember({
      memberId: 'member:startup-adoption' as AgentTeamMemberId, workspaceId: harness.workspaceId, handle: 'startup-adoption', description: '', presetId,
      privateMemoryPath: '/test/startup-adoption', state: 'enabled', capabilities: { tools: { allow: [adoptedRow.name] } },
    }, 'startup-adoption-session' as never)
    await ledger.addMember({ requestId: requestId('startup-adoption-add'), actor: agentTeamHumanActor(), member, sessionId: member.sessionId,
      workspaceId: member.workspaceId, handle: member.handle, description: '', presetId, projectRefs: [] })
    const operations = () => [...harness.storageDomain.get('agent_team')!.table('operations').entries()]
      .map(([, operation]) => operation as { readonly kind: string; readonly data?: { readonly binding?: { readonly memberId?: string } } })
    const recordsBefore = operations().length
    const appended = (kind: string) => operations().slice(recordsBefore).filter(record => record.kind === kind)
    await harness.teamFiber.dispose()
    const firstFiber = await harness.ctx.plugin(AgentTeam)
    const afterFirst = (harness.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger().status().sequence
    // This startup appends the tool adoption it always did, plus the durable
    // Binding this slice adopts for a Member that has none. This Member's Session
    // was never persisted, so the adoption came through the mount-success path;
    // the upgrade path is the one the next assertion guards.
    expect(appended('team/member-tool-adopted'), 'the startup adoption is appended once').toHaveLength(1)
    expect(appended('team/member-binding-created'), 'and the missing Binding is adopted once').toHaveLength(1)
    expect(appended('team/member-binding-created').map(record => record.data?.binding?.memberId),
      'the adopted Binding names this Member').toEqual([member.memberId])
    const firstMember = harness.ctx.agentTeam.members().find(status => status.member.memberId === member.memberId)!.member
    expect(firstMember.toolSelection).toMatchObject({ authority: 'unified', version: 1,
      grants: [{ grantRef: `tool-grant:baseline-${adoptedRow.name}`, name: adoptedRow.name, declarationDigest }] })
    await firstFiber.dispose()
    await harness.ctx.plugin(AgentTeam)
    const replayedLedger = (harness.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    // The adoption is once-only: this Member's Session is now persisted, so the
    // upgrade path finds the Binding this startup already committed and appends
    // nothing. (With that commit missing, this startup is the one that supplies it.)
    expect(replayedLedger.status().sequence, 'a later startup appends no second adoption').toBe(afterFirst)
    expect(replayedLedger.getMember(member.memberId)!.toolSelection).toEqual(firstMember.toolSelection)
  })

  it('appends no adoption when Host shutdown begins while startup baseline acquisition waits', async () => {
    const harness = await bootMemberHarness()
    harnesses.push(harness)
    await customPreset(harness, 'shutdown-adoption-preset')
    const host = harness.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }
    const ledger = host.requireLedger()
    const member: StoredAgentTeamMember = storedMember({
      memberId: 'member:shutdown-adoption' as AgentTeamMemberId, workspaceId: harness.workspaceId, handle: 'shutdown-adoption', description: '', presetId: 'shutdown-adoption-preset',
      privateMemoryPath: '/test/shutdown-adoption', state: 'enabled', capabilities: { tools: { allow: ['optional_probe'] } },
    }, 'shutdown-adoption-session' as never)
    await ledger.addMember({ requestId: requestId('shutdown-adoption-add'), actor: agentTeamHumanActor(), member, sessionId: member.sessionId,
      workspaceId: member.workspaceId, handle: member.handle, description: '', presetId: member.presetId, projectRefs: [] })
    const before = ledger.status().sequence
    await harness.teamFiber.dispose()
    const release = Promise.withResolvers<void>()
    harness.presets.holdAcquire = release.promise
    const booting = harness.ctx.plugin(AgentTeam)
    await vi.waitFor(() => expect(harness.presets.heldAcquires).toBe(1))
    const shutdown = harness.ctx.fiber.dispose()
    release.resolve()
    await Promise.allSettled([booting, shutdown])
    expect(ledger.status().sequence).toBe(before)
    expect(ledger.getMember(member.memberId)!.toolSelection).toBeUndefined()
  })

  it('rejects adoption when the old tools writer moved the resolved allow snapshot first', async () => {
    const harness = await bootMemberHarness()
    harnesses.push(harness)
    const host = harness.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }
    const ledger = host.requireLedger()
    const member = {
      memberId: 'member:adoption-fence-host' as AgentTeamMemberId, sessionId: 'adoption-fence-session' as never,
      workspaceId: harness.workspaceId, handle: 'adoption-fence-host', description: '', presetId: 'team-member',
      privateMemoryPath: '/test/adoption-fence-host', state: 'enabled' as const,
      capabilities: { tools: { allow: ['alpha', 'beta'] } },
    }
    await ledger.addMember({ requestId: requestId('adoption-fence-host-add'), actor: agentTeamHumanActor(), member, sessionId: member.sessionId,
      workspaceId: member.workspaceId, handle: member.handle, description: '', presetId: member.presetId, projectRefs: [] })
    const before = ledger.status().sequence
    await ledger.updateMember({ requestId: requestId('adoption-fence-host-old-write'), actor: agentTeamHumanActor(), memberId: member.memberId,
      handle: member.handle, description: '', capabilities: { tools: { allow: ['alpha'] } } })
    const afterOldWriter = ledger.status().sequence
    expect(afterOldWriter).toBe(before + 1)
    const staleGrant = { grantRef: 'tool-grant:beta' as never, name: 'beta', declarationDigest: 'b'.repeat(64),
      sourceIdentity: { kind: 'baseline' as const, presetId: 'team-member', pluginEntryId: 'row-beta' } }
    const adoption = await ledger.adoptMemberToolSelection({ requestId: requestId('adoption-fence-host-adopt'), actor: agentTeamHumanActor(),
      memberId: member.memberId, expectedSelectionVersion: version(0), allowSnapshot: ['alpha', 'beta'],
      baseline: { outcome: 'complete', grants: [staleGrant] }, grants: [staleGrant], legacyGrants: [] })
    expect(adoption.committed).toBe(false)
    expect(adoption.value.kind).toBe('conflict')
    expect(ledger.status().sequence).toBe(afterOldWriter)
    expect(ledger.getMember(member.memberId)!.toolSelection).toBeUndefined()
    const current = await ledger.adoptMemberToolSelection({ requestId: requestId('adoption-fence-host-current'), actor: agentTeamHumanActor(),
      memberId: member.memberId, expectedSelectionVersion: version(0), allowSnapshot: ['alpha'],
      baseline: { outcome: 'complete', grants: [] }, grants: [], legacyGrants: [] })
    expect(current.value.kind).toBe('adopted')
    await expect(ledger.updateMember({ requestId: requestId('adoption-fence-host-late-old'), actor: agentTeamHumanActor(), memberId: member.memberId,
      handle: member.handle, description: '', capabilities: { tools: { allow: ['alpha', 'beta'] } } }))
      .rejects.toThrow(AgentTeamToolCapabilityWriteRefusedError)
  })
})
