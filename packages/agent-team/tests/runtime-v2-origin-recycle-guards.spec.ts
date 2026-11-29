/**
 * The two recycle checks that guard generation succession, driven through the
 * real seams instead of a stand-in: one holds the caller between the committed
 * recycle and its own re-read, the other holds it between the completed retire
 * and its own re-read. In both, a real expected replacement moves the Binding to
 * an aside Session that no plan named — and the transition must refuse to adopt
 * it as the successor.
 *
 * The fixture keeps a real Member with real unread debt, because "no transition
 * notice" is only discriminating when a legal transition over the same debt does
 * notify. `contextManagement.requestRecycle` is deliberately not the entry: it
 * normalizes the throw into a log line, so the exact refusal is unobservable.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

vi.setConfig({ testTimeout: 120_000 })

import { join } from 'node:path'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionId as SessionIdBrand } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type {
  AgentTeamMemberId, AgentTeamProjectRef, AgentTeamRequestId, AgentTeamWorkspaceExecutionBinding,
} from '../src/types.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'
import { bootMemberHarness, requestId, textResponse, waitFor, waitForIdle, ScriptedAdapter } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { hasUserMessage, readSession } from './helpers/durable-reader.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

const boots: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
  vi.restoreAllMocks()
})

interface Plan {
  readonly workspaceId: WorkspaceId
  readonly previousSessionId: SessionIdBrand
  readonly newSessionId: SessionIdBrand
  readonly requestId: AgentTeamRequestId
}

interface Notice {
  readonly kind: string
  readonly previousSessionId?: SessionIdBrand
}

/** The Host's own succession entry and the two seams this regression holds. */
interface HostInternals {
  executeMemberTransition: (memberId: AgentTeamMemberId, plan: Plan) => Promise<void>
  retireMemberGeneration: (key: WorkspaceExecutionKey, active: unknown, previousSessionId: SessionIdBrand) => Promise<void>
  activateMember: (member: unknown, ...rest: readonly unknown[]) => Promise<void>
  notifyMember: (agent: unknown, notice: Notice) => void
  drainRouteWriters: () => Promise<void>
}

interface Subject {
  readonly harness: MemberBootResult
  readonly adapter: ScriptedAdapter
  readonly host: HostInternals
  readonly ledger: AgentTeamLedger
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: MemberBootResult['workspaceId']
  readonly projectRef: AgentTeamProjectRef
}

/**
 * One real Member with an active origin Binding, converged and drained so the
 * transition starts from a true idle boundary.
 */
async function subject(tag: string): Promise<Subject> {
  const adapter = new ScriptedAdapter()
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId,
    name: `guards ${tag}`, description: 'real transition guard debt',
  })
  const added = await team.addMember({
    requestId: requestId(`${tag}-add`), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const host = team as unknown as HostInternals
  const ledger = team['ledger'] as AgentTeamLedger
  const memberId = added.status.member.memberId
  const live = originExecutionFixture(team, memberId).read()!
  await live.agent.whenIdle()
  await host.drainRouteWriters()
  return { harness, adapter, host, ledger, memberId, workspaceId: harness.workspaceId, projectRef: project.project.projectRef }
}

/** Real unread debt: a public mention on a real Thread, so a notice has something to carry. */
async function createDebt(s: Subject, tag: string): Promise<number> {
  await s.harness.ctx.agentTeam.startThread({
    requestId: requestId(`${tag}-debt`), workspaceId: s.workspaceId, projectRef: s.projectRef,
    kind: 'discussion', body: `@${tag} kept unread work`,
  })
  return s.ledger.notificationFacts(s.memberId).length
}

const bindingOf = (s: Subject): AgentTeamWorkspaceExecutionBinding | undefined =>
  s.ledger.executionBindingOf(s.memberId, s.workspaceId)

const liveOf = (s: Subject) => originExecutionFixture(s.harness.ctx.agentTeam, s.memberId).read()

const planFor = (s: Subject, tag: string): Plan => ({
  workspaceId: s.workspaceId,
  previousSessionId: bindingOf(s)!.currentSessionId,
  newSessionId: SessionId(`session:guard-successor-${tag}`),
  requestId: `agent-team:guard:${tag}` as AgentTeamRequestId,
})

/**
 * A real expected replacement that moves the Binding off the planned successor:
 * the aside Session belongs to no plan, so adopting it would be adopting a
 * generation this transition never planned.
 */
async function pushBindingAside(s: Subject, tag: string, sameSession = false) {
  const held = bindingOf(s)!
  return s.ledger.replaceExecutionBinding({
    requestId: requestId(`guard-aside-${tag}`), actor: agentTeamHostActor(),
    memberId: s.memberId, workspaceId: s.workspaceId,
    expectedSessionId: held.currentSessionId, expectedGeneration: held.generation,
    sessionId: sameSession ? held.currentSessionId : SessionId(`session:guard-aside-${tag}`),
  })
}

const asideOf = (tag: string) => SessionId(`session:guard-aside-${tag}`)

/** Run one transition and report what it threw, never throwing itself. */
async function failureOf(run: () => Promise<void>): Promise<string> {
  try {
    await run()
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  return '<no error>'
}

/** Capture the transition notices one run emits, delegating to the real delivery. */
function captureNotices(s: Subject): Notice[] {
  const notices: Notice[] = []
  const real = s.host.notifyMember.bind(s.host)
  s.host.notifyMember = (agent, notice) => { notices.push(notice); real(agent, notice) }
  return notices
}

const transitionNotices = (notices: readonly Notice[]) => notices.filter(notice => notice.kind === 'transition')

/** Count the succession side effects a refused transition must not reach. */
function countSuccession(s: Subject): { retire: number; activate: number } {
  const counters = { retire: 0, activate: 0 }
  const realRetire = s.host.retireMemberGeneration.bind(s.host)
  const realActivate = s.host.activateMember.bind(s.host)
  s.host.retireMemberGeneration = (async (...args: Parameters<typeof realRetire>) => {
    counters.retire += 1
    return realRetire(...args)
  }) as typeof s.host.retireMemberGeneration
  s.host.activateMember = (async (...args: Parameters<typeof realActivate>) => {
    counters.activate += 1
    return realActivate(...args)
  }) as typeof s.host.activateMember
  return counters
}

describe('origin recycle: generation succession refusals', () => {
  it('CONTROL: a legal transition over real unread reaches the planned successor and notifies once', async () => {
    const s = await subject('guard-control')
    const debt = await createDebt(s, 'guard-control')
    const notices = captureNotices(s)
    const counters = countSuccession(s)
    const plan = planFor(s, 'control')

    const message = await failureOf(() => s.host.executeMemberTransition(s.memberId, plan))

    expect(message, 'the control run must not hit either guard').toBe('<no error>')
    expect(debt, 'the fixture must hold real unread, or a zero notice proves nothing').toBeGreaterThan(0)
    expect(bindingOf(s)!.currentSessionId, 'the transition activates the planned successor').toBe(plan.newSessionId)
    expect(bindingOf(s)!.generation, 'one recycle advances the Binding once').toBe(2)
    expect(liveOf(s)!.agent.id, 'the live generation is the planned successor').toBe(plan.newSessionId)
    expect(counters, 'the succession retires once and activates once').toEqual({ retire: 1, activate: 1 })
    expect(transitionNotices(notices).map(notice => notice.previousSessionId),
      'a legal transition over this debt really notifies the successor about the Session it replaced')
      .toEqual([plan.previousSessionId])
  })

  it('CONTROL: ordinary input into the successor runs a turn that the same JSONL root reads back', async () => {
    const s = await subject('guard-ordinary')
    await createDebt(s, 'guard-ordinary')
    const plan = planFor(s, 'ordinary')
    expect(await failureOf(() => s.host.executeMemberTransition(s.memberId, plan))).toBe('<no error>')

    const successor = liveOf(s)!
    expect(successor.agent.id).toBe(plan.newSessionId)
    const requestsBefore = s.adapter.requestSessions.length
    // The transition's own notice wake may still be in flight, so more than one
    // successor request can follow; each needs a scripted answer.
    for (let i = 0; i < 3; i++) s.adapter.enqueue(textResponse(`acknowledged the recycled generation ${i}`))
    const ordinary = createUserMessage({
      content: [{ type: 'text', text: 'ordinary input after the generation swap' }], source: { kind: 'user' },
    })
    successor.agent.followup(ordinary)
    await waitFor(() => s.adapter.requestSessions.length > requestsBefore ? true : undefined)
    await waitForIdle(s.harness.ctx, successor.agent)
    await s.harness.ctx.sessions.flush(successor.agent.session)

    const answered = s.adapter.requestSessions.slice(requestsBefore).filter(id => id === plan.newSessionId)
    expect(answered.length, 'the successor really answered on its own Session').toBeGreaterThanOrEqual(1)
    expect(s.adapter.requests.slice(requestsBefore).some(options => JSON.stringify(options.messages ?? []).includes(ordinary.id)),
      'and one of those requests carried the ordinary input itself').toBe(true)
    const read = await readSession(join(s.harness.root, 'sessions'), plan.newSessionId)
    try {
      expect(hasUserMessage(read.events, ordinary.id), 'the ordinary input is durable on the successor Session').toBe(true)
      const delivered = read.events.findIndex(event => event.type === 'user/message' && event.data['id'] === ordinary.id)
      expect(delivered, 'the durable log really holds that message').toBeGreaterThanOrEqual(0)
      expect(read.events.slice(delivered).some(event => event.type === 'turn/end'),
        'and the turn it opened completed').toBe(true)
    } finally { await read.dispose() }
  })

  it('refuses a recycle commit whose active target is not the planned successor', async () => {
    const s = await subject('guard-gate1')
    const debt = await createDebt(s, 'guard-gate1')
    const notices = captureNotices(s)
    const counters = countSuccession(s)
    const plan = planFor(s, 'gate1')
    const previous = liveOf(s)!
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let hits = 0
    const original = s.ledger.recycleExecutionBinding.bind(s.ledger)
    s.ledger.recycleExecutionBinding = (async (...args: Parameters<typeof original>) => {
      const result = await original(...args)
      hits += 1
      entered.resolve()
      await release.promise
      return result
    }) as typeof s.ledger.recycleExecutionBinding

    let running: Promise<void> | undefined
    try {
      running = s.host.executeMemberTransition(s.memberId, plan)
      const outcome = running.then(() => undefined, (error: unknown) => error)
      await entered.promise
      expect(hits, 'the seam is entered exactly once').toBe(1)
      expect(bindingOf(s)!.currentSessionId, 'the real recycle really committed the successor').toBe(plan.newSessionId)
      const aside = await pushBindingAside(s, 'gate1')
      expect(aside.committed, 'the fixture really moved the Binding off the successor').toBe(true)
      expect(aside.value.binding).toMatchObject({ state: 'active', currentSessionId: asideOf('gate1') })
      release.resolve()
      const failure = await outcome
      expect(failure).toBeInstanceOf(Error)
      expect((failure as Error).message)
        .toContain('committed a Binding whose active target is not its successor')
    } finally {
      release.resolve()
      await running?.catch(() => {})
      s.ledger.recycleExecutionBinding = original
    }

    expect(bindingOf(s)!.currentSessionId, 'the aside Binding is the one that survives').toBe(asideOf('gate1'))
    expect(liveOf(s), 'the first guard leaves the previous generation in place').toBe(previous)
    expect(previous.agent.session.id, 'and it is neither the successor nor the aside').toBe(plan.previousSessionId)
    expect(counters, 'a refused succession retires nothing and activates nothing').toEqual({ retire: 0, activate: 0 })
    expect(transitionNotices(notices), 'and sends no transition notice over the debt it still owes').toEqual([])
    expect(debt, 'the debt that makes that zero discriminating is still owed').toBeGreaterThan(0)
    expect(s.ledger.notificationFacts(s.memberId).length).toBeGreaterThan(0)
  })

  it('refuses a Binding that moved while the retire it completed was in flight', async () => {
    const s = await subject('guard-gate2')
    const debt = await createDebt(s, 'guard-gate2')
    const notices = captureNotices(s)
    const plan = planFor(s, 'gate2')
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let hits = 0
    let asideCommitted: boolean | undefined
    let archivedDuringRetire = false
    const original = s.host.retireMemberGeneration.bind(s.host)
    s.host.retireMemberGeneration = (async (
      memberId: Parameters<typeof original>[0], active: Parameters<typeof original>[1], previousSessionId: Parameters<typeof original>[2],
    ) => {
      const outcome = await original(memberId, active, previousSessionId)
      hits += 1
      archivedDuringRetire = s.harness.archived.includes(previousSessionId)
      entered.resolve()
      await release.promise
      asideCommitted = (await pushBindingAside(s, 'gate2')).committed
      return outcome
    }) as typeof s.host.retireMemberGeneration

    let running: Promise<void> | undefined
    try {
      running = s.host.executeMemberTransition(s.memberId, plan)
      const outcome = running.then(() => undefined, (error: unknown) => error)
      await entered.promise
      expect(hits, 'the retire really ran for the live generation').toBe(1)
      expect(bindingOf(s)!.currentSessionId, 'retire left the committed successor in place').toBe(plan.newSessionId)
      expect(originExecutionFixture(s.harness.ctx.agentTeam, s.memberId).read() !== undefined, 'the retire really removed the previous handle').toBe(false)
      release.resolve()
      const failure = await outcome
      expect(failure).toBeInstanceOf(Error)
      expect((failure as Error).message).toContain('lost the Binding its retire completed for')
    } finally {
      release.resolve()
      await running?.catch(() => {})
      s.host.retireMemberGeneration = original
    }

    expect(hits, 'the first guard had already passed: this is the second one').toBe(1)
    expect(asideCommitted, 'the fixture replaced the Binding after the retire really completed').toBe(true)
    expect(archivedDuringRetire, 'the retire archived the Session it replaced').toBe(true)
    expect(bindingOf(s)!.currentSessionId, 'the aside Binding is the one that survives').toBe(asideOf('gate2'))
    expect(originExecutionFixture(s.harness.ctx.agentTeam, s.memberId).read() !== undefined, 'the second guard leaves no live handle at all').toBe(false)
    expect(transitionNotices(notices), 'no successor is announced over the debt still owed').toEqual([])
    expect(debt).toBeGreaterThan(0)
  })

  it('refuses a same-Session replacement too: the whole Binding is compared, not just its Session', async () => {
    const s = await subject('guard-gate2-same')
    await createDebt(s, 'guard-gate2-same')
    const plan = planFor(s, 'gate2-same')
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let moved: AgentTeamWorkspaceExecutionBinding | undefined
    const original = s.host.retireMemberGeneration.bind(s.host)
    s.host.retireMemberGeneration = (async (
      memberId: Parameters<typeof original>[0], active: Parameters<typeof original>[1], previousSessionId: Parameters<typeof original>[2],
    ) => {
      const outcome = await original(memberId, active, previousSessionId)
      entered.resolve()
      await release.promise
      const replaced = await pushBindingAside(s, 'gate2-same', true)
      moved = replaced.value.binding
      return outcome
    }) as typeof s.host.retireMemberGeneration

    let running: Promise<void> | undefined
    try {
      running = s.host.executeMemberTransition(s.memberId, plan)
      const outcome = running.then(() => undefined, (error: unknown) => error)
      await entered.promise
      release.resolve()
      const failure = await outcome
      expect(failure).toBeInstanceOf(Error)
      expect((failure as Error).message).toContain('lost the Binding its retire completed for')
    } finally {
      release.resolve()
      await running?.catch(() => {})
      s.host.retireMemberGeneration = original
    }

    expect(moved!.currentSessionId, 'the Session is unchanged: only the generation moved').toBe(plan.newSessionId)
    expect(moved!.generation, 'which is why comparing the Session alone would miss it').toBe(3)
    expect(bindingOf(s)!.generation).toBe(3)
  })
})
