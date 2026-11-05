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
 * Two Project owners and one open Task accountable to nobody yet: the shape both
 * handover journeys below start from.
 */
async function seedOwners(rulesVersion = AGENT_TEAM_RULES_VERSION) {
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
  return { pool, ledger, projectRef, a, b, started, toA }
}

/**
 * The same arrangement with the Task then handed A → B. The second handover is
 * deliberately A's own act, so the previous accountable is also the actor.
 */
async function seedTwoTransfers(rulesVersion = AGENT_TEAM_RULES_VERSION) {
  const seed = await seedOwners(rulesVersion)
  const { ledger, a, b, started, toA } = seed
  // A is now accountable and has not read the transfer that appointed it, so its
  // own write is fenced behind the ordinary unread gate until it reads.
  const aRead = await ledger.readThread({ requestId: requestId('control-a-read'), actor: a.actor,
    workspaceId: alpha, taskRef: started.task.taskRef })
  const toB = committed((await ledger.transferTask({ requestId: requestId('control-to-b'), actor: a.actor,
    workspaceId: alpha, taskRef: started.task.taskRef, target: b.member.memberId, baseRevision: aRead.value.thread.revision })).value)
  return { ...seed, toB }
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
    await expect(harness(poolOf(dropped))).rejects.toThrow(/invalid control receipts for this operation/)

    // Re-addressing the receipt to another identity is refused the same way.
    const forged = rewrite(operation => {
      const control = (operation.data as unknown as ControlInbox).inbox.control!
      control.added = control.added.map(fact => fact.role === 'previous-accountable' ? { ...fact, memberId: AGENT_TEAM_HUMAN_MEMBER_ID } : fact)
      return operation
    })
    await expect(harness(poolOf(forged))).rejects.toThrow(/invalid control receipts for this operation/)

    // Pointing the receipt at another Activity is refused too: its source address
    // must be the Activity the operation itself committed.
    const reAddressed = rewrite(operation => {
      const control = (operation.data as unknown as ControlInbox).inbox.control!
      control.added = control.added.map(fact => ({ ...fact, activityRef: 'activity:elsewhere' as never }))
      return operation
    })
    await expect(harness(poolOf(reAddressed))).rejects.toThrow(/invalid control receipts for this operation/)
  })

  it('makes a receipt discoverable without Attention, counts it once beside an Activity marker, and lets a read consume exactly it', async () => {
    const { pool, ledger, projectRef, a, b, started } = await seedOwners()

    // Seeding wrote membership and ownership notices into the Main stream, which
    // are unrelated unread facts; both readers drain that page first so the
    // counts below speak only about the Thread and its receipts.
    await ledger.readMainStream({ requestId: requestId('control-a-main'), actor: a.actor, workspaceId: alpha, projectRef })
    await ledger.readMainStream({ requestId: requestId('control-b-main'), actor: b.actor, workspaceId: alpha, projectRef })

    // The handover that appointed A is itself a receipt A has not confirmed, so
    // reading it is what drains A — receipts are read through the ordinary route.
    const drained = await ledger.readThread({ requestId: requestId('control-a-drain'), actor: a.actor, workspaceId: alpha,
      taskRef: started.task.taskRef })
    expect(ledger.memberInbox(a.actor, {})).toMatchObject({ controlCount: 0, totalUnreadCount: 0, totalDirectCount: 0 })

    // A then stops following, so the only reason its own handover is unread for A
    // is A's own receipt on the far side: no Attention, no marker.
    await ledger.changeAttention({ requestId: requestId('control-a-unfollow'), actor: a.actor, workspaceId: alpha,
      taskRef: started.task.taskRef, action: 'unfollow' })
    const handover = committed((await ledger.transferTask({ requestId: requestId('control-a-to-b'), actor: a.actor, workspaceId: alpha,
      taskRef: started.task.taskRef, target: b.member.memberId, baseRevision: drained.value.thread.revision })).value)
    const activityRef = handover.activity.activityRef

    // A is not following and A caused the fact; the receipt still puts the
    // Activity in A's own unread picture, once.
    const aInbox = ledger.memberInbox(a.actor, {})
    expect(aInbox).toMatchObject({ controlCount: 1, totalUnreadCount: 1 })
    expect(aInbox.items.map(item => [item.thread.threadRef, item.unreadCount, item.directCount]))
      .toEqual([[started.task.threadRef, 1, 0]])

    // B follows as the new accountable AND holds a receipt for the same fact: the
    // Activity is one unread fact, not two.
    const bInbox = ledger.memberInbox(b.actor, {})
    expect(bInbox).toMatchObject({ controlCount: 1, totalUnreadCount: 1 })
    expect(bInbox.items.map(item => [item.thread.threadRef, item.unreadCount]))
      .toEqual([[started.task.threadRef, 1]])

    // A reads the Thread: the read presents that Activity and consumes exactly
    // A's receipt, leaving A no unread work in it.
    await ledger.readThread({ requestId: requestId('control-a-consume'), actor: a.actor, workspaceId: alpha, taskRef: started.task.taskRef })
    const storedRead = storedOperations(pool).find(operation => operation.kind === 'team/thread-read'
      && operation.requestId === 'control-a-consume')
    expect(storedRead).toBeDefined()
    const removed = (storedRead!.data as unknown as ControlInbox).inbox.control?.removed ?? []
    expect(removed.map(fact => [fact.memberId, fact.role, fact.activityRef])).toEqual([[a.member.memberId, 'previous-accountable', activityRef]])
    expect(ledger.memberInbox(a.actor, {})).toMatchObject({ controlCount: 0, totalUnreadCount: 0 })
    // B's receipt is untouched: another Member's read is not B's acknowledgement.
    expect(ledger.memberInbox(b.actor, {})).toMatchObject({ controlCount: 1, totalUnreadCount: 1 })

    // The consumption is durable, not process state: the same records replay.
    const reopened = new AgentTeamLedger(await tableAt(pool))
    expect(() => reopened.validate()).not.toThrow()
    expect(reopened.memberInbox(a.actor, {})).toMatchObject({ controlCount: 0, totalUnreadCount: 0 })
    expect(reopened.memberInbox(b.actor, {})).toMatchObject({ controlCount: 1, totalUnreadCount: 1 })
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

  it('adopts the receipt rules before the first new operation, and back-fills nothing', async () => {
    // A ledger an older build wrote: two owners, a Task, one handover, no receipts.
    const { pool, projectRef, b, started } = await seedTwoTransfers(2)
    const before = storedOperations(pool)
    // The current build's own version: the one this ledger has not adopted yet.
    const notYetAdopted = (operation: AgentTeamOperation): boolean =>
      operation.kind === 'team/rules-version-adopted' && operation.data.version === AGENT_TEAM_RULES_VERSION
    // The older build adopted its own rules version when it started; it has never
    // seen the receipt rules.
    expect(before.some(operation => operation.kind === 'team/rules-version-adopted')).toBe(true)
    expect(before.some(notYetAdopted)).toBe(false)

    // The current build opens it. The adoption is written by initialize's own
    // queued task, so it is appended as the newest operation and nothing is
    // rewritten behind it.
    const ledger = new AgentTeamLedger(await tableAt(pool))
    await ledger.initialize()
    const after = storedOperations(pool)
    const adopted = after.filter(notYetAdopted)
    expect(adopted).toHaveLength(1)
    expect(after.at(-1)).toBe(adopted[0])
    expect(adopted[0]!.sequence).toBe(before.at(-1)!.sequence + 1)
    expect(after.slice(0, before.length)).toEqual(before)

    // The first business operation the adopted ledger writes carries receipts:
    // the rules are in force from here on, and only from here on. B is the
    // accountable the handover left behind, so B is the actor that hands on.
    const c = await addLedgerMember(ledger, projectRef, 'member:adopt-c', 'Third owner', 'adopt-c')
    await makeOwner(ledger, projectRef, c.member.memberId)
    const bRead = await ledger.readThread({ requestId: requestId('adopt-b-read'), actor: b.actor,
      workspaceId: alpha, taskRef: started.task.taskRef })
    const toC = committed((await ledger.transferTask({ requestId: requestId('adopt-to-c'), actor: b.actor, workspaceId: alpha,
      taskRef: started.task.taskRef, target: c.member.memberId, baseRevision: bRead.value.thread.revision })).value)
    const transfer = transferOf(storedOperations(pool), c.member.memberId)
    expect(transfer.sequence).toBeGreaterThan(adopted[0]!.sequence)
    expect(transfer.sequence).toBe(toC.receipt.sequence)
    expect(controlFactsOf(transfer).map(fact => [fact.memberId, fact.role]))
      .toEqual([[c.member.memberId, 'accountable'], [b.member.memberId, 'previous-accountable']])
    // The pre-adoption handovers still have no receipts of their own.
    expect(controlFactsOf(transferOf(before, b.member.memberId))).toEqual([])

    // And the whole journey closes on the original medium: the new accountable
    // reads the Thread that presents its own receipt, and the reopened ledger
    // re-derives the same picture from the same records.
    const bBefore = ledger.memberInbox(b.actor, {}).controlCount
    const cBefore = ledger.memberInbox(c.actor, {}).controlCount
    await ledger.readThread({ requestId: requestId('adopt-c-read'), actor: c.actor,
      workspaceId: alpha, taskRef: started.task.taskRef })
    // The read consumed the Thread receipt and left the Main stream grant alone:
    // a Thread read does not confirm a fact it never presented.
    expect(ledger.memberInbox(c.actor, {}).controlCount).toBe(cBefore - 1)
    expect(ledger.memberControlInbox(c.actor, {}).items.map(item => [item.kind, item.role]))
      .toEqual([['owner-added', 'owner']])
    // Another Member's read is not B's acknowledgement.
    expect(ledger.memberInbox(b.actor, {}).controlCount).toBe(bBefore)
    const reopened = new AgentTeamLedger(await tableAt(pool))
    expect(() => reopened.validate()).not.toThrow()
    expect(reopened.memberInbox(c.actor, {})).toMatchObject({ controlCount: cBefore - 1 })
    expect(reopened.memberInbox(b.actor, {})).toMatchObject({ controlCount: bBefore })
  })

  it('refuses a receipt smuggled into an operation written before the rules existed', async () => {
    const { pool, a } = await seedTwoTransfers(2)
    const target = transferOf(storedOperations(pool), a.member.memberId)
    const smuggled = {
      memberId: a.member.memberId, activityRef: target.data.activity.activityRef,
      operationId: target.operationId, sequence: target.sequence, order: 0, occurredAt: target.occurredAt,
      kind: 'transfer' as const, role: 'accountable' as const, workspaceId: alpha,
      projectRef: target.data.task.projectRef, threadRef: target.data.thread.threadRef, taskRef: target.data.task.taskRef,
      claimRefs: Object.freeze([]), from: target.data.activity.from, to: target.data.activity.to,
    }
    const records = storedOperations(pool).map(operation => [operation.operationId, operation] as [string, unknown])
    const tampered = records.map(([key, record]) => [key, record === target
      ? Object.freeze({ ...structuredClone(target),
        data: Object.freeze({ ...structuredClone(target.data),
          inbox: Object.freeze({ ...structuredClone(target.data.inbox), control: Object.freeze({ added: Object.freeze([smuggled]), removed: Object.freeze([]) }) }) }) })
      : record] as [string, unknown])
    // The untouched records replay; the smuggled one is refused rather than
    // read as a receipt the ledger never wrote.
    const clean = await harness(poolOf(records))
    await clean.fiber.dispose()
    await expect(harness(poolOf(tampered))).rejects.toThrow(/control receipts/)
  })

  it('answers a repeated request from its first operation, so a retry mints no second receipt', async () => {
    const { pool, ledger, a, b, started, toA } = await seedOwners()
    const first = committed((await ledger.transferTask({ requestId: requestId('retry-transfer'), actor: agentTeamHumanActor(),
      workspaceId: alpha, taskRef: started.task.taskRef, target: b.member.memberId, baseRevision: toA.thread.revision })).value)

    // The same request and payload is answered from the stored operation: no
    // second transfer, no second receipt set. The retry is resolved from the
    // record, so it is not a commit and it writes nothing new.
    const before = storedOperations(pool).length
    const again = await ledger.transferTask({ requestId: requestId('retry-transfer'), actor: agentTeamHumanActor(),
      workspaceId: alpha, taskRef: started.task.taskRef, target: b.member.memberId, baseRevision: toA.thread.revision })
    expect(again.committed).toBe(false)
    expect(again.value).toMatchObject({ task: { accountable: b.member.memberId } })
    const transfers = storedOperations(pool).filter(operation => operation.requestId === requestId('retry-transfer'))
    expect(storedOperations(pool)).toHaveLength(before)
    expect(transfers).toHaveLength(1)
    expect(transfers[0]!.sequence).toBe(first.receipt.sequence)
    expect(controlFactsOf(transfers[0]!).map(fact => [fact.memberId, fact.role]))
      .toEqual([[b.member.memberId, 'accountable'], [a.member.memberId, 'previous-accountable']])

    // The same request id with a different intent is refused, not silently
    // rewritten into the operation it already produced.
    await expect(ledger.transferTask({ requestId: requestId('retry-transfer'), actor: agentTeamHumanActor(),
      workspaceId: alpha, taskRef: started.task.taskRef, target: a.member.memberId, baseRevision: started.thread.revision }))
      .rejects.toThrow(/request id .* was reused/)
  })
})
