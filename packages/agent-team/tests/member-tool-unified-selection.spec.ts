import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import type { StoredAgentTeamMember,
  AgentTeamAgentMember,
  AgentTeamBaselineResolution,
  AgentTeamLegacyToolGrant,
  AgentTeamMemberId,
  AgentTeamRequestId,
  AgentTeamToolGrantRef,
  AgentTeamToolSelectionToken,
  AgentTeamToolSelectionVersion,
  AgentTeamUnifiedToolGrant,
  AgentTeamUnifiedToolSelection,
} from '../src/types.ts'
import { storedMember } from '../src/types/entities.ts'
import type { AgentTeamUnifiedToolSelectionResolution } from '../src/types/tool-selection.ts'

const cleanups: Array<() => Promise<void>> = []
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId
const version = (value: number): AgentTeamToolSelectionVersion => value as AgentTeamToolSelectionVersion
const token = (value: string): AgentTeamToolSelectionToken => value as AgentTeamToolSelectionToken
const human = agentTeamHumanActor()

const baselineGrant: AgentTeamUnifiedToolGrant = {
  grantRef: 'tool-grant:bash' as AgentTeamToolGrantRef, name: 'bash', declarationDigest: 'a'.repeat(64),
  sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'entry-bash' },
}
const adoptedLegacy: AgentTeamLegacyToolGrant = {
  grantRef: 'tool-grant:lost' as AgentTeamToolGrantRef, name: 'lost_tool', declarationDigest: 'b'.repeat(64),
}
const poolGrant: AgentTeamUnifiedToolGrant = {
  grantRef: 'tool-grant:todo' as AgentTeamToolGrantRef, name: 'todo_write', declarationDigest: 'c'.repeat(64),
  sourceIdentity: { kind: 'pool', rowId: 'official-tool-todo' },
}
const completeBaseline: AgentTeamBaselineResolution = {
  outcome: 'complete',
  grants: [{
    grantRef: baselineGrant.grantRef, name: baselineGrant.name, declarationDigest: baselineGrant.declarationDigest,
    sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'entry-bash' },
  }],
}

async function boot(): Promise<{ ledger: AgentTeamLedger; table: never; member: AgentTeamAgentMember }> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  const pool = new MemoryMediaPool()
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  const domain = await facility.open(agentTeamDomainSpec)
  cleanups.push(async () => { await facility.closeAll(); await ctx.fiber.dispose() })
  const table = domain.table('operations')
  const ledger = new AgentTeamLedger(table)
  await ledger.initialize()
  const member: StoredAgentTeamMember = storedMember({
    memberId: 'member:unified' as AgentTeamMemberId,
    workspaceId: WorkspaceId('unified-workspace'),
    handle: 'unified', description: 'A unified reader', presetId: 'team-member',
    privateMemoryPath: '/test/unified-member', state: 'enabled',
    model: { provider: 'mock', model: 'unchanged-model' },
    capabilities: { tools: { allow: ['bash'] }, skills: { allow: ['codebase-design'] } },
  }, SessionId('unified-session'))
  await ledger.addMember({ requestId: requestId('unified-add'), actor: human, member, sessionId: member.sessionId,
    workspaceId: member.workspaceId, handle: member.handle, description: member.description,
    presetId: member.presetId, projectRefs: [] })
  const adopted = await ledger.adoptMemberToolSelection({
    requestId: requestId('unified-adopt'), actor: human, memberId: member.memberId,
    expectedSelectionVersion: version(0), allowSnapshot: ['bash'], baseline: completeBaseline,
    grants: [baselineGrant], legacyGrants: [adoptedLegacy],
  })
  if (adopted.value.kind !== 'adopted') throw new Error('fixture failed to adopt')
  return { ledger, table: table as never, member }
}

const unifiedOf = (ledger: AgentTeamLedger, memberId: AgentTeamMemberId): AgentTeamUnifiedToolSelection => {
  const selection = ledger.getMember(memberId)!.toolSelection
  if (selection?.authority !== 'unified') throw new Error('fixture is not unified')
  return selection
}
const replaceIntent = (selected: readonly { readonly kind: 'retain'; readonly grantRef: AgentTeamToolGrantRef }[] = []) =>
  ({ kind: 'replace' as const, selected })
const resolved = (grants: readonly AgentTeamUnifiedToolGrant[], legacyGrants: readonly AgentTeamLegacyToolGrant[]): AgentTeamUnifiedToolSelectionResolution =>
  ({ kind: 'resolved', grants, legacyGrants })

afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

describe('a re-granted tool ref never lands twice', () => {
  it('refuses a grant whose ref an earlier operation already persisted, and appends nothing', async () => {
    const { ledger, member } = await boot()
    const first = await ledger.replaceUnifiedToolSelection({
      requestId: requestId('regrant-keep'), memberId: member.memberId, actor: human,
      expectedSelectionVersion: version(1), intent: replaceIntent(),
      resolve: () => resolved([baselineGrant, poolGrant], []),
    })
    if (first.value.kind !== 'accepted') throw new Error('fixture failed to write the first selection')
    // The user removes the tool: the next version keeps only the baseline.
    const removed = await ledger.replaceUnifiedToolSelection({
      requestId: requestId('regrant-drop'), memberId: member.memberId, actor: human,
      expectedSelectionVersion: version(2), intent: replaceIntent([{ kind: 'retain', grantRef: baselineGrant.grantRef }]),
      resolve: () => resolved([baselineGrant], []),
    })
    if (removed.value.kind !== 'accepted') throw new Error('fixture failed to drop the tool')
    const sequence = ledger.status().sequence
    // Adding it back hands the ledger the ref the earlier version already burned: refuse, do not append.
    const again = await ledger.replaceUnifiedToolSelection({
      requestId: requestId('regrant-again'), memberId: member.memberId, actor: human,
      expectedSelectionVersion: version(3), intent: replaceIntent([{ kind: 'retain', grantRef: baselineGrant.grantRef }]),
      resolve: () => resolved([baselineGrant, poolGrant], []),
    })
    expect(again.value).toEqual({ kind: 'rejected', reason: 'invalid-request' })
    expect(ledger.status().sequence).toBe(sequence)
    expect(() => ledger.validate()).not.toThrow()
  })
})

describe('unified tool selection replacement', () => {
  it('mints a new grant and keeps the adopted legacy intent in one version', async () => {
    const { ledger, member } = await boot()
    const before = ledger.status()
    const outcome = await ledger.replaceUnifiedToolSelection({
      requestId: requestId('replace-keep'), memberId: member.memberId, actor: human,
      expectedSelectionVersion: version(1), intent: replaceIntent(),
      resolve: () => resolved([baselineGrant, poolGrant], [adoptedLegacy]),
    })
    expect(outcome.committed).toBe(true)
    expect(outcome.value.kind).toBe('accepted')
    const selection = unifiedOf(ledger, member.memberId)
    expect(selection.version).toBe(2)
    expect(selection.grants.map(grant => grant.name)).toEqual(['bash', 'todo_write'])
    expect(selection.legacyGrants.map(grant => grant.name)).toEqual(['lost_tool'])
    // The commit moves only the tool selection: model, skills and identity stay put.
    const stored = ledger.getMember(member.memberId)!
    expect(stored.model).toEqual(member.model)
    expect(stored.capabilities).toEqual(member.capabilities)
    expect(ledger.durableMemberSessionOf(stored)).toBe(ledger.durableMemberSessionOf(member))
    expect(ledger.status().sequence).toBe(before.sequence + 1)
    ledger.validate()
  })

  it('lets a plain replace remove adopted legacy intent explicitly', async () => {
    const { ledger, member } = await boot()
    const outcome = await ledger.replaceUnifiedToolSelection({
      requestId: requestId('replace-drop-legacy'), memberId: member.memberId, actor: human,
      expectedSelectionVersion: version(1), intent: replaceIntent(),
      resolve: () => resolved([baselineGrant], []),
    })
    expect(outcome.value.kind).toBe('accepted')
    const selection = unifiedOf(ledger, member.memberId)
    expect(selection.legacyGrants).toEqual([])
    expect(selection.grants.map(grant => grant.name)).toEqual(['bash'])
    ledger.validate()
  })

  it('replaces the whole manageable selection on restore-default and clears legacy intent', async () => {
    const { ledger, member } = await boot()
    const outcome = await ledger.replaceUnifiedToolSelection({
      requestId: requestId('restore-defaults'), memberId: member.memberId, actor: human,
      expectedSelectionVersion: version(1),
      intent: { kind: 'restore-baseline-defaults', catalogRevision: 'catalog:r1' as never, baselineTokens: [token('token:bash')] },
      // The resolver hands back the complete baseline; adopted legacy intent cannot survive it.
      resolve: () => resolved([baselineGrant], []),
    })
    expect(outcome.value.kind).toBe('accepted')
    const selection = unifiedOf(ledger, member.memberId)
    expect(selection.version).toBe(2)
    expect(selection.grants.map(grant => grant.name)).toEqual(['bash'])
    expect(selection.legacyGrants).toEqual([])
    ledger.validate()
  })

  it('appends nothing when the resolution fails, the version is stale or the payload is malformed', async () => {
    const { ledger, member } = await boot()
    const before = ledger.status()

    const rejected = await ledger.replaceUnifiedToolSelection({
      requestId: requestId('replace-rejected'), memberId: member.memberId, actor: human,
      expectedSelectionVersion: version(1), intent: replaceIntent(),
      resolve: () => ({ kind: 'rejected', reason: 'selection-expired' }),
    })
    expect(rejected.committed).toBe(false)
    expect(rejected.value).toEqual({ kind: 'rejected', reason: 'selection-expired' })

    const stale = await ledger.replaceUnifiedToolSelection({
      requestId: requestId('replace-stale'), memberId: member.memberId, actor: human,
      expectedSelectionVersion: version(0), intent: replaceIntent(),
      resolve: () => { throw new Error('a stale submission must not resolve fresh sources') },
    })
    expect(stale.committed).toBe(false)
    expect(stale.value).toEqual({ kind: 'rejected', reason: 'selection-expired' })

    const identityLess = { ...poolGrant, sourceIdentity: undefined } as unknown as AgentTeamUnifiedToolGrant
    const malformed = await ledger.replaceUnifiedToolSelection({
      requestId: requestId('replace-malformed'), memberId: member.memberId, actor: human,
      expectedSelectionVersion: version(1), intent: replaceIntent(),
      resolve: () => resolved([identityLess], []),
    })
    expect(malformed.committed).toBe(false)
    expect(malformed.value.kind).toBe('rejected')

    // A retained grant must be byte-identical to the entry it keeps.
    const rewritten = await ledger.replaceUnifiedToolSelection({
      requestId: requestId('replace-rewritten'), memberId: member.memberId, actor: human,
      expectedSelectionVersion: version(1), intent: replaceIntent(),
      resolve: () => resolved([{ ...baselineGrant, declarationDigest: 'd'.repeat(64) }], [adoptedLegacy]),
    })
    expect(rewritten.committed).toBe(false)
    expect(rewritten.value.kind).toBe('rejected')

    expect(ledger.status()).toEqual(before)
    expect(unifiedOf(ledger, member.memberId).version).toBe(1)
    ledger.validate()
  })

  it('replays one identical request and answers conflict to a reused id with another payload', async () => {
    const { ledger, member } = await boot()
    const request = {
      requestId: requestId('replace-replay'), memberId: member.memberId, actor: human,
      expectedSelectionVersion: version(1), intent: replaceIntent(),
      resolve: () => resolved([baselineGrant, poolGrant], [adoptedLegacy]),
    }
    const first = await ledger.replaceUnifiedToolSelection(request)
    const afterFirst = ledger.status()
    const second = await ledger.replaceUnifiedToolSelection({ ...request, resolve: () => { throw new Error('a replay must not resolve fresh sources') } })
    expect(first.value.kind).toBe('accepted')
    expect(second.committed).toBe(false)
    expect(second.value.kind).toBe('accepted')
    if (first.value.kind !== 'accepted' || second.value.kind !== 'accepted') throw new Error('fixture is not accepted')
    expect(second.value.receipt).toEqual(first.value.receipt)
    expect(ledger.status()).toEqual(afterFirst)

    const reused = await ledger.replaceUnifiedToolSelection({ ...request, expectedSelectionVersion: version(2), resolve: () => { throw new Error('a collision must not resolve') } })
    expect(reused.committed).toBe(false)
    expect(reused.value.kind).toBe('conflict')
    expect(ledger.status()).toEqual(afterFirst)
    ledger.validate()
  })

  it('keeps the replaced selection across a cold replay of the same table', async () => {
    const { ledger, table, member } = await boot()
    const outcome = await ledger.replaceUnifiedToolSelection({
      requestId: requestId('replace-cold'), memberId: member.memberId, actor: human,
      expectedSelectionVersion: version(1), intent: replaceIntent(),
      resolve: () => resolved([baselineGrant, poolGrant], [adoptedLegacy]),
    })
    expect(outcome.value.kind).toBe('accepted')
    const cold = new AgentTeamLedger(table)
    const coldSelection = cold.getMember(member.memberId)!.toolSelection
    if (coldSelection?.authority !== 'unified') throw new Error('cold reader did not decode the unified shape')
    expect(coldSelection.version).toBe(2)
    expect(coldSelection.grants.map(grant => grant.name)).toEqual(['bash', 'todo_write'])
    expect(coldSelection.legacyGrants.map(grant => grant.name)).toEqual(['lost_tool'])
    expect(coldSelection.grants.every(grant => grant.sourceIdentity !== undefined)).toBe(true)
  })
})
