/**
 * #99 — the two lanes that resolved an address through the origin gate.
 *
 * Decision 5 asks that every delivery select the exact target Session. Two of
 * them do not today, and both failures are one accessor choice: `:636`
 * `isRunning` and `:5919` `attemptOrdinaryRelease` take the handle through
 * `executionHandleFor` (origin-gated), and `:3743` keys a DM by
 * `originExecutionKeyFor` instead of the Workspace the call names.
 *
 * Red/green here runs the opposite way from `#98`: these cells are RED at the
 * baseline (the gap is the reading) and green once the three sites take their
 * handle from the address. A cell that is already green at the baseline did not
 * measure the gap and is a defect of this file, not coverage.
 *
 * Read from what each address is handed (`handed`) and which Session the
 * adapter was asked for — never from the module's own record, which answers
 * downstream of the choice under test.
 *
 * The world: one Member ('reader') with a live origin address A and a real
 * second address B, plus a second Member ('peer') that joins B's Workspace so
 * it can send with that `workspaceId` while acting from its own origin.
 */
import { afterEach, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { AGENT_TEAM_PLUGIN_ID } from '../src/context-source.ts'
import { TEAM_INBOX_NOTICE_SUMMARY } from '../src/context-projection.ts'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import type { AgentTeamProjectRef } from '../src/types.ts'

const boots: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

const SECOND_SESSION = SessionId('session:delivery-gates-B')

/**
 * One Member with two live addresses plus a peer that shares the second
 * Workspace. `ordinaryDelivery` windows are collapsed to zero: this file
 * measures which address is chosen, not the shipped 5s/60s clock.
 */
async function world(tag: string) {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 32; index += 1) adapter.enqueue(textResponse('noted'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-alpha`), workspaceId: harness.workspaceId,
    name: `gates ${tag}`, description: 'per address delivery gates',
  })
  const alphaRef = project.project.projectRef as AgentTeamProjectRef
  const added = await team.addMember({
    requestId: requestId(`${tag}-reader`), workspaceId: harness.workspaceId,
    handle: 'reader', description: '', presetId: 'team-member', projectRefs: [alphaRef],
  })
  const peerAdded = await team.addMember({
    requestId: requestId(`${tag}-peer`), workspaceId: harness.workspaceId,
    handle: 'peer', description: '', presetId: 'team-member', projectRefs: [alphaRef],
  })
  const memberId = added.status.member.memberId
  const peerId = peerAdded.status.member.memberId
  const ledger = team['ledger'] as AgentTeamLedger
  const originA = originExecutionFixture(team, memberId).read()!
  const originPeer = originExecutionFixture(team, peerId).read()!
  await Promise.all([originA.agent.whenIdle(), originPeer.agent.whenIdle()])

  // B: a real second Workspace the reader really joined, with a real Agent, a
  // real preset mount, a real ledger Binding and the record published with the
  // execution — the Host's own activation installs both at the same point.
  const beta = WorkspaceId(`workspace:gates-${tag}-B`)
  harness.workspaces.set(beta, { id: beta, path: harness.checkout, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId(`${tag}-join-reader`), workspaceId: beta, memberId })
  await team.joinWorkspace({ requestId: requestId(`${tag}-join-peer`), workspaceId: beta, memberId: peerId })
  if (originA.agent.status !== 'idle') await originA.agent.whenIdle()
  const betaProject = await team.createProject({
    requestId: requestId(`${tag}-beta`), workspaceId: beta, name: `gates beta ${tag}`,
    description: '', memberIds: [memberId, peerId],
  })
  const betaRef = betaProject.project.projectRef as AgentTeamProjectRef
  const created = await harness.ctx.agents.create({ sessionId: SECOND_SESSION })
  installModelSelection(created.agent.ctx, { current: { provider: 'mock', model: 'mock' }, assembled: undefined })
  await harness.ctx.agentPresets.mount(created.agent.ctx, 'team-member')
  await ledger.createExecutionBinding({
    requestId: requestId(`${tag}-bind-B`), actor: agentTeamHostActor(),
    memberId, workspaceId: beta, sessionId: created.agent.session.id,
  })
  const keyB: WorkspaceExecutionKey = { memberId, workspaceId: beta }
  team['executionOwners'].install(keyB, created)
  const module = (team as unknown as Record<string, unknown>)['notifications'] as {
    install: (key: WorkspaceExecutionKey, agent: Agent) => void
  }
  module.install(keyB, created.agent)

  // What each address's Agent is actually handed. `steer`/`followup` run after
  // the delivery gate admitted a notice, so recording them discriminates an
  // open gate from a closed one.
  const handed = new Map<string, string[]>()
  for (const agent of [originA.agent, originPeer.agent, created.agent]) {
    const own: string[] = []
    handed.set(String(agent.session.id), own)
    for (const method of ['steer', 'followup'] as const) {
      const real = (agent[method] as (message: unknown) => void).bind(agent)
      agent[method] = ((message: unknown) => { own.push(JSON.stringify(message)); real(message) }) as never
    }
  }

  // Observation only: the scheduler's own arm/consume are wrapped to record the
  // addresses they saw. Nothing here supplies an input the product should have
  // produced — the batch is still armed by the commit fan-out and released by
  // the window; this only makes "was it ever armed" readable.
  const scheduler = (team as unknown as {
    ordinaryScheduler: {
      arm: (key: WorkspaceExecutionKey) => void
      consume: (key: WorkspaceExecutionKey) => void
    }
  }).ordinaryScheduler
  const armKeys: WorkspaceExecutionKey[] = []
  const consumeKeys: WorkspaceExecutionKey[] = []
  const realArm = scheduler.arm.bind(scheduler)
  const realConsume = scheduler.consume.bind(scheduler)
  scheduler.arm = (key: WorkspaceExecutionKey) => { armKeys.push(key); realArm(key) }
  scheduler.consume = (key: WorkspaceExecutionKey) => { consumeKeys.push(key); realConsume(key) }

  const settle = async (): Promise<void> => {
    await new Promise<void>(resolve => setImmediate(resolve))
    await new Promise<void>(resolve => setTimeout(resolve, 25))
    await Promise.all([created.agent.whenIdle(), originA.agent.whenIdle(), originPeer.agent.whenIdle()])
    await (team as unknown as { drainRouteWriters(): Promise<void> }).drainRouteWriters()
  }
  await settle()

  const sessionA = String(originA.agent.session.id)
  const sessionB = String(created.agent.session.id)
  const handedTo = (agent: Agent): string => (handed.get(String(agent.session.id)) ?? []).join('\n')
  const notices = (agent: Agent): string[] => agent.session.ownEvents()
    .flatMap(event => event.type === 'user/message' ? [event.data] : [])
    .concat([...agent.inbox.nextStep, ...agent.inbox.nextTurn])
    .filter(message => message.source.kind === AGENT_TEAM_PLUGIN_ID
      && message.source.form === 'notice' && message.source.summary === TEAM_INBOX_NOTICE_SUMMARY)
    .map(message => message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n'))

  return {
    harness, team, ledger, adapter, memberId, peerId, beta, betaRef, alphaRef,
    originA, originPeer, agentB: created.agent, sessionA, sessionB,
    settle, handedTo, notices, armKeys, consumeKeys,
  }
}

/**
 * One ordinary fact owed at B: a Thread the reader follows, answered by the
 * Host without naming anyone. A Main fact would only be owed to a Member whose
 * Main stream Attention covers the Project; a followed Thread is owed to the
 * follower itself, which is the lane this card is about.
 */
const ordinaryFactAtB = async (
  w: Awaited<ReturnType<typeof world>>, tag: string, token: string,
): Promise<{ threadRef: string, messageRef: string }> => {
  const started = await w.team.startThread({
    kind: 'discussion', requestId: requestId(`${tag}-thread`), workspaceId: w.beta,
    projectRef: w.betaRef, body: 'a thread the reader follows',
  })
  if (started.kind !== 'committed') throw new Error('the Thread did not commit')
  const threadRef = started.thread.threadRef
  await w.team.changeAttentionForAgent(w.originA.agent, {
    requestId: requestId(`${tag}-follow`), workspaceId: w.beta, threadRef, action: 'follow',
  })
  await w.settle()
  const read = await w.team.readThread({ requestId: requestId(`${tag}-read`), workspaceId: w.beta, threadRef })
  const replied = await w.team.reply({
    requestId: requestId(`${tag}-reply`), workspaceId: w.beta, threadRef,
    body: token, baseRevision: read.thread.revision,
  })
  if (replied.kind !== 'committed') throw new Error(`the reply did not commit, received ${replied.kind}`)
  return { threadRef: String(threadRef), messageRef: String(replied.message.messageRef) }
}

// ── ordinary: the address's own handle, not the origin gate ────────────────

it('an ordinary fact owed at B is delivered to B within its window', async () => {
  const w = await world('ordinary')
  const before = w.adapter.requestSessions.filter(id => String(id) === w.sessionB).length
  const fact = await ordinaryFactAtB(w, 'ordinary', 'ORDINARY_REACHES_B')
  await w.settle()

  // The premise the negative below rests on: B really is the address the fact
  // is owed at, and B really is live.
  expect(w.ledger.participatesIn(w.memberId, w.beta), 'B participation is real').toBe(true)
  expect(w.team['executionOwners'].lookup({ memberId: w.memberId, workspaceId: w.beta }),
    'B holds a live execution').toBeDefined()

  // The premise that makes the red below unambiguous: an ordinary batch was
  // armed AT B. Without it, "no delivery" cannot be told apart from "there was
  // never a batch" — the card's own precondition for K1.
  expect(w.armKeys.some(key => key.workspaceId === w.beta),
    'B own address armed an ordinary batch for this fact').toBe(true)

  // Load-bearing: the ordinary lane delivered to B's own Session.
  expect(w.handedTo(w.agentB), 'B is handed the notice for its own ordinary fact')
    .toContain(fact.threadRef)
  expect(w.adapter.requestSessions.filter(id => String(id) === w.sessionB).length,
    'and B runs a request for it').toBeGreaterThan(before)
  // The other address consumes nothing.
  expect(w.handedTo(w.originA.agent), 'A is handed nothing of it').not.toContain(fact.threadRef)
})

it('the release consumes the armed batch at B instead of early-returning', async () => {
  const w = await world('release')
  const fact = await ordinaryFactAtB(w, 'release', 'RELEASE_CONSUMES')
  await w.settle()
  // The scheduler's own armed state is this cell's subject: a qualified attempt
  // consumes the batch, while the early return at `:5919` leaves it armed for
  // the next boundary and the ordinary fact is never presented at all. The
  // delivery assertion sits beside it so this cell is not an internal read.
  const clock = (w.team as unknown as { ordinaryScheduler: { stateOf: (key: WorkspaceExecutionKey) => { armedSinceMs?: number } } }).ordinaryScheduler
  const key: WorkspaceExecutionKey = { memberId: w.memberId, workspaceId: w.beta }
  expect(w.handedTo(w.agentB), 'the release handed B its own ordinary fact').toContain(fact.threadRef)
  expect(clock.stateOf(key).armedSinceMs, 'and the release consumed the armed batch at B').toBeUndefined()
})

// ── DM: the recipient's address in the Workspace the call names ────────────

it('with both addresses live, a DM sent in B lands on B and never on the origin', async () => {
  const w = await world('dm-both')
  const beforeA = w.handedTo(w.originA.agent)
  await w.team.dmForAgent(w.originPeer.agent, {
    requestId: requestId('dm-both'), workspaceId: w.beta,
    recipientMemberId: w.memberId, body: 'DM_LANDS_ON_B',
  })
  await w.settle()
  expect(w.handedTo(w.agentB), 'B is handed the DM body').toContain('DM_LANDS_ON_B')
  expect(w.handedTo(w.originA.agent), 'and the origin address is handed nothing').toBe(beforeA)
})

it('a recipient alive only at B still receives a DM sent in B', async () => {
  const w = await world('dm-only-b')
  const bindingA = w.ledger.executionBindingOf(w.memberId, w.harness.workspaceId)
  if (bindingA === undefined) throw new Error('A holds no Binding to suspend')
  await w.team.suspendMemberAt({
    requestId: requestId('dm-only-b-suspend'), memberId: w.memberId, workspaceId: w.harness.workspaceId,
    expectedSessionId: bindingA.currentSessionId, expectedGeneration: bindingA.generation,
  })
  await w.settle()
  expect(w.team['executionOwners'].lookup({ memberId: w.memberId, workspaceId: w.harness.workspaceId })?.handle,
    'the origin address holds no live execution now').toBeUndefined()
  // Caught as data, not left to escape: at the baseline this call throws from
  // `:3746` (the origin gate sees no handle there), and a bare throw is exactly
  // the "naked" red the card forbids. The reading that matters is that B, the
  // one address that IS alive, is handed nothing.
  const thrown = await w.team.dmForAgent(w.originPeer.agent, {
    requestId: requestId('dm-only-b'), workspaceId: w.beta,
    recipientMemberId: w.memberId, body: 'DM_REACHES_ONLY_B',
  }).then(() => undefined, (error: unknown) => error as { name?: string })
  await w.settle()
  expect(w.handedTo(w.agentB), 'the only live address is handed the DM body')
    .toContain('DM_REACHES_ONLY_B')
  expect(thrown, 'and no delivery error is reported, because B is live').toBeUndefined()
})

it('a recipient with no execution at the named Workspace keeps the DM recorded but undelivered', async () => {
  const w = await world('dm-none')
  const bindingB = w.ledger.executionBindingOf(w.memberId, w.beta)
  if (bindingB === undefined) throw new Error('B holds no Binding to suspend')
  await w.team.suspendMemberAt({
    requestId: requestId('dm-none-suspend'), memberId: w.memberId, workspaceId: w.beta,
    expectedSessionId: bindingB.currentSessionId, expectedGeneration: bindingB.generation,
  })
  await w.settle()
  const sequenceBefore = w.team.status().sequence
  const beforeA = w.handedTo(w.originA.agent)
  // Caught as data: the identity of the error is a candidate-side fact and must
  // not stay in the cell as a standing red.
  const thrown = await w.team.dmForAgent(w.originPeer.agent, {
    requestId: requestId('dm-none'), workspaceId: w.beta,
    recipientMemberId: w.memberId, body: 'DM_STAYS_RECORDED',
  }).then(() => undefined, (error: unknown) => error as { name?: string, message?: string })
  await w.settle()
  // Order matters here, and it is the whole point of this cell: the error
  // identity reads `undefined` both when the DM was delivered to the origin and
  // when it was delivered nowhere, so it can never be the first failing
  // assertion — the half that names the gap is the origin consuming the DM.
  expect(w.handedTo(w.originA.agent), 'the origin address consumes nothing of it').toBe(beforeA)
  expect(thrown?.name, 'and the delivery is reported, not silently dropped').toBe('AgentTeamDmDeliveryError')
  expect(w.team.status().sequence, 'with the dm-sent operation still committed').toBe(sequenceBefore + 1)
})

it('a DM sent from A in the shared Workspace selects that Workspace, not the sender address', async () => {
  const w = await world('dm-sender')
  const beforeA = w.handedTo(w.originA.agent)
  await w.team.dmForAgent(w.originPeer.agent, {
    requestId: requestId('dm-sender'), workspaceId: w.beta,
    recipientMemberId: w.memberId, body: 'DM_NOT_ON_SENDER_ADDRESS',
  })
  await w.settle()
  expect(w.handedTo(w.agentB), 'the named Workspace address receives it').toContain('DM_NOT_ON_SENDER_ADDRESS')
  expect(w.handedTo(w.originA.agent), 'and the sender address is not the recipient key').toBe(beforeA)
})
