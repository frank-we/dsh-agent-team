/**
 * Control receipts: the recipient-private record that a Member was the
 * legitimate subject of a control fact when its operation committed.
 *
 * These checks pin the durable half of the N05 contract: receipts ride inside
 * the business operation itself, name only the endpoints that operation
 * committed, never mint a Human receipt, and are re-derived exactly during
 * strict replay so a dropped, forged or re-addressed receipt cannot survive a
 * restart.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import { addLedgerMember, alpha, committed, harness, makeOwner, requestId, withTask } from './helpers/host-harness.ts'
import { AGENT_TEAM_HUMAN_MEMBER_ID, AGENT_TEAM_RULES_VERSION, AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import type { AgentTeamControlFact, AgentTeamMemberId, AgentTeamOperation, AgentTeamOperationId } from '../src/types.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

type Table = KvTable<AgentTeamOperationId, AgentTeamOperation>
type TransferOperation = Extract<AgentTeamOperation, { kind: 'team/task-accountable-changed' }>
type ControlInbox = { inbox: { control?: { added: AgentTeamControlFact[]; removed: AgentTeamControlFact[] } } }

/** One operations table over this pool. */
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

async function ledgerAt(pool: MemoryMediaPool, rulesVersion: number): Promise<AgentTeamLedger> {
  const ledger = new AgentTeamLedger(await tableAt(pool), { rulesVersion })
  await ledger.initialize()
  return ledger
}

function storedOperations(pool: MemoryMediaPool): AgentTeamOperation[] {
  return [...pool.media.get('agent_team')!.tables.get('operations')!.values()]
    .map(record => record as AgentTeamOperation)
    .sort((left, right) => left.sequence - right.sequence)
}

function controlFactsOf(operation: AgentTeamOperation): readonly AgentTeamControlFact[] {
  return (operation.data as unknown as ControlInbox).inbox?.control?.added ?? []
}

function transferOf(operations: readonly AgentTeamOperation[], to: AgentTeamMemberId): TransferOperation {
  const found = operations.find(operation => operation.kind === 'team/task-accountable-changed' && operation.data.activity.to === to)
  if (found === undefined || found.kind !== 'team/task-accountable-changed') throw new Error(`no transfer to '${to}'`)
  return found
}

/** A pool that replays exactly the given records, so a mutated record can be reopened. */
function poolOf(records: readonly [string, unknown][]): MemoryMediaPool {
  const pool = new MemoryMediaPool()
  pool.versions.set('agent_team', agentTeamDomainSpec.version)
  pool.media.set('agent_team', { tables: new Map([['operations', new Map(records)]]), global: null })
  return pool
}

/**
 * Two Project owners, one Task, and the Task handed Human → A → B. The second
 * handover is deliberately A's own act, so the previous accountable is also the
 * actor.
 */
async function seedTwoTransfers(rulesVersion = AGENT_TEAM_RULES_VERSION) {
  const pool = new MemoryMediaPool()
  const ledger = await ledgerAt(pool, rulesVersion)
  const created = await ledger.createProject({ requestId: requestId('control-project'), actor: agentTeamHumanActor(),
    workspaceId: alpha, name: 'engineering', description: 'Engineering work', memberIds: [] })
  const projectRef = created.value.project.projectRef
  const a = await addLedgerMember(ledger, projectRef, 'member:control-a', 'First owner', 'control-a')
  const b = await addLedgerMember(ledger, projectRef, 'member:control-b', 'Second owner', 'control-b')
  await makeOwner(ledger, projectRef, a.member.memberId)
  await makeOwner(ledger, projectRef, b.member.memberId)
  const started = withTask(committed((await ledger.startThread({ kind: 'task', requestId: requestId('control-task'),
    actor: agentTeamHumanActor(), workspaceId: alpha, projectRef, body: 'Hand this over' })).value))
  const toA = committed((await ledger.transferTask({ requestId: requestId('control-to-a'), actor: agentTeamHumanActor(),
    workspaceId: alpha, taskRef: started.task.taskRef, target: a.member.memberId, baseRevision: started.thread.revision })).value)
  // A is now accountable and has not read the transfer that appointed it, so its
  // own write is fenced behind the ordinary unread gate until it reads.
  const aRead = await ledger.readThread({ requestId: requestId('control-a-read'), actor: a.actor,
    workspaceId: alpha, taskRef: started.task.taskRef })
  const toB = committed((await ledger.transferTask({ requestId: requestId('control-to-b'), actor: a.actor,
    workspaceId: alpha, taskRef: started.task.taskRef, target: b.member.memberId, baseRevision: aRead.value.thread.revision })).value)
  return { pool, ledger, projectRef, a, b, started, toA, toB }
}

describe('AgentTeam control receipts', () => {
  it('commits one receipt per transfer endpoint inside the transfer operation itself', async () => {
    const { pool, a, b, toB } = await seedTwoTransfers()
    const operations = storedOperations(pool)
    const humanToA = transferOf(operations, a.member.memberId)
    const aToB = transferOf(operations, b.member.memberId)
    expect(aToB.sequence).toBe(toB.receipt.sequence)

    // The Human hands the Task to A: exactly one receipt, for A. The Human's own
    // Activity and Inbox contract is unchanged, so no Human receipt is minted.
    expect(humanToA.data.activity.from).toBe(AGENT_TEAM_HUMAN_MEMBER_ID)
    expect(controlFactsOf(humanToA).map(fact => [fact.memberId, fact.role])).toEqual([[a.member.memberId, 'accountable']])

    // A hands it to B: both endpoints, new accountable first, in one operation.
    const handover = controlFactsOf(aToB)
    expect(handover.map(fact => [fact.memberId, fact.role])).toEqual([[b.member.memberId, 'accountable'], [a.member.memberId, 'previous-accountable']])
    for (const [index, fact] of handover.entries()) {
      expect(fact).toMatchObject({ order: index, kind: 'transfer', operationId: aToB.operationId, sequence: aToB.sequence,
        occurredAt: aToB.occurredAt, workspaceId: alpha, projectRef: aToB.data.task.projectRef,
        threadRef: aToB.data.thread.threadRef, taskRef: aToB.data.task.taskRef,
        activityRef: aToB.data.activity.activityRef, from: a.member.memberId, to: b.member.memberId, claimRefs: [] })
    }
    // The previous accountable IS the actor here, and still gets its own receipt:
    // being the actor is not being the subject.
    expect(aToB.data.activity.actor).toBe(a.member.memberId)
    expect(handover[1]!.memberId).toBe(aToB.data.activity.actor)
  })

  it('re-derives the receipt set during replay, so a dropped or re-addressed receipt cannot survive a restart', async () => {
    const { pool, b } = await seedTwoTransfers()
    const target = transferOf(storedOperations(pool), b.member.memberId)
    const records = storedOperations(pool).map(operation => [operation.operationId, operation] as [string, unknown])
    const rewrite = (mutate: (operation: TransferOperation) => unknown) =>
      records.map(([key, record]) => [key, record === target ? mutate(structuredClone(record) as TransferOperation) : record] as [string, unknown])

    // A cold replay of the untouched records first proves the mutations below fail
    // on the mutation and not on the arrangement.
    const clean = await harness(poolOf(records))
    await clean.fiber.dispose()

    // Dropping the previous accountable's receipt is not a smaller truth: replay
    // recomputes both endpoints from the transfer's own fields and refuses it.
    const dropped = rewrite(operation => {
      const control = (operation.data as unknown as ControlInbox).inbox.control!
      control.added = control.added.filter(fact => fact.role !== 'previous-accountable')
      return operation
    })
    await expect(harness(poolOf(dropped))).rejects.toThrow(/invalid Task transfer control receipts/)

    // Re-addressing the receipt to another identity is refused the same way.
    const forged = rewrite(operation => {
      const control = (operation.data as unknown as ControlInbox).inbox.control!
      control.added = control.added.map(fact => fact.role === 'previous-accountable' ? { ...fact, memberId: AGENT_TEAM_HUMAN_MEMBER_ID } : fact)
      return operation
    })
    await expect(harness(poolOf(forged))).rejects.toThrow(/invalid Task transfer control receipts/)

    // Pointing the receipt at another Activity is refused too: its source address
    // must be the Activity the operation itself committed.
    const reAddressed = rewrite(operation => {
      const control = (operation.data as unknown as ControlInbox).inbox.control!
      control.added = control.added.map(fact => ({ ...fact, activityRef: 'activity:elsewhere' as never }))
      return operation
    })
    await expect(harness(poolOf(reAddressed))).rejects.toThrow(/invalid Task transfer control receipts/)
  })

  it('writes no receipt under rules version 2, so an older segment keeps its stored bytes', async () => {
    const { pool, a } = await seedTwoTransfers(2)
    const stored = storedOperations(pool)
    expect(stored.filter(operation => 'inbox' in (operation.data as object))
      .every(operation => (operation.data as unknown as ControlInbox).inbox.control === undefined)).toBe(true)
    // The transfer still happened; only its receipts are absent.
    expect(transferOf(stored, a.member.memberId).data.task.accountable).toBe(a.member.memberId)
    // The same records still replay under the version that wrote them.
    const reopened = new AgentTeamLedger(await tableAt(pool), { rulesVersion: 2 })
    expect(reopened.status().rulesVersion).toBe(2)
    expect(() => reopened.validate()).not.toThrow()
  })
})
