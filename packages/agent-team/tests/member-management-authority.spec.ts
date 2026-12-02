import { originSessionFor } from './helpers/member-session.ts'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanups as hostCleanups, realHarness, requestId as hostRequestId } from './helpers/member-harness.ts'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import { provideAgentPresetStub, provideLoaderStub, provideQuietTokenMeter } from './helpers/team-host-fixture.ts'
import AgentTeam, { agentTeamDomainSpec } from '../src/index.ts'
import { AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import * as agentTeamInvariant from '../src/invariant.ts'
import type {
  AgentTeamHumanActor, AgentTeamMemberActor, AgentTeamMemberId, AgentTeamOperation, AgentTeamOperationId, AgentTeamProjectRef,
  AgentTeamRequestId,
} from '../src/types.ts'

const cleanups: Array<() => Promise<void>> = []
const alpha = WorkspaceId('workspace:alpha')
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
  await Promise.all(hostCleanups.splice(0).map(cleanup => cleanup()))
})

async function harness(pool?: MemoryMediaPool): Promise<{ readonly ctx: Context; readonly facility: DomainFacility }> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool ?? new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  ctx.provide('workspaceRegistry', {
    get: (id: WorkspaceId) => id === alpha ? { id, path: process.cwd(), attachSession: async () => {}, archiveSession: async () => {} } : undefined,
    list: () => [{ id: alpha, path: process.cwd() }],
  })
  ctx.provide('agents', { create: async () => { throw new Error('unused') }, resume: async () => { throw new Error('unused') } })
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'mock', model: 'mock' }) })
  provideAgentPresetStub(ctx)
  ctx.provide('tools', { schemas: () => [] })
  ctx.provide('sessionPersistence', { list: async () => [] })
  provideQuietTokenMeter(ctx)
  await ctx.plugin(agentTeamInvariant)
  await ctx.plugin(SessionProjectionRegistry)
  provideLoaderStub(ctx)
  const fiber = await ctx.plugin(AgentTeam)
  cleanups.push(async () => { await fiber.dispose(); await facility.closeAll() })
  return { ctx, facility }
}

function operationsTable(facility: DomainFacility): KvTable<AgentTeamOperationId, AgentTeamOperation> {
  return facility.get('agent_team')!.table('operations') as unknown as KvTable<AgentTeamOperationId, AgentTeamOperation>
}

function ledgerOver(facility: DomainFacility): AgentTeamLedger {
  return new AgentTeamLedger(operationsTable(facility))
}

async function addMember(ledger: AgentTeamLedger, projectRef: AgentTeamProjectRef, handle: string): Promise<AgentTeamMemberActor> {
  const memberId = `member:agent-${crypto.randomUUID()}` as AgentTeamMemberId
  await ledger.addMember({
    requestId: requestId(`ledger-member-${memberId}`), workspaceId: alpha, handle, description: `${handle} member`, presetId: 'team-member',
    projectRefs: [projectRef], actor: agentTeamHumanActor(),
    member: {
      memberId, workspaceId: alpha, handle, description: `${handle} member`,
      presetId: 'team-member', privateMemoryPath: `/tmp/${handle}`, state: 'enabled' as const,
    }, sessionId: SessionId(`session:${memberId}`),
  })
  return { kind: 'member', memberId, handle }
}

async function boot(): Promise<{ readonly ctx: Context; readonly facility: DomainFacility; readonly ledger: AgentTeamLedger; readonly projectRef: AgentTeamProjectRef }> {
  const { ctx, facility } = await harness()
  const project = await ctx.agentTeam.createProject({ requestId: requestId('management-project'), workspaceId: alpha, name: 'Management', description: 'Updates models' })
  return { ctx, facility, ledger: ledgerOver(facility), projectRef: project.project.projectRef }
}

describe('management authority over another Member', () => {
  it('grants exactly the named targets and fields, and answers an empty set before any grant', async () => {
    const { ledger, projectRef } = await boot()
    const manager = await addMember(ledger, projectRef, 'manager')
    const target = await addMember(ledger, projectRef, 'target')

    expect(ledger.managementGrants({ memberId: manager.memberId }).grants).toHaveLength(0)

    const granted = await ledger.grantMemberManagement({ requestId: requestId('grant-1'), managerId: manager.memberId,
      updateTargets: [target.memberId], updateFields: ['model', 'reasoningEffort'], actor: agentTeamHumanActor() })
    expect(granted.committed).toBe(true)
    if (granted.value.kind !== 'accepted') throw new Error(`expected accepted, received ${granted.value.kind}`)

    const read = ledger.managementGrants({ memberId: manager.memberId })
    expect(read.grants).toHaveLength(1)
    expect(read.grants[0]!.updateTargets).toEqual([target.memberId])
    expect(read.grants[0]!.updateFields).toEqual(['model', 'reasoningEffort'])
    expect(ledger.managementGrants({ memberId: target.memberId }).grants).toHaveLength(0)
  })

  it('refuses the Human and the manager itself as targets, and an empty field set', async () => {
    const { ledger, projectRef } = await boot()
    const manager = await addMember(ledger, projectRef, 'manager')

    const self = await ledger.grantMemberManagement({ requestId: requestId('grant-self'), managerId: manager.memberId,
      updateTargets: [manager.memberId], updateFields: ['model'], actor: agentTeamHumanActor() })
    expect(self.value).toMatchObject({ kind: 'rejected', reason: 'target-not-allowed' })

    const human = await ledger.grantMemberManagement({ requestId: requestId('grant-human'), managerId: manager.memberId,
      updateTargets: ['member:human' as AgentTeamMemberId], updateFields: ['model'], actor: agentTeamHumanActor() })
    expect(human.value).toMatchObject({ kind: 'rejected', reason: 'target-not-allowed' })

    const noFields = await ledger.grantMemberManagement({ requestId: requestId('grant-empty'), managerId: manager.memberId,
      updateTargets: [manager.memberId], updateFields: [], actor: agentTeamHumanActor() })
    expect(noFields.value).toMatchObject({ kind: 'rejected', reason: 'invalid-request' })
  })

  it('accepts a managed update, keeps the same-route effort, and re-derives the same facts on cold replay', async () => {
    const { facility, ledger, projectRef } = await boot()
    const manager = await addMember(ledger, projectRef, 'manager')
    const target = await addMember(ledger, projectRef, 'target')
    await ledger.grantMemberManagement({ requestId: requestId('grant'), managerId: manager.memberId,
      updateTargets: [target.memberId], updateFields: ['model', 'reasoningEffort'], actor: agentTeamHumanActor() })

    const first = await ledger.submitManagedMemberUpdate({ requestId: requestId('managed-1'), targetMemberId: target.memberId,
      expectedTargetVersion: 0 as never, modelPatch: { kind: 'patch', provider: 'mock', model: 'model-a', reasoningEffort: 'high' as never },
      actor: manager, defaultRoute: { provider: 'mock', model: 'mock' } })
    expect(first.committed).toBe(true)
    expect(first.value).toMatchObject({ kind: 'accepted', targetVersion: 1 })

    // Same route without an effort keeps the accepted effort.
    const second = await ledger.submitManagedMemberUpdate({ requestId: requestId('managed-2'), targetMemberId: target.memberId,
      expectedTargetVersion: 1 as never, modelPatch: { kind: 'patch', provider: 'mock', model: 'model-a' },
      actor: manager, defaultRoute: { provider: 'mock', model: 'mock' } })
    expect(second.value).toMatchObject({ kind: 'unchanged' })

    // One operation records the manager as actor and the grants it spent.
    const operations = [...operationsTable(facility).entries()].map(([, operation]) => operation)
    const managed = operations.filter(operation => operation.kind === 'team/member-managed-model-updated')
    expect(managed).toHaveLength(1)
    expect(managed[0]!.actor).toMatchObject({ kind: 'member', memberId: manager.memberId })
    if (managed[0]!.kind !== 'team/member-managed-model-updated') throw new Error('unreachable')
    expect(managed[0]!.data.grantRefs).toHaveLength(1)

    // Cold replay over the same durable records re-derives the grant and the target.
    const replayed = ledgerOver(facility)
    expect(replayed.managementGrants({ memberId: manager.memberId }).grants).toHaveLength(1)
    const projection = replayed.modelTargetOf(target.memberId)
    expect(projection.targetVersion).toBe(1)
    expect(projection.target).toMatchObject({ provider: 'mock', model: 'model-a', reasoningEffort: 'high' })
  })

  it('refuses a Member with no grant, and a field the grant does not cover', async () => {
    const { ledger, projectRef } = await boot()
    const manager = await addMember(ledger, projectRef, 'manager')
    const stranger = await addMember(ledger, projectRef, 'stranger')
    const target = await addMember(ledger, projectRef, 'target')
    await ledger.grantMemberManagement({ requestId: requestId('grant-model-only'), managerId: manager.memberId,
      updateTargets: [target.memberId], updateFields: ['model'], actor: agentTeamHumanActor() })

    const unauthorized = await ledger.submitManagedMemberUpdate({ requestId: requestId('managed-stranger'), targetMemberId: target.memberId,
      expectedTargetVersion: 0 as never, modelPatch: { kind: 'patch', provider: 'mock', model: 'model-a' },
      actor: stranger, defaultRoute: null })
    expect(unauthorized.value).toMatchObject({ kind: 'rejected', reason: 'target-not-allowed' })

    const fieldRefused = await ledger.submitManagedMemberUpdate({ requestId: requestId('managed-effort'), targetMemberId: target.memberId,
      expectedTargetVersion: 0 as never, modelPatch: { kind: 'patch', provider: 'mock', model: 'model-a', reasoningEffort: 'low' as never },
      actor: manager, defaultRoute: null })
    expect(fieldRefused.value).toMatchObject({ kind: 'rejected', reason: 'field-not-allowed' })
    expect(fieldRefused.committed).toBe(true)
  })

  it('refuses a new update once the grant is revoked, and keeps the earlier acceptance history', async () => {
    const { ledger, projectRef } = await boot()
    const manager = await addMember(ledger, projectRef, 'manager')
    const target = await addMember(ledger, projectRef, 'target')
    const granted = await ledger.grantMemberManagement({ requestId: requestId('grant'), managerId: manager.memberId,
      updateTargets: [target.memberId], updateFields: ['model'], actor: agentTeamHumanActor() })
    if (granted.value.kind !== 'accepted') throw new Error('expected accepted')

    const accepted = await ledger.submitManagedMemberUpdate({ requestId: requestId('managed-1'), targetMemberId: target.memberId,
      expectedTargetVersion: 0 as never, modelPatch: { kind: 'patch', provider: 'mock', model: 'model-a' },
      actor: manager, defaultRoute: null })
    expect(accepted.value).toMatchObject({ kind: 'accepted' })

    const revoked = await ledger.revokeMemberManagement({ requestId: requestId('revoke'), grantRef: granted.value.grant.grantRef,
      actor: agentTeamHumanActor() })
    expect(revoked.value).toMatchObject({ kind: 'accepted' })
    expect(ledger.managementGrants({ memberId: manager.memberId }).grants).toHaveLength(0)

    const after = await ledger.submitManagedMemberUpdate({ requestId: requestId('managed-2'), targetMemberId: target.memberId,
      expectedTargetVersion: 1 as never, modelPatch: { kind: 'patch', provider: 'mock', model: 'model-b' },
      actor: manager, defaultRoute: null })
    expect(after.value).toMatchObject({ kind: 'rejected', reason: 'target-not-allowed' })
    expect(ledger.modelTargetOf(target.memberId).target).toMatchObject({ model: 'model-a' })
  })

  it('distinguishes a stale target from a reused requestId, and clears back to inheritance', async () => {
    const { ledger, projectRef } = await boot()
    const manager = await addMember(ledger, projectRef, 'manager')
    const target = await addMember(ledger, projectRef, 'target')
    await ledger.grantMemberManagement({ requestId: requestId('grant'), managerId: manager.memberId,
      updateTargets: [target.memberId], updateFields: ['model', 'reasoningEffort'], actor: agentTeamHumanActor() })

    await ledger.submitManagedMemberUpdate({ requestId: requestId('managed-1'), targetMemberId: target.memberId,
      expectedTargetVersion: 0 as never, modelPatch: { kind: 'patch', provider: 'mock', model: 'model-a' },
      actor: manager, defaultRoute: null })

    const stale = await ledger.submitManagedMemberUpdate({ requestId: requestId('managed-stale'), targetMemberId: target.memberId,
      expectedTargetVersion: 0 as never, modelPatch: { kind: 'patch', provider: 'mock', model: 'model-b' },
      actor: manager, defaultRoute: null })
    expect(stale.value).toMatchObject({ kind: 'conflict', conflictKind: 'stale-target', currentTargetVersion: 1 })

    const collision = await ledger.submitManagedMemberUpdate({ requestId: requestId('managed-1'), targetMemberId: target.memberId,
      expectedTargetVersion: 1 as never, modelPatch: { kind: 'patch', provider: 'mock', model: 'model-b' },
      actor: manager, defaultRoute: null })
    expect(collision.value).toMatchObject({ kind: 'conflict', conflictKind: 'request-collision' })

    const cleared = await ledger.submitManagedMemberUpdate({ requestId: requestId('managed-clear'), targetMemberId: target.memberId,
      expectedTargetVersion: 1 as never, modelPatch: { kind: 'clear' }, actor: manager, defaultRoute: null })
    expect(cleared.value).toMatchObject({ kind: 'accepted', target: null, targetVersion: 2 })
    expect(ledger.modelTargetOf(target.memberId).target).toBeNull()
  })

  it('still refuses the Human-only entry to a Member actor', async () => {
    const { ledger, projectRef } = await boot()
    const manager = await addMember(ledger, projectRef, 'manager')
    const target = await addMember(ledger, projectRef, 'target')
    // The Human-only entry refuses a Member actor at its own boundary: the cast is
    // the test's whole point, and the type system keeps callers from doing it by accident.
    await expect(ledger.submitMemberModelTarget({ requestId: requestId('human-only'), memberId: target.memberId,
      model: { provider: 'mock', model: 'model-a' }, expectedTargetVersion: 0 as never, actor: manager as unknown as AgentTeamHumanActor }))
      .rejects.toThrow('lacks Human authority')
  })
})

describe('synthesis rules of one managed update (ledger layer)', () => {
  it('S1 takes the provider default when an effort-carrying route is replaced without an effort', async () => {
    const { ledger, projectRef } = await boot()
    const manager = await addMember(ledger, projectRef, 'manager')
    const target = await addMember(ledger, projectRef, 'target')
    await ledger.grantMemberManagement({ requestId: requestId('s1-grant'), managerId: manager.memberId,
      updateTargets: [target.memberId], updateFields: ['model', 'reasoningEffort'], actor: agentTeamHumanActor() })

    const first = await ledger.submitManagedMemberUpdate({ requestId: requestId('s1-first'), targetMemberId: target.memberId,
      expectedTargetVersion: 0 as never, modelPatch: { kind: 'patch', provider: 'mock', model: 'model-a', reasoningEffort: 'high' as never },
      actor: manager, defaultRoute: { provider: 'mock', model: 'mock' } })
    expect(first.value).toMatchObject({ kind: 'accepted', target: { provider: 'mock', model: 'model-a', reasoningEffort: 'high' } })

    // A route change with no effort stated takes the provider default: the old effort does not ride along.
    const replaced = await ledger.submitManagedMemberUpdate({ requestId: requestId('s1-replace'), targetMemberId: target.memberId,
      expectedTargetVersion: 1 as never, modelPatch: { kind: 'patch', provider: 'mock', model: 'model-b' },
      actor: manager, defaultRoute: { provider: 'mock', model: 'mock' } })
    expect(replaced.value).toMatchObject({ kind: 'accepted', targetVersion: 2 })
    if (replaced.value.kind !== 'accepted') throw new Error('expected accepted')
    expect(replaced.value.target).toEqual({ provider: 'mock', model: 'model-b' })
    expect(replaced.value.target?.reasoningEffort).toBeUndefined()
  })

  it('S2 refuses an effort-only patch on an inheriting target to a manager holding only effort authority', async () => {
    const { ledger, projectRef } = await boot()
    const manager = await addMember(ledger, projectRef, 'manager')
    const target = await addMember(ledger, projectRef, 'target')
    await ledger.grantMemberManagement({ requestId: requestId('s2-grant'), managerId: manager.memberId,
      updateTargets: [target.memberId], updateFields: ['reasoningEffort'], actor: agentTeamHumanActor() })

    // The intent names only an effort, but the change is "inherit -> pin a route": that
    // forms a dedicated model target, so it needs model authority the grant does not carry.
    const refused = await ledger.submitManagedMemberUpdate({ requestId: requestId('s2-effort'), targetMemberId: target.memberId,
      expectedTargetVersion: 0 as never, modelPatch: { kind: 'patch', reasoningEffort: 'high' as never },
      actor: manager, defaultRoute: { provider: 'mock', model: 'mock' } })
    expect(refused.value).toMatchObject({ kind: 'rejected', reason: 'field-not-allowed' })
    expect(ledger.modelTargetOf(target.memberId).targetVersion).toBe(0)
  })

  it('S4 accepts the same patch when the grant also carries model authority', async () => {
    const { ledger, projectRef } = await boot()
    const manager = await addMember(ledger, projectRef, 'manager')
    const target = await addMember(ledger, projectRef, 'target')
    await ledger.grantMemberManagement({ requestId: requestId('s4-grant'), managerId: manager.memberId,
      updateTargets: [target.memberId], updateFields: ['model', 'reasoningEffort'], actor: agentTeamHumanActor() })

    const accepted = await ledger.submitManagedMemberUpdate({ requestId: requestId('s4-effort'), targetMemberId: target.memberId,
      expectedTargetVersion: 0 as never, modelPatch: { kind: 'patch', reasoningEffort: 'high' as never },
      actor: manager, defaultRoute: { provider: 'mock', model: 'mock' } })
    expect(accepted.value).toMatchObject({ kind: 'accepted', target: { provider: 'mock', model: 'mock', reasoningEffort: 'high' } })
    expect(ledger.modelTargetOf(target.memberId).targetVersion).toBe(1)
  })

  it('S5 refuses a same-value resend from a manager whose grant does not cover the field it spends', async () => {
    const { ledger, projectRef } = await boot()
    const manager = await addMember(ledger, projectRef, 'manager')
    const target = await addMember(ledger, projectRef, 'target')
    // The target already carries the value the patch would produce.
    await ledger.submitMemberModelTarget({ requestId: requestId('s5-human'), memberId: target.memberId,
      model: { provider: 'mock', model: 'model-a' }, expectedTargetVersion: 0 as never, actor: agentTeamHumanActor() })
    await ledger.grantMemberManagement({ requestId: requestId('s5-grant'), managerId: manager.memberId,
      updateTargets: [target.memberId], updateFields: ['reasoningEffort'], actor: agentTeamHumanActor() })

    // Same value, but the intent spends model authority the grant does not carry: authorization
    // is decided before the outcome is classified, so this is a refusal, not an `unchanged`.
    const refused = await ledger.submitManagedMemberUpdate({ requestId: requestId('s5-same'), targetMemberId: target.memberId,
      expectedTargetVersion: 1 as never, modelPatch: { kind: 'patch', provider: 'mock', model: 'model-a' },
      actor: manager, defaultRoute: null })
    expect(refused.value).toMatchObject({ kind: 'rejected', reason: 'field-not-allowed' })
    // Refusing before classification earns nothing if the refusal carries the value: an
    // unauthorized manager must not read the current target out of the answer either.
    expect(refused.value).not.toHaveProperty('currentTarget')
    expect(refused.value).not.toHaveProperty('currentTargetVersion')
    expect(ledger.modelTargetOf(target.memberId).targetVersion).toBe(1)
  })

  it('S4r re-judges the recorded authorization on cold replay, so a grant narrowed after the fact is refused', async () => {
    const { facility, ledger, projectRef } = await boot()
    const manager = await addMember(ledger, projectRef, 'manager')
    const target = await addMember(ledger, projectRef, 'target')
    const granted = await ledger.grantMemberManagement({ requestId: requestId('s4r-grant'), managerId: manager.memberId,
      updateTargets: [target.memberId], updateFields: ['model', 'reasoningEffort'], actor: agentTeamHumanActor() })
    if (granted.value.kind !== 'accepted') throw new Error('expected accepted')
    // The submit side needs model authority here, because a patch that only names an effort
    // still forms a dedicated target out of an inheriting one.
    const accepted = await ledger.submitManagedMemberUpdate({ requestId: requestId('s4r-effort'), targetMemberId: target.memberId,
      expectedTargetVersion: 0 as never, modelPatch: { kind: 'patch', reasoningEffort: 'high' as never },
      actor: manager, defaultRoute: { provider: 'mock', model: 'mock' } })
    expect(accepted.value).toMatchObject({ kind: 'accepted' })

    // Positive control on the same records: before any narrowing, this cold replay must
    // succeed. Without it, a forge that damaged some other guard would still make the
    // narrowed read throw, and that red would be read as "the guard works".
    const table = operationsTable(facility)
    expect(ledgerOver(facility).modelTargetOf(target.memberId)).toMatchObject({ targetVersion: 1,
      target: { provider: 'mock', model: 'mock', reasoningEffort: 'high' } })

    // Now narrow the durable grant to the effort field alone. The submit side could never
    // have written this record with that grant, so only replay can be asked about it: replay
    // must re-derive the fields the intent spends (effort *and* model) and refuse the record.
    const grantOperation = [...table.entries()].map(([, operation]) => operation)
      .find(operation => operation.kind === 'team/member-management-granted')
    if (grantOperation === undefined || grantOperation.kind !== 'team/member-management-granted') throw new Error('grant record missing')
    await table.put(grantOperation.operationId, Object.freeze({
      ...grantOperation,
      data: Object.freeze({ grant: Object.freeze({ ...grantOperation.data.grant, updateFields: Object.freeze(['reasoningEffort' as const]) }) }),
    }))

    // The exact guard, not a bare throw: the neighbouring replay guards ('invalid managed
    // update acceptance', 'invalid managed update version') would satisfy a generic assertion.
    expect(() => ledgerOver(facility)).toThrow(/managed update lacks an active grant/u)
  })

  it('S3 refuses an effort-only patch when the Host cannot resolve the inherited route', async () => {
    const { ledger, projectRef } = await boot()
    const manager = await addMember(ledger, projectRef, 'manager')
    const target = await addMember(ledger, projectRef, 'target')
    // Model authority is held on purpose: this cell must reach composition, not stop at the field gate.
    await ledger.grantMemberManagement({ requestId: requestId('s3-grant'), managerId: manager.memberId,
      updateTargets: [target.memberId], updateFields: ['model', 'reasoningEffort'], actor: agentTeamHumanActor() })

    const refused = await ledger.submitManagedMemberUpdate({ requestId: requestId('s3-effort'), targetMemberId: target.memberId,
      expectedTargetVersion: 0 as never, modelPatch: { kind: 'patch', reasoningEffort: 'high' as never },
      actor: manager, defaultRoute: null })
    expect(refused.value).toMatchObject({ kind: 'rejected', reason: 'unsupported-configuration' })
    expect(ledger.modelTargetOf(target.memberId).targetVersion).toBe(0)
  })
})

describe('the Agent-facing inspect answers only what a grant covers', () => {
  it('I1 reports the covered target with exactly the fields the grant names', async () => {
    const { ledger, projectRef } = await boot()
    const manager = await addMember(ledger, projectRef, 'manager')
    const target = await addMember(ledger, projectRef, 'target')
    await ledger.grantMemberManagement({ requestId: requestId('i1-grant'), managerId: manager.memberId,
      updateTargets: [target.memberId], updateFields: ['reasoningEffort'], actor: agentTeamHumanActor() })

    const inspected = ledger.managedMemberInspect(manager, { targetMemberId: target.memberId })
    expect(inspected.managerId).toBe(manager.memberId)
    expect(inspected.grants).toHaveLength(1)
    expect(inspected.target).toBeDefined()
    if (inspected.target!.kind !== 'usable') throw new Error('expected a usable target')
    expect(inspected.target!.memberId).toBe(target.memberId)
    expect(inspected.target!.handle).toBe('target')
    expect(inspected.target!.updateFields).toEqual(['reasoningEffort'])
    expect(inspected.target!.targetVersion).toBe(0)
    // The reverse direction guards against "mark everything unavailable" as a fix.
    expect(inspected.target!.kind).toBe('usable')
    expect(inspected.target!.state).toBe('enabled')
  })

  it('I1b unions the fields of every covering grant, and either one alone authorizes a field', async () => {
    const { ledger, projectRef } = await boot()
    const manager = await addMember(ledger, projectRef, 'manager')
    const target = await addMember(ledger, projectRef, 'target')
    await ledger.grantMemberManagement({ requestId: requestId('i1b-model'), managerId: manager.memberId,
      updateTargets: [target.memberId], updateFields: ['model'], actor: agentTeamHumanActor() })
    await ledger.grantMemberManagement({ requestId: requestId('i1b-effort'), managerId: manager.memberId,
      updateTargets: [target.memberId], updateFields: ['reasoningEffort'], actor: agentTeamHumanActor() })

    // Two grants over one target: the reported field set is their union, in grant order.
    const inspected = ledger.managedMemberInspect(manager, { targetMemberId: target.memberId })
    expect(inspected.grants).toHaveLength(2)
    if (inspected.target!.kind !== 'usable') throw new Error('expected a usable target')
    expect(inspected.target!.updateFields).toEqual(['model', 'reasoningEffort'])

    // A patch spending one field is authorized by the grant that names that field, even when
    // another grant would be needed for a second field. The target needs a dedicated route
    // first, so the effort-only intent spends the effort field alone.
    await ledger.submitMemberModelTarget({ requestId: requestId('i1b-human'), memberId: target.memberId,
      model: { provider: 'mock', model: 'model-a' }, expectedTargetVersion: 0 as never, actor: agentTeamHumanActor() })
    const accepted = await ledger.submitManagedMemberUpdate({ requestId: requestId('i1b-update'), targetMemberId: target.memberId,
      expectedTargetVersion: 1 as never, modelPatch: { kind: 'patch', reasoningEffort: 'high' as never },
      actor: manager, defaultRoute: null })
    expect(accepted.value).toMatchObject({ kind: 'accepted', target: { provider: 'mock', model: 'model-a', reasoningEffort: 'high' } })

    // The counterpart, recorded as a known inconsistency rather than asserted as correct: one
    // update spending two fields needs a single grant covering both, although inspect reports
    // the union of both grants' fields.
    const combined = await ledger.submitManagedMemberUpdate({ requestId: requestId('i1b-combined'), targetMemberId: target.memberId,
      expectedTargetVersion: 2 as never, modelPatch: { kind: 'patch', provider: 'mock', model: 'model-b', reasoningEffort: 'low' as never },
      actor: manager, defaultRoute: null })
    expect(combined.value).toMatchObject({ kind: 'rejected', reason: 'field-not-allowed' })
  })

  // Every non-enabled state, not just `archived`: an implementation that special-cases one
  // of the four would otherwise pass the cell while leaving the other two broken.
  it.each([
    ['suspended', async (ledger: AgentTeamLedger, memberId: AgentTeamMemberId) => {
      await ledger.suspendMember({ requestId: requestId('i4-suspend'), memberId, actor: agentTeamHumanActor() })
    }],
    ['archived', async (ledger: AgentTeamLedger, memberId: AgentTeamMemberId) => {
      await ledger.archiveMember({ requestId: requestId('i4-archive'), memberId, actor: agentTeamHumanActor() })
    }],
    ['inactive', async (ledger: AgentTeamLedger, memberId: AgentTeamMemberId) => {
      await ledger.removeMember({ requestId: requestId('i4-remove'), memberId, actor: agentTeamHumanActor() } as never)
    }],
  ])('I4 reports a covered target in state %s as unavailable, without any target facts', async (state, disable) => {
    const { ledger, projectRef } = await boot()
    const manager = await addMember(ledger, projectRef, 'manager')
    const target = await addMember(ledger, projectRef, 'target')
    await ledger.grantMemberManagement({ requestId: requestId(`i4-grant-${state}`), managerId: manager.memberId,
      updateTargets: [target.memberId], updateFields: ['model'], actor: agentTeamHumanActor() })
    await disable(ledger, target.memberId)

    // Covered, so the manager may know *why* it cannot update — but a version it could only
    // send back into a certain refusal must not be reported at all.
    const inspected = ledger.managedMemberInspect(manager, { targetMemberId: target.memberId })
    expect(inspected.grants).toHaveLength(1)
    if (inspected.target!.kind !== 'unavailable') throw new Error(`expected unavailable, received ${inspected.target!.kind}`)
    expect(inspected.target!.state).toBe(state)
    expect(inspected.target).not.toHaveProperty('target')
    expect(inspected.target).not.toHaveProperty('targetVersion')
  })

  it('I2 answers no target at all when the grant does not cover the Member asked about', async () => {
    const { ledger, projectRef } = await boot()
    const manager = await addMember(ledger, projectRef, 'manager')
    const covered = await addMember(ledger, projectRef, 'covered')
    const stranger = await addMember(ledger, projectRef, 'stranger')
    await ledger.grantMemberManagement({ requestId: requestId('i2-grant'), managerId: manager.memberId,
      updateTargets: [covered.memberId], updateFields: ['model'], actor: agentTeamHumanActor() })

    // Compared as an object: a string search would be satisfied by the same handle appearing elsewhere.
    const inspected = ledger.managedMemberInspect(manager, { targetMemberId: stranger.memberId })
    expect(inspected).not.toHaveProperty('target')
    expect(inspected.grants).toHaveLength(1)
  })

  it('I3 answers an empty grant set and no target for a Member holding no grant', async () => {
    const { ledger, projectRef } = await boot()
    const manager = await addMember(ledger, projectRef, 'manager')
    const inspected = ledger.managedMemberInspect(manager, {})
    expect(inspected.grants).toEqual([])
    expect(inspected).not.toHaveProperty('target')
  })
})

describe('management authority through the Host entries', () => {
  async function hostFixture(): Promise<{
    readonly ctx: Awaited<ReturnType<typeof realHarness>>['ctx']
    readonly workspaceId: Awaited<ReturnType<typeof realHarness>>['workspaceId']
    readonly hostDefaultState: Awaited<ReturnType<typeof realHarness>>['hostDefaultState']
    readonly managerId: AgentTeamMemberId
    readonly targetId: AgentTeamMemberId
    readonly managerAgent: NonNullable<ReturnType<Awaited<ReturnType<typeof realHarness>>['ctx']['agents']['get']>>
  }> {
    const { ctx, workspaceId, hostDefaultState } = await realHarness()
    const project = await ctx.agentTeam.createProject({ requestId: hostRequestId('mgmt-project'), workspaceId,
      name: 'Management', description: 'Managed model updates' })
    const manager = await ctx.agentTeam.addMember({ requestId: hostRequestId('mgmt-manager'), workspaceId,
      handle: 'manager', description: 'Manages peers', presetId: 'team-member', projectRefs: [project.project.projectRef] })
    const target = await ctx.agentTeam.addMember({ requestId: hostRequestId('mgmt-target'), workspaceId,
      handle: 'target', description: 'Managed peer', presetId: 'team-member', projectRefs: [project.project.projectRef] })
    return { ctx, workspaceId, hostDefaultState, managerId: manager.status.member.memberId,
      targetId: target.status.member.memberId, managerAgent: ctx.agents.get(originSessionFor(ctx.agentTeam, manager.status.member))! }
  }

  it('H3 answers an empty grant set before anything is granted, and one grant after the Remote writes it', async () => {
    const { ctx, managerId, targetId } = await hostFixture()
    expect((await ctx.agentTeam.managementGrants({ memberId: managerId })).grants).toHaveLength(0)
    const granted = await ctx.agentTeam.grantMemberManagement({ requestId: hostRequestId('mgmt-grant'), managerId,
      updateTargets: [targetId], updateFields: ['model', 'reasoningEffort'] })
    if (granted.kind !== 'accepted') throw new Error(`expected accepted, received ${granted.kind}`)
    const read = await ctx.agentTeam.managementGrants({ memberId: managerId })
    expect(read.grants).toHaveLength(1)
    expect(read.grants[0]!.updateTargets).toEqual([targetId])
    expect(granted.grant.grantRef).toBe(read.grants[0]!.grantRef)

    const revoked = await ctx.agentTeam.revokeMemberManagement({ requestId: hostRequestId('mgmt-revoke'), grantRef: granted.grant.grantRef })
    expect(revoked.kind).toBe('accepted')
    expect((await ctx.agentTeam.managementGrants({ memberId: managerId })).grants).toHaveLength(0)
  })

  it('H2 accepts an update from the granted Member through the Host entry and records that Member as the operation actor', async () => {
    const { ctx, managerId, targetId, managerAgent } = await hostFixture()
    await ctx.agentTeam.grantMemberManagement({ requestId: hostRequestId('h2-grant'), managerId,
      updateTargets: [targetId], updateFields: ['model', 'reasoningEffort'] })
    const accepted = await ctx.agentTeam.submitManagedMemberUpdate(managerAgent, { requestId: hostRequestId('h2-update'),
      targetMemberId: targetId, expectedTargetVersion: 0 as never,
      modelPatch: { kind: 'patch', provider: 'mock', model: 'mock-large', reasoningEffort: 'high' as never } })
    expect(accepted).toMatchObject({ kind: 'accepted', targetVersion: 1 })
    const target = ctx.agentTeam.members().find(status => status.member.memberId === targetId)!
    expect(target.member.model).toMatchObject({ provider: 'mock', model: 'mock-large', reasoningEffort: 'high' })
    // The durable target the Host read answers with — not the echo: this cell asserts the
    // accepted target, and the echo onto the target's own binding stays outside it.
    expect(ctx.agentTeam.memberModelTarget({ memberId: targetId, workspaceId: target.member.workspaceId }).target)
      .toMatchObject({ provider: 'mock', model: 'mock-large' })
    // The security property of this chain is the recorded actor: the Host resolved it from
    // the live handle, so a request that named another authority could not have produced this.
    const operations = [...operationsTable(ctx.storageDomain).entries()].map(([, operation]) => operation)
    const managed = operations.filter(operation => operation.kind === 'team/member-managed-model-updated')
    expect(managed).toHaveLength(1)
    if (managed[0]!.kind !== 'team/member-managed-model-updated') throw new Error('unreachable')
    expect(managed[0]!.actor).toMatchObject({ kind: 'member', memberId: managerId })
    expect(managed[0]!.data.managerId).toBe(managerId)
    expect(managed[0]!.data.grantRefs).toHaveLength(1)
  })

  it('S4b keeps the pinned route after the Host default moves away from it', async () => {
    const { ctx, workspaceId, managerId, targetId, managerAgent, hostDefaultState } = await hostFixture()
    await ctx.agentTeam.grantMemberManagement({ requestId: hostRequestId('s2b-grant'), managerId,
      updateTargets: [targetId], updateFields: ['model', 'reasoningEffort'] })
    const inheriting = await ctx.agentTeam.addMember({ requestId: hostRequestId('s2b-inheriting'), workspaceId,
      handle: 'inheriting', description: 'Never managed', presetId: 'team-member', projectRefs: [] })

    const accepted = await ctx.agentTeam.submitManagedMemberUpdate(managerAgent, { requestId: hostRequestId('s2b-update'),
      targetMemberId: targetId, expectedTargetVersion: 0 as never,
      modelPatch: { kind: 'patch', reasoningEffort: 'high' as never } })
    expect(accepted).toMatchObject({ kind: 'accepted' })

    // The only way to see "still inheriting" is to move the default it would follow.
    hostDefaultState.current = { provider: 'mock', model: 'mock-mini' }
    const pinned = ctx.agentTeam.memberModelTarget({ memberId: targetId, workspaceId })
    expect(pinned.target).toMatchObject({ provider: 'mock', model: 'mock', reasoningEffort: 'high' })
    expect(pinned.targetVersion).toBe(1)
    // An unmanaged Member still reports no target at all: it follows the default, which is
    // exactly the shape the managed one stopped having.
    expect(ctx.agentTeam.memberModelTarget({ memberId: inheriting.status.member.memberId, workspaceId }).target).toBeNull()
  })

  it('H2b records the submitting manager as the actor even when a second manager holds an equal grant', async () => {
    const { ctx, workspaceId, managerId, targetId, managerAgent } = await hostFixture()
    const other = await ctx.agentTeam.addMember({ requestId: hostRequestId('h2b-other'), workspaceId,
      handle: 'other-manager', description: 'Also manages peers', presetId: 'team-member', projectRefs: [] })
    // Both managers hold a covering grant for the same target and field, so authorization alone
    // cannot tell which of them wrote: only the recorded actor can.
    for (const [requestIdValue, manager] of [['h2b-grant-a', managerId], ['h2b-grant-b', other.status.member.memberId]] as const) {
      const granted = await ctx.agentTeam.grantMemberManagement({ requestId: hostRequestId(requestIdValue),
        managerId: manager, updateTargets: [targetId], updateFields: ['model'] })
      expect(granted.kind).toBe('accepted')
    }
    const accepted = await ctx.agentTeam.submitManagedMemberUpdate(managerAgent, { requestId: hostRequestId('h2b-update'),
      targetMemberId: targetId, expectedTargetVersion: 0 as never,
      modelPatch: { kind: 'patch', provider: 'mock', model: 'mock-large' } })
    expect(accepted).toMatchObject({ kind: 'accepted' })

    const managed = [...operationsTable(ctx.storageDomain).entries()].map(([, operation]) => operation)
      .filter(operation => operation.kind === 'team/member-managed-model-updated')
    expect(managed).toHaveLength(1)
    if (managed[0]!.kind !== 'team/member-managed-model-updated') throw new Error('unreachable')
    expect(managed[0]!.actor).toMatchObject({ kind: 'member', memberId: managerId })
    expect(managed[0]!.data.managerId).toBe(managerId)
    // The other manager's grant was not the one spent.
    expect(managed[0]!.data.grantRefs).not.toContain('grant:not-spent')
  })

  it('H1 refuses an archived Member\'s Agent, whose live handle no longer resolves', async () => {
    const { ctx, managerId, targetId, managerAgent } = await hostFixture()
    await ctx.agentTeam.grantMemberManagement({ requestId: hostRequestId('h1-grant'), managerId, updateTargets: [targetId], updateFields: ['model'] })
    await ctx.agentTeam.archiveMember({ requestId: hostRequestId('h1-archive'), memberId: managerId })
    const refused = await ctx.agentTeam.submitManagedMemberUpdate(managerAgent, { requestId: hostRequestId('h1-update'),
      targetMemberId: targetId, expectedTargetVersion: 0 as never,
      modelPatch: { kind: 'patch', provider: 'mock', model: 'mock-large' } })
    expect(refused).toMatchObject({ kind: 'rejected', reason: 'unauthorized' })
  })
})
