import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { AgentTeamLedger, AgentTeamToolCapabilityWriteRefusedError, agentTeamHumanActor } from '../src/ledger.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import { bootMemberHarness, EmptyAdapter, type MemberBootResult } from './helpers/member-boot.ts'
import { originSessionFor } from './helpers/member-session.ts'
import type { StoredAgentTeamMember,
  AgentTeamAgentMember,
  AgentTeamBaselineResolution,
  AgentTeamLegacyToolGrant,
  AgentTeamMemberId,
  AgentTeamRequestId,
  AgentTeamToolGrantRef,
  AgentTeamToolSelectionVersion,
  AgentTeamUnifiedToolGrant,
} from '../src/types.ts'
import { storedMember } from '../src/types/entities.ts'

const cleanups: Array<() => Promise<void>> = []
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId
const version = (value: number): AgentTeamToolSelectionVersion => value as AgentTeamToolSelectionVersion
const human = agentTeamHumanActor()

async function boot(): Promise<{ ledger: AgentTeamLedger; table: ReturnType<DomainFacility['open']> extends Promise<infer D> ? D extends { table: (name: string) => infer T } ? T : never : never; member: AgentTeamAgentMember }> {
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
    memberId: 'member:adoption' as AgentTeamMemberId,
    workspaceId: WorkspaceId('adoption-workspace'),
    handle: 'adoption', description: 'An adoption reader', presetId: 'team-member',
    privateMemoryPath: '/test/adoption-member', state: 'enabled',
    model: { provider: 'mock', model: 'unchanged-model' },
    capabilities: { tools: { allow: ['bash'] }, skills: { allow: ['codebase-design'] } },
  }, SessionId('adoption-session'))
  await ledger.addMember({ requestId: requestId('adoption-add'), actor: human, member, sessionId: member.sessionId,
    workspaceId: member.workspaceId, handle: member.handle, description: member.description,
    presetId: member.presetId, projectRefs: [] })
  return { ledger, table: table as never, member }
}

const baselineGrant = (ref: string, name: string): AgentTeamUnifiedToolGrant => ({
  grantRef: ref as AgentTeamToolGrantRef, name, declarationDigest: 'a'.repeat(64),
  sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: `entry-${name}` },
})
const legacyIntent = (ref: string, name: string): AgentTeamLegacyToolGrant =>
  ({ grantRef: ref as AgentTeamToolGrantRef, name, declarationDigest: 'b'.repeat(64) })

const completeBaseline: AgentTeamBaselineResolution = {
  outcome: 'complete',
  grants: [{ grantRef: 'tool-grant:bash' as AgentTeamToolGrantRef, name: 'bash', declarationDigest: 'a'.repeat(64),
    sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'entry-bash' } }],
}

afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

describe('unified tool selection authority', () => {
  it('adopts baseline grants and unverifiable legacy intent into one versioned unified selection', async () => {
    const { ledger, member } = await boot()
    expect(ledger.toolSelectionOf(member.memberId)).toEqual({ saved: [], selectionVersion: 0 })

    const adopted = await ledger.adoptMemberToolSelection({
      requestId: requestId('adoption-1'), actor: human, memberId: member.memberId,
      expectedSelectionVersion: version(0), allowSnapshot: ['bash'], baseline: completeBaseline,
      grants: [baselineGrant('tool-grant:bash', 'bash')],
      legacyGrants: [legacyIntent('tool-grant:lost', 'lost_tool')],
    })

    expect(adopted.committed).toBe(true)
    expect(adopted.value.kind).toBe('adopted')
    if (adopted.value.kind !== 'adopted') throw new Error('fixture is not adopted')
    const saved = adopted.value.saved
    expect(saved.authority).toBe('unified')
    expect(saved.version).toBe(1)
    expect(saved.grants.map(grant => grant.name)).toEqual(['bash'])
    expect(saved.legacyGrants.map(grant => grant.name)).toEqual(['lost_tool'])
    // Only identity-proven grants are bindable; adopted legacy intent carries no identity and stays intent.
    expect(ledger.toolSelectionOf(member.memberId).saved.map(grant => grant.name)).toEqual(['bash'])
    expect(saved.legacyGrants[0]!.sourceIdentity).toBeUndefined()
    ledger.validate()
  })
})

describe('a real boot adopts a pre-unified Member of the team-member preset (story 38)', () => {
  const ADOPTION_KIND = 'team/member-tool-adopted'
  // The fixture's team-member preset carries no non-required baseline row by
  // default: `productionToolRows` is what puts the manageable preset rows
  // (tool-fs / tool-fs-search / tool-todo / extra-tool) into the preset scope,
  // so only those rows can enter the adopted grants at all.
  const bootSqlite = (reopen?: { readonly root: string }): Promise<MemberBootResult> =>
    bootMemberHarness(new EmptyAdapter(), 'jsonl', reopen === undefined ? undefined : { root: reopen.root }, false, 'sqlite',
      { productionToolRows: true })

  const ledgerOf = (harness: MemberBootResult): AgentTeamLedger =>
    (harness.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()

  const adoptionCountOf = (harness: MemberBootResult): number =>
    [...(harness.storageDomain.get('agent_team')!.table('operations').entries() as Iterable<[unknown, { kind: string }]>)]
      .filter(([, operation]) => operation.kind === ADOPTION_KIND).length

  /** Tear the Host down while keeping the durable tree, so the next boot reopens the same root. */
  const teardownKeepTree = async (harness: MemberBootResult): Promise<void> => {
    await harness.ctx.fiber.dispose().catch(() => {})
    await harness.storageDomain.closeAll()
  }

  /** Seed one enabled, pre-unified Member through the plugin's own ledger; no `allow`, so adoption takes the full baseline set. */
  const seedPreUnifiedMember = async (harness: MemberBootResult): Promise<AgentTeamAgentMember> => {
    const ledger = ledgerOf(harness)
    const member: StoredAgentTeamMember = storedMember({
      memberId: 'member:pre-unified' as AgentTeamMemberId,
      workspaceId: WorkspaceId('workspace:member-test'),
      handle: 'pre-unified', description: 'A Member from before the unified authority', presetId: 'team-member',
      privateMemoryPath: '/test/pre-unified-member', state: 'enabled',
      model: { provider: 'mock', model: 'unchanged-model' },
    }, SessionId('pre-unified-session'))
    const added = await ledger.addMember({ requestId: requestId('pre-unified-add'), actor: human, member,
      sessionId: member.sessionId, workspaceId: member.workspaceId, handle: member.handle,
      description: member.description, presetId: member.presetId, projectRefs: [] })
    if (!added.committed) throw new Error('fixture: seeding the pre-unified Member did not commit')
    if (ledger.getMember(member.memberId)?.toolSelection !== undefined) {
      throw new Error('fixture: the seeded Member is not pre-unified (toolSelection is set)')
    }
    return member
  }

  /** The boot's own error reading: the Member's Agent must actually have mounted after the adoption. */
  const mountedAgentOf = (harness: MemberBootResult, member: AgentTeamAgentMember) => {
    const status = harness.ctx.agentTeam.members().find(entry => entry.member.memberId === member.memberId)
    if (status === undefined) throw new Error('the boot did not list the seeded Member at all')
    return harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, status.member))
  }

  it('S38-1a: one real boot adopts a seeded pre-unified team-member Member into the unified authority once', { timeout: 180_000 }, async () => {
    const first = await bootSqlite()
    const member = await seedPreUnifiedMember(first)
    expect(adoptionCountOf(first), 'the empty-ledger boot adopts nothing').toBe(0)
    const root = first.root
    await teardownKeepTree(first)

    const second = await bootSqlite({ root })
    cleanups.push(() => second.dispose())
    // The unified authority governs this Member now (red here under the knife: the adoption never ran).
    const selection = ledgerOf(second).getMember(member.memberId)?.toolSelection
    expect(selection?.authority, 'the pre-unified Member was adopted into the unified authority').toBe('unified')
    if (selection?.authority !== 'unified') throw new Error('member was not adopted')
    expect(selection.version, 'the adopted selection is version 1').toBe(1)
    expect(selection.grants.length, 'the adoption carried baseline grants').toBeGreaterThan(0)
    // A grant must name a tool that really exists in the preset scope it claims (not a fixture-coupled name list).
    const lease = await second.ctx.agentPresets.acquireScope('team-member')
    const scopeNames = new Set(second.ctx.tools.schemas(lease.key).map(({ name }) => name))
    await lease[Symbol.asyncDispose]()
    expect(selection.grants.every(grant => grant.sourceIdentity.kind === 'baseline'), 'every grant is identity-proven from the baseline').toBe(true)
    expect(selection.grants.every(grant => grant.sourceIdentity.kind === 'baseline' && grant.sourceIdentity.presetId === 'team-member'),
      'every baseline grant names this preset').toBe(true)
    expect(selection.grants.every(grant => scopeNames.has(grant.name)), 'every adopted grant names a real preset-scope tool').toBe(true)
    // The counting reading for this boot: exactly one adoption operation was appended (0 -> 1).
    expect(adoptionCountOf(second), 'this boot appended exactly one adoption operation').toBe(1)
    expect(ledgerOf(second).toolSelectionOf(member.memberId).saved.length, 'the adopted grants are bindable').toBeGreaterThan(0)
    // The boot's own error reading: activation mounted the Member's Agent, so the adoption did not hide a failed boot.
    expect(mountedAgentOf(second, member), 'the Member activated behind the adopted authority').toBeDefined()
  })

  it('S38-2: a second reopen boot of the same root appends zero adoption operations and keeps the adopted selection', { timeout: 240_000 }, async () => {
    const first = await bootSqlite()
    const member = await seedPreUnifiedMember(first)
    const root = first.root
    await teardownKeepTree(first)

    const second = await bootSqlite({ root })
    // The idempotence reading only means something once this boot really did adopt (+1).
    // The first boot ran on an empty ledger — the seed lands through its own plugin AFTER that boot,
    // and the seeding guard proves the Member was still pre-unified at that moment. If the fixture
    // ever grows a "preset member before boot" entry point, add `adoptionCountOf(first) === 0` here.
    expect(adoptionCountOf(second), 'the second instance did adopt once').toBe(1)
    const firstSelection = ledgerOf(second).toolSelectionOf(member.memberId)
    const firstSequence = ledgerOf(second).status().sequence
    await teardownKeepTree(second)

    const third = await bootSqlite({ root })
    cleanups.push(() => third.dispose())
    expect(adoptionCountOf(third), 'the third instance appended zero adoption operations').toBe(1)
    expect(ledgerOf(third).toolSelectionOf(member.memberId), 'the adopted selection is unchanged across the reopen').toEqual(firstSelection)
    // Stronger corroboration, not the criterion: the reopen appended nothing at all (the cross-boot absolute sequence).
    expect(ledgerOf(third).status().sequence, 'the reopen appended no operation of any kind').toBe(firstSequence)
  })
})

describe('unified tool selection authority (ledger-level algorithm)', () => {
  it('refuses an unresolved baseline and leaves the old allow and optional paths serving', async () => {
    const { ledger, member } = await boot()
    const refused = await ledger.adoptMemberToolSelection({
      requestId: requestId('adoption-refused'), actor: human, memberId: member.memberId,
      expectedSelectionVersion: version(0), allowSnapshot: ['bash'],
      baseline: { outcome: 'refused', reason: 'baseline-unresolved' },
      grants: [baselineGrant('tool-grant:bash', 'bash')], legacyGrants: [],
    })
    expect(refused.committed).toBe(false)
    expect(refused.value).toEqual({ kind: 'refused', refusal: 'baseline-unresolved' })
    // Zero append: no operation, no selection move.
    expect(ledger.toolSelectionOf(member.memberId)).toEqual({ saved: [], selectionVersion: 0 })
    expect(ledger.getMember(member.memberId)!.capabilities).toEqual({ tools: { allow: ['bash'] }, skills: { allow: ['codebase-design'] } })
  })

  it('replays one adoption idempotently: the second attempt adds no operation', async () => {
    const { ledger, member } = await boot()
    const request = {
      requestId: requestId('adoption-idempotent'), actor: human, memberId: member.memberId,
      expectedSelectionVersion: version(0), allowSnapshot: ['bash'], baseline: completeBaseline,
      grants: [baselineGrant('tool-grant:bash', 'bash')], legacyGrants: [legacyIntent('tool-grant:lost', 'lost_tool')],
    }
    const first = await ledger.adoptMemberToolSelection(request)
    const afterFirst = ledger.status()
    const second = await ledger.adoptMemberToolSelection(request)
    expect(first.value.kind).toBe('adopted')
    expect(second.value.kind).toBe('adopted')
    expect(second.committed).toBe(false)
    if (first.value.kind !== 'adopted' || second.value.kind !== 'adopted') throw new Error('fixture is not adopted')
    expect(second.value.receipt).toEqual(first.value.receipt)
    expect(ledger.status()).toEqual(afterFirst)
    ledger.validate()
  })

  it('fences a stale adoption against the selection version and refuses a late old tools write', async () => {
    const { ledger, member } = await boot()
    await ledger.adoptMemberToolSelection({
      requestId: requestId('adoption-fence'), actor: human, memberId: member.memberId,
      expectedSelectionVersion: version(0), allowSnapshot: ['bash'], baseline: completeBaseline,
      grants: [baselineGrant('tool-grant:bash', 'bash')], legacyGrants: [],
    })
    const stale = await ledger.adoptMemberToolSelection({
      requestId: requestId('adoption-stale'), actor: human, memberId: member.memberId,
      expectedSelectionVersion: version(0), allowSnapshot: ['bash'], baseline: completeBaseline,
      grants: [baselineGrant('tool-grant:bash', 'bash')], legacyGrants: [],
    })
    expect(stale.committed).toBe(false)
    expect(stale.value.kind).toBe('conflict')

    // The old capabilities surface can no longer move tools once unified…
    await expect(ledger.updateMember({
      requestId: requestId('adoption-old-write'), actor: human, memberId: member.memberId,
      handle: member.handle, description: member.description,
      capabilities: { tools: { allow: ['bash', 'timer_agent'] }, skills: { allow: ['codebase-design'] } },
    })).rejects.toThrow(AgentTeamToolCapabilityWriteRefusedError)
    // …while skills-only and non-tool fields keep their narrow path.
    const skillsOnly = await ledger.updateMember({
      requestId: requestId('adoption-skills-only'), actor: human, memberId: member.memberId,
      handle: member.handle, description: 'skills moved',
      capabilities: { tools: { allow: ['bash'] }, skills: { allow: ['codebase-design', 'code-review'] } },
    })
    expect(skillsOnly.committed).toBe(true)
    expect(ledger.getMember(member.memberId)!.capabilities!.skills!.allow).toEqual(['codebase-design', 'code-review'])
    expect(ledger.toolSelectionOf(member.memberId).selectionVersion).toBe(1)
    ledger.validate()
  })

  it('creates a Member under the unified authority with baseline grants and an empty legacy set', async () => {
    const { ledger } = await boot()
    const created: StoredAgentTeamMember = storedMember({
      memberId: 'member:baseline-created' as AgentTeamMemberId,
      workspaceId: WorkspaceId('adoption-workspace'),
      handle: 'baseline-created', description: 'Created under the unified authority', presetId: 'team-member',
      privateMemoryPath: '/test/baseline-created', state: 'enabled',
      capabilities: { tools: { allow: ['bash'] } },
    }, SessionId('baseline-created-session'))
    await ledger.addMember({ requestId: requestId('baseline-created-add'), actor: human, member: created, sessionId: created.sessionId,
      workspaceId: created.workspaceId, handle: created.handle, description: created.description,
      presetId: created.presetId, projectRefs: [], baseline: completeBaseline })
    const selection = ledger.getMember(created.memberId)!.toolSelection
    if (selection?.authority !== 'unified') throw new Error('creation did not land under the unified authority')
    expect(selection.version).toBe(1)
    expect(selection.grants.map(grant => grant.name)).toEqual(['bash'])
    expect(selection.legacyGrants).toEqual([])

    // An unresolved baseline creates nothing at all.
    const refused: AgentTeamAgentMember = { ...created, memberId: 'member:baseline-refused' as AgentTeamMemberId, handle: 'baseline-refused' }
    await expect(ledger.addMember({ requestId: requestId('baseline-refused-add'), actor: human, member: refused, sessionId: (refused as unknown as { sessionId: SessionId }).sessionId,
      workspaceId: refused.workspaceId, handle: refused.handle, description: refused.description,
      presetId: refused.presetId, projectRefs: [], baseline: { outcome: 'refused', reason: 'baseline-unresolved' } }))
      .rejects.toThrow(AgentTeamToolCapabilityWriteRefusedError)
    expect(ledger.getMember(refused.memberId)).toBeUndefined()
    ledger.validate()
  })

  it('keeps decoding a pre-unified saved selection and still mints nothing for it', async () => {
    const { ledger, table, member } = await boot()
    const adopted = await ledger.adoptMemberToolSelection({
      requestId: requestId('adoption-legacy-decode'), actor: human, memberId: member.memberId,
      expectedSelectionVersion: version(0), allowSnapshot: ['bash'], baseline: completeBaseline,
      grants: [baselineGrant('tool-grant:bash', 'bash')], legacyGrants: [legacyIntent('tool-grant:lost', 'lost_tool')],
    })
    expect(adopted.value.kind).toBe('adopted')
    // A cold reader of the same table decodes the unified shape and keeps the legacy intent removable-only.
    const cold = new AgentTeamLedger(table as never)
    const coldSelection = cold.getMember(member.memberId)!.toolSelection
    if (coldSelection?.authority !== 'unified') throw new Error('cold reader did not decode the unified shape')
    expect(coldSelection.legacyGrants.map(grant => grant.grantRef)).toEqual(['tool-grant:lost'])
    expect(cold.toolSelectionOf(member.memberId).saved.map(grant => grant.name)).toEqual(['bash'])
  })
})
