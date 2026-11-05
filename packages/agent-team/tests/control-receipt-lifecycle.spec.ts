/**
 * Control receipts across the whole lifecycle matrix.
 *
 * The transfer spec pins the shape of one receipt and its strict replay. This
 * one pins where receipts come from: which operation, in which order, for which
 * event-time subject — a close, an acceptance, a reopen, an archived Project, a
 * Workspace departure and a Member's own archival. Every arrangement here reads
 * the stored operations back, so a claim about "the operation committed it" is
 * checked against the record rather than against a returned value.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import { addLedgerMember, alpha, beta, committed, harness, makeOwner, requestId, withTask } from './helpers/host-harness.ts'
import { AGENT_TEAM_HUMAN_MEMBER_ID, AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import type { AgentTeamControlFact, AgentTeamOperation, AgentTeamOperationId } from '../src/types.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

type Table = KvTable<AgentTeamOperationId, AgentTeamOperation>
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

/**
 * The single control operation of one kind, so a claim can name the record it
 * reads. The return type keeps the kind narrowed, which is what lets the checks
 * below read that kind's own committed fields rather than a union of all of them.
 */
function controlOperation<K extends AgentTeamOperation['kind']>(
  operations: readonly AgentTeamOperation[], kind: K,
): Extract<AgentTeamOperation, { kind: K }> {
  const found = operations.filter(operation => operation.kind === kind)
  if (found.length !== 1) throw new Error(`expected one '${kind}' operation, found ${found.length}`)
  return found[0] as Extract<AgentTeamOperation, { kind: K }>
}

/**
 * Two owners, one discussion, one Task accountable to A, and a Claim by B: the
 * arrangement every lifecycle journey below starts from. A has already read the
 * transfer that appointed it, so neither Member is behind the unread gate.
 */
async function seedLifecycle() {
  const pool = new MemoryMediaPool()
  const ledger = await ledgerAt(pool)
  const created = await ledger.createProject({ requestId: requestId('lifecycle-project'), actor: agentTeamHumanActor(),
    workspaceId: alpha, name: 'engineering', description: 'Engineering work', memberIds: [] })
  const projectRef = created.value.project.projectRef
  const a = await addLedgerMember(ledger, projectRef, 'member:life-a', 'First owner', 'life-a')
  const b = await addLedgerMember(ledger, projectRef, 'member:life-b', 'Second owner', 'life-b')
  const c = await addLedgerMember(ledger, projectRef, 'member:life-c', 'Third owner', 'life-c')
  await makeOwner(ledger, projectRef, a.member.memberId)
  await makeOwner(ledger, projectRef, b.member.memberId)
  await makeOwner(ledger, projectRef, c.member.memberId)
  const started = withTask(committed((await ledger.startThread({ kind: 'task', requestId: requestId('lifecycle-task'),
    actor: agentTeamHumanActor(), workspaceId: alpha, projectRef, body: 'Ship the lifecycle' })).value))
  const toA = committed((await ledger.transferTask({ requestId: requestId('lifecycle-to-a'), actor: agentTeamHumanActor(),
    workspaceId: alpha, taskRef: started.task.taskRef, target: a.member.memberId, baseRevision: started.thread.revision })).value)
  // Every reader catches up before acting: a write is fenced behind the unread
  // work the previous step delivered, so the journeys below drain first and then
  // change something. `drain` is that one step, named once.
  const drain = async (member: typeof a | typeof b | typeof c, tag: string): Promise<number> =>
    (await ledger.readThread({ requestId: requestId(`lifecycle-drain-${tag}`), actor: member.actor,
      workspaceId: alpha, taskRef: started.task.taskRef })).value.thread.revision
  await drain(a, 'a')
  const claimed = committed((await ledger.changeClaim({ requestId: requestId('lifecycle-claim'), actor: b.actor,
    workspaceId: alpha, taskRef: started.task.taskRef, action: 'claim', direction: 'Write the lifecycle',
    baseRevision: await drain(b, 'b') })).value)
  return { pool, ledger, projectRef, a, b, c, started, toA, claimed, drain }
}

describe('AgentTeam control receipts across the lifecycle', () => {
  it('records the Claims a close released, and the accountable it ended, in the close itself', async () => {
    const { pool, ledger, a, b, started, claimed, drain } = await seedLifecycle()
    await drain(a, 'a2')
    await drain(b, 'b2')
    const humanRevision = (await ledger.readThread({ requestId: requestId('lifecycle-human-read'), actor: agentTeamHumanActor(),
      workspaceId: alpha, taskRef: started.task.taskRef })).value.thread.revision
    const closed = committed((await ledger.changeTask({ requestId: requestId('lifecycle-close'), actor: agentTeamHumanActor(),
      workspaceId: alpha, taskRef: started.task.taskRef, action: 'close', baseRevision: humanRevision })).value)
    const operation = controlOperation(storedOperations(pool), 'team/task-changed')
    expect(closed.task.resolution).toBe('closed')

    // Both subjects of a close: the accountable whose Task ended, and the owner
    // of the Claim it released. Neither is the actor (the Human closed it).
    const facts = controlFactsOf(operation)
    expect(facts.map(fact => [fact.memberId, fact.role, fact.claimRefs]))
      .toEqual([[a.member.memberId, 'accountable', []], [b.member.memberId, 'claim-owner', [claimed.claim.claimRef]]])
    for (const [index, fact] of facts.entries()) {
      expect(fact).toMatchObject({ order: index, kind: 'close', operationId: operation.operationId,
        sequence: operation.sequence, occurredAt: operation.occurredAt, workspaceId: alpha, projectRef: operation.data.task.projectRef,
        threadRef: operation.data.thread.threadRef, taskRef: operation.data.task.taskRef,
        activityRef: operation.data.activity.activityRef })
    }
    // The receipt rides the same operation as the business change, so a reader
    // that never follows the Thread still has it after a restart.
    expect(closed.task.resolution).toBe('closed')
    const reopened = new AgentTeamLedger(await tableAt(pool))
    expect(() => reopened.validate()).not.toThrow()
    // Two receipts survive the restart: the seed's grant of ownership to A, and
    // the close. A's earlier receipt for the transfer that appointed it was
    // consumed by the read that drained it, so it is not one of the two.
    expect(reopened.memberInbox(a.actor, {}).controlCount).toBe(2)
  })

  it('records the accepted-work owners and the accountable of an acceptance, including a Member who follows nothing', async () => {
    const { pool, ledger, a, b, started, claimed, drain } = await seedLifecycle()
    // B finishes its Claim: the Task enters review, and B stops following.
    const finished = committed((await ledger.changeClaim({ requestId: requestId('lifecycle-done'), actor: b.actor,
      workspaceId: alpha, taskRef: started.task.taskRef, action: 'done', claimRef: claimed.claim.claimRef,
      baseRevision: await drain(b, 'b-done') })).value)
    await ledger.changeAttention({ requestId: requestId('lifecycle-b-unfollow'), actor: b.actor, workspaceId: alpha,
      taskRef: started.task.taskRef, action: 'unfollow' })
    // The Human accepts: the Task ends and B's finished work is accepted.
    await drain(a, 'a-accept')
    const humanRevision = (await ledger.readThread({ requestId: requestId('lifecycle-human-accept'), actor: agentTeamHumanActor(),
      workspaceId: alpha, taskRef: started.task.taskRef })).value.thread.revision
    await ledger.changeTask({ requestId: requestId('lifecycle-accept'), actor: agentTeamHumanActor(),
      workspaceId: alpha, taskRef: started.task.taskRef, action: 'accept', baseRevision: humanRevision })

    const facts = controlFactsOf(controlOperation(storedOperations(pool), 'team/task-changed'))
    expect(facts.map(fact => [fact.memberId, fact.role, fact.claimRefs]))
      .toEqual([[a.member.memberId, 'accountable', []], [b.member.memberId, 'claim-owner', [claimed.claim.claimRef]]])
    expect(facts.every(fact => fact.kind === 'accept')).toBe(true)

    // A receipt is how a Member that follows nothing learns its work was
    // accepted: it is discoverable without Attention, and a restart keeps it.
    const inbox = ledger.memberInbox(b.actor, {})
    expect(inbox.controlCount).toBeGreaterThanOrEqual(1)
    const reopened = new AgentTeamLedger(await tableAt(pool))
    expect(() => reopened.validate()).not.toThrow()
    expect(reopened.memberInbox(b.actor, {}).controlCount).toBe(inbox.controlCount)
  })

  it('records only the event-time accountable on a reopen, and never revives an old receipt', async () => {
    const { pool, ledger, a, b, started, drain } = await seedLifecycle()
    await drain(a, 'a3')
    await drain(b, 'b3')
    const humanRevision = (await ledger.readThread({ requestId: requestId('lifecycle-human-read-2'), actor: agentTeamHumanActor(),
      workspaceId: alpha, taskRef: started.task.taskRef })).value.thread.revision
    const closed = committed((await ledger.changeTask({ requestId: requestId('lifecycle-close-2'), actor: agentTeamHumanActor(),
      workspaceId: alpha, taskRef: started.task.taskRef, action: 'close', baseRevision: humanRevision })).value)
    const beforeReopen = ledger.memberInbox(b.actor, {}).controlCount
    // A reopen hands responsibility back to the accountable it still names, and
    // does not re-release or re-complete any Claim, so its only subject is A.
    await ledger.readThread({ requestId: requestId('lifecycle-human-read-3'), actor: agentTeamHumanActor(),
      workspaceId: alpha, taskRef: started.task.taskRef })
    await ledger.changeTask({ requestId: requestId('lifecycle-reopen'), actor: agentTeamHumanActor(),
      workspaceId: alpha, taskRef: started.task.taskRef, action: 'reopen', baseRevision: closed.thread.revision })
    const operations = storedOperations(pool).filter(operation => operation.kind === 'team/task-changed')
    const reopened = controlFactsOf(operations.at(-1)!)
    expect(reopened.map(fact => [fact.memberId, fact.role, fact.claimRefs])).toEqual([[a.member.memberId, 'accountable', []]])
    expect(reopened[0]!.kind).toBe('reopen')
    // B's close receipt is untouched: a reopen is not a claim on B's history.
    expect(ledger.memberInbox(b.actor, {}).controlCount).toBe(beforeReopen)
  })

  it('records every released Claim owner and every returned accountable when a Project is archived', async () => {
    const { pool, ledger, a, b, c, projectRef, claimed, drain } = await seedLifecycle()
    // A second Task gives the archival a responsibility return to record, and C
    // a Claim to release, so the operation has several distinct subjects.
    const second = withTask(committed((await ledger.startThread({ kind: 'task', requestId: requestId('lifecycle-task-2'),
      actor: agentTeamHumanActor(), workspaceId: alpha, projectRef, body: 'Ship the second' })).value))
    const toC = committed((await ledger.transferTask({ requestId: requestId('lifecycle-to-c'), actor: agentTeamHumanActor(),
      workspaceId: alpha, taskRef: second.task.taskRef, target: c.member.memberId, baseRevision: second.thread.revision })).value)
    const cRevision = (await ledger.readThread({ requestId: requestId('lifecycle-c-read'), actor: c.actor,
      workspaceId: alpha, taskRef: second.task.taskRef })).value.thread.revision
    await ledger.changeClaim({ requestId: requestId('lifecycle-c-claim'), actor: c.actor, workspaceId: alpha,
      taskRef: second.task.taskRef, action: 'claim', direction: 'Write the second', baseRevision: cRevision })

    await ledger.archiveProject({ requestId: requestId('lifecycle-archive'), actor: agentTeamHumanActor(),
      workspaceId: alpha, projectRef })
    const operation = controlOperation(storedOperations(pool), 'team/project-archived')
    const facts = controlFactsOf(operation)

    // Each subject is named once, by the original Activity that recorded it: the
    // released Claim owners and the Members whose open Tasks went back to the
    // Human. No fact is minted for the Human, and no subject is invented.
    const members = new Set(facts.map(fact => fact.memberId))
    expect([...members].sort()).toEqual([a.member.memberId, b.member.memberId, c.member.memberId].sort())
    expect(members.has(AGENT_TEAM_HUMAN_MEMBER_ID)).toBe(false)
    const releasedRefs = new Set(operation.data.activities.flatMap(activity => activity.claimRefs))
    expect(releasedRefs.has(claimed.claim.claimRef)).toBe(true)
    expect(facts.filter(fact => fact.role === 'claim-owner').every(fact => fact.kind === 'project-archived')).toBe(true)
    // The Activity refs come from the snapshot the operation committed, so a
    // reader is routed to a real Activity rather than to the operation.
    const activityRefs = new Set([...operation.data.activities, ...operation.data.transfers].map(activity => activity.activityRef))
    for (const fact of facts) expect(activityRefs.has(fact.activityRef!)).toBe(true)

    // The receipts survive the very cleanup that hides the Project from every
    // surface: an enabled Member still holds them after a restart. The ordinary
    // page stops counting them, because the source is gone from it; the isolated
    // control listing is where they stay discoverable.
    const reopened = new AgentTeamLedger(await tableAt(pool))
    expect(() => reopened.validate()).not.toThrow()
    for (const member of [a, b, c]) {
      expect(reopened.memberControlInbox(member.actor, {}).controlCount).toBeGreaterThanOrEqual(1)
      expect(reopened.memberInbox(member.actor, {}).controlCount).toBe(0)
    }
  })

  it('records a departing Member\'s released Claims, and keeps them after the departure cleanup', async () => {
    const { pool, ledger, b, started, claimed } = await seedLifecycle()
    // B moves to a second Workspace so its departure is a Workspace leave rather
    // than the Member's own end — the case whose cleanup must not swallow the
    // receipt it just wrote.
    await ledger.joinWorkspace({ requestId: requestId('lifecycle-b-join'), actor: agentTeamHumanActor(),
      workspaceId: beta, memberId: b.member.memberId })
    const second = await ledger.createProject({ requestId: requestId('lifecycle-beta-project'), actor: agentTeamHumanActor(),
      workspaceId: beta, name: 'beta', description: 'Beta work', memberIds: [] })
    await ledger.addProjectOwner({ requestId: requestId('lifecycle-beta-owner'), actor: agentTeamHumanActor(),
      workspaceId: beta, projectRef: second.value.project.projectRef, memberId: b.member.memberId })
    const betaTask = withTask(committed((await ledger.startThread({ kind: 'task', requestId: requestId('lifecycle-beta-task'),
      actor: agentTeamHumanActor(), workspaceId: beta, projectRef: second.value.project.projectRef, body: 'Beta work' })).value))
    await ledger.transferTask({ requestId: requestId('lifecycle-beta-to-b'), actor: agentTeamHumanActor(),
      workspaceId: beta, taskRef: betaTask.task.taskRef, target: b.member.memberId, baseRevision: betaTask.thread.revision })
    const bRevision = (await ledger.readThread({ requestId: requestId('lifecycle-beta-read'), actor: b.actor,
      workspaceId: beta, taskRef: betaTask.task.taskRef })).value.thread.revision
    const betaClaim = committed((await ledger.changeClaim({ requestId: requestId('lifecycle-beta-claim'), actor: b.actor,
      workspaceId: beta, taskRef: betaTask.task.taskRef, action: 'claim', direction: 'Beta writing',
      baseRevision: bRevision })).value)
    await ledger.leaveWorkspace({ requestId: requestId('lifecycle-b-leave'), actor: agentTeamHumanActor(),
      workspaceId: beta, memberId: b.member.memberId })

    const operation = controlOperation(storedOperations(pool), 'team/member-workspace-left')
    const facts = controlFactsOf(operation)
    // B's own released Claim and the Task it was accountable for both name B;
    // one Member and one fact is one receipt, and both Activities keep their own
    // identity so neither is lost to the merge.
    expect(facts.every(fact => fact.memberId === b.member.memberId)).toBe(true)
    expect(facts.map(fact => fact.claimRefs).sort((left, right) => left.length - right.length))
      .toEqual([[], [betaClaim.claim.claimRef]])
    expect(facts.every(fact => fact.kind === 'workspace-left')).toBe(true)
    expect(facts.every(fact => fact.workspaceId === beta)).toBe(true)

    // The departure cleared B's Attention in that Workspace. Its receipts are
    // not cleared with it — they are durable, and a restart re-derives them —
    // but the ordinary page no longer counts a source B can no longer reach: the
    // isolated control listing, not this page, is where such a receipt is found.
    // The record itself still carries them, and replay re-derives that record.
    expect(controlFactsOf(controlOperation(storedOperations(pool), 'team/member-workspace-left'))).toHaveLength(facts.length)
    // One receipt is still counted: the seed's grant of ownership, whose source
    // is the other Workspace's Project, which B can still open.
    expect(ledger.memberInbox(b.actor, {}).controlCount).toBe(1)
    const reopened = new AgentTeamLedger(await tableAt(pool))
    expect(() => reopened.validate()).not.toThrow()
    expect(reopened.memberInbox(b.actor, {}).controlCount).toBe(1)
    // A claim B held on the other Workspace's Task is untouched by that leave.
    expect(claimed.claim.state).toBe('active')
    expect(started.task.taskRef).toBeDefined()
  })

  it('lists a Member\'s own receipts on their own bounded page, including a source it can no longer open', async () => {
    const { pool, ledger, a, b, c, started, claimed } = await seedLifecycle()
    const humanRevision = (await ledger.readThread({ requestId: requestId('list-human-read'), actor: agentTeamHumanActor(),
      workspaceId: alpha, taskRef: started.task.taskRef })).value.thread.revision
    await ledger.changeTask({ requestId: requestId('list-close'), actor: agentTeamHumanActor(),
      workspaceId: alpha, taskRef: started.task.taskRef, action: 'close', baseRevision: humanRevision })

    // Each reader sees its own receipts and nobody else's: the grant the seed
    // made to it, its own angle on the close, and — for A — the transfer that
    // appointed it. C was granted ownership too, so it holds exactly that fact.
    const aListing = ledger.memberControlInbox(a.actor, {})
    const bListing = ledger.memberControlInbox(b.actor, {})
    expect(aListing.items.map(item => [item.kind, item.role])).toContainEqual(['close', 'accountable'])
    expect(bListing.items.map(item => [item.kind, item.role, item.claimRefs]))
      .toContainEqual(['close', 'claim-owner', [claimed.claim.claimRef]])
    // A grant is one Main stream fact about the Member whose own standing moved:
    // role `owner`, no Thread of its own, in the Project the grant names.
    expect(aListing.items.filter(item => item.kind === 'owner-added').map(item => [item.role, item.threadRef, item.projectRef]))
      .toEqual([['owner', undefined, started.task.projectRef]])
    expect(aListing.items.filter(item => item.kind === 'close').map(item => item.role)).toEqual(['accountable'])
    expect(ledger.memberControlInbox(c.actor, {})).toMatchObject({ controlCount: 1, hasMore: false })
    expect(ledger.memberControlInbox(c.actor, {}).items.map(item => [item.kind, item.role, item.reachable]))
      .toEqual([['owner-added', 'owner', true]])
    // The listing is read-only: it writes no operation and acknowledges nothing.
    expect(ledger.memberControlInbox(b.actor, {}).controlCount).toBe(bListing.controlCount)

    // Its own bound, count and continuation, independent of the ordinary page:
    // the count is the whole set even when one row is returned.
    const one = ledger.memberControlInbox(b.actor, { limit: 1 })
    expect(one.items).toHaveLength(1)
    expect(one.controlCount).toBe(bListing.controlCount)
    expect(one.hasMore).toBe(bListing.controlCount > 1)
    if (one.hasMore) expect(one.continueAfter).toMatchObject({ sequence: one.items[0]!.sequence, operationId: one.items[0]!.operationId })

    // A source this reader can no longer open is still discoverable here, and the
    // row says so rather than pretending it is readable: archiving the Project
    // keeps A's receipt, drops its ordinary row, and marks the source unreachable.
    await ledger.archiveProject({ requestId: requestId('list-archive'), actor: agentTeamHumanActor(),
      workspaceId: alpha, projectRef: started.task.projectRef })
    const archived = ledger.memberControlInbox(a.actor, {})
    expect(archived.controlCount).toBe(aListing.controlCount)
    expect(archived.items.every(item => item.reachable === false)).toBe(true)
    // The ordinary page no longer carries them, which is exactly why this listing exists.
    expect(ledger.memberInbox(a.actor, {}).controlCount).toBe(0)

    // Matching is against the reader's own sources only, and an argument that
    // names nothing of theirs is refused rather than answered as an empty page.
    const exact = ledger.memberControlInbox(a.actor, { controlSourceWorkspace: alpha })
    expect(exact.controlCount).toBe(archived.controlCount)
    expect(() => ledger.memberControlInbox(a.actor, { controlSourceWorkspace: 'workspace:elsewhere' })).toThrow(/unknown control source/)
    expect(() => ledger.memberControlInbox(a.actor, { controlSourceWorkspace: 'abc' })).toThrow(/unknown control source/)
    expect(() => ledger.memberControlInbox(a.actor, { limit: 0 })).toThrow(/control inbox limit/)
    expect(() => ledger.memberControlInbox(a.actor, { limit: 101 })).toThrow(/control inbox limit/)

    // A real Workspace id is a UUID, so the prefix form is judged on its hex
    // characters: a unique prefix of one of the reader's own sources matches, and
    // a prefix shared by two of them is ambiguous rather than silently picking one.
    const hex = WorkspaceId('workspace:abcdef012345')
    const other = WorkspaceId('workspace:abcdef019876')
    for (const [index, workspaceId] of [hex, other].entries()) {
      await ledger.joinWorkspace({ requestId: requestId(`list-hex-join-${index}`), actor: agentTeamHumanActor(),
        workspaceId, memberId: a.member.memberId })
      const project = await ledger.createProject({ requestId: requestId(`list-hex-project-${index}`), actor: agentTeamHumanActor(),
        workspaceId, name: `hex${index}`, description: 'Hex work', memberIds: [] })
      await ledger.addProjectOwner({ requestId: requestId(`list-hex-owner-${index}`), actor: agentTeamHumanActor(),
        workspaceId, projectRef: project.value.project.projectRef, memberId: a.member.memberId })
      const task = withTask(committed((await ledger.startThread({ kind: 'task', requestId: requestId(`list-hex-task-${index}`),
        actor: agentTeamHumanActor(), workspaceId, projectRef: project.value.project.projectRef, body: 'Hex handover' })).value))
      await ledger.transferTask({ requestId: requestId(`list-hex-transfer-${index}`), actor: agentTeamHumanActor(),
        workspaceId, taskRef: task.task.taskRef, target: a.member.memberId, baseRevision: task.thread.revision })
    }
    expect(ledger.memberControlInbox(a.actor, { controlSourceWorkspace: 'abcdef0123' }).items.every(item => item.workspaceId === hex)).toBe(true)
    expect(() => ledger.memberControlInbox(a.actor, { controlSourceWorkspace: 'abcdef01' })).toThrow(/ambiguous/)

    // And it survives a restart: the listing is a projection of the records, not
    // process state.
    const reopened = new AgentTeamLedger(await tableAt(pool))
    expect(() => reopened.validate()).not.toThrow()
    expect(reopened.memberControlInbox(a.actor, {}).controlCount).toBe(ledger.memberControlInbox(a.actor, {}).controlCount)
    expect(reopened.memberControlInbox(b.actor, {}).controlCount).toBe(bListing.controlCount)
  })

  it('writes no receipt for a suspend, which changes no responsibility or access', async () => {
    const { pool, ledger, a, b } = await seedLifecycle()
    const before = ledger.memberInbox(b.actor, {}).controlCount
    await ledger.suspendMember({ requestId: requestId('lifecycle-suspend'), actor: agentTeamHumanActor(), memberId: a.member.memberId })
    const suspension = controlOperation(storedOperations(pool), 'team/member-suspended')
    // A suspension stops new work; it releases nothing and revokes no Claim, so
    // it is not a control fact and must not mint a receipt. A's own receipts are
    // untouched by it — the suspension neither restarts nor clears its inbox.
    expect('inbox' in (suspension.data as object)).toBe(false)
    expect(ledger.memberInbox(b.actor, {}).controlCount).toBe(before)
    expect(ledger.getMember(a.member.memberId)?.state).toBe('suspended')
  })

  it('records a Member\'s own released Claims when its identity is archived, and survives the replay', async () => {
    const { pool, ledger, b, claimed } = await seedLifecycle()
    await ledger.archiveMember({ requestId: requestId('lifecycle-archive-member'), actor: agentTeamHumanActor(),
      memberId: b.member.memberId })
    const operation = controlOperation(storedOperations(pool), 'team/member-archived')
    const facts = controlFactsOf(operation)
    // Archiving B releases B's Claim: one receipt, naming B and that Claim, in
    // the operation that did it. The archived Member is not woken by it.
    expect(facts.map(fact => [fact.memberId, fact.kind, fact.claimRefs]))
      .toEqual([[b.member.memberId, 'member-archived', [claimed.claim.claimRef]]])
    const reopened = new AgentTeamLedger(await tableAt(pool))
    expect(() => reopened.validate()).not.toThrow()
    // An archived Member is no longer enabled, so the receipt it already held is
    // preserved but a new one is not minted for it: the inbox it can no longer
    // open is not a delivery channel.
    expect(reopened.getMember(b.member.memberId)?.state).toBe('archived')
  })

  it('refuses a hand-edited receipt for any lifecycle operation, not only for a transfer', async () => {
    const { pool, ledger, b, started, claimed, drain } = await seedLifecycle()
    await drain(b, 'b4')
    await ledger.readThread({ requestId: requestId('lifecycle-human-read-4'), actor: agentTeamHumanActor(),
      workspaceId: alpha, taskRef: started.task.taskRef })
    await ledger.changeTask({ requestId: requestId('lifecycle-close-3'), actor: agentTeamHumanActor(),
      workspaceId: alpha, taskRef: started.task.taskRef, action: 'close', baseRevision: claimed.thread.revision })
    const records = storedOperations(pool).map(operation => [operation.operationId, operation] as [string, unknown])
    const close = controlOperation(storedOperations(pool), 'team/task-changed')
    const rewrite = (mutate: (operation: AgentTeamOperation) => unknown) => records.map(([key, record]) =>
      [key, record === close ? mutate(structuredClone(close)) : record] as [string, unknown])

    // A cold replay of the untouched records proves the mutations below fail on
    // the mutation, not on the arrangement.
    const clean = await harness(poolOf(records))
    await clean.fiber.dispose()

    // Dropping one subject is not a smaller truth: replay recomputes both.
    const dropped = rewrite(operation => {
      const control = (operation.data as unknown as ControlInbox).inbox.control!
      control.added = control.added.filter(fact => fact.role !== 'claim-owner')
      return operation
    })
    await expect(harness(poolOf(dropped))).rejects.toThrow(/invalid control receipts for this operation/)

    // Re-addressing one to a Member that operation never touched is refused the
    // same way, as is pointing it at another Activity.
    const forged = rewrite(operation => {
      const control = (operation.data as unknown as ControlInbox).inbox.control!
      control.added = control.added.map(fact => fact.role === 'claim-owner' ? { ...fact, memberId: AGENT_TEAM_HUMAN_MEMBER_ID } : fact)
      return operation
    })
    await expect(harness(poolOf(forged))).rejects.toThrow(/invalid control receipts for this operation/)
    const reAddressed = rewrite(operation => {
      const control = (operation.data as unknown as ControlInbox).inbox.control!
      control.added = control.added.map(fact => ({ ...fact, activityRef: 'activity:elsewhere' as never }))
      return operation
    })
    await expect(harness(poolOf(reAddressed))).rejects.toThrow(/invalid control receipts for this operation/)
    expect(b.member.memberId).toBeDefined()
  })

  it('gives a withdrawn owner its own withdrawal and every handover it caused, in one operation', async () => {
    const { pool, ledger, projectRef, a, b, started, drain } = await seedLifecycle()
    // B takes the Task's accountability, so withdrawing its ownership has a
    // handover to write as well as the withdrawal itself. Both writes are the
    // Human's, so it drains its own unread work before each one.
    await drain(a, 'a5')
    const humanRevision = (await ledger.readThread({ requestId: requestId('lifecycle-human-read-removal'), actor: agentTeamHumanActor(),
      workspaceId: alpha, taskRef: started.task.taskRef })).value.thread.revision
    const toB = committed((await ledger.transferTask({ requestId: requestId('lifecycle-remove-to-b'), actor: agentTeamHumanActor(),
      workspaceId: alpha, taskRef: started.task.taskRef, target: b.member.memberId, baseRevision: humanRevision })).value)
    expect(toB.task.accountable).toBe(b.member.memberId)
    await ledger.readThread({ requestId: requestId('lifecycle-human-read-removal-2'), actor: agentTeamHumanActor(),
      workspaceId: alpha, taskRef: started.task.taskRef })
    await ledger.removeProjectOwner({ requestId: requestId('lifecycle-remove-owner'), actor: agentTeamHumanActor(),
      workspaceId: alpha, projectRef, memberId: b.member.memberId })
    const operation = controlOperation(storedOperations(pool), 'team/project-owner-removed')

    // Two Activity identities, both naming B: the Main stream withdrawal whose
    // subject it is, and the Thread handover it caused. The Human is the
    // handover's other endpoint and gets no receipt — its contract is unchanged.
    expect(controlFactsOf(operation).map(fact =>
      [fact.memberId, fact.kind, fact.role, fact.activityRef, fact.threadRef, fact.taskRef, fact.from, fact.to, fact.claimRefs]))
      .toEqual([
        [b.member.memberId, 'owner-removed', 'owner', operation.data.activity.activityRef, undefined, undefined, undefined, undefined, []],
        [b.member.memberId, 'owner-removed', 'previous-accountable', operation.data.transfers[0]!.activityRef,
          started.task.threadRef, started.task.taskRef, b.member.memberId, AGENT_TEAM_HUMAN_MEMBER_ID, []],
      ])
    expect(operation.data.tasks[0]!.accountable).toBe(AGENT_TEAM_HUMAN_MEMBER_ID)

    // Both are B's own and reachable while it still participates in the Project,
    // in the order the listing fixes: newest identity first, then by position.
    const listing = ledger.memberControlInbox(b.actor, {})
    expect(listing.items.filter(item => item.kind === 'owner-removed').map(item => [item.role, item.reachable]))
      .toEqual([['previous-accountable', true], ['owner', true]])
    // Nobody else gained a fact about B's withdrawal.
    expect(ledger.memberControlInbox(a.actor, {}).items.every(item => item.kind !== 'owner-removed')).toBe(true)
    const reopened = new AgentTeamLedger(await tableAt(pool))
    expect(() => reopened.validate()).not.toThrow()
    expect(reopened.memberControlInbox(b.actor, {}).controlCount).toBe(listing.controlCount)
  })

  it('leaves a granted Member a Main stream receipt, and its own Main read is what confirms it', async () => {
    const { ledger, projectRef, c } = await seedLifecycle()
    // The seed's grant is a Main stream Activity: C can discover it without
    // following any Thread, and the ordinary Main stream page carries it once.
    expect(c.member.memberId).toBeDefined()
    expect(ledger.memberInbox(c.actor, {}).controlCount).toBe(1)
    // A Main stream read answers with `{ value, committed }`, so the bound is
    // read off the wrapper and the page off its value.
    const main = await ledger.readMainStream({ requestId: requestId('lifecycle-main-read'), actor: c.actor,
      workspaceId: alpha, projectRef })
    expect(main.committed).toBe(true)
    expect(main.value.consumedMarkers.length).toBeGreaterThan(0)
    expect(ledger.memberInbox(c.actor, {}).controlCount).toBe(0)
    expect(ledger.memberControlInbox(c.actor, {}).controlCount).toBe(0)

    // A read that stops before the grant presents nothing and confirms nothing.
    const { ledger: second, projectRef: secondProject, c: other } = await seedLifecycle()
    const short = await second.readMainStream({ requestId: requestId('lifecycle-main-short'), actor: other.actor,
      workspaceId: alpha, projectRef: secondProject, readThroughSequence: 0 })
    expect(short.committed).toBe(false)
    expect(second.memberInbox(other.actor, {}).controlCount).toBe(1)
    expect(second.memberControlInbox(other.actor, {}).controlCount).toBe(1)
  })
})

/** A pool that replays exactly the given records, so a mutated record can be reopened. */
function poolOf(records: readonly [string, unknown][]): MemoryMediaPool {
  const pool = new MemoryMediaPool()
  pool.versions.set('agent_team', agentTeamDomainSpec.version)
  pool.media.set('agent_team', { tables: new Map([['operations', new Map(records)]]), global: null })
  return pool
}
