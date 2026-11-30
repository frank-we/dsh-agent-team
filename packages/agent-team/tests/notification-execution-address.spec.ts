/**
 * #73 — one execution address consumes only its own notification records.
 *
 * Every cell names the §3.1 method it drives and the quantity that proves it.
 * The world is real: A is the Member's origin execution, B is a second
 * Workspace the same Member really joined, with a real Agent, a real preset
 * mount and a real ledger Binding (§5.2). `ownerA`/`ownerB` come from the
 * Host's own capture, never from a `current()` that always answers true.
 *
 * Two classes of cell live here and they must not be confused:
 *
 * - **Host-path cells** drive only public Host entries. They run at the fixed
 *   input and can be red there: they are the ones that can fail a candidate
 *   which did not change the delivery gate at all.
 * - **Module-contract cells** need `ExecutionNotifications` to exist. At the
 *   fixed input they report "待入口" through `moduleOf`, never a behaviour red
 *   (§6.1).
 *
 * What these cells do NOT prove (stated, not implied): the product shape of two
 * production Sessions — B here is test-owned and no production entry creates
 * one; the ledger's own unread/confirm facts, which stay with the ledger; and
 * the browser/Client surface.
 */

import { afterEach, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { AGENT_TEAM_PLUGIN_ID } from '../src/context-source.ts'
import { TEAM_INBOX_NOTICE_SUMMARY } from '../src/context-projection.ts'
import { agentTeamHostActor } from '../src/ledger.ts'
import { splitInboxLanes } from '../src/notification-lanes.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import type { AgentTeamMemberId, AgentTeamProjectRef } from '../src/types.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'

const boots: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

/** One stage failure's recorded reason, as `NotificationStop` projects it. */
interface StageDetail {
  readonly detail: string
  readonly lane?: 'timely' | 'ordinary'
  readonly occurredAt: string
}

/** What one address's record answers. The Module migrates these types in; the
 *  shape is the Host's today and the contract's tomorrow, so the spec spells it
 *  here rather than importing a Module that does not exist yet. */
interface Actual {
  readonly delivery?: {
    readonly timely?: { readonly covered: string; readonly attempt: number; readonly undelivered: readonly unknown[] }
    readonly ordinary?: { readonly covered: string; readonly attempt: number; readonly undelivered: readonly unknown[] }
  }
  readonly attempts: { readonly timely?: number; readonly ordinary?: number }
  readonly stop?: { readonly stages: { readonly delivery?: StageDetail; readonly flush?: StageDetail; readonly 'recovery-read'?: StageDetail } }
}

interface Ticket {
  readonly sequence: number
  readResult(read: unknown): unknown
  current(): boolean
  confirm(): boolean
  fail(detail: StageDetail): boolean
  end(): void
}

interface Module {
  install(key: WorkspaceExecutionKey, agent: Agent): void
  plan(owner: Owner, lanes: unknown): { readonly timely: { readonly trigger?: unknown; readonly delivered: string; readonly signature: string }; readonly ordinary: { readonly trigger?: unknown; readonly delivered: string; readonly signature: string } } | undefined
  beginDelivery(owner: Owner, lane: 'timely' | 'ordinary', plan: unknown, undelivered: readonly unknown[]): { readonly attempt: number; fail(detail: unknown): boolean } | undefined
  invalidate(owner: Owner, lane?: 'timely' | 'ordinary'): boolean
  read(key: WorkspaceExecutionKey, agent: Agent | undefined): Actual | undefined
  beginVerification(owner: Owner, stage: 'flush' | 'recovery-read', lane?: 'timely' | 'ordinary'): Ticket | undefined
  restore(owner: Owner, read: unknown, mode: 'startup' | 'operator', lanes?: unknown): boolean
  releaseExact(key: WorkspaceExecutionKey, agent: Agent): boolean
  releaseMember(memberId: AgentTeamMemberId): void
}

interface Owner {
  readonly key: WorkspaceExecutionKey
  readonly agent: Agent
  readonly binding: unknown
  current(): boolean
}

/**
 * The one entry the Module-contract cells need. A missing Module is "待入口" —
 * the contract has no implementation to measure yet — and must never be
 * mistaken for a behaviour red (§6.1). Named here so the failure says what it
 * is instead of surfacing as a bare TypeError from inside a fixture.
 */
function moduleOf(team: unknown): Module {
  const module = (team as Record<string, unknown>)['notifications']
  if (module === undefined) {
    throw new Error('待入口: the Host does not own an ExecutionNotifications module yet (73 §3.1 install/read/beginVerification/releaseExact/releaseMember)')
  }
  return module as Module
}

/** The Host's own notification-owner capture: qualification is its judgment, not ours. */
function ownerFor(team: unknown, key: WorkspaceExecutionKey, agent: Agent): Owner {
  const capture = (team as Record<string, unknown>)['notificationOwnerFor']
  if (capture === undefined) {
    throw new Error('待入口: the Host does not expose notificationOwnerFor yet (73 §3.2)')
  }
  return (capture as (k: WorkspaceExecutionKey, a?: Agent) => Owner).call(team, key, agent)
}

/** One Member with two execution addresses: A the origin, B a real second Workspace. */
async function twoAddresses() {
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
  const origin = originExecutionFixture(team, memberId)
  const agentA = origin.read()!.agent
  const keyA = origin.key

  // B: real join, real Agent, real preset mount, real ledger Binding, exact entry.
  const beta = WorkspaceId('workspace:notification-test-B')
  harness.workspaces.set(beta, { id: beta, path: harness.checkout, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId('join-B'), workspaceId: beta, memberId })
  const betaProject = await team.createProject({
    requestId: requestId('beta'), workspaceId: beta, name: 'Beta', description: '', memberIds: [memberId],
  })
  const created = await harness.ctx.agents.create({ sessionId: SessionId('session:notification-test-B') })
  // A `ctx.agents.create` Agent carries no provider/model, so its turn would end
  // `has no provider/model` and never reach a request — an assembly gap in the
  // FIXTURE, not in the product. The public seam the Host itself uses on its own
  // activation path gives this Agent a route (see the Host's model installation),
  // so the harness can observe a real request. It opens no production creation
  // path and changes no Harness code.
  installModelSelection(created.agent.ctx, { current: { provider: 'mock', model: 'mock' }, assembled: undefined })
  await harness.ctx.agentPresets.mount(created.agent.ctx, 'team-member')
  const ledger = team['ledger']!
  await ledger.createExecutionBinding({
    requestId: requestId('bind-B'), actor: agentTeamHostActor(),
    memberId, workspaceId: beta, sessionId: created.agent.session.id,
  })
  const keyB: WorkspaceExecutionKey = { memberId, workspaceId: beta }
  team['executionOwners'].install(keyB, created)
  // The record is published WITH the execution — the Host's activation installs
  // both at the same point. Installing the handle alone leaves the address with
  // no record, and every read then answers "not this address", which would make
  // this world measure its own omission instead of the product.
  moduleOf(team).install(keyB, created.agent)

  // What each address's Agent is actually handed. `steer`/`followup` run AFTER
  // the delivery gate has admitted a notice, so recording them discriminates an
  // open gate from a closed one — unlike reading the record, which answers before
  // the gate is reached. The real Agent still receives the message; this observes.
  const handed = new Map<string, string[]>()
  for (const agent of [agentA, created.agent]) {
    const own: string[] = []
    handed.set(String(agent.session.id), own)
    for (const method of ['steer', 'followup'] as const) {
      const real = (agent[method] as (message: unknown) => void).bind(agent)
      agent[method] = ((message: unknown) => { own.push(JSON.stringify(message)); real(message) }) as never
    }
  }

  const now = new Date().toISOString()
  const settle = async (): Promise<void> => {
    await new Promise<void>(resolve => setImmediate(resolve))
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    // BOTH addresses, not just B: a recovery that lands on the wrong address
    // steers the other Agent, and an observation that only waits for B samples
    // before that steer has run — which makes the negative half vacuously true.
    await Promise.all([created.agent.whenIdle(), agentA.whenIdle()])
    await (team as unknown as { drainRouteWriters(): Promise<void> }).drainRouteWriters()
  }
  await settle()

  /** Every Team Inbox notice one Agent's Session holds or has queued, as flat text. */
  const notices = (agent: Agent): string[] => agent.session.ownEvents()
    .flatMap(event => event.type === 'user/message' ? [event.data] : [])
    .concat([...agent.inbox.nextStep, ...agent.inbox.nextTurn])
    .filter(message => message.source.kind === AGENT_TEAM_PLUGIN_ID
      && message.source.form === 'notice' && message.source.summary === TEAM_INBOX_NOTICE_SUMMARY)
    .map(message => message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n'))

  /** Post a Main fact from one address, naming the Member so it is a direct obligation. */
  const postMain = async (workspaceId: WorkspaceId, projectRef: AgentTeamProjectRef, token: string) => {
    const out = await team.postMainMessage({
      requestId: requestId(token), workspaceId, projectRef, body: `@reader ${token}`,
    })
    if (out.kind !== 'committed') throw new Error('the Main post did not commit')
    return out
  }

  return {
    harness, team, ledger, adapter, memberId, beta, keyA, keyB, agentA, agentB: created.agent,
    settle, notices, postMain, now, handed,
    alphaRef: alpha.project.projectRef as AgentTeamProjectRef,
    betaRef: betaProject.project.projectRef as AgentTeamProjectRef,
  }
}

it('the second address is a real execution, not a structural stand-in', async () => {
  const w = await twoAddresses()
  // The premise every cell below rests on. If this reddens, the cells are
  // measuring a shape they do not have, not a product defect.
  expect(w.ledger.participatesIn(w.memberId, w.beta), 'B participation is real').toBe(true)
  expect(w.ledger.executionBindingOf(w.memberId, w.beta)?.currentSessionId,
    'B holds a real Binding on its own Session').toBe(w.agentB.session.id)
  expect(w.team['executionOwners'].lookup(w.keyB)?.handle.agent,
    'and a real exact execution entry').toBe(w.agentB)
})

// ── Host-path cells: they run at the fixed input ─────────────────────────────

/**
 * @ar (#256): the load-bearing assertion is B's REAL request in B. A hand-off
 * observation is partial evidence only and must never stand in for it, so both
 * are asserted here and the hand-off one is labelled as the weaker of the two.
 *
 * B's real request does run here. A `ctx.agents.create` Agent carries no
 * provider/model of its own, and the fixture's activation gives it the route
 * the Host's own path gives it (`installModelSelection`, see `twoAddresses`),
 * so the turn that once ended
 *   `agent "session:notification-test-B" has no provider/model`
 * now reaches the adapter. The gap is closed and this cell is green at the
 * fixed input; it is the hand-off half, not this one, that is the weaker
 * evidence.
 */
it('a fact from B reaches B own request while B has a live execution', async () => {
  const w = await twoAddresses()
  // One window, one A fact and one B fact.
  const sentA = await w.postMain(w.harness.workspaceId, w.alphaRef, 'A_SAME_WINDOW_TOKEN')
  const sentB = await w.postMain(w.beta, w.betaRef, 'B_REACHES_B_TOKEN')
  await w.settle()

  const toA = w.handed.get(String(w.agentA.session.id)) ?? []
  const toB = w.handed.get(String(w.agentB.session.id)) ?? []
  const asked = w.adapter.requests.slice(0)
  const askedB = asked.filter(request => String(request.sessionId) === String(w.agentB.session.id))

  // Positive control: this window really delivers, and it runs a real request in A.
  expect(asked.map(request => String(request.sessionId)), 'the A fact runs one request in A')
    .toContain(String(w.agentA.session.id))
  expect(toA.some(text => text.includes('A_SAME_WINDOW_TOKEN')), 'A is handed the A fact').toBe(true)
  expect(w.notices(w.agentA).some(text => text.includes(String(sentA.message.messageRef))),
    'and the A notice names its own fact').toBe(true)

  // LOAD-BEARING: B's own address runs B's own request.
  expect(askedB.map(request => String(request.sessionId)), 'the B fact runs one request in B')
    .toEqual([String(w.agentB.session.id)])
  expect(JSON.stringify(askedB[0]!.messages), 'and that request carries the B fact')
    .toContain('B_REACHES_B_TOKEN')

  // Partial evidence only — the notice reached B's Agent, which is strictly weaker
  // than the request above and never a substitute for it.
  expect(toB.some(text => text.includes('B_REACHES_B_TOKEN')),
    'partial: B Agent is handed the B fact').toBe(true)

  // Negative: a gate widened to "any live Agent" would hand B's fact to A too.
  expect(toA.some(text => text.includes('B_REACHES_B_TOKEN')), 'A is never handed the B fact').toBe(false)
  expect(w.team.mainStreamHistoryForAgent(w.agentA, { workspaceId: w.beta, projectRef: w.betaRef })
    .standing.directCount, 'and the B fact is still owed where it was posted').toBe(1)
})

it('A own notice still reaches A and never borrows B', async () => {
  const w = await twoAddresses()
  const before = w.adapter.requests.length
  const sent = await w.postMain(w.harness.workspaceId, w.alphaRef, 'A_OWN_TOKEN')
  await w.settle()
  const asked = w.adapter.requests.slice(before)
  expect(asked.map(request => String(request.sessionId)), 'the A fact runs one request in A')
    .toEqual([String(w.agentA.session.id)])
  expect(JSON.stringify(asked[0]!.messages), 'carrying the A fact').toContain('A_OWN_TOKEN')
  expect(JSON.stringify(asked[0]!.messages), 'and not a B one').not.toContain('B_')
  expect(w.notices(w.agentA).some(text => text.includes(String(sent.message.messageRef))),
    'the A notice names its own fact').toBe(true)
})

/**
 * Gap seven (@qa): `memberStatus` reads a Member-keyed stop and pairs it with the
 * ORIGIN Agent's session id, so one address's stopped state can be presented on
 * the other address's row — a wrong fact under the wrong identity (#247's family).
 *
 * The observation surface is public: `team.members()` is the row projection the
 * Client follows. What the prose does NOT decide is whether B gets a row of its
 * own (§1:25 reads "read the target address"; §3.2 says "keep the origin row,
 * origin actual only"). This cell asserts only the half both readings imply: A's
 * row carries no B failure. Whether B has its own row stays @ar's call.
 *
 * Unreachable at the fixed input, and that matters: no real path can record a B
 * stage failure yet, so B-attributed state cannot exist. The control below proves
 * the projection surface itself is live, so a future green is not over a dead path.
 */
it("a stopped address is never presented on the other address's row", async () => {
  const w = await twoAddresses()
  const notifications = moduleOf(w.team)
  const ownerA = ownerFor(w.team, w.keyA, w.agentA)
  const ownerB = ownerFor(w.team, w.keyB, w.agentB)

  // Control: a stop that really belongs to A is presented on A's row, with A's
  // own Session — the projection surface is live.
  notifications.beginVerification(ownerA, 'flush', 'ordinary')!
    .fail({ detail: 'A own failure', lane: 'ordinary', occurredAt: w.now })
  const rowA = w.team.members().find(status => String(status.member.memberId) === String(w.memberId))!
  expect(rowA.diagnostic?.class, 'A row reports its own stopped state').toBe('notification-stopped')
  expect(rowA.diagnostic?.detail ?? '', 'naming its own reason').toContain('A own failure')
  expect(String(rowA.diagnostic?.sessionId), 'against its own Session').toBe(String(w.agentA.session.id))

  // The gap: B fails, and A's row must not acquire it — read as primitives.
  const aBefore = JSON.stringify(rowA.diagnostic)
  notifications.beginVerification(ownerB, 'flush', 'timely')!
    .fail({ detail: 'B own failure', lane: 'timely', occurredAt: w.now })
  const rowAAfter = w.team.members().find(status => String(status.member.memberId) === String(w.memberId))!
  expect(JSON.stringify(rowAAfter.diagnostic), "B's failure never reaches A's row").toBe(aBefore)
  expect(rowAAfter.diagnostic?.detail ?? '', "and B's reason is not in A's diagnostic")
    .not.toContain('B own failure')
})

/**
 * Assigned by @qa (#256, ⑤): §3.1 invariant 2 promises an INDEPENDENT read-only
 * value snapshot — "the outer object and its nested delivery/attempt/stop must not
 * alias the internal mutable record; a later state change must not change an old
 * snapshot". `Object.freeze` forbids writing; it does not disconnect references.
 *
 * The discriminator is a NESTED field compared across a real record change: an
 * implementation that freezes the outer object while aliasing the inner lane
 * state passes any outer-reference comparison. The change is driven through a
 * real Module path, never by mutating the returned value — a frozen value would
 * throw there, and the red would be about the freeze, not the aliasing.
 */
it('a read snapshot keeps its own nested values when the record moves on', async () => {
  const w = await twoAddresses()
  const notifications = moduleOf(w.team)
  notifications.install(w.keyA, w.agentA)
  const ownerA = ownerFor(w.team, w.keyA, w.agentA)

  // Take a real delivery first, so the snapshot has nested lane state to alias.
  const plan = notifications.plan(ownerA, splitInboxLanes(w.team['notificationMaterialFor'](w.keyA)))!
  notifications.beginDelivery(ownerA, 'timely', plan.timely, [])

  const snapshot = notifications.read(w.keyA, w.agentA)
  const kept = {
    covered: snapshot?.delivery?.timely?.covered,
    attempt: snapshot?.attempts.timely,
    undelivered: snapshot?.delivery?.timely?.undelivered.length,
    stop: snapshot?.stop?.stages.flush?.detail,
    // Invariant 4: `invalidate` drops the coverage. The contract says "drops",
    // so the expected value is the empty coverage record, not whatever the
    // implementation happens to leave behind.
    clearedCoverage: '',
  }
  expect(kept.attempt, 'the snapshot really carries lane state').toBe(1)

  // A real change to the record, on the same address, through the Module itself.
  expect(notifications.invalidate(ownerA, 'timely'), 'the lane is invalidated').toBe(true)
  notifications.beginVerification(ownerA, 'flush', 'timely')!
    .fail({ detail: 'a later failure', lane: 'timely', occurredAt: w.now })

  // Positive control, in the form §3.1 invariant 4 states it: `invalidate` drops
  // coverage while keeping the attempt and the omission debt. The expected values
  // come from the CONTRACT, not from the value under test — "keeps X" is itself
  // the assertion "X is unchanged", so reading it before the change is that
  // sentence's own form, not a weak oracle.
  const fresh = notifications.read(w.keyA, w.agentA)
  expect(fresh?.delivery?.timely?.covered, 'invalidate drops the coverage (invariant 4)')
    .toBe(kept.clearedCoverage)
  expect(fresh?.attempts.timely, 'and keeps the attempt it spent (invariant 4)').toBe(kept.attempt)
  expect(fresh?.delivery?.timely?.undelivered.length, 'and keeps the omission debt (invariant 4)')
    .toBe(kept.undelivered)
  expect(fresh?.stop?.stages.flush?.detail, 'and it gained the failure I injected')
    .toBe('a later failure')

  // The claim: the OLD snapshot kept its own nested values.
  expect(snapshot?.delivery?.timely?.covered, 'the old snapshot keeps its coverage').toBe(kept.covered)
  expect(snapshot?.attempts.timely, 'its attempt').toBe(kept.attempt)
  expect(snapshot?.delivery?.timely?.undelivered.length, 'its omission debt').toBe(kept.undelivered)
  expect(snapshot?.stop?.stages.flush?.detail, 'and its stop').toBe(kept.stop)
})

// ── Module-contract cells: "待入口" at the fixed input ───────────────────────

it('B flush failure does not stop A, and B success does not wash A', async () => {
  const w = await twoAddresses()
  const notifications = moduleOf(w.team)
  notifications.install(w.keyB, w.agentB)
  const ownerA = ownerFor(w.team, w.keyA, w.agentA)
  const ownerB = ownerFor(w.team, w.keyB, w.agentB)
  // The A side is read as PRIMITIVES, never as a whole-object comparison: a
  // `toStrictEqual` of two records passes on an outer copy whose inner maps are
  // shared, so it cannot tell "A was not written" from "A was written in place".
  const aBefore = {
    stop: notifications.read(w.keyA, w.agentA)?.stop?.stages.flush?.detail,
    delivery: notifications.read(w.keyA, w.agentA)?.delivery?.timely?.covered,
    attempt: notifications.read(w.keyA, w.agentA)?.attempts.timely,
  }

  const failedB = notifications.beginVerification(ownerB, 'flush', 'timely')!
  expect(failedB.fail({ detail: 'B flush rejected', lane: 'timely', occurredAt: w.now }),
    'the B ticket writes its own stage failure').toBe(true)
  expect(notifications.read(w.keyB, w.agentB)?.stop?.stages.flush?.detail,
    'B carries the failure').toBe('B flush rejected')
  expect(notifications.read(w.keyA, w.agentA)?.stop?.stages.flush?.detail,
    'A carries no flush failure: a same-Member failure is not a shared fact').toBe(aBefore.stop)
  expect(notifications.read(w.keyA, w.agentA)?.delivery?.timely?.covered,
    'and its coverage is its own').toBe(aBefore.delivery)
  expect(notifications.read(w.keyA, w.agentA)?.attempts.timely,
    'and so is its attempt count').toBe(aBefore.attempt)

  const failedA = notifications.beginVerification(ownerA, 'flush', 'ordinary')!
  expect(failedA.fail({ detail: 'A remains owed', lane: 'ordinary', occurredAt: w.now })).toBe(true)
  expect(notifications.beginVerification(ownerB, 'flush', 'timely')!.confirm(),
    'the B repair confirms').toBe(true)
  expect(notifications.read(w.keyB, w.agentB)?.stop, 'and clears only B').toBeUndefined()
  expect(notifications.read(w.keyA, w.agentA)?.stop?.stages.flush?.detail,
    'while A stays stopped by its own failure').toBe('A remains owed')
})

it('a read is a snapshot, not a live view of the record', async () => {
  const w = await twoAddresses()
  const notifications = moduleOf(w.team)
  notifications.install(w.keyB, w.agentB)
  const ownerB = ownerFor(w.team, w.keyB, w.agentB)
  // §3.1 invariant 2: "返回只读快照，不暴露可写Map". Two reads are two objects,
  // and a clone taken before a later write keeps its own values.
  const first = notifications.read(w.keyB, w.agentB)
  const clone = structuredClone(first)
  notifications.beginVerification(ownerB, 'flush', 'timely')!
    .fail({ detail: 'a later failure', lane: 'timely', occurredAt: w.now })
  const second = notifications.read(w.keyB, w.agentB)
  expect(second, 'the later read sees the failure').not.toStrictEqual(clone)
  expect(second).not.toBe(first)
  expect(clone?.stop, 'and the earlier clone never changed').toBeUndefined()
})

it('a superseded verification finally does not retire the newer ticket', async () => {
  const w = await twoAddresses()
  const notifications = moduleOf(w.team)
  notifications.install(w.keyA, w.agentA)
  const ownerA = ownerFor(w.team, w.keyA, w.agentA)
  // §3.1 invariant 5: lifetime, not a Member-wide sweep.
  const old = notifications.beginVerification(ownerA, 'flush', 'timely')!
  const next = notifications.beginVerification(ownerA, 'flush', 'timely')!
  old.end()
  expect(next.current(), 'the newer ticket is still the current one').toBe(true)
  expect(next.fail({ detail: 'new failure', lane: 'timely', occurredAt: w.now }),
    'and can still settle a real result').toBe(true)
  expect(notifications.read(w.keyA, w.agentA)?.stop?.stages.flush?.detail,
    'which lands on A').toBe('new failure')
})

it('a held read loses its write when the generation moves on', async () => {
  const w = await twoAddresses()
  const notifications = moduleOf(w.team)
  notifications.install(w.keyA, w.agentA)
  const reader = w.team['sessionReader'] as unknown as { read: (id: SessionId) => Promise<unknown> }
  const real = reader.read.bind(reader)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  reader.read = async (id: SessionId) => { entered.resolve(); await release.promise; return real(id) }
  try {
    const before = {
      stop: notifications.read(w.keyA, w.agentA)?.stop?.stages['recovery-read']?.detail,
      attempt: notifications.read(w.keyA, w.agentA)?.attempts.timely,
      delivery: notifications.read(w.keyA, w.agentA)?.delivery?.timely?.covered,
    }
    const member = w.ledger.getMember(w.memberId)!
    const pending = (w.team as unknown as {
      recoverNotificationBookkeeping(m: unknown, a: Agent, audience: 'operator'): Promise<unknown>
    }).recoverNotificationBookkeeping(member, w.agentA, 'operator')
    await entered.promise
    // The Agent is the same; only the generation moved. The full-Binding fence
    // has to carry that on its own (§5.4).
    const binding = w.ledger.executionBindingOf(w.memberId, w.keyA.workspaceId)!
    await w.ledger.replaceExecutionBinding({
      requestId: requestId('same-session-new-gen'), actor: agentTeamHostActor(),
      memberId: w.memberId, workspaceId: w.keyA.workspaceId,
      expectedSessionId: binding.currentSessionId, expectedGeneration: binding.generation,
      sessionId: binding.currentSessionId,
    })
    release.resolve()
    expect(await pending, 'the held read is superseded').toBe('superseded')
    expect(notifications.read(w.keyA, w.agentA)?.stop?.stages['recovery-read']?.detail,
      'and writes no recovery-read stop').toBe(before.stop)
    expect(notifications.read(w.keyA, w.agentA)?.attempts.timely, 'and no attempt').toBe(before.attempt)
    expect(notifications.read(w.keyA, w.agentA)?.delivery?.timely?.covered, 'and no coverage').toBe(before.delivery)
  } finally {
    release.resolve()
    reader.read = real
  }
})

it('exact exit never clears the successor, and global exit covers both addresses', async () => {
  const w = await twoAddresses()
  const notifications = moduleOf(w.team)
  notifications.install(w.keyA, w.agentA)
  notifications.install(w.keyB, w.agentB)
  // §3.1 invariant 9
  // Forward half of `releaseExact`: a MATCHING release really withdraws the
  // record, so the Agent it belonged to reads nothing afterwards. The negative
  // half is asserted below; (129) — a rule with an over/under direction needs one
  // sentence each, not two cells.
  expect(notifications.releaseExact(w.keyA, w.agentA), 'the live A record exits').toBe(true)
  expect(notifications.read(w.keyA, w.agentA), 'and the Agent it belonged to reads nothing').toBeUndefined()

  notifications.install(w.keyA, w.agentB)
  expect(notifications.read(w.keyA, w.agentB), 'the successor installs a record of its own').toBeDefined()
  const successorBefore = notifications.read(w.keyA, w.agentB)?.attempts.timely
  expect(notifications.releaseExact({ ...w.keyA }, w.agentA),
    'a late release with the same key value but the predecessor Agent is a mismatch').toBe(false)
  expect(notifications.read(w.keyA, w.agentB), 'so the successor record survives it').toBeDefined()
  expect(notifications.read(w.keyA, w.agentB)?.attempts.timely, 'with its own state intact').toBe(successorBefore)
  expect(notifications.read(w.keyB, w.agentB), 'and B was never touched').toBeDefined()

  notifications.releaseMember(w.memberId)
  expect(notifications.read(w.keyA, w.agentB), 'the Member-global exit clears A').toBeUndefined()
  expect(notifications.read(w.keyB, w.agentB), 'and B').toBeUndefined()
})

/**
 * Gap from @qa (#256, ⑤): a RETIRED generation leaves no record for either
 * Agent. This is the one place in the slice where the old behaviour really
 * changed — the previous cleanup kept the record (coverage cleared, attempt kept
 * "for the log"), the new retirement withdraws it, so the attempt count goes with
 * it. Invariant 1 says a new Agent is a new record that inherits nothing, which
 * is what makes the withdrawal the consistent reading.
 *
 * It is a separate cell from the §5.4 exit assertions because a red here would be
 * fixed on a different line: §5.4 checks `releaseExact`'s own semantics, while
 * this checks WHICH cleanup the retirement path chose.
 */
it('a retired generation leaves no record for either Agent', async () => {
  const w = await twoAddresses()
  const notifications = moduleOf(w.team)
  notifications.install(w.keyA, w.agentA)
  const ownerA = ownerFor(w.team, w.keyA, w.agentA)
  notifications.beginDelivery(ownerA, 'timely', notifications.plan(ownerA,
    splitInboxLanes(w.team['notificationMaterialFor'](w.keyA)))!.timely, [])

  // Control: before the retirement the old Agent really has a record, so a green
  // below is not "there was never anything".
  expect(notifications.read(w.keyA, w.agentA), 'the outgoing generation holds a record').toBeDefined()
  expect(notifications.read(w.keyA, w.agentA)?.attempts.timely, 'with the attempt it spent').toBe(1)

  // The retirement selects `releaseExact` for the outgoing Agent, then the
  // successor installs. Two facts: the outgoing one is gone, the incoming one
  // starts from nothing.
  expect(notifications.releaseExact(w.keyA, w.agentA), 'the outgoing generation is released').toBe(true)
  notifications.install(w.keyA, w.agentB)
  expect(notifications.read(w.keyA, w.agentA), 'the retired Agent reads nothing').toBeUndefined()
  expect(notifications.read(w.keyA, w.agentB)?.attempts.timely,
    'and the successor inherits no attempt').toBeUndefined()
  expect(notifications.read(w.keyA, w.agentB)?.delivery, 'nor any coverage').toBeUndefined()
})

/**
 * Gap from @qa (#256, ⑤): the OTHER half of "a read is the record's current one".
 * The 13 migrated cells only exercise半① (material moved, no new ticket ⇒ the ticket
 * still rebases). 半② — a ticket superseded by a NEWER one is refused — had no cell,
 * so deleting the guard would leave everything green while the contract opened.
 *
 * EVIDENCE LEVEL, stated because it is weaker than the rest of this file: the read
 * object is a TEST LITERAL handed to `readResult`, not a product of the real reader.
 * That is the Module's own seam (`beginVerification('recovery-read')` +
 * `readResult`), which is a different path from the Host wrapper
 * `recoverNotificationBookkeeping` (it signs its own ticket, so a caller cannot pair
 * it with a ticket of their own). Whether a literal read is the "hand-made
 * authorizable DTO" invariant 8 forbids is a ruling, not a test question — recorded
 * here so the cell is not read as equivalent to a real-request cell.
 *
 * Knife, per the scenario's actual values (not per guard count):
 *  - ② (newer ticket, no readResult): deleting only the `|| read.epoch !== record.epoch`
 *    half of `:469` reddens it — `read.agent` is the same, so that half evaluates
 *    false and cannot cover.
 *  - ③ (both issued): `:467` rejects first, and `:469`'s epoch would cover a
 *    `:467`-only deletion — so it takes deleting BOTH lines to redden. This cell
 *    therefore guards "two redundant guards must not both disappear", not one guard.
 *  - ① is a REVERSE guard: nothing to delete, its knife is a tightening. It is the
 *    only cell holding 半①, so it must never be deleted as redundant.
 */
it('a superseded read ticket cannot restore: the record only takes its current issue', async () => {
  const w = await twoAddresses()
  const notifications = moduleOf(w.team)
  notifications.install(w.keyA, w.agentA)
  const ownerA = ownerFor(w.team, w.keyA, w.agentA)
  const lanes = splitInboxLanes(w.team['notificationMaterialFor'](w.keyA))
  const recover = (w.team as unknown as {
    recoverNotificationBookkeeping(m: unknown, a: Agent, audience: 'operator'): Promise<{ kind: string }>
  }).recoverNotificationBookkeeping.bind(w.team)
  const member = w.ledger.getMember(w.memberId)!
  // Every owned read here comes from the REAL reader: it signs its own ticket and its
  // own `readResult`, so nothing in this cell is a hand-made authorizable value.
  // The Host entry returns the OWNED read itself — the value the record's own ticket
  // issued — so every read here is produced by the real reader, never by the test.
  const realRead = async (): Promise<unknown> => {
    const read = await recover(member, w.agentA, 'operator')
    expect(read, 'the reader confirmed and issued').not.toBe('superseded')
    expect((read as { kind?: string }).kind, 'the reader really confirmed').toBe('confirmed')
    return read
  }

  // ① REVERSE GUARD — with no newer ticket the current read still restores (半①).
  // Its knife is a tightening, never a deletion: it is the only cell holding 半①.
  const first = await realRead()
  expect(first, 'the real reader issued an owned read').toBeDefined()
  expect(notifications.restore(ownerA, first, 'operator', lanes),
    'the current read still restores').toBe(true)

  // ② A newer ticket ALONE supersedes: issuing advances the epoch (`:421`) before any
  // readResult, so `:469` refuses the older read. The ticket is ended for tidiness
  // only — `inFlight` is keyed by DOMAIN, not by sequence, so issuing this ticket had
  // already replaced the previous entry and `end()` here is a no-op. It is not a
  // cleanup requirement, and reading it as one would overstate what it does.
  const second = await realRead()
  notifications.beginVerification(ownerA, 'recovery-read')!.end()
  expect(notifications.restore(ownerA, second, 'operator', lanes),
    'a newer ticket alone refuses the older read').toBe(false)

  // ③ A newer ISSUED read supersedes too: its own readResult replaces `record.issued`,
  // so `:467` refuses the older read even though both came from the real reader.
  const third = await realRead()
  const fourth = await realRead()
  expect(notifications.restore(ownerA, third, 'operator', lanes),
    'a newer issued read refuses the older one').toBe(false)
  expect(notifications.restore(ownerA, fourth, 'operator', lanes),
    'the newest read still restores').toBe(true)
})

it('a read answers only for its own key value and exact Agent', async () => {
  const w = await twoAddresses()
  const notifications = moduleOf(w.team)
  notifications.install(w.keyA, w.agentA)
  notifications.install(w.keyB, w.agentB)
  // §3.1 invariant 2: absent or mismatched is undefined; a same-value key is legal.
  expect(notifications.read({ ...w.keyA }, w.agentA), 'a same-value key is the same address').toBeDefined()
  expect(notifications.read(w.keyA, w.agentB), 'the wrong Agent at the right key is nothing').toBeUndefined()
  expect(notifications.read({ ...w.keyB }, w.agentA), 'and the right Agent at the wrong key is nothing').toBeUndefined()
  expect(notifications.read({ memberId: w.memberId, workspaceId: WorkspaceId('workspace:never-installed') }, w.agentA),
    'an uninstalled address has no record').toBeUndefined()
})

it('one Agent never inherits the predecessor record at the same key', async () => {
  const w = await twoAddresses()
  const notifications = moduleOf(w.team)
  notifications.install(w.keyA, w.agentA)
  const ownerA = ownerFor(w.team, w.keyA, w.agentA)
  // §3.1 invariant 1: same key + same Agent is idempotent and keeps state; a NEW
  // Agent is a new record that inherits nothing.
  notifications.beginVerification(ownerA, 'flush', 'timely')!
    .fail({ detail: 'A stopped before the swap', lane: 'timely', occurredAt: w.now })
  const stopped = notifications.read(w.keyA, w.agentA)?.stop?.stages.flush?.detail
  expect(stopped, 'A carries a stop').toBe('A stopped before the swap')
  notifications.install(w.keyA, w.agentA)
  expect(notifications.read(w.keyA, w.agentA)?.stop?.stages.flush?.detail,
    'the same Agent re-installs idempotently and keeps its state').toBe(stopped)

  notifications.install(w.keyA, w.agentB)
  expect(notifications.read(w.keyA, w.agentB)?.stop,
    'a new Agent at the same key starts clean').toBeUndefined()
})

it('a key that cannot be resolved never falls back to the origin snapshot', async () => {
  const w = await twoAddresses()
  const notifications = moduleOf(w.team)
  notifications.install(w.keyB, w.agentB)
  // §3.2: the `?? originExecutionKeyFor(memberId)` fallback is dead today only
  // because the gate above it forces the origin Agent; the moment the gate is
  // widened it becomes live, and B would read A's snapshot. This cell asks the
  // question the widened gate has to answer: an unresolvable key leaves the debt.
  expect(notifications.read(w.keyB, w.agentB), 'the installed B record is readable').toBeDefined()
  expect(notifications.read(w.keyB, undefined), 'no Agent identity is no answer').toBeUndefined()
  expect(notifications.read({ memberId: w.memberId, workspaceId: WorkspaceId('workspace:unresolved') }, w.agentB),
    'an unresolved address answers nothing at all').toBeUndefined()
})

/**
 * #98 criterion 3 — a Claim/Task activity recorded at one address selects that
 * address's Session, and the other address neither consumes it nor is woken by
 * it when the recorded address has no execution left at all.
 *
 * Host-path cell: it drives public Host entries only — `startThread`,
 * `changeAttentionForAgent` and `changeTask` — and reads what each Agent was
 * handed and which Session the adapter was asked for. It never calls
 * `ExecutionNotifications` directly: the commitment under test is the delivery
 * fan-out's choice of address (`notificationSourceKeys` → `notifyExecution` →
 * `notificationOwnerFor`), and a module-level read would take its numbers
 * downstream of the step in question.
 *
 * The activity is a Host-side Task change recorded at B. A member's own entries
 * are origin-only — `requireCurrentExecution` refuses any Agent whose entry is
 * not the one filed under the Member's origin key — so the second address can
 * never be the actor of a Claim. What varies here, and what this cell measures,
 * is the address the fact is recorded at.
 *
 * Four steps in this order, because the third changes the first's premise:
 *   ① the address the activity was recorded at is woken;
 *   ② the other address consumes nothing — named by its own Session id, since
 *      `handed` is keyed by Session and an unnamed half is no observation;
 *   ③ the recorded address loses its execution, and the debt is pinned as a
 *      countable fact still standing AT that address;
 *   ④ the other address still consumes nothing.
 * Without ③'s pin, ④ also holds in a world where nothing was recorded at all.
 */
it('a Task activity recorded at B wakes B and never A', async () => {
  const w = await twoAddresses()
  const started = await w.team.startThread({
    kind: 'task', requestId: requestId('activity-task'), workspaceId: w.beta,
    projectRef: w.betaRef, body: 'The Task a Host-side change moves',
  })
  if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
  const taskRef = started.task!.taskRef
  const threadRef = started.thread.threadRef
  // Attention is per Member, so one address following covers both; the Task
  // change below reaches this Member through the thread's followers.
  await w.team.changeAttentionForAgent(w.agentA, {
    requestId: requestId('activity-follow'), workspaceId: w.beta, threadRef, action: 'follow',
  })
  await w.settle()

  const sessionA = String(w.agentA.session.id)
  const sessionB = String(w.agentB.session.id)
  const asked = (session: string): number => w.adapter.requestSessions.filter(id => String(id) === session).length
  const handedTo = (agent: Agent): string => (w.handed.get(String(agent.session.id)) ?? []).join('\n')
  const debtAtBeta = (): number | undefined => w.team.inboxForAgent(w.agentA, { workspaceId: w.beta }).items
    .find(item => String(item.thread.threadRef) === String(threadRef))?.unreadCount

  const read = await w.team.readThread({ requestId: requestId('activity-read'), workspaceId: w.beta, taskRef })
  const baseline = { a: asked(sessionA), b: asked(sessionB) }
  const closed = await w.team.changeTask({
    requestId: requestId('activity-close'), workspaceId: w.beta, taskRef,
    action: 'close', baseRevision: read.thread.revision,
  })
  if (closed.kind !== 'committed') throw new Error(`expected committed close, received ${closed.kind}`)
  await w.settle()

  // ① The address the activity was recorded at is the address that is woken.
  expect(asked(sessionB), 'the Task activity recorded at B runs a request in B').toBeGreaterThan(baseline.b)
  expect(handedTo(w.agentB), 'and B is handed the notice naming that Task').toContain(String(taskRef))

  // ② The other address consumes nothing.
  expect(asked(sessionA), 'and the Task activity runs no request in A').toBe(baseline.a)
  expect(handedTo(w.agentA), 'A is handed nothing of it').not.toContain(String(taskRef))
  expect(w.notices(w.agentA).some(text => text.includes(String(taskRef))),
    'nor does any A notice carry it').toBe(false)

  // ③ The recorded address loses its execution. The premise is pinned first:
  // a second change could otherwise be silent for a reason that is not this
  // cell's claim.
  const bindingB = w.ledger.executionBindingOf(w.memberId, w.beta)
  if (bindingB === undefined) throw new Error('B holds no Binding to suspend')
  await w.team.suspendMemberAt({
    requestId: requestId('activity-suspend'), memberId: w.memberId, workspaceId: w.beta,
    expectedSessionId: bindingB.currentSessionId, expectedGeneration: bindingB.generation,
  })
  await w.settle()
  expect(w.team['executionOwners'].lookup(w.keyB)?.handle,
    'the recorded address holds no live execution now').toBeUndefined()
  const debtBefore = debtAtBeta()
  if (debtBefore === undefined) throw new Error('the first activity left no debt at B')
  const afterSuspend = { a: asked(sessionA), b: asked(sessionB) }
  const readAgain = await w.team.readThread({ requestId: requestId('activity-read-2'), workspaceId: w.beta, taskRef })
  const reopened = await w.team.changeTask({
    requestId: requestId('activity-reopen'), workspaceId: w.beta, taskRef,
    action: 'reopen', baseRevision: readAgain.thread.revision,
  })
  if (reopened.kind !== 'committed') throw new Error(`expected committed reopen, received ${reopened.kind}`)
  await w.settle()
  expect(debtAtBeta(), 'the second fact is owed at the address it was recorded at')
    .toBe(debtBefore + 1)

  // ④ The other address still consumes nothing.
  expect(asked(sessionA), 'and no request is run in A for it').toBe(afterSuspend.a)
  expect(handedTo(w.agentA), 'nor is A handed anything of it').not.toContain(String(taskRef))
})
