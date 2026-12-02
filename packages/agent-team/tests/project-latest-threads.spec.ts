import { afterEach, describe, expect, it } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { alpha, beta, committed, harness, requestId, sqliteHarness, withTask, type TeamHarness } from './helpers/host-harness.ts'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import { AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import { ProjectLatestThreads } from '../src/project-latest-threads.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import type {
  AgentTeamAgentMember, AgentTeamMemberActor, AgentTeamOperation, AgentTeamOperationId, AgentTeamProjectRef, AgentTeamThreadRef,
} from '../src/types.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

/** The refusal a Host boundary answer carries, named by its Remote code rather than by matching message text. */
function refusalOf(run: () => unknown): { readonly code: string; readonly details: Record<string, unknown>; readonly message: string } {
  try {
    run()
  } catch (error) {
    const failure = error as { code?: string; details?: Record<string, unknown> }
    if (typeof failure.code !== 'string') throw new Error(`expected a typed refusal, got ${String(error)}`)
    return { code: failure.code, details: failure.details ?? {}, message: (error as Error).message }
  }
  throw new Error('expected the call to refuse')
}

async function openTable(pool: MemoryMediaPool): Promise<KvTable<AgentTeamOperationId, AgentTeamOperation>> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  cleanups.push(async () => { await facility.closeAll() })
  const domain = await ctx.storageDomain.open(agentTeamDomainSpec)
  return domain.table('operations') as unknown as KvTable<AgentTeamOperationId, AgentTeamOperation>
}

const human = agentTeamHumanActor()

interface ClockSeed {
  readonly ledger: AgentTeamLedger
  readonly projectRef: AgentTeamProjectRef
  readonly agent: AgentTeamMemberActor
  /** The query protocol over the same ledger, so the fixed order itself is asserted. */
  readonly latest: ProjectLatestThreads
}

/** One Project over a real ledger whose envelope clock this spec drives. */
async function seedClockLedger(pool: MemoryMediaPool, occurredAt: () => string): Promise<ClockSeed> {
  const ledger = new AgentTeamLedger(await openTable(pool), { occurredAt })
  await ledger.initialize()
  const projectRef = (await ledger.createProject({ requestId: requestId('project'), actor: human, workspaceId: alpha, name: 'Engineering', description: '' })).value.project.projectRef
  const memberId = `member:agent-${Math.random().toString(36).slice(2)}` as AgentTeamAgentMember['memberId']
  await ledger.addMember({ requestId: requestId('add'), actor: human, handle: 'worker', description: '',
    presetId: 'team-member', workspaceId: alpha, projectRefs: [projectRef],
    member: { memberId, workspaceId: alpha, handle: 'worker', description: '',
      presetId: 'team-member', privateMemoryPath: '/tmp/worker', state: 'enabled' }, sessionId: SessionId('session:worker') })
  return { ledger, projectRef, agent: { kind: 'member', memberId, handle: 'worker' }, latest: new ProjectLatestThreads({ ledger: () => ledger }) }
}

const startThread = (ledger: AgentTeamLedger, kind: 'discussion' | 'task', body: string,
  projectRef: AgentTeamProjectRef, sourceThreadRefs?: readonly AgentTeamThreadRef[]) =>
  ledger.startThread({ requestId: requestId(`start-${body}`), actor: human, workspaceId: alpha, projectRef, kind, body,
    ...(sourceThreadRefs === undefined ? {} : { sourceThreadRefs }) })
const replyTo = (ledger: AgentTeamLedger, agent: AgentTeamMemberActor, threadRef: AgentTeamThreadRef, body: string, baseRevision: number) =>
  ledger.reply({ requestId: requestId(`reply-${body}`), actor: agent, workspaceId: alpha, threadRef, body, baseRevision })
/** One committed reply, answering with the revision the next reply must pass. */
const replyThrough = async (ledger: AgentTeamLedger, agent: AgentTeamMemberActor, threadRef: AgentTeamThreadRef, body: string, revision: number): Promise<number> => {
  const { committed, value } = await replyTo(ledger, agent, threadRef, body, revision)
  if (!committed || value.kind !== 'committed') throw new Error('expected the reply to commit')
  return value.thread.revision
}
const claimOn = (ledger: AgentTeamLedger, agent: AgentTeamMemberActor, taskRef: string, baseRevision: number) =>
  ledger.changeClaim({ requestId: requestId(`claim-${taskRef}`), actor: agent, workspaceId: alpha, taskRef: taskRef as never, action: 'claim', direction: 'drive it', baseRevision })

describe('Host Latest Threads query boundary', () => {
  async function bootTeam(): Promise<TeamHarness> {
    const test = await harness()
    cleanups.push(() => test.fiber.dispose())
    return test
  }

  async function seedProject(test: TeamHarness): Promise<AgentTeamProjectRef> {
    const project = await test.ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId: alpha, name: 'Engineering', description: '' })
    return project.project.projectRef
  }

  /** Every write goes through the Host's own ledger: the queries under test read that same projection. */
  const startAsHuman = (test: TeamHarness, projectRef: AgentTeamProjectRef, kind: 'discussion' | 'task', body: string,
    sourceThreadRefs?: readonly AgentTeamThreadRef[]) =>
    test.ctx.agentTeam.startThread({ requestId: requestId(`start-${body}`), workspaceId: alpha, projectRef, kind, body,
      ...(sourceThreadRefs === undefined ? {} : { sourceThreadRefs }) })
  const replyAsHuman = (test: TeamHarness, threadRef: AgentTeamThreadRef, body: string, baseRevision: number) =>
    test.ctx.agentTeam.reply({ requestId: requestId(`reply-${body}`), workspaceId: alpha, threadRef, body, baseRevision })

  it('orders the Project visible Threads by their last committed Message, so an early Thread with a new reply leads', async () => {
    const test = await bootTeam()
    const projectRef = await seedProject(test)
    const early = committed(await startAsHuman(test, projectRef, 'discussion', 'early anchor'))
    const middle = committed(await startAsHuman(test, projectRef, 'discussion', 'middle anchor'))
    const late = committed(await startAsHuman(test, projectRef, 'discussion', 'late anchor'))
    if ((await replyAsHuman(test, early.thread.threadRef, 'a late reply', early.thread.revision)).kind !== 'committed') throw new Error('expected the reply to commit')
    const page = test.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef })
    expect(page.items.map(item => item.card.threadRef)).toEqual([early.thread.threadRef, late.thread.threadRef, middle.thread.threadRef])
    expect(page.items[0]!.latestMessage.occurredAt >= page.items[1]!.latestMessage.occurredAt).toBe(true)
    expect(page.hasMore).toBe(false)
    expect(page.nextCursor).toBeNull()
  })

  it('walks one fixed snapshot page by page without a repeat, and a stale late page answers its own snapshot', async () => {
    const test = await bootTeam()
    const projectRef = await seedProject(test)
    const started = []
    for (let index = 0; index < 5; index += 1) {
      started.push(committed(await startAsHuman(test, projectRef, 'discussion', `thread ${index}`)))
    }
    const threads = started.map(entry => entry.thread.threadRef)
    const first = test.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef, limit: 2 })
    expect(first.items.map(item => item.card.threadRef)).toEqual([threads[4]!, threads[3]!])
    const second = test.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef, limit: 2, cursor: first.nextCursor! })
    expect(second.snapshot).toBe(first.snapshot)
    expect(second.items.map(item => item.card.threadRef)).toEqual([threads[2]!, threads[1]!])
    const third = test.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef, limit: 2, cursor: second.nextCursor! })
    expect(third.items.map(item => item.card.threadRef)).toEqual([threads[0]!])
    expect(third.hasMore).toBe(false)
    expect(third.nextCursor).toBeNull()
    const walked = [...first.items, ...second.items, ...third.items].map(item => item.card.threadRef)
    expect([...walked].sort()).toEqual([...threads].sort())

    const oldest = threads[0]!
    await replyAsHuman(test, oldest, 'an answer after the refresh', started[0]!.thread.revision)
    const refreshed = test.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef, limit: 2 })
    expect(refreshed.snapshot).not.toBe(first.snapshot)
    expect(refreshed.items.map(item => item.card.threadRef)).toEqual([oldest, threads[4]!])
    expect(refreshed.evaluatedThroughSequence).toBeGreaterThan(first.evaluatedThroughSequence)
    const stale = test.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef, limit: 2, cursor: first.nextCursor! })
    expect(stale.snapshot).toBe(first.snapshot)
    expect(stale.items.map(item => item.card.threadRef)).toEqual([threads[2]!, threads[1]!])
    expect(stale.items.map(item => item.card.threadRef)).not.toContain(oldest)
  })

  it('re-checks a snapshot: retained rows keep their snapshot position, removed refs drop out, and N counts distinct Threads', async () => {
    const test = await bootTeam()
    const projectRef = await seedProject(test)
    const first = committed(await startAsHuman(test, projectRef, 'discussion', 'first'))
    const second = committed(await startAsHuman(test, projectRef, 'discussion', 'second'))
    const page = test.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef })
    const state = test.ctx.agentTeam.projectLatestThreadsState({ workspaceId: alpha, projectRef, snapshot: page.snapshot, knownThreadRefs: [first.thread.threadRef, second.thread.threadRef] })
    expect(state.newThreadCount).toBe(0)
    expect(state.retainedItems.map(item => item.card.threadRef)).toEqual([first.thread.threadRef, second.thread.threadRef])
    expect(state.removedThreadRefs).toEqual([])

    const firstReply = await replyAsHuman(test, first.thread.threadRef, 'one', first.thread.revision)
    if (firstReply.kind !== 'committed') throw new Error('expected the reply to commit')
    await replyAsHuman(test, first.thread.threadRef, 'two', firstReply.thread.revision)
    await replyAsHuman(test, second.thread.threadRef, 'three', second.thread.revision)
    await startAsHuman(test, projectRef, 'discussion', 'anchor after the snapshot')
    const after = test.ctx.agentTeam.projectLatestThreadsState({ workspaceId: alpha, projectRef, snapshot: page.snapshot,
      knownThreadRefs: [first.thread.threadRef, second.thread.threadRef, 'thread:never-existed' as AgentTeamThreadRef] })
    expect(after.newThreadCount).toBe(3)
    expect(after.retainedItems.map(item => item.card.threadRef)).toEqual([first.thread.threadRef, second.thread.threadRef])
    expect(after.retainedItems[0]!.latestMessage.messageRef).toBe(page.items.find(item => item.card.threadRef === first.thread.threadRef)!.latestMessage.messageRef)
    expect(after.removedThreadRefs).toEqual(['thread:never-existed'])
  })

  it('keeps a sourced Task Thread out of the navigation while discussion and Task Threads stay in', async () => {
    const test = await bootTeam()
    const projectRef = await seedProject(test)
    const discussion = committed(await startAsHuman(test, projectRef, 'discussion', 'a discussion'))
    const task = withTask(committed(await startAsHuman(test, projectRef, 'task', 'a task')))
    const sourced = withTask(committed(await startAsHuman(test, projectRef, 'task', 'sourced work', [discussion.thread.threadRef])))
    const items = test.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef }).items.map(item => item.card.threadRef)
    expect(items).toContain(discussion.thread.threadRef)
    expect(items).toContain(task.thread.threadRef)
    expect(items).not.toContain(sourced.thread.threadRef)
  })

  it('advances the scan past an invisible sourced row without eating a page slot', async () => {
    const test = await bootTeam()
    const projectRef = await seedProject(test)
    const early = committed(await startAsHuman(test, projectRef, 'discussion', 'started first'))
    // The sourced Task Thread between them is the invisible row: its own anchor
    // carries the newest Message at start time, but its card never shows.
    await startAsHuman(test, projectRef, 'task', 'sourced between', [early.thread.threadRef])
    const late = withTask(committed(await startAsHuman(test, projectRef, 'task', 'started last')))
    // Newest first, the hidden sourced row sits between two visible ones: the
    // scan must step over it and still fill the page from real positions.
    const page = test.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef, limit: 2 })
    expect(page.items.map(item => item.card.threadRef)).toEqual([late.thread.threadRef, early.thread.threadRef])
    expect(page.hasMore).toBe(false)
    expect(page.nextCursor).toBeNull()
    const walked = test.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef, limit: 1 })
    expect(walked.items.map(item => item.card.threadRef)).toEqual([late.thread.threadRef])
    expect(walked.hasMore).toBe(true)
    const second = test.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef, limit: 1, cursor: walked.nextCursor! })
    expect(second.items.map(item => item.card.threadRef)).toEqual([early.thread.threadRef])
    expect(second.hasMore).toBe(false)
    expect(second.nextCursor).toBeNull()
  })

  it('writes nothing and moves no read standing while opening pages and re-checking a snapshot', async () => {
    const test = await bootTeam()
    const projectRef = await seedProject(test)
    const first = committed(await startAsHuman(test, projectRef, 'discussion', 'first'))
    await replyAsHuman(test, first.thread.threadRef, 'a reply', first.thread.revision)
    await test.ctx.agentTeam.postMainMessage({ requestId: requestId('main'), workspaceId: alpha, projectRef, body: 'a Main stream note' })
    const before = {
      records: [...test.facility.get('agent_team')!.table('operations').entries()].length,
      standing: test.ctx.agentTeam.mainStreamHistory({ workspaceId: alpha, projectRef }).standing,
    }
    const page = test.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef })
    if (page.nextCursor !== null) test.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef, cursor: page.nextCursor })
    test.ctx.agentTeam.projectLatestThreadsState({ workspaceId: alpha, projectRef, snapshot: page.snapshot, knownThreadRefs: [first.thread.threadRef] })
    const after = {
      records: [...test.facility.get('agent_team')!.table('operations').entries()].length,
      standing: test.ctx.agentTeam.mainStreamHistory({ workspaceId: alpha, projectRef }).standing,
    }
    expect(after.records).toBe(before.records)
    expect(after.standing).toEqual(before.standing)
  })

  it('refuses outside its scope with its own codes: lost Workspace access, an unusable token, and an archived Project', async () => {
    const test = await bootTeam()
    const projectRef = await seedProject(test)
    await startAsHuman(test, projectRef, 'discussion', 'first')
    await startAsHuman(test, projectRef, 'discussion', 'second')
    const other = (await test.ctx.agentTeam.createProject({ requestId: requestId('other'), workspaceId: alpha, name: 'Other', description: '' })).project.projectRef
    const page = test.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef, limit: 1 })
    expect(page.nextCursor).not.toBeNull()
    expect(refusalOf(() => test.ctx.agentTeam.projectLatestThreads({ workspaceId: beta, projectRef })).code).toBe('team/latest-access-denied')
    expect(refusalOf(() => test.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef, cursor: 'not-a-token' as never })).code).toBe('team/latest-snapshot-invalid')
    expect(refusalOf(() => test.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef: other, limit: 1, cursor: page.nextCursor! })).code).toBe('team/latest-snapshot-invalid')
    expect(refusalOf(() => test.ctx.agentTeam.projectLatestThreadsState({ workspaceId: alpha, projectRef, snapshot: page.nextCursor as never, knownThreadRefs: [] })).code).toBe('team/latest-snapshot-invalid')
    expect(() => test.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef, limit: 0 })).toThrow(/between 1 and 100/)
    expect(() => test.ctx.agentTeam.projectLatestThreadsState({ workspaceId: alpha, projectRef, snapshot: page.snapshot,
      knownThreadRefs: Array.from({ length: 101 }, (_, index) => `thread:extra-${index}` as AgentTeamThreadRef) })).toThrow(/at most 100/)

    await test.ctx.agentTeam.archiveProject({ requestId: requestId('archive'), workspaceId: alpha, projectRef })
    const archived = refusalOf(() => test.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef }))
    expect(archived.code).toBe('team/latest-project-unavailable')
    expect(archived.details).toEqual({ projectRef })
    expect(refusalOf(() => test.ctx.agentTeam.projectLatestThreadsState({ workspaceId: alpha, projectRef, snapshot: page.snapshot, knownThreadRefs: [] })).code).toBe('team/latest-project-unavailable')
  })
})

describe('Latest Threads ordering against a controlled clock', () => {
  let clock = '2026-01-01T09:00:00.000Z'
  const at = async <T>(instant: string, run: () => Promise<T>): Promise<T> => {
    clock = instant
    return run()
  }

  it('orders by the last committed Message even when its clock went backwards', async () => {
    const { ledger, projectRef, agent, latest } = await seedClockLedger(new MemoryMediaPool(), () => clock)
    const skewed = (await startThread(ledger, 'discussion', 'skewed', projectRef)).value
    const newer = (await startThread(ledger, 'discussion', 'newer anchor', projectRef)).value
    const later = await at('2026-01-01T10:30:00.000Z', () => replyThrough(ledger, agent, skewed.thread.threadRef, 'a later reply', skewed.thread.revision))
    await at('2026-01-01T10:15:00.000Z', () => replyThrough(ledger, agent, skewed.thread.threadRef, 'a clock-regressed reply', later))
    const page = latest.page(human, { workspaceId: alpha, projectRef })
    expect(page.items.map(item => item.card.threadRef)).toEqual([skewed.thread.threadRef, newer.thread.threadRef])
    const row = ledger.latestThreadMaterial(human, { workspaceId: alpha, projectRef, throughSequence: ledger.headSequence() })
      .find(item => item.threadRef === skewed.thread.threadRef)!
    expect(row.latestMessage!.occurredAt).toBe('2026-01-01T10:15:00.000Z')
  })

  it('breaks a same-instant tie by the Message sequence and lets no Activity advance the ordering key', async () => {
    const { ledger, projectRef, agent, latest } = await seedClockLedger(new MemoryMediaPool(), () => clock)
    const anchor = (await startThread(ledger, 'discussion', 'anchor', projectRef)).value
    const task = withTask((await startThread(ledger, 'task', 'a task', projectRef)).value)
    const revision = await replyThrough(ledger, agent, task.thread.threadRef, 'the last Message', task.thread.revision)
    await at('2026-01-01T11:00:00.000Z', () => claimOn(ledger, agent, task.task.taskRef, revision))
    const other = (await startThread(ledger, 'discussion', 'a same-instant peer', projectRef)).value
    const page = latest.page(human, { workspaceId: alpha, projectRef })
    expect(page.items.map(item => item.card.threadRef)).toEqual([other.thread.threadRef, task.thread.threadRef, anchor.thread.threadRef])
    const row = page.items[1]!
    expect(row.card.newestSequence).toBeGreaterThan(row.latestMessage.sequence)
    expect(row.card.task!.liveClaimOwners.map(owner => owner.memberId)).toContain(agent.memberId)
  })

  it('counts the update hint by commit sequence: several replies on one Thread count once, an anchor counts, an Activity never does', async () => {
    const { ledger, projectRef, agent } = await seedClockLedger(new MemoryMediaPool(), () => clock)
    const first = (await startThread(ledger, 'discussion', 'first', projectRef)).value
    const second = (await startThread(ledger, 'discussion', 'second', projectRef)).value
    const task = withTask((await startThread(ledger, 'task', 'taskful', projectRef)).value)
    const boundary = ledger.headSequence()
    const revision = await replyThrough(ledger, agent, first.thread.threadRef, 'one', first.thread.revision)
    await replyThrough(ledger, agent, first.thread.threadRef, 'two', revision)
    await replyThrough(ledger, agent, second.thread.threadRef, 'three', second.thread.revision)
    const anchor = (await startThread(ledger, 'discussion', 'a new anchor', projectRef)).value
    await claimOn(ledger, agent, task.task.taskRef, task.thread.revision)
    const refs = ledger.latestThreadsWithNewMessages(human, { workspaceId: alpha, projectRef, afterSequence: boundary })
    expect([...refs].sort()).toEqual([first.thread.threadRef, second.thread.threadRef, anchor.thread.threadRef].sort())
  })

  it('keeps a closed Task Thread listed and reads the same set for a Member who never read or followed anything', async () => {
    const { ledger, projectRef, agent, latest } = await seedClockLedger(new MemoryMediaPool(), () => clock)
    const plain = (await startThread(ledger, 'discussion', 'a plain discussion', projectRef)).value
    const work = withTask((await startThread(ledger, 'task', 'a task to finish', projectRef)).value)
    const closed = committed((await ledger.changeTask({ requestId: requestId('close'), actor: human, workspaceId: alpha,
      taskRef: work.task.taskRef, action: 'close', baseRevision: work.thread.revision })).value)
    expect(closed.task).toMatchObject({ status: 'closed' })
    const expected = [work.thread.threadRef, plain.thread.threadRef]
    const forHuman = latest.page(human, { workspaceId: alpha, projectRef })
    expect(forHuman.items.map(item => item.card.threadRef)).toEqual(expected)
    expect(forHuman.items[0]!.card.task!.status).toBe('closed')
    // The Member has issued no read and no follow: candidacy is visibility, not
    // the reader's private state. The Remote face is Human-only by contract, so
    // the equal-set check runs at the ledger authority seam it derives from;
    // the material lists sources in ledger order, so align rows by threadRef.
    const forAgent = new Map(ledger.latestThreadMaterial(agent, { workspaceId: alpha, projectRef, throughSequence: ledger.headSequence() })
      .map(row => [row.threadRef, row]))
    expect([...forAgent.keys()].sort()).toEqual([...expected].sort())
    expect(forHuman.items.map(item => [item.card.threadRef, item.latestMessage.occurredAt] as const))
      .toEqual(expected.map(threadRef => [threadRef, forAgent.get(threadRef)!.latestMessage!.occurredAt] as const))
  })

  it('replays the same order and the same latest Message after a cold rebuild of the same ledger', async () => {
    const pool = new MemoryMediaPool()
    let instant = '2026-01-01T09:00:00.000Z'
    const { ledger, projectRef, agent } = await seedClockLedger(pool, () => instant)
    const first = (await startThread(ledger, 'discussion', 'first', projectRef)).value
    instant = '2026-01-01T10:00:00.000Z'
    await replyThrough(ledger, agent, first.thread.threadRef, 'a reply', first.thread.revision)
    await startThread(ledger, 'discussion', 'second', projectRef)
    const cold = new AgentTeamLedger(await openTable(pool))
    const before = ledger.latestThreadMaterial(human, { workspaceId: alpha, projectRef, throughSequence: ledger.headSequence() })
    expect(cold.latestThreadMaterial(human, { workspaceId: alpha, projectRef, throughSequence: cold.headSequence() })).toEqual(before)
    expect(new ProjectLatestThreads({ ledger: () => cold }).page(human, { workspaceId: alpha, projectRef }).items.map(item => item.card.threadRef))
      .toEqual(new ProjectLatestThreads({ ledger: () => ledger }).page(human, { workspaceId: alpha, projectRef }).items.map(item => item.card.threadRef))
  })
})

describe('Latest Threads tokens across a Host restart', () => {
  it('refuses an old snapshot after the Host came back, then serves a fresh first page', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-team-latest-sqlite-'))
    cleanups.push(async () => { await rm(root, { recursive: true, force: true }) })
    const path = join(root, 'agent_team.sqlite')
    const first = await sqliteHarness(path)
    const project = await first.ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId: alpha, name: 'Engineering', description: '' })
    await first.ctx.agentTeam.startThread({ requestId: requestId('start-one'), workspaceId: alpha, projectRef: project.project.projectRef, kind: 'discussion', body: 'before the restart' })
    await first.ctx.agentTeam.startThread({ requestId: requestId('start-two'), workspaceId: alpha, projectRef: project.project.projectRef, kind: 'discussion', body: 'another anchor' })
    const page = first.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef: project.project.projectRef, limit: 1 })
    expect(page.items).toHaveLength(1)
    expect(page.nextCursor).not.toBeNull()
    await first.fiber.dispose()

    const second = await sqliteHarness(path)
    cleanups.push(() => second.fiber.dispose())
    expect(refusalOf(() => second.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef: project.project.projectRef, limit: 1, cursor: page.nextCursor! })).code).toBe('team/latest-snapshot-invalid')
    expect(refusalOf(() => second.ctx.agentTeam.projectLatestThreadsState({ workspaceId: alpha, projectRef: project.project.projectRef, snapshot: page.snapshot, knownThreadRefs: page.items.map(item => item.card.threadRef) })).code).toBe('team/latest-snapshot-invalid')
    const reopened = second.ctx.agentTeam.projectLatestThreads({ workspaceId: alpha, projectRef: project.project.projectRef, limit: 1 })
    expect(reopened.items.map(item => item.card.threadRef)).toEqual(page.items.map(item => item.card.threadRef))
  })
})
