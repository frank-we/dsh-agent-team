/**
 * The narrow control read: a receipt whose source the reader can no longer open.
 *
 * The transfer spec pins the receipt's shape and its strict replay; the lifecycle
 * spec pins which operation mints one. This one pins the only way such a receipt
 * is ever confirmed — a read that answers with the reader's own minimal immutable
 * event and the source address, and with nothing else: no discussion, no other
 * Member's history, no attachment, no internal path, no write token, and no
 * access. Every arrangement here reads the stored operations back, so a claim
 * about what was consumed is checked against the record.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import { addLedgerMember, alpha, committed, makeOwner, requestId, withTask } from './helpers/host-harness.ts'
import { AGENT_TEAM_HUMAN_MEMBER_ID, AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import type { AgentTeamControlFact, AgentTeamOperation, AgentTeamOperationId } from '../src/types.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

type Table = KvTable<AgentTeamOperationId, AgentTeamOperation>
type TransferOperation = Extract<AgentTeamOperation, { kind: 'team/task-accountable-changed' }>
type ControlInbox = { inbox: { control?: { added: AgentTeamControlFact[]; removed: AgentTeamControlFact[] } } }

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

function controlFactsOf(operation: AgentTeamOperation): readonly AgentTeamControlFact[] {
  return (operation.data as unknown as ControlInbox).inbox?.control?.added ?? []
}

function controlOperation<K extends AgentTeamOperation['kind']>(
  operations: readonly AgentTeamOperation[], kind: K,
): Extract<AgentTeamOperation, { kind: K }> {
  const found = operations.filter(operation => operation.kind === kind)
  if (found.length !== 1) throw new Error(`expected one '${kind}' operation, found ${found.length}`)
  return found[0] as Extract<AgentTeamOperation, { kind: K }>
}

/** The one operation that consumed this Member's receipts, so the record itself is the oracle. */
function controlReadOperation(pool: MemoryMediaPool): Extract<AgentTeamOperation, { kind: 'team/control-read' }> {
  return controlOperation(storedOperations(pool), 'team/control-read')
}

/** The transfer that appointed one Member, so the receipt it minted can be named exactly. */
function transferTo(operations: readonly AgentTeamOperation[], to: string): TransferOperation {
  const found = operations.find(operation => operation.kind === 'team/task-accountable-changed'
    && operation.data.activity.to === to)
  if (found === undefined || found.kind !== 'team/task-accountable-changed') throw new Error(`no transfer to '${to}'`)
  return found
}

/** This Member's own receipt inside one operation. */
function receiptOf(operation: AgentTeamOperation, memberId: string): AgentTeamControlFact {
  const fact = controlFactsOf(operation).find(candidate => candidate.memberId === memberId)
  if (fact === undefined) throw new Error(`no receipt for '${memberId}' in ${operation.operationId}`)
  return fact
}

/** The first receipt this Member holds anywhere in the ledger, for a swap test. */
function receiptOfMember(operations: readonly AgentTeamOperation[], memberId: string): AgentTeamControlFact {
  for (const operation of operations) {
    const fact = controlFactsOf(operation).find(candidate => candidate.memberId === memberId)
    if (fact !== undefined) return fact
  }
  throw new Error(`no receipt for '${memberId}' anywhere`)
}

/**
 * Two owners and one Task accountable to A, with A having been appointed by a
 * transfer it has not read: the arrangement every journey below starts from, so
 * both Members still hold the receipts the appointment minted. `drain` is the one
 * step that clears a Member's unread gate before it writes.
 */
async function seedNarrow() {
  const pool = new MemoryMediaPool()
  const ledger = await ledgerAt(pool)
  const created = await ledger.createProject({ requestId: requestId('narrow-project'), actor: agentTeamHumanActor(),
    workspaceId: alpha, name: 'engineering', description: 'Engineering work', memberIds: [] })
  const projectRef = created.value.project.projectRef
  const a = await addLedgerMember(ledger, projectRef, 'member:narrow-a', 'First owner', 'narrow-a')
  const b = await addLedgerMember(ledger, projectRef, 'member:narrow-b', 'Second owner', 'narrow-b')
  await makeOwner(ledger, projectRef, a.member.memberId)
  await makeOwner(ledger, projectRef, b.member.memberId)
  const started = withTask(committed((await ledger.startThread({ kind: 'task', requestId: requestId('narrow-task'),
    actor: agentTeamHumanActor(), workspaceId: alpha, projectRef, body: 'Hand this over' })).value))
  await ledger.transferTask({ requestId: requestId('narrow-to-a'), actor: agentTeamHumanActor(),
    workspaceId: alpha, taskRef: started.task.taskRef, target: a.member.memberId, baseRevision: started.thread.revision })
  const toA = transferTo(storedOperations(pool), a.member.memberId)
  const drain = async (member: typeof a | typeof b, tag: string): Promise<number> =>
    (await ledger.readThread({ requestId: requestId(`narrow-drain-${tag}`), actor: member.actor,
      workspaceId: alpha, taskRef: started.task.taskRef })).value.thread.revision
  return { pool, ledger, projectRef, a, b, started, toA, drain }
}

/** Withdraw B's ownership while B is accountable, so one operation names B twice. */
async function withdrawOwner(seed: Awaited<ReturnType<typeof seedNarrow>>) {
  const { ledger, projectRef, b, started } = seed
  // The Human drains its own unread work before each of its writes, exactly as
  // the lifecycle journeys do: a write is fenced behind the unread it delivered.
  const toBRevision = (await ledger.readThread({ requestId: requestId('narrow-human-read'), actor: agentTeamHumanActor(),
    workspaceId: alpha, taskRef: started.task.taskRef })).value.thread.revision
  await ledger.transferTask({ requestId: requestId('narrow-to-b'), actor: agentTeamHumanActor(),
    workspaceId: alpha, taskRef: started.task.taskRef, target: b.member.memberId, baseRevision: toBRevision })
  await ledger.removeProjectOwner({ requestId: requestId('narrow-remove-owner'), actor: agentTeamHumanActor(),
    workspaceId: alpha, projectRef, memberId: b.member.memberId })
  const operation = controlOperation(storedOperations(seed.pool), 'team/project-owner-removed')
  return { operation, facts: controlFactsOf(operation) }
}

/** Every key one object carries, so a result can be checked for what it does not hold. */
function keysOf(value: object): string[] {
  return Object.keys(value).sort()
}

describe('AgentTeam narrow control reads', () => {
  it('keeps a receipt discoverable in a source the reader can no longer open', async () => {
    const seed = await seedNarrow()
    const { ledger, pool, a, projectRef } = seed
    const before = ledger.memberControlInbox(a.actor, {})
    expect(before.controlCount).toBeGreaterThan(0)

    // Archiving the Project revokes the source: the ordinary page loses the
    // receipts, and the isolated listing keeps every one of them, marked. The
    // archival hands the open Task back, so A holds one more receipt than
    // before — which is exactly why this is a floor and not an equality.
    await ledger.archiveProject({ requestId: requestId('narrow-archive'), actor: agentTeamHumanActor(),
      workspaceId: alpha, projectRef })
    const archived = ledger.memberControlInbox(a.actor, {})
    expect(archived.controlCount).toBeGreaterThanOrEqual(before.controlCount)
    expect(archived.items.every(item => item.reachable === false)).toBe(true)
    expect(ledger.memberInbox(a.actor, {}).controlCount).toBe(0)

    // The listing is where such a receipt is discoverable, and its source
    // argument still matches a source the reader no longer takes part in,
    // because it matches the reader's own receipts rather than a participation
    // list that no longer holds it.
    expect(ledger.memberControlInbox(a.actor, { controlSourceWorkspace: alpha }).controlCount).toBe(archived.controlCount)
    expect(() => ledger.memberControlInbox(a.actor, { controlSourceWorkspace: 'workspace:elsewhere' }))
      .toThrow(/unknown control source/)
  })

  it('reads one receipt by its original Activity, and confirms only that one', async () => {
    const seed = await seedNarrow()
    const { ledger, pool, a, started, toA } = seed
    const fact = receiptOf(toA, a.member.memberId)
    expect(fact.activityRef).toBeDefined()
    const before = ledger.memberControlInbox(a.actor, {}).controlCount

    const read = await ledger.readControlFact({ requestId: requestId('narrow-read-activity'), actor: a.actor,
      activityRef: fact.activityRef })
    expect(read.committed).toBe(true)
    // The answer is the stored receipt itself, field for field: the minimal
    // immutable record the operation committed, nothing added.
    expect(read.value.facts).toEqual([fact])
    expect(read.value).toMatchObject({ workspaceId: alpha, projectRef: toA.data.task.projectRef,
      threadRef: started.task.threadRef, taskRef: started.task.taskRef, reachable: true })
    // Nothing a discussion, an attachment, another Member or a write would need
    // rides along: the result carries the receipt, the source address and today's
    // access statement, and no token of any kind.
    expect(keysOf(read.value)).toEqual(['access', 'facts', 'projectRef', 'reachable', 'receipt', 'taskRef', 'threadRef', 'workspaceId'])
    expect(keysOf(read.value.facts[0]!)).toEqual(keysOf(fact))
    expect(read.value.access).toBeTypeOf('string')

    // Exactly one receipt was consumed, by the very operation this read wrote.
    const operation = controlReadOperation(pool)
    expect(operation.sequence).toBe(read.value.receipt!.sequence)
    expect((operation.data as unknown as ControlInbox).inbox.control?.removed).toEqual([fact])
    expect(ledger.memberControlInbox(a.actor, {}).controlCount).toBe(before - 1)
  })

  it('reads its whole atomic group from one operation, in the operation\'s order', async () => {
    const seed = await seedNarrow()
    const { ledger, pool, a, b } = seed
    const { operation, facts } = await withdrawOwner(seed)
    // One withdrawal names B twice: its own owner standing, and the handover it
    // caused. Both are B's, in the order the operation committed them.
    expect(facts.length).toBeGreaterThan(1)
    expect(facts.every(fact => fact.memberId === b.member.memberId)).toBe(true)
    const before = ledger.memberControlInbox(b.actor, {}).controlCount

    const group = await ledger.readControlFact({ requestId: requestId('narrow-read-group'), actor: b.actor,
      operationId: operation.operationId })
    expect(group.committed).toBe(true)
    expect(group.value.facts).toEqual(facts)
    expect(group.value.facts.map(fact => fact.order)).toEqual([...facts.map(fact => fact.order)].sort((left, right) => left - right))
    // The whole group is one confirmation: either every receipt of it is
    // consumed or none is, so the count drops by the group's size at once.
    expect((controlReadOperation(pool).data as unknown as ControlInbox).inbox.control?.removed).toEqual(facts)
    expect(ledger.memberControlInbox(b.actor, {}).controlCount).toBe(before - facts.length)

    // Nothing else was taken: B's earlier receipts, and every other Member's,
    // are untouched by a read that named one operation.
    expect(ledger.memberControlInbox(a.actor, {}).items.length).toBeGreaterThan(0)
  })

  it('reads one Activity of a multi-fact operation as that single event', async () => {
    // A second arrangement, because the group read above consumed both facts:
    // one Activity identity addresses exactly one event, never the whole group.
    const seed = await seedNarrow()
    const { ledger, b } = seed
    const { facts } = await withdrawOwner(seed)
    const handover = facts.find(fact => fact.threadRef !== undefined)!
    const withdrawal = facts.find(fact => fact.threadRef === undefined)!
    expect(handover.activityRef).not.toBe(withdrawal.activityRef)

    const one = await ledger.readControlFact({ requestId: requestId('narrow-read-one'), actor: b.actor,
      activityRef: handover.activityRef })
    expect(one.value.facts).toEqual([handover])
    // The other event of the same operation stays unread: a read consumes the
    // fact it was shown, not the operation that committed it.
    expect(ledger.memberControlInbox(b.actor, {}).items.some(item => item.activityRef === withdrawal.activityRef)).toBe(true)
  })

  it('refuses an address that names no receipt of this reader, whoever asked', async () => {
    const seed = await seedNarrow()
    const { ledger, pool, a, b, toA } = seed
    const mine = receiptOf(toA, a.member.memberId)
    // B's own receipt from its ownership grant, so the swap below is a real
    // other Member's receipt rather than a ref that names nothing at all.
    const foreign = receiptOfMember(storedOperations(pool), b.member.memberId)
    const before = ledger.memberControlInbox(a.actor, {}).controlCount
    const denied = /no control receipt of Member 'member:narrow-a' is named by/

    // An unknown ref, another Member's receipt and a source this reader holds no
    // receipt in are one answer, and it never says which one it was.
    await expect(ledger.readControlFact({ requestId: requestId('narrow-unknown'), actor: a.actor,
      activityRef: 'activity:narrow-nothing' as typeof mine.activityRef })).rejects.toThrow(denied)
    await expect(ledger.readControlFact({ requestId: requestId('narrow-foreign'), actor: a.actor,
      activityRef: foreign.activityRef })).rejects.toThrow(denied)
    await expect(ledger.readControlFact({ requestId: requestId('narrow-foreign-source'), actor: a.actor,
      activityRef: mine.activityRef, controlSourceWorkspace: 'workspace:elsewhere' })).rejects.toThrow(denied)
    // The same refusal answers for another Member asking about this one's receipt.
    await expect(ledger.readControlFact({ requestId: requestId('narrow-swapped'), actor: b.actor,
      activityRef: mine.activityRef })).rejects.toThrow(/no control receipt of Member 'member:narrow-b' is named by/)

    // Nothing was consumed by any of them, and no operation was written.
    expect(ledger.memberControlInbox(a.actor, {}).controlCount).toBe(before)
    expect(storedOperations(pool).some(operation => operation.kind === 'team/control-read')).toBe(false)

    // The two identity forms are not interchangeable, and neither is optional.
    for (const [index, request] of [
      { requestId: requestId('narrow-both'), actor: a.actor, activityRef: mine.activityRef, operationId: mine.operationId },
      { requestId: requestId('narrow-neither'), actor: a.actor },
    ].entries()) {
      await expect(ledger.readControlFact(request as Parameters<AgentTeamLedger['readControlFact']>[0]),
        `address ${index}`).rejects.toThrow(/exactly one of activityRef or operationId/)
    }
  })

  it('confirms nothing when the rendered result does not fit the reading budget', async () => {
    const seed = await seedNarrow()
    const { ledger, pool, a, toA } = seed
    const fact = receiptOf(toA, a.member.memberId)
    const before = ledger.memberControlInbox(a.actor, {}).controlCount

    // The capacity decision runs inside the queue, before the record exists: a
    // refused preview consumes nothing and writes no operation.
    const refused = await ledger.readControlFact({ requestId: requestId('narrow-over-budget'), actor: a.actor,
      activityRef: fact.activityRef }, () => false)
    expect(refused.committed).toBe(false)
    expect(refused.value.receipt).toBeUndefined()
    expect(refused.value.facts).toEqual([fact])
    expect(storedOperations(pool).some(operation => operation.kind === 'team/control-read')).toBe(false)
    expect(ledger.memberControlInbox(a.actor, {}).controlCount).toBe(before)

    // A preview that accepts confirms it, which is what makes the refusal above
    // a decision rather than a default.
    const accepted = await ledger.readControlFact({ requestId: requestId('narrow-fits'), actor: a.actor,
      activityRef: fact.activityRef }, () => true)
    expect(accepted.committed).toBe(true)
    expect(ledger.memberControlInbox(a.actor, {}).controlCount).toBe(before - 1)
  })

  it('confirms a receipt without opening its source, and the source stays closed', async () => {
    const seed = await seedNarrow()
    const { ledger, pool, a, started, projectRef, toA } = seed
    const fact = receiptOf(toA, a.member.memberId)
    await ledger.archiveProject({ requestId: requestId('narrow-close-archive'), actor: agentTeamHumanActor(),
      workspaceId: alpha, projectRef })
    // Counted after the archival, whose own handover receipt is part of the set:
    // this read consumes the one receipt it named and nothing else.
    const before = ledger.memberControlInbox(a.actor, {}).controlCount

    const read = await ledger.readControlFact({ requestId: requestId('narrow-read-closed'), actor: a.actor,
      activityRef: fact.activityRef })
    expect(read.committed).toBe(true)
    // The receipt is confirmed, and today's access statement says why the source
    // cannot be opened — derived now, never stored with the fact.
    expect(read.value.reachable).toBe(false)
    expect(read.value.access).toMatch(/archived or gone/)
    // Exactly the receipt this read named is gone. A's own ownership grant is a
    // different fact, so it stays — a read consumes what it was shown.
    expect(ledger.memberControlInbox(a.actor, {}).controlCount).toBe(before - 1)

    // The narrow read restores no access: the ordinary read still refuses the
    // source on the archived Project's own terms, and so does a write aimed at
    // it — neither the receipt nor its confirmation is a permission.
    await expect(ledger.readThread({ requestId: requestId('narrow-ordinary-read'), actor: a.actor,
      workspaceId: alpha, taskRef: started.task.taskRef })).rejects.toThrow(/archived and no longer accepts Team work/)
    await expect(ledger.transferTask({ requestId: requestId('narrow-write'), actor: a.actor,
      workspaceId: alpha, taskRef: started.task.taskRef, target: AGENT_TEAM_HUMAN_MEMBER_ID,
      baseRevision: 1 })).rejects.toThrow(/archived and no longer accepts Team work/)
    // The confirmation itself is replay-exact: the same medium re-derives the
    // same consumed set, and A's other receipt is still there, still unread.
    const reopened = new AgentTeamLedger(await tableAt(pool))
    expect(() => reopened.validate()).not.toThrow()
    expect(reopened.memberControlInbox(a.actor, {}).controlCount).toBe(ledger.memberControlInbox(a.actor, {}).controlCount)
    expect(reopened.memberControlInbox(a.actor, {}).controlCount).toBe(before - 1)
    expect(reopened.memberControlInbox(a.actor, {}).items.some(item => item.activityRef === fact.activityRef)).toBe(false)
  })

  it('resolves a retried request from the stored record without consuming twice', async () => {
    const seed = await seedNarrow()
    const { ledger, pool, a, toA } = seed
    const fact = receiptOf(toA, a.member.memberId)
    const first = await ledger.readControlFact({ requestId: requestId('narrow-retry'), actor: a.actor,
      activityRef: fact.activityRef })
    expect(first.committed).toBe(true)

    // A retry answers with the very facts this read confirmed, taken from the
    // record's own delta — they are no longer in the projection — and writes
    // nothing new.
    const retry = await ledger.readControlFact({ requestId: requestId('narrow-retry'), actor: a.actor,
      activityRef: fact.activityRef })
    expect(retry.committed).toBe(false)
    expect(retry.value.receipt!.operationId).toBe(first.value.receipt!.operationId)
    expect(retry.value.facts).toEqual([fact])
    expect(storedOperations(pool).filter(operation => operation.kind === 'team/control-read')).toHaveLength(1)

    // The same request id with a different payload is a collision, not a retry.
    await expect(ledger.readControlFact({ requestId: requestId('narrow-retry'), actor: a.actor,
      operationId: fact.operationId })).rejects.toThrow(/was reused with a different operation or payload/)
  })

  it('survives a restart with the same consumed and unread sets', async () => {
    const seed = await seedNarrow()
    const { ledger, pool, a, b, toA } = seed
    const { operation, facts } = await withdrawOwner(seed)
    const mine = receiptOf(toA, a.member.memberId)
    await ledger.readControlFact({ requestId: requestId('narrow-restart-a'), actor: a.actor, activityRef: mine.activityRef })

    const reopened = new AgentTeamLedger(await tableAt(pool))
    expect(() => reopened.validate()).not.toThrow()
    // A's receipt stays consumed, B's whole group stays unread, and both counts
    // match what the writing ledger held.
    expect(reopened.memberControlInbox(a.actor, {}).controlCount)
      .toBe(ledger.memberControlInbox(a.actor, {}).controlCount)
    expect(reopened.memberControlInbox(b.actor, {}).controlCount).toBe(ledger.memberControlInbox(b.actor, {}).controlCount)
    expect(reopened.memberControlInbox(b.actor, {}).controlCount).toBeGreaterThanOrEqual(facts.length)
    // The group is still readable after the restart, and confirming it there is
    // the same operation the first ledger would have written.
    const after = await reopened.readControlFact({ requestId: requestId('narrow-restart-b'), actor: b.actor,
      operationId: operation.operationId })
    expect(after.value.facts).toEqual(facts)
    expect(reopened.memberControlInbox(b.actor, {}).controlCount)
      .toBe(ledger.memberControlInbox(b.actor, {}).controlCount - facts.length)
  })
})
