import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { OrdinaryScheduler } from '../src/ordinary-schedule.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'
import type { AgentTeamMemberId } from '../src/types.ts'
import { agentTeamHumanActor } from '../src/ledger.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

/**
 * The clock's contract, expressed as the port the Host is expected to hand it. Declaring the target
 * shape here is what lets a base commit answer with a reading — "this address is not armed" — instead
 * of a TypeError for an argument the old signature never accepted.
 */
interface ClockPort {
  isArmed(key: WorkspaceExecutionKey): boolean
  stateOf(key: WorkspaceExecutionKey): Readonly<{ armedSinceMs?: number, lastWakeMs?: number, rechecked?: boolean }>
  arm(key: WorkspaceExecutionKey): void
  onCompletedTurn(key: WorkspaceExecutionKey): void
  noteWake(key: WorkspaceExecutionKey, nowMs: number): void
  consume(key: WorkspaceExecutionKey): void
  forget(key: WorkspaceExecutionKey): void
  forgetMember(memberId: AgentTeamMemberId): void
  disposeAll(): void
}

const MEMBER = 'member:clock' as AgentTeamMemberId
const A: WorkspaceExecutionKey = { memberId: MEMBER, workspaceId: WorkspaceId('workspace:clock-A') }
const B: WorkspaceExecutionKey = { memberId: MEMBER, workspaceId: WorkspaceId('workspace:clock-B') }

interface Driver {
  clock: ClockPort
  readonly calls: Array<{ key: WorkspaceExecutionKey, via: string }>
  nowMs: number
}

const driver = (config = { windowMs: 5_000, cooldownMs: 60_000 }): Driver => {
  const calls: Array<{ key: WorkspaceExecutionKey, via: string }> = []
  const d: Driver = { clock: undefined as unknown as ClockPort, calls, nowMs: 1_000_000 }
  // The port is declared against the target interface and cast into the constructor, so this file
  // answers with a reading on a base commit whose signature still takes one Member id.
  const options = {
    config: () => config,
    now: () => d.nowMs,
    isRunning: () => false,
    isStopped: () => false,
    // The Host's release port answers with the address it was handed, so a callback that re-derived
    // an origin instead of keeping the captured one shows up here as a different key.
    release: (key: WorkspaceExecutionKey, via: string) => { calls.push({ key, via }) },
    debug: () => {},
  }
  const scheduler = new OrdinaryScheduler(
    options as unknown as ConstructorParameters<typeof OrdinaryScheduler>[0],
  )
  d.clock = scheduler as unknown as ClockPort
  return d
}

afterEach(() => { vi.useRealTimers() })

it('an address value identifies its own armed clock, and a caller copy cannot redirect it', async () => {
  vi.useFakeTimers()
  const d = driver()
  // A mutable copy on purpose: the caller keeps a reference and rewrites it below, which is exactly
  // what an implementation that stored the object would follow.
  const supplied: { memberId: AgentTeamMemberId, workspaceId: WorkspaceId } = { ...A }
  d.clock.noteWake(A, d.nowMs - 120_000)
  d.clock.arm(supplied)
  const before = d.clock.stateOf({ ...A })
  expect(before.armedSinceMs, 'same address values identify the armed clock').toBe(d.nowMs)
  // The caller keeps a reference and rewrites it: an implementation that stored the object would
  // follow that rewrite, so the armed clock would silently move to another address.
  supplied.workspaceId = B.workspaceId
  d.nowMs += 5_000
  await vi.advanceTimersByTimeAsync(5_000)
  expect(d.calls, 'the queued release keeps the address captured at arm').toEqual([{ key: A, via: 'window' }])
})

it('one address cannot overwrite, consume or release another', async () => {
  vi.useFakeTimers()
  const d = driver()
  d.clock.noteWake(A, d.nowMs - 120_000)
  d.clock.arm(A)
  const beforeA = d.clock.stateOf(A)
  d.clock.noteWake(B, d.nowMs)
  d.clock.arm(B)
  d.clock.consume(B)
  d.clock.forget(B)
  expect(d.clock.stateOf(A), 'B never alters the A clock').toEqual(beforeA)
  expect(d.calls, 'and never releases it').toEqual([])
  d.clock.consume(A)
  expect(d.clock.stateOf(A).armedSinceMs).toBeUndefined()
})

it('a missing address reads an empty snapshot without creating an entry', () => {
  const d = driver()
  const empty = d.clock.stateOf(B)
  expect(empty, 'an unarmed address answers an empty state').toEqual({})
  expect(d.clock.isArmed(B)).toBe(false)
})

it('a caller reads an owned snapshot, never the store object', () => {
  // Ownership of the answer, not address dispatch: kept in its own cell so a red here cannot be
  // read as "the key is wrong". Writing through the returned object must not reach the store.
  const d = driver()
  d.clock.arm(A)
  const armed = d.clock.stateOf(A) as { armedSinceMs?: number }
  expect(Object.isFrozen(armed), 'the armed snapshot is frozen').toBe(true)
  // `Reflect.set`, not an assignment: a correctly frozen snapshot THROWS on assignment in strict
  // mode, so a write that must not land has to be observed as a refusal rather than as a crash —
  // otherwise this cell would red a correct implementation.
  expect(Reflect.set(armed, 'armedSinceMs', 42), 'the write is refused').toBe(false)
  expect(d.clock.stateOf(A).armedSinceMs, 'and the store never saw it').toBe(d.nowMs)
  expect(Object.isFrozen(d.clock.stateOf(B)), 'an unarmed answer is owned too').toBe(true)
})

it('forget and disposeAll leave no queued release behind', async () => {
  vi.useFakeTimers()
  const forgotten = driver()
  forgotten.clock.noteWake(A, forgotten.nowMs - 120_000)
  forgotten.clock.arm(A)
  forgotten.clock.forget(A)
  forgotten.nowMs += 5_000
  await vi.advanceTimersByTimeAsync(5_000)
  expect(forgotten.calls, 'a forgotten address releases nothing').toEqual([])

  const disposed = driver()
  disposed.clock.noteWake(A, disposed.nowMs - 120_000)
  disposed.clock.noteWake(B, disposed.nowMs - 120_000)
  disposed.clock.arm(A)
  disposed.clock.arm(B)
  disposed.clock.disposeAll()
  disposed.nowMs += 5_000
  await vi.advanceTimersByTimeAsync(5_000)
  expect(disposed.calls, 'and neither does a disposed store').toEqual([])
  expect(disposed.clock.stateOf(A)).toEqual({})
  expect(disposed.clock.stateOf(B)).toEqual({})
})

it('forgetMember drops every address of one Member and no other', () => {
  const d = driver()
  d.clock.arm(A)
  d.clock.arm(B)
  const other: WorkspaceExecutionKey = { memberId: 'member:other' as AgentTeamMemberId, workspaceId: A.workspaceId }
  d.clock.arm(other)
  // Optional call: on a base commit this exit does not exist yet, and the cell must answer with the
  // state it left behind rather than a TypeError for a method the old Interface never had.
  const port = d.clock as ClockPort & { forgetMember?: (memberId: AgentTeamMemberId) => void }
  port.forgetMember?.(MEMBER)
  expect(d.clock.stateOf(A), 'the Member-wide exit clears its own addresses').toEqual({})
  expect(d.clock.stateOf(B)).toEqual({})
  expect(d.clock.stateOf(other).armedSinceMs, 'and leaves another Member armed').toBeDefined()
})

interface ClockOptions { release: (key: WorkspaceExecutionKey, via: string) => void }

const boots: MemberBootResult[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const boot of boots.splice(0).reverse()) await boot.dispose()
})

const world = async (ordinaryDelivery = { windowMs: 0, cooldownMs: 0 }) => {
  const adapter = new ScriptedAdapter()
  for (let n = 0; n < 12; n += 1) adapter.enqueue(textResponse('Noted.'))
  const h = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite', { ordinaryDelivery })
  boots.push(h)
  const team = h.ctx.agentTeam
  const project = await team.createProject({ requestId: requestId('clock-project'), workspaceId: h.workspaceId, name: 'clock', description: '' })
  const added = await team.addMember({
    requestId: requestId('clock-reader'), workspaceId: h.workspaceId, handle: 'reader', description: '',
    presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const fixture = originExecutionFixture(team, memberId)
  const origin = fixture.read()!
  await origin.agent.whenIdle()
  await (team as unknown as { drainRouteWriters(): Promise<void> }).drainRouteWriters()
  await team.changeAttentionForAgent(origin.agent, {
    requestId: requestId('clock-follow'), workspaceId: h.workspaceId,
    projectRef: project.project.projectRef, action: 'follow',
  })
  return { h, team, adapter, project, memberId, fixture, origin, key: fixture.key }
}

it('a legal ordinary commit arms and releases the actual origin address', async () => {
  const w = await world()
  const clock = w.team['ordinaryScheduler'] as unknown as ClockPort & { arm: (key: WorkspaceExecutionKey) => void, options: ClockOptions }
  const arms: unknown[] = []
  const releases: unknown[] = []
  const oldArm = clock.arm.bind(clock)
  const oldRelease = clock.options.release
  clock.arm = ((key: WorkspaceExecutionKey) => { arms.push(key); return oldArm(key) })
  clock.options.release = (key, via) => { releases.push(key); oldRelease(key, via) }
  const before = w.adapter.requests.length
  try {
    const out = await w.team.postMainMessage({
      requestId: requestId('clock-ordinary'), workspaceId: w.h.workspaceId,
      projectRef: w.project.project.projectRef, body: 'ordinary clock route',
    })
    if (out.kind !== 'committed') throw new Error('ordinary source did not commit')
    expect(arms, 'arm carries the actual execution address').toContainEqual(w.key)
    for (let n = 0; n < 20 && w.adapter.requests.length === before; n += 1) await new Promise<void>(r => setTimeout(r, 0))
    await w.origin.agent.whenIdle()
    expect(releases, 'release carries that address').toContainEqual(w.key)
    const asked = w.adapter.requests.slice(before)
    expect(asked.map(request => request.sessionId), 'the actual request is the origin Session').toEqual([w.origin.agent.session.id])
    expect(JSON.stringify(asked[0]!.messages), 'and it carries the ordinary route').toContain(w.project.project.projectRef)
    expect(clock.stateOf(w.key).armedSinceMs, 'the released batch is consumed').toBeUndefined()
  } finally {
    clock.arm = oldArm as typeof clock.arm
    clock.options.release = oldRelease
  }
})

it('a missing callback target cannot consume or wake a legal origin', async () => {
  const w = await world({ windowMs: 60_000, cooldownMs: 60_000 })
  const beta = WorkspaceId('workspace:clock-no-execution')
  const b: WorkspaceExecutionKey = { memberId: w.memberId, workspaceId: beta }
  w.h.workspaces.set(beta, { id: beta, path: w.h.checkout, attachSession: async () => {} })
  await w.team.joinWorkspace({ requestId: requestId('clock-join-B'), workspaceId: beta, memberId: w.memberId })
  await new Promise<void>(r => setImmediate(r))
  await w.origin.agent.whenIdle()
  const ledger = w.team['ledger']!
  const d = w.team['ordinaryScheduler'] as unknown as ClockPort
  const seed = await ledger.postMainMessage({
    requestId: requestId('clock-seed'), workspaceId: w.h.workspaceId,
    projectRef: w.project.project.projectRef, body: 'owed ordinary A', actor: agentTeamHumanActor(),
  })
  if (seed.value.kind !== 'committed') throw new Error('ordinary debt did not commit')
  d.arm(w.key)
  const state = d.stateOf(w.key)
  const binding = ledger.executionBindingOf(w.memberId, w.h.workspaceId)
  expect(state.armedSinceMs, 'A is genuinely armed').toBeDefined()
  const debt = () => w.team.mainStreamHistoryForAgent(w.origin.agent, {
    workspaceId: w.h.workspaceId, projectRef: w.project.project.projectRef,
  }).standing.unreadCount
  expect(debt(), 'A has real ordinary debt').toBe(1)
  const before = w.adapter.requests.length
  // The clock's own release port, driven with an address that has no execution: this is a test-owned
  // input, not a natural B deadline and not a second production execution.
  const release = (w.team['ordinaryScheduler'] as unknown as { options: ClockOptions }).options.release
  release(b, 'deadline')
  await new Promise<void>(r => setImmediate(r))
  await w.origin.agent.whenIdle()
  expect(w.adapter.requests.slice(before), 'a B callback does not borrow A').toEqual([])
  expect(d.stateOf(w.key), 'and cannot consume the A clock').toEqual(state)
  expect(debt(), 'the ordinary fact is still owed').toBe(1)
  expect(ledger.executionBindingOf(w.memberId, w.h.workspaceId), 'and the Binding never moved').toEqual(binding)
  expect(w.team['executionOwners'].lookup(b), 'B never gained an execution').toBeUndefined()
})

it('global suspension and Host disposal clear only their owned clocks', async () => {
  const w = await world({ windowMs: 60_000, cooldownMs: 60_000 })
  const d = w.team['ordinaryScheduler'] as unknown as ClockPort
  const b: WorkspaceExecutionKey = { memberId: w.memberId, workspaceId: WorkspaceId('workspace:clock-global-B') }
  const other = await w.team.addMember({
    requestId: requestId('clock-other'), workspaceId: w.h.workspaceId, handle: 'other', description: '',
    presetId: 'team-member', projectRefs: [w.project.project.projectRef],
  })
  const c: WorkspaceExecutionKey = { memberId: other.status.member.memberId, workspaceId: w.h.workspaceId }
  for (const key of [w.key, b, c]) {
    d.noteWake(key, Date.now())
    d.arm(key)
    expect(d.stateOf(key).armedSinceMs, 'each address arms its own clock').toBeDefined()
  }
  const beforeOther = d.stateOf(c)
  await w.team.suspendMember({ requestId: requestId('clock-suspend'), memberId: w.memberId })
  expect(d.stateOf(w.key), 'a Member-global exit clears that Member addresses').toEqual({})
  expect(d.stateOf(b)).toEqual({})
  expect(d.stateOf(c), 'and leaves another Member clock alone').toEqual(beforeOther)
  expect(w.h.ctx.agents.get(w.origin.agent.session.id), 'the real Agent really left').toBeUndefined()
  await w.h.teamFiber.dispose()
  expect(d.stateOf(c), 'Host disposal clears every address').toEqual({})
})
