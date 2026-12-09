import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import { addLedgerMember, alpha, committed, harness, makeOwner, requestId, storedPool, withTask } from './helpers/host-harness.ts'
import { AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import type { AgentTeamOperation } from '../src/types.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

type Table = KvTable<never, AgentTeamOperation>

async function tableAt(pool: MemoryMediaPool): Promise<Table> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  cleanups.push(async () => { await facility.closeAll() })
  const domain = await ctx.storageDomain.open(agentTeamDomainSpec)
  return domain.table('operations') as unknown as Table
}

async function ledgerAt(pool: MemoryMediaPool): Promise<AgentTeamLedger> {
  const ledger = new AgentTeamLedger(await tableAt(pool))
  await ledger.initialize()
  return ledger
}

function storedOperations(pool: MemoryMediaPool): AgentTeamOperation[] {
  return [...pool.media.get('agent_team')!.tables.get('operations')!.values()]
    .map(record => record as AgentTeamOperation)
    .sort((left, right) => left.sequence - right.sequence)
}

/** The single task-changed operation of one kind, so a grid can name its record. */
function taskChangedOfKind(operations: readonly AgentTeamOperation[], activityKind: string): Extract<AgentTeamOperation, { kind: 'team/task-changed' }> {
  const found = operations.filter(operation => operation.kind === 'team/task-changed'
    && (operation.data as { activity: { kind: string } }).activity.kind === activityKind)
  if (found.length !== 1) throw new Error(`expected one task-changed '${activityKind}', found ${found.length}`)
  return found[0] as Extract<AgentTeamOperation, { kind: 'team/task-changed' }>
}

type TaskChangedOperation = Extract<AgentTeamOperation, { kind: 'team/task-changed' }>

const rewrite = (records: Array<[string, unknown]>, target: AgentTeamOperation, mutate: (operation: TaskChangedOperation) => unknown) =>
  records.map(([key, record]) => [key, record === target ? mutate(structuredClone(target) as TaskChangedOperation) : record] as [string, unknown])

/**
 * The shared world: Human creates a Project; owners A and B and enabled
 * member C join. The Human starts a Task (Human-accountable); A, B and C
 * follow while it is still Human-accountable — the claim records' inbox
 * derivation then names no attention row and a Human-only responsibility
 * recipient, so a claim-record actor forge cannot surface as an inbox
 * difference instead of the authority message; B claims and finishes it
 * (in_review); the Human transfers the Task to A; A accepts (owner, holds no
 * claim — legal), A closes, the Human reopens. Every step runs through the
 * real request boundary, so the only forged facts in each grid below are the
 * authorization facts the grid names, inside the records that carry them.
 */
async function seedAuthority(): Promise<{ pool: MemoryMediaPool }> {
  const pool = new MemoryMediaPool()
  const ledger = await ledgerAt(pool)
  const created = await ledger.createProject({ requestId: requestId('auth-project'), actor: agentTeamHumanActor(),
    workspaceId: alpha, name: 'authority', description: 'Authority rejection grids', memberIds: [] })
  const projectRef = created.value.project.projectRef
  const a = await addLedgerMember(ledger, projectRef, 'member:auth-a', 'Owner A', 'auth-a')
  const b = await addLedgerMember(ledger, projectRef, 'member:auth-b', 'Owner B', 'auth-b')
  const c = await addLedgerMember(ledger, projectRef, 'member:auth-c', 'Bystander C', 'auth-c')
  await makeOwner(ledger, projectRef, a.member.memberId)
  await makeOwner(ledger, projectRef, b.member.memberId)
  const started = withTask(committed((await ledger.startThread({ kind: 'task', requestId: requestId('auth-task'),
    actor: agentTeamHumanActor(), workspaceId: alpha, projectRef, body: 'Ship authority' })).value))
  const drain = async (actor: typeof a.actor | typeof b.actor | typeof c.actor | ReturnType<typeof agentTeamHumanActor>, tag: string): Promise<number> =>
    (await ledger.readThread({ requestId: requestId(`auth-drain-${tag}`), actor: actor as never,
      workspaceId: alpha, taskRef: started.task.taskRef })).value.thread.revision
  // B and C follow while the Task is still Human-accountable: the claim's
  // inbox derivation then has no attention row and a Human-only responsibility
  // recipient set, so a later actor forge on the claim records cannot surface
  // as an inbox difference instead of the authority message. A follows too —
  // the transfer below would start A's attention anyway.
  await ledger.changeAttention({ requestId: requestId('auth-follow-a'), actor: a.actor, workspaceId: alpha,
    taskRef: started.task.taskRef, action: 'follow' })
  await ledger.changeAttention({ requestId: requestId('auth-follow-b'), actor: b.actor, workspaceId: alpha,
    taskRef: started.task.taskRef, action: 'follow' })
  await ledger.changeAttention({ requestId: requestId('auth-follow-c'), actor: c.actor, workspaceId: alpha,
    taskRef: started.task.taskRef, action: 'follow' })
  const claimed = committed((await ledger.changeClaim({ requestId: requestId('auth-claim'), actor: b.actor,
    workspaceId: alpha, taskRef: started.task.taskRef, action: 'claim', direction: 'Work by B',
    baseRevision: await drain(b.actor, 'b') })).value)
  await ledger.changeClaim({ requestId: requestId('auth-claim-done'), actor: b.actor,
    workspaceId: alpha, taskRef: started.task.taskRef, action: 'done', claimRef: claimed.claim.claimRef,
    baseRevision: await drain(b.actor, 'b2') })
  await ledger.transferTask({ requestId: requestId('auth-transfer'), actor: agentTeamHumanActor(),
    workspaceId: alpha, taskRef: started.task.taskRef, target: a.member.memberId, baseRevision: await drain(agentTeamHumanActor(), 'human0') })
  await ledger.changeTask({ requestId: requestId('auth-accept'), actor: a.actor,
    workspaceId: alpha, taskRef: started.task.taskRef, action: 'accept', baseRevision: await drain(a.actor, 'a') })
  await ledger.changeTask({ requestId: requestId('auth-close'), actor: a.actor,
    workspaceId: alpha, taskRef: started.task.taskRef, action: 'close', baseRevision: await drain(a.actor, 'a2') })
  await ledger.changeTask({ requestId: requestId('auth-reopen'), actor: agentTeamHumanActor(),
    workspaceId: alpha, taskRef: started.task.taskRef, action: 'reopen', baseRevision: await drain(agentTeamHumanActor(), 'human') })
  return { pool }
}

/** The stored records as [key, record] pairs, in replay order. */
function recordsOf(pool: MemoryMediaPool): Array<[string, unknown]> {
  return [...pool.media.get('agent_team')!.tables.get('operations')!.entries()]
    .map(([id, operation]) => [id, operation] as [string, unknown])
}

describe('ledger replay rejects forged authority records', () => {
  it('R1 rejects a reopen whose prior accountable was rewritten to a non-owner', async () => {
    const { pool } = await seedAuthority()
    const operations = storedOperations(pool)
    const records = recordsOf(pool)
    // Cold replay of the untouched records first: the mutations below must fail
    // on the mutation, not on the arrangement.
    const cleanHarness = await harness(storedPool(records))
    await cleanHarness.fiber.dispose()
    // Forgery: the close record is the reopen's priorTask carrier, and the
    // reopen validates its inbox against what the close left behind — so the
    // close record's own fields carry the whole rewrite: the authorization
    // pair (actor and stored accountable) moves to bystander C, who owns
    // nothing, and the close's own inbox follows the same record's new actor
    // (the recipient set excludes the actor, so the activity markers move
    // from {B, C} to {A, B}). Control receipts read the pre-operation
    // projection, where A is still accountable, so they do not move. Only
    // the reopen's :6083 line reads what this rewrite broke.
    const close = taskChangedOfKind(operations, 'close')
    const inbox = close.data.inbox
    const forgedInbox = {
      ...inbox,
      activityMarkers: {
        ...inbox.activityMarkers,
        added: inbox.activityMarkers.added
          .map(marker => marker.memberId === 'member:auth-b' ? { ...marker, memberId: 'member:auth-a' }
            : marker.memberId === 'member:auth-c' ? { ...marker, memberId: 'member:auth-b' } : marker),
      },
    }
    const forged = rewrite(records, close, operation => ({
      ...operation,
      actor: { kind: 'member' as const, memberId: 'member:auth-c', handle: 'auth-c' },
      data: { ...operation.data, activity: { ...operation.data.activity, actor: 'member:auth-c' },
        task: { ...operation.data.task, accountable: 'member:auth-c' }, inbox: forgedInbox },
    }))
    await expect(harness(storedPool(forged))).rejects.toThrow('invalid Task accountable on reopen')
    // Positive control, same world: the same rewrite with a real Project owner
    // as the pair (markers move to {A, C}) boots clean — the refusal above is
    // R1's line, not a broken fixture.
    const controlInbox = {
      ...inbox,
      activityMarkers: {
        ...inbox.activityMarkers,
        added: inbox.activityMarkers.added
          .map(marker => marker.memberId === 'member:auth-b' ? { ...marker, memberId: 'member:auth-a' } : marker),
      },
    }
    // The reopen record itself carries the revival wake for the accountable it
    // found in its prior Task, so the control moves that one field of the
    // reopen too ([A] -> [B]) — its own world's derivation, not a new forgery.
    const reopenRecord = taskChangedOfKind(operations, 'reopen')
    const control = rewrite(records, close, operation => ({
      ...operation,
      actor: { kind: 'member' as const, memberId: 'member:auth-b', handle: 'auth-b' },
      data: { ...operation.data, activity: { ...operation.data.activity, actor: 'member:auth-b' },
        task: { ...operation.data.task, accountable: 'member:auth-b' }, inbox: controlInbox },
    })).map(([key, record]) => [key, record === reopenRecord
      ? { ...reopenRecord, data: { ...reopenRecord.data,
        activity: { ...reopenRecord.data.activity, refollowedMembers: ['member:auth-b'] },
        inbox: { ...reopenRecord.data.inbox,
          attention: { ...reopenRecord.data.inbox.attention,
            set: reopenRecord.data.inbox.attention.set.map(marker =>
              marker.memberId === 'member:auth-a' ? { ...marker, memberId: 'member:auth-b' } : marker) },
          activityMarkers: { ...reopenRecord.data.inbox.activityMarkers,
            added: reopenRecord.data.inbox.activityMarkers.added
              .map(marker => marker.memberId === 'member:auth-b' ? { ...marker, memberId: 'member:auth-a' }
                : marker.memberId === 'member:auth-a' ? { ...marker, memberId: 'member:auth-b' } : marker) },
          control: { ...reopenRecord.data.inbox.control,
            added: (reopenRecord.data.inbox.control?.added ?? []).map(fact =>
              fact.memberId === 'member:auth-a' ? { ...fact, memberId: 'member:auth-b' } : fact) } } } }
      : record] as [string, unknown])
    const controlHarness = await harness(storedPool(control))
    await controlHarness.fiber.dispose()
  })

  it('R2a rejects an acceptance whose actor was rewritten to a non-owner', async () => {
    const { pool } = await seedAuthority()
    const operations = storedOperations(pool)
    const records = recordsOf(pool)
    const accept = taskChangedOfKind(operations, 'accept')
    // Forgery: the accept record's own authorization pair moves to bystander C
    // — an enabled Project member who owns nothing. The inbox and control
    // derivations read claim owners and the pre-operation accountable, none of
    // which is the actor, so only the :6085 owner check can refuse this.
    const forged = rewrite(records, accept, operation => ({
      ...operation,
      actor: { kind: 'member' as const, memberId: 'member:auth-c', handle: 'auth-c' },
      data: { ...operation.data, activity: { ...operation.data.activity, actor: 'member:auth-c' } },
    }))
    await expect(harness(storedPool(forged))).rejects.toThrow('invalid Agent acceptance authority')
    // Positive control, same world: the actor moved to the real owner A boots
    // clean.
    const control = rewrite(records, accept, operation => ({
      ...operation,
      actor: { kind: 'member' as const, memberId: 'member:auth-a', handle: 'auth-a' },
      data: { ...operation.data, activity: { ...operation.data.activity, actor: 'member:auth-a' } },
    }))
    const controlHarness = await harness(storedPool(control))
    await controlHarness.fiber.dispose()
  })

  it('R2b rejects an acceptance whose actor was rewritten to an owner holding a Claim', async () => {
    const { pool } = await seedAuthority()
    const operations = storedOperations(pool)
    const records = recordsOf(pool)
    // Forgery: B's Claim is the authorization fact this grid moves. The two
    // claim records are the only carriers of that fact — the accept record
    // itself carries no claim ownership — so the owner/actor pair moves from B
    // to owner A across both records. Every claim record stays internally legal
    // (owner equals actor; B already followed, so neither record derives an
    // attention row; the responsibility recipients do not include the actor),
    // and the untouched accept then runs into :6085's held-Claim half.
    type ClaimChangedOperation = Extract<AgentTeamOperation, { kind: 'team/claim-created' | 'team/claim-done' }>
    const claimOfKind = (operations: readonly AgentTeamOperation[], kind: ClaimChangedOperation['kind']): ClaimChangedOperation => {
      const found = operations.filter(operation => operation.kind === kind)
      if (found.length !== 1) throw new Error(`expected one '${kind}' operation, found ${found.length}`)
      return found[0] as ClaimChangedOperation
    }
    const claimCreated = claimOfKind(operations, 'team/claim-created')
    const claimDone = claimOfKind(operations, 'team/claim-done')
    // The two claim records are the only carriers of the Claim's owner fact, so
    // both move together: owner and actor pair move to owner A in each record.
    const reownClaim = (claimOperation: ClaimChangedOperation): [string, unknown] => [claimOperation.operationId, {
      ...structuredClone(claimOperation),
      actor: { kind: 'member' as const, memberId: 'member:auth-a', handle: 'auth-a' },
      data: { ...structuredClone(claimOperation).data, claim: { ...structuredClone(claimOperation).data.claim, owner: 'member:auth-a' },
        activity: { ...structuredClone(claimOperation).data.activity, actor: 'member:auth-a' } },
    }]
    const forged = rewrite(records, claimDone, () => structuredClone(claimDone))
      .map(([key, record]) => record === claimCreated ? reownClaim(claimCreated)
        : (record as { operationId?: string }).operationId === claimDone.operationId ? reownClaim(claimDone)
        : [key, record] as [string, unknown])
    await expect(harness(storedPool(forged))).rejects.toThrow('invalid Agent acceptance authority')
    // Positive control, same world: the claims left owned by their real holder
    // (B) boot clean and the accept stands.
    const controlHarness = await harness(storedPool(records))
    await controlHarness.fiber.dispose()
  })

  it('R3 rejects a close whose actor was rewritten away from the accountable', async () => {
    const { pool } = await seedAuthority()
    const operations = storedOperations(pool)
    const records = recordsOf(pool)
    const close = taskChangedOfKind(operations, 'close')
    // Forgery: the close record's authorization pair moves to bystander C
    // while the stored accountable stays A — the :6086 equality is exactly
    // what this breaks, and it fires before the inbox comparison reads the
    // record. Control receipts read the pre-operation projection, where the
    // accountable is still A. Only :6086 bites.
    const forged = rewrite(records, close, operation => ({
      ...operation,
      actor: { kind: 'member' as const, memberId: 'member:auth-c', handle: 'auth-c' },
      data: { ...operation.data, activity: { ...operation.data.activity, actor: 'member:auth-c' } },
    }))
    await expect(harness(storedPool(forged))).rejects.toThrow('invalid accountable Task authority')
    // Positive control, same world: the pair moved back onto the accountable A
    // boots clean.
    const control = rewrite(records, close, operation => ({
      ...operation,
      actor: { kind: 'member' as const, memberId: 'member:auth-a', handle: 'auth-a' },
      data: { ...operation.data, activity: { ...operation.data.activity, actor: 'member:auth-a' } },
    }))
    const controlHarness = await harness(storedPool(control))
    await controlHarness.fiber.dispose()
  })
})
