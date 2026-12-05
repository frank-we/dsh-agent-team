/**
 * One Member's two Workspace Sessions run their turns at the same time.
 *
 * The claim this file pins is the literal one: a Member participates in two
 * registered Workspaces and each address's Session runs its own turn while the
 * other address is still open. "Both addresses are live" — which a second
 * address that idled in turn would satisfy just as well — is not the claim.
 *
 * Six cells, in the order that makes each readable on its own:
 *   D1 the two addresses hold different Agent objects, each filed under its own
 *      key; with one Agent under both keys a later green would only say one
 *      execution body was called twice.
 *   D2 and they run different Sessions — two objects can share one conversation.
 *   A  each address really reaches the adapter, and each request is filed under
 *      that address's Session. Two assertions, one per address: a cell that
 *      only counted the second address would stay green in a run where the
 *      first never ran at all.
 *   B  with the first address's request parked inside the adapter, the second
 *      address finishes its turn. The cell carries its own "the first is still
 *      held" assertions, because without them a released-or-never-started first
 *      turn leaves every other line in the cell green.
 *   B-rev  the same claim in the other direction: with the second address's
 *      request parked, the origin finishes its turn. One direction is not the
 *      claim — a Member that serializes turns could still let B follow A and
 *      fail only this way round.
 *   control  a parked turn keeps its own `whenIdle` open. Its own cell, not a
 *      line inside B: as a guard inside B a broken hold answers first and leaves
 *      B's lines unexecuted — which reads exactly like a pass.
 *
 * Each cell is its own `it` over its own world, and the discriminating
 * assertion leads its cell. A failing first assertion ends the cell, so any
 * assertion after it is unexecuted rather than green; that is why one cell per
 * claim, and why a red must name the line it came from.
 *
 * What this file does not prove: that the two addresses' engineering
 * instructions and working memory are isolated from each other, that notices
 * are delivered by address, or that a whole journey over one fixed install
 * holds. Each of those is its own claim.
 */
import { afterEach, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { WorkspaceExecutionKey, WorkspaceExecutionOwners } from '../src/workspace-execution-owners.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

const SECOND_SESSION = SessionId('session:concurrent-second-address')

/**
 * An adapter that parks every request addressed at one Session and serves the
 * rest. The gate is keyed by Session rather than by call order: the two
 * addresses are chosen by the cell, and an activation wake arriving first must
 * not become "the turn this cell holds".
 */
class SessionGatedAdapter extends ScriptedAdapter {
  /** The Session whose requests are parked instead of answered. */
  held: string | undefined
  /** Resolves the first time a request is parked. */
  readonly heldStarted = Promise.withResolvers<void>()
  readonly releaseHeld = Promise.withResolvers<void>()
  /** Index in `requests` of the first parked request, recorded while it is parked. */
  heldIndex: number | undefined
  /**
   * True once the gate was opened. Set synchronously by `release()` rather than
   * inside the generator, so a cell that reads it right after a wait reads the
   * caller's own act and not whether the parked turn happened to resume yet.
   */
  released = false

  release(): void {
    this.released = true
    this.releaseHeld.resolve()
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const sessionId = String((options as { sessionId?: unknown }).sessionId)
    if (this.held === undefined || sessionId !== this.held) {
      yield* super.stream(options)
      return
    }
    // Record the parked request here rather than through `super.stream`: super
    // would also consume a queued reply, and a turn that can still take a reply
    // is not held.
    this.heldIndex ??= this.requests.length
    this.requests.push(options)
    this.requestSessions.push((options as { sessionId?: string }).sessionId)
    this.heldStarted.resolve()
    // Honor the abort contract every real adapter implements: disposal cancels
    // the phase signal, and a gate that ignored it would pin the disposer on a
    // promise nobody resolves.
    const aborted = new Promise<'abort'>(resolve => {
      const signal = options.signal
      if (signal === undefined) return
      if (signal.aborted) { resolve('abort'); return }
      signal.addEventListener('abort', () => resolve('abort'), { once: true })
    })
    const outcome = await Promise.race([this.releaseHeld.promise.then(() => 'release' as const), aborted])
    if (outcome === 'abort') return
    for (const chunk of textResponse('the held address answered after the release')) yield chunk
  }
}

/** Requests the adapter received for one Session, counted by the address they were filed under. */
const requestsOf = (adapter: ScriptedAdapter, session: string): number =>
  adapter.requestSessions.filter(id => String(id) === session).length

/** Assistant turns one Agent's own Session log already holds. */
const turnsOf = (agent: Agent): number =>
  agent.session.ownEvents().filter(event => event.type === 'assistant/message').length

/** The assistant text one Agent's log holds, so a turn is "answered", not merely counted. */
const answersOf = (agent: Agent): string[] =>
  agent.session.ownEvents().flatMap(event => event.type !== 'assistant/message'
    ? []
    : event.data.message.content.flatMap(part => part.type === 'text' ? [part.text] : []))

/**
 * Whether a promise settled inside a budget. This is a bound so that a failure
 * is legible, never the measurement: the cells below decide by reading a fact
 * only this file can flip, not by comparing elapsed time.
 */
const settlesWithin = async (promise: Promise<unknown>, ms: number): Promise<boolean> => {
  const expired = Promise.withResolvers<false>()
  const handle = setTimeout(() => expired.resolve(false), ms)
  try {
    return await Promise.race([promise.then(() => true as const), expired.promise])
  } finally {
    clearTimeout(handle)
  }
}

/** Await a promise, failing with this reason instead of the runner's own timeout. */
const withDeadline = async <T>(promise: Promise<T>, why: string, ms = 10_000): Promise<T> => {
  const expired = Promise.withResolvers<never>()
  const handle = setTimeout(() => expired.reject(new Error(why)), ms)
  try {
    return await Promise.race([promise, expired.promise])
  } finally {
    clearTimeout(handle)
  }
}

const userTurn = (text: string) =>
  createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })

/**
 * One Member, a live origin address, and a second Workspace address that is a
 * real execution: a committed Binding plus the Agent the shipped recovery entry
 * activates for it. Nothing here reaches into the Host's activation step; the
 * two addresses are set up exactly as the product sets them up.
 */
async function twoAddresses(tag: string) {
  const adapter = new SessionGatedAdapter()
  // Queued replies cover the activation and participation wakes as well as the
  // turns each cell measures: every cell counts requests and completed turns,
  // never how many replies are still queued.
  for (let index = 0; index < 16; index += 1) adapter.enqueue(textResponse('noted'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId,
    name: `two address turn ${tag}`, description: 'two addresses running at once',
  })
  const added = await team.addMember({
    requestId: requestId(`${tag}-add`), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const ledger = team['ledger'] as AgentTeamLedger
  const originHandle = originExecutionFixture(team, memberId).read()!
  await originHandle.agent.whenIdle()

  const second = WorkspaceId(`workspace:concurrent-${tag}`)
  harness.workspaces.set(second, { id: second, path: `${harness.root}/second`, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId(`${tag}-join`), workspaceId: second, memberId })
  if (originHandle.agent.status !== 'idle') await originHandle.agent.whenIdle()
  const created = await ledger.createExecutionBinding({
    requestId: requestId(`${tag}-bind`), actor: agentTeamHostActor(), memberId,
    workspaceId: second, sessionId: SECOND_SESSION,
  })
  if (!created.committed) throw new Error('the second address holds no committed Binding')

  const originKey: WorkspaceExecutionKey = { memberId, workspaceId: harness.workspaceId }
  const secondKey: WorkspaceExecutionKey = { memberId, workspaceId: second }
  // The shipped recovery entry activates the address it names. That is what
  // turns a durable Binding into a live Agent; without it the second address is
  // a row nothing executes and every cell below would measure its own omission.
  await team.recoverMember({ requestId: requestId(`${tag}-recover`), memberId, workspaceId: second })
  const owners = team['executionOwners'] as WorkspaceExecutionOwners
  const origin = owners.lookup(originKey)?.handle
  const beta = owners.lookup(secondKey)?.handle
  if (origin === undefined || beta === undefined) throw new Error('an address did not activate')
  await Promise.all([origin.agent.whenIdle(), beta.agent.whenIdle()])

  return { adapter, harness, team, ledger, memberId, owners, origin, beta, originKey, secondKey }
}

// ── D: two addresses, two executions ─────────────────────────────────────────

it('D1: the two addresses hold different Agent objects, each filed under its own key', async () => {
  const w = await twoAddresses('identity')
  // The premise every later cell rests on. With one Agent under both keys, a
  // green below would only say one execution body was called twice. The store's
  // own guard forbids that, so this reads the address rather than trusting it.
  // Compared as a scalar: a failed `not.toBe` on two Agent objects feeds them to
  // vitest's equality probe, which throws instead of reporting a red line.
  expect(w.origin.agent === w.beta.agent, 'the two addresses are different Agent objects').toBe(false)
  expect(w.owners.forAgent(w.origin.agent)?.key.workspaceId,
    'the origin Agent answers for the origin address alone').toBe(w.originKey.workspaceId)
  expect(w.owners.forAgent(w.beta.agent)?.key.workspaceId,
    'and the second Agent for the second address alone').toBe(w.secondKey.workspaceId)
})

it('D2: and they run different Sessions', async () => {
  const w = await twoAddresses('sessions')
  // Separate from D1 on purpose: two Agent objects can exist while both drive
  // the same Session, and that shape would satisfy "different objects" while
  // still being one conversation.
  expect(String(w.beta.agent.session.id), 'the second address runs the Session its Binding names').toBe(String(SECOND_SESSION))
  expect(String(w.origin.agent.session.id), 'and the origin address runs a different one').not.toBe(String(SECOND_SESSION))
})

// ── A: each address runs a turn of its own ───────────────────────────────────

it('A: each address runs a turn, and each request is filed under that address Session', async () => {
  const w = await twoAddresses('both-turns')
  const originSession = String(w.origin.agent.session.id)
  const secondSession = String(w.beta.agent.session.id)
  const originRequestsBefore = requestsOf(w.adapter, originSession)
  const secondRequestsBefore = requestsOf(w.adapter, secondSession)
  const originTurnsBefore = turnsOf(w.origin.agent)
  const secondTurnsBefore = turnsOf(w.beta.agent)

  w.origin.agent.followup(userTurn('a turn on the origin address'))
  await w.origin.agent.whenIdle()
  w.beta.agent.followup(userTurn('a turn on the second address'))
  await w.beta.agent.whenIdle()

  // Both halves, each on its own line. Counting one address only would leave the
  // card's counter-example — "only one ran" — invisible in the other direction.
  expect(requestsOf(w.adapter, originSession), 'the origin Session received a request of its own').toBeGreaterThan(originRequestsBefore)
  expect(requestsOf(w.adapter, secondSession), 'and the second address Session received one').toBeGreaterThan(secondRequestsBefore)
  // Filed by address, not merely counted: a run that sent both requests under a
  // single Session would fail the other address's line above.
  expect(turnsOf(w.origin.agent), 'the origin address completed its turn').toBe(originTurnsBefore + 1)
  expect(turnsOf(w.beta.agent), 'and the second address completed its turn').toBe(secondTurnsBefore + 1)
  expect(answersOf(w.beta.agent).at(-1), 'with the answer the adapter was queued to give').toBe('noted')
})

// ── B: the second address runs while the first is held ───────────────────────

it('B: with the first address held inside the adapter, the second finishes its turn', async () => {
  const w = await twoAddresses('concurrent')
  const originSession = String(w.origin.agent.session.id)
  const secondSession = String(w.beta.agent.session.id)
  const originTurnsBefore = turnsOf(w.origin.agent)
  const secondTurnsBefore = turnsOf(w.beta.agent)

  // Park the origin address inside the adapter: its turn must not be able to
  // take a reply, which is the only way "the second address finished" can mean
  // it did not wait.
  w.adapter.held = originSession
  const originRequestsBefore = requestsOf(w.adapter, originSession)
  w.origin.agent.followup(userTurn('a turn on the origin address'))
  await withDeadline(w.adapter.heldStarted.promise, 'the origin turn never reached the adapter')

  const originRequestsHeld = requestsOf(w.adapter, originSession)
  expect(originRequestsHeld, 'the origin request is really parked in the adapter').toBeGreaterThan(originRequestsBefore)

  const secondRequestsBefore = requestsOf(w.adapter, secondSession)
  w.beta.agent.followup(userTurn('a turn on the second address'))
  const secondIdle = await settlesWithin(w.beta.agent.whenIdle(), 5_000)

  // The premise, read at the instant the wait settled, before the claim it
  // guards. Only this file opens the gate and it has not, so these are logical
  // facts — a released-or-never-started first turn cannot leave them green.
  // They come first so a broken hold is the line a red names.
  expect(w.adapter.released, 'the held turn had not been answered').toBe(false)
  expect(w.origin.agent.status, 'the held address was still running').toBe('running')
  expect(requestsOf(w.adapter, originSession), 'and no further request reached the held address').toBe(originRequestsHeld)
  // The claim: the second address reached idle while the first turn was open.
  expect(secondIdle, 'the second address reached idle while the first turn was still open').toBe(true)

  // "Not serialized" is about work, not about a status flag: the second address
  // must have completed a turn of its own while the first held none.
  expect(requestsOf(w.adapter, secondSession), 'the second address really reached the adapter').toBeGreaterThan(secondRequestsBefore)
  expect(turnsOf(w.beta.agent), 'the second address completed one turn').toBe(secondTurnsBefore + 1)
  expect(answersOf(w.beta.agent).at(-1), 'and produced its own answer').toBe('noted')
  expect(turnsOf(w.origin.agent), 'while the held address completed no turn').toBe(originTurnsBefore)

  // Release, so the held turn finishes instead of pinning disposal on a promise.
  w.adapter.release()
  await withDeadline(w.origin.agent.whenIdle(), 'the released origin turn never finished')
  expect(turnsOf(w.origin.agent), 'and the held turn completes once the gate opens').toBe(originTurnsBefore + 1)
})

// ── B-rev: the origin runs while the second address is held ──────────────────

it('B-rev: with the second address held inside the adapter, the origin finishes its turn', async () => {
  const w = await twoAddresses('reverse-concurrent')
  const originSession = String(w.origin.agent.session.id)
  const secondSession = String(w.beta.agent.session.id)
  const originTurnsBefore = turnsOf(w.origin.agent)
  const secondTurnsBefore = turnsOf(w.beta.agent)

  // Park the second address inside the adapter: its turn must not be able to
  // take a reply, which is the only way "the origin finished" can mean it did
  // not wait for the other address.
  w.adapter.held = secondSession
  const secondRequestsBefore = requestsOf(w.adapter, secondSession)
  w.beta.agent.followup(userTurn('a turn on the second address'))
  await withDeadline(w.adapter.heldStarted.promise, 'the second-address turn never reached the adapter')

  // The premise: the parked request really reached the adapter, and it is filed
  // under the second address — not the origin. Read before the claim, so a
  // broken hold is the line a red names.
  expect(requestsOf(w.adapter, secondSession), 'the second-address request is really parked in the adapter')
    .toBeGreaterThan(secondRequestsBefore)
  expect(String(w.adapter.requestSessions[w.adapter.heldIndex!]),
    'and the parked request is filed under the second address Session').toBe(secondSession)

  const originRequestsBefore = requestsOf(w.adapter, originSession)
  w.origin.agent.followup(userTurn('a turn on the origin address'))
  const originIdle = await settlesWithin(w.origin.agent.whenIdle(), 5_000)

  // The premise, read at the instant the wait settled, before the claim it
  // guards. Only this file opens the gate and it has not, so these are logical
  // facts, not a race; they come first so a broken hold reds on its own line.
  expect(w.adapter.released, 'the held turn had not been answered').toBe(false)
  expect(w.beta.agent.status, 'the held address was still running').toBe('running')
  expect(requestsOf(w.adapter, secondSession), 'and no further request reached the held address')
    .toBe(secondRequestsBefore + 1)
  // The claim: the origin reached idle while the second address's turn was open.
  expect(originIdle, 'the origin reached idle while the second address turn was still open').toBe(true)

  // "Not serialized" is about work, not about a status flag: the origin must
  // have completed a turn of its own while the second address held none.
  expect(requestsOf(w.adapter, originSession), 'the origin really reached the adapter').toBeGreaterThan(originRequestsBefore)
  expect(turnsOf(w.origin.agent), 'the origin completed one turn').toBe(originTurnsBefore + 1)
  expect(answersOf(w.origin.agent).at(-1), 'and produced its own answer').toBe('noted')
  expect(turnsOf(w.beta.agent), 'while the held address completed no turn').toBe(secondTurnsBefore)
  // The control that the park really holds — this cell's own, because the file's
  // control cell parks the origin and cannot speak for this direction.
  expect(await settlesWithin(w.beta.agent.whenIdle(), 1_200),
    'the parked second-address turn does not report idle').toBe(false)

  // Release, so the held turn finishes instead of pinning disposal on a promise.
  w.adapter.release()
  await withDeadline(w.beta.agent.whenIdle(), 'the released second-address turn never finished')
  expect(turnsOf(w.beta.agent), 'and the held turn completes once the gate opens').toBe(secondTurnsBefore + 1)
})

// ── Control: the park really holds ───────────────────────────────────────────

it('control: a parked turn keeps its own whenIdle open', async () => {
  const w = await twoAddresses('hold-control')
  const originSession = String(w.origin.agent.session.id)
  const originTurnsBefore = turnsOf(w.origin.agent)
  w.adapter.held = originSession
  w.origin.agent.followup(userTurn('a turn on the origin address'))
  await withDeadline(w.adapter.heldStarted.promise, 'the origin turn never reached the adapter')

  // Its own cell, not a line inside B: as a guard inside B a broken hold would
  // answer first and leave B's own lines unexecuted, which reads exactly like a
  // pass. Alone, a red here says "the park was not a park" and says nothing
  // about whether the second address runs.
  expect(await settlesWithin(w.origin.agent.whenIdle(), 1_200), 'a parked turn does not report idle').toBe(false)
  expect(w.adapter.released, 'and the gate is still closed').toBe(false)

  w.adapter.release()
  await withDeadline(w.origin.agent.whenIdle(), 'the released origin turn never finished')
  expect(turnsOf(w.origin.agent), 'the parked turn completes once the gate opens').toBe(originTurnsBefore + 1)
})