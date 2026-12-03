/**
 * #65 target: an automatic Inbox notice is selected by the Workspace the
 * operation came from, and the material it carries is that Workspace's own.
 *
 * Red at the fixed input, green when the dispatch keeps the source key and the
 * material is scoped before the original cut. The A cells are the legal control
 * and stay green on both sides: a notice from A's own Workspace must reach A's
 * actual request, and must not carry B's unread along with it.
 *
 * Nothing here installs a B Agent or a B Binding: B holds real participation and
 * nothing else, which is exactly the shape the gap needs.
 */

import { afterEach, expect, it } from 'vitest'

import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { AGENT_TEAM_PLUGIN_ID } from '../src/context-source.ts'
import { TEAM_INBOX_NOTICE_SUMMARY } from '../src/context-projection.ts'
import { agentTeamHumanActor } from '../src/ledger.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import { attemptsOf, deliveryOf } from './helpers/notification-actual.ts'
import type { AgentTeamProjectRef } from '../src/types.ts'

const boots: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

async function world() {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 16; index += 1) adapter.enqueue(textResponse('Noted.'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const alpha = await team.createProject({
    requestId: requestId('alpha'), workspaceId: harness.workspaceId, name: 'Alpha', description: '',
  })
  const added = await team.addMember({
    requestId: requestId('reader'), workspaceId: harness.workspaceId,
    handle: 'reader', description: '', presetId: 'team-member', projectRefs: [alpha.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const origin = originExecutionFixture(team, memberId).read()!
  // B is real participation and nothing else: no Binding, no execution entry.
  const beta = WorkspaceId('workspace:route-beta')
  harness.workspaces.set(beta, { id: beta, path: harness.checkout, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId('join'), workspaceId: beta, memberId })
  const betaProject = await team.createProject({
    requestId: requestId('beta'), workspaceId: beta, name: 'Beta', description: '', memberIds: [memberId],
  })
  const ledger = team['ledger']!
  const host = team as unknown as {
    drainRouteWriters(): Promise<void>
    notificationEffectTails: Map<typeof memberId, Promise<void>>
    readonly recoveryEffects: Set<Promise<unknown>>
  }
  const settle = async (): Promise<void> => {
    // A B direct fact may now start the B address (#123); that effect is a
    // tracked recovery effect behind the Member's lifecycle chain, so the drain
    // covers it too — otherwise the read below races an in-flight activation.
    for (let round = 0; round < 12; round += 1) {
      await new Promise<void>(resolve => setImmediate(resolve))
      if (host.recoveryEffects.size === 0) break
      await Promise.allSettled([...host.recoveryEffects])
    }
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    await origin.agent.whenIdle()
    await host.drainRouteWriters()
  }
  await settle()
  expect(ledger.participatesIn(memberId, beta), 'B participation is real').toBe(true)
  expect(ledger.executionBindingOf(memberId, beta), 'B holds no Binding').toBeUndefined()
  expect(team['executionOwners'].lookup({ memberId, workspaceId: beta }), 'B holds no execution entry').toBeUndefined()

  /** Every Team Inbox notice this Session holds or has queued, as flat text. */
  const notices = (): string[] => origin.agent.session.ownEvents()
    .flatMap(event => event.type === 'user/message' ? [event.data] : [])
    .concat([...origin.agent.inbox.nextStep, ...origin.agent.inbox.nextTurn])
    .filter(message => message.source.kind === AGENT_TEAM_PLUGIN_ID
      && message.source.form === 'notice' && message.source.summary === TEAM_INBOX_NOTICE_SUMMARY)
    .map(message => message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n'))

  const alphaRef: AgentTeamProjectRef = alpha.project.projectRef
  const betaRef: AgentTeamProjectRef = betaProject.project.projectRef

  const post = async (cross: boolean, kind: 'main' | 'thread', token: string, direct = true) => {
    const workspaceId = cross ? beta : harness.workspaceId
    const projectRef = cross ? betaRef : alphaRef
    const request = { requestId: requestId(token), workspaceId, projectRef, body: direct ? `@reader ${token}` : token }
    if (kind === 'main') {
      const out = await team.postMainMessage(request)
      if (out.kind !== 'committed') throw new Error('the Main post did not commit')
      return { workspaceId, projectRef, messageRef: String(out.message.messageRef), threadRef: undefined, receipt: out.receipt }
    }
    const out = await team.startThread({ ...request, kind: 'discussion' })
    if (out.kind !== 'committed') throw new Error('the Thread did not commit')
    return { workspaceId, projectRef, messageRef: String(out.message.messageRef), threadRef: out.thread.threadRef, receipt: out.receipt }
  }

  /** The unread debt of one posted fact, read from the Workspace that owns it. */
  const debt = (sent: Awaited<ReturnType<typeof post>>): number | undefined => sent.threadRef === undefined
    ? team.mainStreamHistoryForAgent(origin.agent, { workspaceId: sent.workspaceId, projectRef: sent.projectRef }).standing.directCount
    : team.inboxForAgent(origin.agent, { workspaceId: sent.workspaceId }).items
      .find(item => item.thread.threadRef === sent.threadRef)?.directCount

  const binding = () => ledger.executionBindingOf(memberId, harness.workspaceId)
  // The same two facts through the Module's own record for this exact address.
  // `read` answers for the (key, Agent) pair, so the helper resolves both.
  const counters = () => structuredClone({
    attempts: attemptsOf(team, memberId),
    coverage: deliveryOf(team, memberId),
  })
  return {
    harness, team, ledger, host, adapter, origin, memberId, beta, alphaRef, betaRef,
    settle, post, debt, binding, counters, notices,
  }
}

for (const kind of ['main', 'thread'] as const) {
  it(`A ${kind} still reaches its actual request`, async () => {
    const w = await world()
    const before = w.adapter.requests.length
    const sent = await w.post(false, kind, `A_${kind}_TOKEN`)
    await w.settle()
    const asked = w.adapter.requests.slice(before)
    expect(asked.map(request => String(request.sessionId)), 'the legal A notice runs one request in A')
      .toEqual([String(w.origin.agent.session.id)])
    expect(JSON.stringify(asked[0]!.messages), 'and that request carries the A fact').toContain(`A_${kind}_TOKEN`)
    expect(w.notices().some(text => text.includes(sent.messageRef)), 'the A notice names its own fact').toBe(true)
    expect(w.debt(sent), 'and the A fact is still standing').toBe(1)
  })

  it(`B ${kind} with no execution summons its own address and never borrows A`, async () => {
    const w = await world()
    const before = w.adapter.requests.length
    const binding = w.binding()
    const counters = w.counters()
    const sent = await w.post(true, kind, `B_${kind}_TOKEN`)
    await w.settle()

    expect(w.notices().some(text => text.includes(sent.messageRef) || text.includes(`B_${kind}_TOKEN`)),
      'no A notice carries the B fact').toBe(false)
    // A B direct fact is first work for a joined B address (#123): it now runs
    // there, and the source isolation still holds because A runs nothing.
    expect(w.adapter.requests.slice(before).map(request => String(request.sessionId))
      .filter(session => session === String(w.origin.agent.session.id)), 'no A request is caused').toEqual([])
    expect(w.ledger.executionBindingOf(w.memberId, w.beta)?.state,
      'and the B address came up as its own address').toBe('active')
    expect(w.debt(sent), 'the B fact stays owed where it was posted').toBe(1)
    expect(w.binding(), 'A Binding is untouched').toEqual(binding)
    expect(w.counters(), 'and A delivery bookkeeping is untouched').toEqual(counters)
  })
}

it('an A direct notice does not piggyback B unread', async () => {
  const w = await world()
  const before = w.adapter.requests.length
  const b = await w.post(true, 'main', 'B_PIGGYBACK_TOKEN')
  const a = await w.post(false, 'main', 'A_PIGGYBACK_TOKEN')
  await w.settle()
  // The B fact starts the B address (#123) and runs there; the routing claim is
  // about A, so the A request is what this cell names.
  const asked = w.adapter.requests.slice(before)
    .filter(request => String(request.sessionId) === String(w.origin.agent.session.id))
  expect(asked.map(request => String(request.sessionId)), 'the A notice runs one request in A')
    .toEqual([String(w.origin.agent.session.id)])
  expect(JSON.stringify(asked[0]!.messages), 'that request carries the A fact').toContain('A_PIGGYBACK_TOKEN')
  expect(JSON.stringify(asked[0]!.messages), 'and not the B one').not.toContain('B_PIGGYBACK_TOKEN')
  expect(w.notices().some(text => text.includes(a.messageRef)), 'the A notice is the A fact').toBe(true)
  expect(w.notices().some(text => text.includes(b.messageRef)), 'the B fact is not in it').toBe(false)
  expect(w.debt(b), 'the B fact is still owed').toBe(1)
})

it('an ordinary release plans only its own execution Workspace', async () => {
  const w = await world()
  for (const [workspaceId, projectRef] of [[w.harness.workspaceId, w.alphaRef], [w.beta, w.betaRef]] as const) {
    await w.team.changeAttentionForAgent(w.origin.agent, {
      requestId: requestId(`follow-${String(workspaceId)}`), workspaceId, projectRef, action: 'follow',
    })
  }
  await w.settle()
  const count = w.notices().length
  const before = w.adapter.requests.length
  await w.post(true, 'main', 'B_ORDINARY_TOKEN', false)
  await w.post(false, 'main', 'A_ORDINARY_TOKEN', false)
  await w.settle()

  const fresh = w.notices().slice(count)
  expect(fresh, 'exactly one notice is presented').toHaveLength(1)
  expect(fresh[0], 'it belongs to A').toContain(w.alphaRef)
  expect(fresh[0], 'and names no B Project').not.toContain(w.betaRef)
  expect(w.adapter.requests.slice(before).map(request => String(request.sessionId)),
    'one request, in A').toEqual([String(w.origin.agent.session.id)])
  expect(w.team.mainStreamHistoryForAgent(w.origin.agent, { workspaceId: w.beta, projectRef: w.betaRef })
    .standing.unreadCount, 'the B fact is still unread where it was posted').toBe(1)
})

it('the deferred commit queue keeps each fact on its own source key', async () => {
  const w = await world()
  const hold = Promise.withResolvers<void>()
  const before = w.adapter.requests.length
  w.host.notificationEffectTails.set(w.memberId, hold.promise)
  try {
    const b = await w.post(true, 'main', 'B_DEFERRED_TOKEN')
    await w.post(false, 'main', 'A_DEFERRED_TOKEN')
    const tail = w.host.notificationEffectTails.get(w.memberId)!
    expect(w.adapter.requests.length, 'the held queue runs nothing yet').toBe(before)
    hold.resolve()
    await tail
    await w.settle()
    // The B fact also starts the B address (#123), so the routing claim is read
    // on the A session: one A request, carrying A's fact and never B's.
    const asked = w.adapter.requests.slice(before)
      .filter(request => String(request.sessionId) === String(w.origin.agent.session.id))
    expect(asked.map(request => String(request.sessionId)), 'the release runs one request in A')
      .toEqual([String(w.origin.agent.session.id)])
    expect(JSON.stringify(asked[0]!.messages), 'carrying the A fact').toContain('A_DEFERRED_TOKEN')
    expect(JSON.stringify(asked[0]!.messages), 'and not the B one').not.toContain('B_DEFERRED_TOKEN')
    expect(w.notices().some(text => text.includes(b.messageRef)), 'the B fact is never presented to A').toBe(false)
    expect(w.debt(b), 'it is still owed').toBe(1)
  } finally {
    hold.resolve()
    await w.host.notificationEffectTails.get(w.memberId)
  }
})

it('the scoped Thread snapshot filters before its original limit', async () => {
  const w = await world()
  const actor = agentTeamHumanActor()
  const add = async (workspaceId: WorkspaceId, projectRef: AgentTeamProjectRef, tag: string) => {
    const out = await w.ledger.startThread({
      requestId: requestId(tag), workspaceId, projectRef, kind: 'discussion', body: `@reader ${tag}`, actor,
    })
    if (out.value.kind !== 'committed') throw new Error('the ledger Thread did not commit')
    return String(out.value.thread.threadRef)
  }
  const older = await add(w.harness.workspaceId, w.alphaRef, 'older-A')
  for (let index = 0; index < 51; index += 1) await add(w.beta, w.betaRef, `newer-B-${index}`)
  const operationsBefore = w.ledger.status().operationCount

  expect(w.ledger.notificationSnapshot(w.memberId).threads.map(item => String(item.item.thread.threadRef)),
    'the unscoped snapshot is cut by count, so the older A Thread is pushed out').not.toContain(older)

  const scoped = w.ledger.notificationSnapshot(w.memberId, { workspaceId: w.harness.workspaceId })
  expect(scoped.threads.map(item => String(item.item.thread.threadRef)),
    'the scoped read filters first, so A still sees its own').toEqual([older])
  expect(scoped.threads.every(item => String(item.item.workspaceId) === String(w.harness.workspaceId)),
    'and holds nothing from B').toBe(true)
  expect(w.ledger.status().operationCount, 'a read is not a write').toBe(operationsBefore)
})

for (const cross of [false, true] as const) {
  it(cross
    ? 'operator recovery never borrows B unread'
    : 'operator recovery can still rederive A unread', async () => {
    const w = await world()
    const token = cross ? 'B_RECOVERY_TOKEN' : 'A_RECOVERY_TOKEN'
    const workspaceId = cross ? w.beta : w.harness.workspaceId
    const projectRef = cross ? w.betaRef : w.alphaRef
    // The durable debt is seeded through the ledger; the recovery below is the
    // public Host entry with its own read, flush, and steer.
    const seed = await w.ledger.postMainMessage({
      requestId: requestId(token), workspaceId, projectRef, body: `@reader ${token}`, actor: agentTeamHumanActor(),
    })
    if (seed.value.kind !== 'committed') throw new Error('the recovery debt did not commit')
    const messageRef = String(seed.value.message.messageRef)

    const before = w.adapter.requests.length
    const count = w.notices().length
    const binding = w.binding()
    await w.team.recoverMember({ requestId: requestId('manual'), workspaceId: w.harness.workspaceId, memberId: w.memberId })
    await w.settle()

    const fresh = w.notices().slice(count)
    const asked = w.adapter.requests.slice(before)
    if (cross) {
      expect(fresh, 'no new Inbox notice is presented for the B debt').toEqual([])
      expect(JSON.stringify(asked.map(request => request.messages)), 'no request carries the B token').not.toContain(token)
      expect(JSON.stringify(asked.map(request => request.messages)), 'nor its ref').not.toContain(messageRef)
    } else {
      expect(fresh.some(text => text.includes(token) && text.includes(messageRef)),
        'the A debt is rederived into a notice').toBe(true)
      expect(asked.some(request => String(request.sessionId) === String(w.origin.agent.session.id)
        && JSON.stringify(request.messages).includes(token)), 'and reaches the A request').toBe(true)
    }
    expect(w.team.mainStreamHistoryForAgent(w.origin.agent, { workspaceId, projectRef }).standing.directCount,
      'the seeded debt is still standing').toBe(1)
    expect(w.binding(), 'the recovery did not move the A Binding').toEqual(binding)
  })
}

it('a B fact cannot touch the delivery bookkeeping A already holds', async () => {
  const w = await world()
  // A first earns real bookkeeping of its own: one legal notice, with whatever
  // coverage/attempt state that leaves behind.
  await w.post(false, 'main', 'A_WARMUP_TOKEN')
  await w.settle()
  const warm = w.counters()
  const warmNotices = w.notices().length
  const before = w.adapter.requests.length

  // Now a B fact arrives while B has no execution at all.
  const sent = await w.post(true, 'main', 'B_TOUCH_TOKEN')
  await w.settle()

  expect(w.counters(), 'the B fact does not consume or add A bookkeeping').toEqual(warm)
  expect(w.notices().slice(warmNotices), 'and presents no notice to A').toEqual([])
  expect(w.adapter.requests.slice(before).map(request => String(request.sessionId))
    .filter(session => session === String(w.origin.agent.session.id)), 'and wakes no A request').toEqual([])
  expect(w.debt(sent), 'the B fact stays owed').toBe(1)
})
