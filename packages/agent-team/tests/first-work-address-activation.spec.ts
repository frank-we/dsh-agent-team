/**
 * Card #123: a joined Workspace address that never started comes up on the work
 * that summons it — a direct mention at that address, or a Task responsibility
 * (start, promotion, transfer) that just landed on the Member — and on nothing
 * else. A join, an ordinary Attention update, a read, an owner grant, a reminder
 * or a mention of somebody else leaves the address asleep, an address that
 * already holds a Binding recovers through the addressed recovery entry instead,
 * and a first start that failed keeps its debt and its own diagnostic without
 * retrying on the next fact.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { agentTeamHostActor, agentTeamHumanActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamMemberId, AgentTeamOperation, AgentTeamOperationId, AgentTeamProjectRef } from '../src/types.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import { attemptsOf, deliveryOf } from './helpers/notification-actual.ts'

vi.setConfig({ testTimeout: 90_000 })

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
  vi.restoreAllMocks()
})

/** One beta attach the case can physically count and fail on demand. */
interface Attach {
  calls: number
  fail: boolean
}

/** Every operation this run wrote, captured at the ledger's single write seam. */
const recordPuts = (team: MemberBootResult['ctx']['agentTeam']): AgentTeamOperation[] => {
  const table = team['ledger']!['table'] as unknown as {
    put: (key: AgentTeamOperationId, value: AgentTeamOperation) => Promise<void>
  }
  const recorded: AgentTeamOperation[] = []
  const realPut = table.put.bind(table)
  vi.spyOn(table, 'put').mockImplementation(async (key, value) => {
    recorded.push(value)
    return realPut(key, value)
  })
  return recorded
}

interface Host {
  readonly drainRouteWriters: () => Promise<void>
  readonly notificationEffectTails: Map<AgentTeamMemberId, Promise<void>>
  readonly memberLifecycleTails: Map<AgentTeamMemberId, Promise<void>>
  readonly recoveryEffects: Set<Promise<unknown>>
}

async function world(tag: string, attach: Attach = { calls: 0, fail: false }) {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 24; index += 1) adapter.enqueue(textResponse('noted'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const ledger = team['ledger']! as AgentTeamLedger
  const recorded = recordPuts(team)
  const alpha = await team.createProject({
    requestId: requestId(`${tag}-alpha`), workspaceId: harness.workspaceId, name: `Alpha ${tag}`, description: '',
  })
  const added = await team.addMember({
    requestId: requestId(`${tag}-member`), workspaceId: harness.workspaceId,
    handle: 'reader', description: '', presetId: 'team-member', projectRefs: [alpha.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const origin = originExecutionFixture(team, memberId).read()!

  // Beta is a real registered Workspace with a live directory: only its attach
  // is a counted stub, so a failure lands where the ledger already committed a
  // Binding instead of somewhere the production path cannot reach.
  const beta = WorkspaceId(`workspace:first-work-${tag}`)
  const betaDir = join(harness.root, `beta-${tag}`)
  await mkdir(betaDir, { recursive: true })
  harness.workspaces.set(beta, {
    id: beta,
    path: betaDir,
    attachSession: async () => {
      attach.calls += 1
      if (attach.fail) throw new Error('FIRST_WORK_ATTACH_REFUSED')
    },
  })
  await team.joinWorkspace({ requestId: requestId(`${tag}-join`), workspaceId: beta, memberId })
  const betaProject = await team.createProject({
    requestId: requestId(`${tag}-beta`), workspaceId: beta, name: `Beta ${tag}`, description: '', memberIds: [memberId],
  })
  const betaRef: AgentTeamProjectRef = betaProject.project.projectRef
  const host = team as unknown as Host

  const key: WorkspaceExecutionKey = { memberId, workspaceId: beta }
  const originKey: WorkspaceExecutionKey = { memberId, workspaceId: harness.workspaceId }
  const betaStatus = () => team.membersForClient({ workspaceId: beta })
    .find(entry => entry.member.memberId === memberId)?.execution
  const originStatus = () => team.membersForClient({ workspaceId: harness.workspaceId })
    .find(entry => entry.member.memberId === memberId)?.execution
  const betaHandle = () => team['executionOwners'].lookup(key)?.handle
  const betaBinding = () => ledger.executionBindingOf(memberId, beta)
  const originBinding = () => ledger.executionBindingOf(memberId, harness.workspaceId)
  const bindingCreates = () => recorded.filter(operation => operation.kind === 'team/member-binding-created'
    && (operation.data as { binding: { memberId: string; workspaceId: string } }).binding.memberId === memberId
    && (operation.data as { binding: { workspaceId: string } }).binding.workspaceId === beta).length

  /**
   * Drain what the Host started for this commit and let the agents settle: the
   * deferred notification queue, the Member's lifecycle chain, and every tracked
   * recovery effect. A lifecycle callback may queue a successor, so the read is
   * repeated until it finds nothing.
   */
  const settle = async (): Promise<void> => {
    for (let round = 0; round < 12; round += 1) {
      await new Promise<void>(resolve => setImmediate(resolve))
      const tails = [...host.notificationEffectTails.values(), ...host.memberLifecycleTails.values(), ...host.recoveryEffects]
      if (tails.length === 0) break
      await Promise.allSettled(tails.map(tail => tail.then(() => {}, () => {})))
    }
    await origin.agent.whenIdle()
    const handle = betaHandle()
    if (handle !== undefined) await handle.agent.whenIdle()
    await host.drainRouteWriters()
    await Promise.allSettled([...host.recoveryEffects])
  }
  await settle()

  const mentionMain = async (token: string) => {
    const out = await team.postMainMessage({ requestId: requestId(`${tag}-main-${token}`), workspaceId: beta, projectRef: betaRef, body: `@reader ${token}` })
    if (out.kind !== 'committed') throw new Error('the beta Main post did not commit')
    return out
  }
  const startThreadWith = async (tag2: string, body: string, kind: 'discussion' | 'task' = 'discussion', accountable?: AgentTeamMemberId) => {
    const out = await team.startThread({ requestId: requestId(`${tag}-${tag2}`), workspaceId: beta, projectRef: betaRef, kind, body,
      ...(accountable === undefined ? {} : { accountable }) })
    if (out.kind !== 'committed') throw new Error(`the beta ${tag2} did not commit`)
    return out
  }
  const mentionThread = async (token: string) => startThreadWith(`thread-${token}`, `@reader ${token}`)
  const replyMention = async (token: string) => {
    const opened = await startThreadWith(`open-${token}`, 'beta opening')
    const out = await team.reply({ requestId: requestId(`${tag}-reply-${token}`), workspaceId: beta,
      threadRef: opened.thread.threadRef, baseRevision: opened.thread.revision, body: `@reader ${token}` })
    if (out.kind !== 'committed') throw new Error('the beta reply did not commit')
    return out
  }

  // What this address still owes: the Thread facts (where the Message ref lives)
  // and the Main stream standing (where its markers live). Both are reads, so
  // taking them never consumes the debt they report.
  const betaDebt = () => {
    const snapshot = ledger.notificationSnapshot(memberId, { workspaceId: beta })
    const standing = team.mainStreamHistoryForAgent(origin.agent, { workspaceId: beta, projectRef: betaRef }).standing
    return {
      threads: snapshot.threads.map(item => String(item.item.thread.threadRef)),
      threadMessages: snapshot.threads.flatMap(item => item.facts
        .flatMap(fact => fact.fact.kind === 'message' ? [String(fact.fact.message.messageRef)] : [])),
      mainMessages: standing.markers.flatMap(marker => 'messageRef' in marker ? [String(marker.messageRef)] : []),
      directCount: standing.directCount,
      unreadCount: standing.unreadCount,
    }
  }

  const originSnapshot = () => ({
    binding: structuredClone(originBinding()),
    handle: originHandle(),
    execution: structuredClone(originStatus()),
    delivery: structuredClone(deliveryOf(team, memberId, harness.workspaceId)),
    attempts: structuredClone(attemptsOf(team, memberId, harness.workspaceId)),
    requests: adapter.requests.filter(request => String(request.sessionId) === String(origin.agent.session.id)).length,
  })
  const originHandle = () => team['executionOwners'].lookup(originKey)?.handle

  return {
    harness, team, ledger, adapter, origin, memberId, beta, betaRef, key, originKey, attach,
    settle, betaStatus, originStatus, betaHandle, betaBinding, originBinding, bindingCreates,
    mentionMain, mentionThread, replyMention, startThreadWith, betaDebt, originSnapshot, originHandle,
  }
}

const ACTIVE = 'active'

for (const entry of ['main', 'thread', 'reply'] as const) {
  it(`A1: a ${entry} mention at a joined address starts it and runs the work there`, async () => {
    const w = await world(`a1-${entry}`)
    expect(w.betaBinding(), 'the address has not started yet').toBeUndefined()
    const token = `FIRST_WORK_${entry.toUpperCase()}_TOKEN`
    const before = w.adapter.requests.length
    const sent = entry === 'main' ? await w.mentionMain(token)
      : entry === 'thread' ? await w.mentionThread(token) : await w.replyMention(token)
    await w.settle()

    const binding = w.betaBinding()
    expect(binding, 'the address holds a Binding of its own').toBeDefined()
    expect(w.betaStatus()?.availability, 'and it is live').toBe(ACTIVE)
    expect(w.betaStatus()?.started, 'a started address, not a recorded one').toBe(true)
    const handle = w.betaHandle()
    expect(handle, 'with its own Agent').toBeDefined()
    expect(handle!.agent.session.id, 'running the Binding Session').toBe(binding!.currentSessionId)
    expect(String(binding!.currentSessionId), 'not the origin Session').not.toBe(String(w.originBinding()!.currentSessionId))
    const asked = w.adapter.requests.slice(before).filter(request => String(request.sessionId) === String(binding!.currentSessionId))
    expect(asked.length, 'the address really executed').toBeGreaterThan(0)
    expect(asked.some(request => JSON.stringify(request.messages).includes(token)), 'its request carries the fact').toBe(true)
    expect(handle!.agent.session.ownEvents().some(event => event.type === 'assistant/message'), 'and it answered').toBe(true)
    expect(w.attach.calls, 'one attach').toBe(1)
    expect(w.bindingCreates(), 'one Binding').toBe(1)
    const owed = w.betaDebt()
    const owedRefs = [...owed.threadMessages, ...owed.mainMessages]
    expect(owedRefs, 'the fact is still owed: starting an address is not a read').toContain(String(sent.message.messageRef))
  })
}

it('A2: a Task started on the Member at a joined address starts it, with no mention', async () => {
  const w = await world('a2-start')
  await w.team.addProjectOwner({ requestId: requestId('a2-start-grant'), workspaceId: w.beta, projectRef: w.betaRef, memberId: w.memberId })
  await w.settle()
  const opening = w.originSnapshot()
  const token = 'FIRST_TASK_START_TOKEN'
  const sent = await w.startThreadWith('task-start', token, 'task', w.memberId)
  await w.settle()
  expect(w.betaStatus()?.availability, 'the accountable address comes up').toBe(ACTIVE)
  const asked = w.adapter.requests.filter(request => String(request.sessionId) === String(w.betaBinding()!.currentSessionId))
  // A Task card names its refs rather than the anchor body, so the ref is the
  // fact this request must carry; the body token alone would read as a miss.
  const taskRef = String((sent as unknown as { task: { taskRef: string } }).task.taskRef)
  expect(asked.some(request => JSON.stringify(request.messages).includes(taskRef)
    && JSON.stringify(request.messages).includes(String(sent.thread.threadRef))),
  'and executes the Task fact it was summoned by').toBe(true)
  expect(w.attach.calls, 'one attach').toBe(1)
  expect(JSON.stringify(w.betaDebt().threads), 'the Task Thread stays owed').toContain(String(sent.thread.threadRef))
  expect(w.originSnapshot().binding, 'the origin Binding did not move for it').toEqual(opening.binding)
  expect(w.originSnapshot().requests, 'and the origin address ran nothing').toBe(opening.requests)
})

it('A2: a Thread promoted to the Member at a joined address starts it', async () => {
  const w = await world('a2-promote')
  await w.team.addProjectOwner({ requestId: requestId('a2-promote-grant'), workspaceId: w.beta, projectRef: w.betaRef, memberId: w.memberId })
  const opened = await w.startThreadWith('promote-open', 'a discussion first')
  await w.settle()
  expect(w.betaBinding(), 'a mention-free Thread starts nothing').toBeUndefined()
  const promoted = await w.team.promoteThread({ requestId: requestId('promote'), workspaceId: w.beta,
    threadRef: opened.thread.threadRef, baseRevision: opened.thread.revision, accountable: w.memberId })
  expect(promoted.kind, 'the promotion committed').toBe('committed')
  await w.settle()
  expect(w.betaStatus()?.availability, 'the new responsibility brings the address up').toBe(ACTIVE)
  expect(w.attach.calls, 'one attach').toBe(1)
  expect(JSON.stringify(w.betaDebt().threads), 'the promoted Thread stays owed').toContain(String(opened.thread.threadRef))
})

it('A2: a Task transferred to the Member at a joined address starts it', async () => {
  const w = await world('a2-transfer')
  await w.team.addProjectOwner({ requestId: requestId('grant'), workspaceId: w.beta, projectRef: w.betaRef, memberId: w.memberId })
  const task = await w.startThreadWith('transfer-task', 'human owns this first', 'task')
  await w.settle()
  expect(w.betaBinding(), 'a Human-accountable Task starts nothing').toBeUndefined()
  const moved = await w.team.transferTask({ requestId: requestId('transfer'), workspaceId: w.beta,
    taskRef: (task as unknown as { task: { taskRef: never } }).task.taskRef, target: w.memberId,
    baseRevision: (task.thread as { revision: number }).revision })
  expect(moved.kind, 'the transfer committed').toBe('committed')
  await w.settle()
  expect(w.betaStatus()?.availability, 'the transferred responsibility brings the address up').toBe(ACTIVE)
  expect(w.attach.calls, 'one attach').toBe(1)
  expect(JSON.stringify(w.betaDebt().threads), 'the Task Thread stays owed').toContain(String(task.thread.threadRef))
})

it('B1: joining, being granted ownership, and being named in a Project start nothing', async () => {
  const w = await world('b1')
  await w.team.addProjectOwner({ requestId: requestId('b1-grant'), workspaceId: w.beta, projectRef: w.betaRef, memberId: w.memberId })
  await w.settle()
  expect(w.ledger.participatesIn(w.memberId, w.beta), 'participation is real').toBe(true)
  expect(w.betaBinding(), 'joining and an owner grant leave no Binding').toBeUndefined()
  expect(w.betaHandle(), 'and no execution').toBeUndefined()
  expect(w.attach.calls, 'and attach nothing').toBe(0)
  expect(w.betaStatus()?.availability, 'the address stays not started').toBe('not-started')
})

it('B2: an ordinary update does not spend the debt an older fact left', async () => {
  const w = await world('b2')
  // The old debt is seeded through the ledger alone: it writes the recipient's
  // marker without any Host notification, so only a new signal could start it.
  const seeded = await w.ledger.startThread({ requestId: requestId('b2-seed'), workspaceId: w.beta, projectRef: w.betaRef,
    kind: 'discussion', body: '@reader OLD_BETA_DEBT', actor: agentTeamHumanActor() })
  if (seeded.value.kind !== 'committed') throw new Error('the seeded debt did not commit')
  const seededRef = String(seeded.value.thread.threadRef)
  expect(w.betaDebt().threads, 'the old debt is standing before the ordinary update').toContain(seededRef)

  await w.team.changeAttentionForAgent(w.origin.agent, { requestId: requestId('b2-follow'), workspaceId: w.beta, projectRef: w.betaRef, action: 'follow' })
  const ordinary = await w.team.postMainMessage({ requestId: requestId('b2-ordinary'), workspaceId: w.beta, projectRef: w.betaRef, body: 'ordinary update' })
  expect(ordinary.kind, 'the ordinary update committed').toBe('committed')
  await w.settle()

  expect(w.betaBinding(), 'a follow and an ordinary update start nothing').toBeUndefined()
  expect(w.attach.calls, 'and attach nothing').toBe(0)
  expect(w.betaDebt().threads, 'the older fact is still owed').toContain(seededRef)
})

it('C1: two signals committed before the first attempt starts the address once', async () => {
  const w = await world('c1', { calls: 0, fail: true })
  const hold = Promise.withResolvers<void>()
  w.team['memberLifecycleTails'].set(w.memberId, hold.promise)
  try {
    await w.mentionMain('C1_FIRST')
    await w.mentionThread('C1_SECOND')
    // Both facts are durable and neither attempt has run: the gate sits before
    // the first lifecycle callback, so this measures the re-check inside it.
    expect(w.betaBinding(), 'both signals committed while the address had no Binding').toBeUndefined()
    expect(w.attach.calls, 'nothing attached while the chain was held').toBe(0)
    hold.resolve()
    await w.settle()
    expect(w.attach.calls, 'so the second callback does not attach again').toBe(1)
    expect(w.bindingCreates(), 'and no second Binding was created').toBe(1)
    expect(w.betaStatus()?.diagnostic, 'the one attempt reported its own failure').toMatchObject({ class: 'activation' })
  } finally {
    hold.resolve()
  }
})

for (const state of ['active', 'suspended', 'retired'] as const) {
  it(`C2: a ${state} Binding is not first-started by a new signal`, async () => {
    const w = await world(`c2-${state}`)
    const sessionId = `session:c2-${state}` as never
    const created = await w.ledger.createExecutionBinding({ requestId: requestId(`c2-${state}-bind`), actor: agentTeamHostActor(),
      memberId: w.memberId, workspaceId: w.beta, sessionId })
    if (!created.committed) throw new Error('the seeded Binding did not commit')
    const seeded = created.value.binding
    if (state !== 'active') {
      const request = { requestId: requestId(`c2-${state}-state`), actor: agentTeamHostActor(), memberId: w.memberId,
        workspaceId: w.beta, expectedSessionId: seeded.currentSessionId, expectedGeneration: seeded.generation }
      const moved = state === 'suspended'
        ? await w.ledger.suspendExecutionBinding(request)
        : await w.ledger.retireExecutionBinding(request)
      if (!moved.committed) throw new Error(`the seeded Binding did not become ${state}`)
    }
    await w.settle()
    const before = structuredClone(w.betaBinding())
    expect(before?.state, 'the seeded state is in place').toBe(state)
    expect(w.betaHandle(), 'and it has no execution').toBeUndefined()

    await w.mentionThread(`C2_${state.toUpperCase()}`)
    await w.settle()
    expect(w.betaBinding(), 'a new signal does not touch a recorded Binding').toEqual(before)
    expect(w.attach.calls, 'and attaches nothing').toBe(0)
  })
}

it('D1/D2: a failed first attach keeps its Binding, its own diagnostic and the unread fact', async () => {
  const w = await world('d1', { calls: 0, fail: true })
  const sent = await w.mentionMain('FAIL_FIRST')
  await w.settle()

  expect(w.attach.calls, 'the first start did attempt the attach').toBe(1)
  const binding = w.betaBinding()
  expect(binding?.state, 'the Binding was committed before the attach').toBe('active')
  expect(w.betaStatus()?.diagnostic, 'the failure is reported on this address, by its own class and detail')
    .toEqual({ class: 'activation', detail: 'FIRST_WORK_ATTACH_REFUSED' })
  expect(w.originStatus()?.diagnostic, 'and nothing is reported on the origin address').toBeUndefined()
  expect(w.betaDebt().mainMessages, 'the unread fact is still owed').toContain(String(sent.message.messageRef))
  expect(w.betaDebt().directCount, 'and is still unread').toBe(1)
})

it('D3: a later signal does not retry the address a failed start already holds', async () => {
  const w = await world('d3', { calls: 0, fail: true })
  const first = await w.mentionMain('FAIL_FIRST')
  await w.settle()
  expect(w.attach.calls, 'the first signal attached once').toBe(1)
  const failed = structuredClone(w.betaBinding())

  w.attach.fail = false
  const second = await w.mentionThread('FAIL_SECOND')
  await w.settle()

  expect(w.attach.calls, 'a second signal does not attach again, even with a legal attach').toBe(1)
  expect(w.betaBinding(), 'and the Binding is unchanged').toEqual(failed)
  const owed = w.betaDebt()
  expect([...owed.threadMessages, ...owed.mainMessages], 'the first fact is still owed')
    .toContain(String(first.message.messageRef))
  expect(owed.threads, 'and the second one too').toContain(String(second.thread.threadRef))
  expect(w.bindingCreates(), 'Binding count is a necessary condition, not the evidence: it is 1').toBe(1)
})

it('E: the origin address keeps its Binding, Agent, requests and bookkeeping', async () => {
  const w = await world('e', { calls: 0, fail: false })
  await w.settle()
  const before = w.originSnapshot()
  expect(before.binding?.state, 'the origin address is live before the signal').toBe('active')
  expect(before.handle, 'with its exact Agent').toBeDefined()

  await w.mentionThread('BETA_WORK_TOKEN')
  await w.settle()

  const after = w.originSnapshot()
  expect(after.binding, 'the origin Binding did not move').toEqual(before.binding)
  expect(after.handle, 'the origin Agent is the very same handle').toBe(before.handle)
  expect(after.execution, 'the origin projection did not drift').toEqual(before.execution)
  expect(after.delivery, 'the origin delivery bookkeeping did not move').toEqual(before.delivery)
  expect(after.attempts, 'nor its attempt counters').toEqual(before.attempts)
  expect(after.requests, 'and no origin request answered the beta fact').toBe(before.requests)
  expect(w.betaStatus()?.availability, 'while the beta address is the one that came up').toBe(ACTIVE)
})
