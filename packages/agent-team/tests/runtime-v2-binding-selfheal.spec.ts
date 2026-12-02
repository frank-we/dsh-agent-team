import { originSessionFor } from './helpers/member-session.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamMemberId, AgentTeamProjectRef } from '../src/types.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'
import { agentTeamHumanActor } from './helpers/host-harness.ts'
import { bootMemberHarness, ScriptedAdapter, textResponse, requestId } from './helpers/member-harness.ts'
import type { MemberBootResult } from './helpers/member-harness.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

type Mode = 'normal' | 'one-shot-failure' | 'persistent-failure'

/** One Member the recycle must not touch: its own Workspace, Project and unread. */
interface Observer {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly handle: string
  readonly projectRef: AgentTeamProjectRef
}

interface Scene {
  readonly harness: MemberBootResult
  readonly team: MemberBootResult['ctx']['agentTeam']
  readonly ledger: AgentTeamLedger
  readonly projectRef: AgentTeamProjectRef
  readonly memberId: AgentTeamMemberId
  readonly oldSessionId: SessionId
  readonly observers: readonly Observer[]
  readonly adapter: ScriptedAdapter
}

/** One Member priced past the context waterline and idled past the cache TTL: the waking thread must recycle it. */
async function scene(mode: Mode): Promise<Scene> {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-20T08:00:00Z'))
  const adapter = new ScriptedAdapter()
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const ledger = team['ledger']!
  const project = await team.createProject({ requestId: requestId(`${mode}-project`), workspaceId: harness.workspaceId, name: 'selfheal', description: '' })
  const added = await team.addMember({
    requestId: requestId(`${mode}-add`), workspaceId: harness.workspaceId, handle: 'target', description: '',
    presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const member = added.status.member
  const bystander = await team.addMember({
    requestId: requestId(`${mode}-bystander`), workspaceId: harness.workspaceId, handle: 'bystander', description: '',
    presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  // A second real Workspace with its own Member: the repair must not reach it.
  const farWorkspaceId = WorkspaceId(`workspace:${mode}-far`)
  const farPath = join(harness.root, 'far-checkout')
  await mkdir(farPath, { recursive: true })
  harness.workspaces.set(farWorkspaceId, { id: farWorkspaceId, path: farPath, attachSession: async () => {} })
  const farProject = await team.createProject({ requestId: requestId(`${mode}-far-project`), workspaceId: farWorkspaceId, name: 'far', description: '' })
  const far = await team.addMember({
    requestId: requestId(`${mode}-far`), workspaceId: farWorkspaceId, handle: 'outsider', description: '',
    presetId: 'team-member', projectRefs: [farProject.project.projectRef],
  })
  const old = harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, member))!
  adapter.enqueue(textResponse('First look.'))
  old.followup(createUserMessage({ content: [{ type: 'text', text: 'first look' }], source: { kind: 'user' } }))
  await old.whenIdle()
  harness.pressureState.bySession.set(originSessionFor(harness.ctx.agentTeam, member), 130_000)
  await vi.advanceTimersByTimeAsync(61 * 60_000)
  return { harness, team, ledger, projectRef: project.project.projectRef, memberId: member.memberId,
    oldSessionId: originSessionFor(harness.ctx.agentTeam, member), adapter, observers: [
      { memberId: bystander.status.member.memberId, workspaceId: harness.workspaceId, handle: 'bystander', projectRef: project.project.projectRef },
      { memberId: far.status.member.memberId, workspaceId: farWorkspaceId, handle: 'outsider', projectRef: farProject.project.projectRef },
    ] }
}

/**
 * One-shot successor mount failure, injected at the real preset seam: the
 * first activation after the binding commit fails, every later one succeeds.
 * The counter is the evidence the failure hit the intended activation.
 */
function failFirstMount(scene: Scene): { readonly attempts: () => number } {
  let attempts = 0
  let failed = false
  const real = scene.harness.presets.mount.bind(scene.harness.presets)
  vi.spyOn(scene.harness.presets, 'mount').mockImplementation(async (...args) => {
    attempts += 1
    if (!failed) {
      failed = true
      throw new Error('binding selfheal spec: one-shot successor mount failure')
    }
    return real(...args)
  })
  return { attempts: () => attempts }
}

/** Hold the durable binding write so the retired log can take one more Message before the swap closes it. */
function holdBindingWrite(scene: Scene) {
  const table = scene.ledger['table']
  const realPut = table.put.bind(table)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const held = { count: 0 }
  vi.spyOn(table, 'put').mockImplementation(async (key, value) => {
    if (value.kind === 'team/member-binding-recycled') {
      held.count += 1
      entered.resolve()
      await release.promise
    }
    return realPut(key, value)
  })
  return { entered: entered.promise, release: release.resolve, held }
}

/** The private notification entry the spec observes: recorded as it is called, then delegated to the real one. */
function watchNotifications(scene: Scene) {
  const notices: Array<{ readonly memberId: AgentTeamMemberId | undefined; readonly kind: string; readonly operationKind?: string }> = []
  const notify = scene.team['notifyMember'].bind(scene.team)
  const spy = vi.spyOn(scene.team as never as { notifyMember: (...args: never[]) => void }, 'notifyMember')
  spy.mockImplementation(((agent: never, cause: never, ...rest: never[]) => {
    const typed = cause as { readonly kind?: string; readonly operationKind?: string } | undefined
    notices.push({ memberId: scene.team['memberForAgent'](agent as never)?.memberId, kind: typed?.kind ?? 'no-cause',
      ...(typed?.kind === 'commit' ? { operationKind: typed.operationKind } : {}) })
    return notify(agent as never, cause as never, ...rest)
  }) as never)
  return notices
}

/** Count the repair's own entries into the existing transition helper. */
function countTransitionRepairs(scene: Scene) {
  const counter = { entries: 0 }
  const real = scene.team['finishMemberTransition'].bind(scene.team)
  const spy = vi.spyOn(scene.team as never as { finishMemberTransition: (...args: never[]) => Promise<void> }, 'finishMemberTransition')
  spy.mockImplementation(((memberId: never, options?: never) => {
    counter.entries += 1
    return real(memberId as never, options as never)
  }) as never)
  return counter
}

/** Everything another Member's own row, Binding and unread queue say, so one Member's recycle cannot move any of it. */
function observerState(scene: Scene, observer: Observer) {
  const row = scene.team.members().find(candidate => candidate.member.memberId === observer.memberId)!
  return {
    member: row.member,
    availability: row.availability,
    presence: row.presence,
    diagnostic: row.diagnostic,
    binding: scene.ledger.executionBindingOf(observer.memberId, observer.workspaceId),
    inbox: scene.ledger.inbox({ kind: 'member', memberId: observer.memberId, handle: observer.handle } as never, { workspaceId: observer.workspaceId, limit: 100 }),
    events: scene.harness.ctx.agents.get(scene.ledger.durableMemberSessionOf(row.member))!.session.ownEvents(),
  }
}

/** A real durable unread for one observer, written straight into the ledger: no commit event, so nothing wakes or consumes it. */
function writeOwnUnread(scene: Scene, observer: Observer): Promise<unknown> {
  return scene.ledger.startThread({
    requestId: requestId(`unread-${observer.handle}`), workspaceId: observer.workspaceId, projectRef: observer.projectRef,
    kind: 'discussion', body: `@${observer.handle} keep this for later`, actor: agentTeamHumanActor(),
  })
}

/** The events an observer gained, named by type/id/owner, so a red says what arrived instead of only that two objects differ. */
function newEvents(before: { readonly events: readonly { readonly type: string; readonly id?: string }[] }, after: { readonly events: readonly { readonly type: string; readonly id?: string }[] }) {
  const known = new Set(before.events.map(event => `${event.type}:${event.id ?? ''}`))
  return after.events.filter(event => !known.has(`${event.type}:${event.id ?? ''}`)).map(event => `${event.type}:${event.id ?? ''}`)
}

const transitionOf = (scene: Scene) => scene.ledger.executionTransitionOf(scene.memberId, scene.harness.workspaceId)!

/**
 * Wait for the Host's own outstanding work instead of sampling: notification
 * effects, lifecycle chains and owned recovery effects each expose the tail the
 * Host itself drains at unload, so this is a completion point rather than a
 * pause long enough to look settled.
 */
async function settleHost(scene: Scene): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await vi.advanceTimersByTimeAsync(0)
    await Promise.all([...scene.team['notificationEffectTails'].values()])
    await Promise.all([...scene.team['memberLifecycleTails'].values()])
    await Promise.all([...scene.team['recoveryEffects']].map(promise => promise.catch(() => {})))
  }
}

/**
 * The exact repair effect the Host registered for this Member's recycle: read
 * from the tracking entry itself, so "the repair ran" never rests on a set size
 * or on the Agent registry publishing a Session before its activation finished.
 */
function captureRepairEffect(scene: Scene) {
  const captured: { effect?: Promise<unknown> } = {}
  let recycleCommitted = false
  scene.harness.ctx.on('agent-team/committed', ({ receipt }) => {
    if (scene.ledger.getOperation(receipt.operationId)?.kind === 'team/member-binding-recycled') recycleCommitted = true
  })
  const real = scene.team['trackRecoveryEffect'].bind(scene.team)
  const spy = vi.spyOn(scene.team as never as { trackRecoveryEffect: (...args: never[]) => void }, 'trackRecoveryEffect')
  spy.mockImplementation(((memberId: never, effect: never) => {
    if (recycleCommitted && captured.effect === undefined && memberId === scene.memberId) captured.effect = effect as Promise<unknown>
    return real(memberId as never, effect as never)
  }) as never)
  return captured
}

/** Await that captured effect through the runtime's own polling, so the wait flushes fake timers instead of sleeping. */
async function awaitRepair(captured: { effect?: Promise<unknown> }): Promise<void> {
  await vi.waitFor(() => {
    if (captured.effect === undefined) throw new Error('the repair effect has not been registered yet')
  }, { timeout: 20_000 })
  const effect = captured.effect
  if (effect === undefined) throw new Error('the repair effect is not registered')
  let settled = false
  void effect.then(() => { settled = true }, () => { settled = true })
  await vi.waitFor(() => {
    if (!settled) throw new Error('the registered repair effect has not settled yet')
  }, { timeout: 20_000 })
}

describe('origin binding self-heal, no restart and no second event', () => {
  it('converges on the recorded successor after one failed activation, without a second commit or a commit notice', async () => {
    const s = await scene('one-shot-failure')
    // Both observers own a real unread of their own before the window opens: the
    // ledger write never reaches `emitCommitted`, so neither is woken or consumed.
    for (const observer of s.observers) await writeOwnUnread(s, observer)
    await settleHost(s)
    const observersBefore = s.observers.map(observer => ({ observer, state: structuredClone(observerState(s, observer)) }))
    for (const before of observersBefore) {
      expect(before.state.inbox.totalUnreadCount, `${before.observer.handle} owns an unread fact the recycle must leave alone`).toBeGreaterThan(0)
    }
    const mount = failFirstMount(s)
    const write = holdBindingWrite(s)
    const notices = watchNotifications(s)
    const repair = captureRepairEffect(s)

    const late = createUserMessage({ content: [{ type: 'text', text: 'selfheal late input from the retired log' }], source: { kind: 'user' } })
    // Only notices raised inside the recycle window are this card's business.
    const noticesBeforeWindow = notices.length
    for (let index = 0; index < 8; index += 1) s.adapter.enqueue(textResponse(`Successor answer ${index}.`))
    await s.team.startThread({ kind: 'discussion', requestId: requestId('one-shot-wake'), workspaceId: s.harness.workspaceId, projectRef: s.projectRef, body: '@target work now' })
    await write.entered
    expect(write.held.count, 'the durable binding write really entered the failure window').toBe(1)
    expect(s.ledger.executionBindingOf(s.memberId, s.harness.workspaceId)?.currentSessionId, 'the binding still names the retired Session while the write is parked').toBe(s.oldSessionId)
    s.harness.ctx.agents.get(s.oldSessionId)!.followup(late)
    write.release()

    // The repair's own Promise is the completion point: the Agent registry
    // publishes a successor before attach, handle registration and the carried
    // input replay have run, so an idle sample taken off the registry alone can
    // read an empty log.
    await awaitRepair(repair)
    const target = await vi.waitFor(() => {
      const agent = s.harness.ctx.agents.get(transitionOf(s).targetSessionId)
      if (agent === undefined) throw new Error('the successor has no Agent: the failed activation was never repaired')
      return agent
    }, { timeout: 20_000 })
    const transition = transitionOf(s)
    expect(transition.previousSessionId).toBe(s.oldSessionId)
    expect(transition.inputFromSeq).toBeTypeOf('number')
    expect(s.ledger.storedSessionOf(s.memberId)).toBe(transition.targetSessionId)
    expect(s.harness.ctx.agents.get(s.oldSessionId), 'the retired generation is gone').toBeUndefined()
    expect(s.harness.archived).toContain(s.oldSessionId)
    expect(mount.attempts(), 'one failed activation plus exactly one repair attempt').toBe(2)
    await vi.waitFor(() => {
      if (s.team.members().find(row => row.member.memberId === s.memberId)?.availability !== 'active') throw new Error('the Member is not active yet')
    }, { timeout: 20_000 })

    // The replay is proven by the successor's own log reaching the message, not by
    // an idle sample taken before the turn that consumes it has started.
    await vi.waitFor(() => {
      if (!target.session.ownEvents().some(event => event.type === 'user/message' && event.data.id === late.id)) throw new Error('the carried input has not reached the successor yet')
    }, { timeout: 20_000 })
    await target.whenIdle()
    expect(target.session.ownEvents().filter(event => event.type === 'user/message' && event.data.id === late.id), 'the carried input is replayed once into the successor').toHaveLength(1)
    await settleHost(s)

    const records = [...s.ledger['table'].entries()].map(([, value]) => value)
    expect(records.filter(operation => operation.kind === 'team/member-binding-recycled')).toHaveLength(1)
    expect(records.filter(operation => operation.kind === 'team/member-session-recycled')).toHaveLength(0)
    // Scope first, notification second: a repair that reaches another Member
    // must fail on that Member's own state, not only on the notice it produced.
    for (const before of observersBefore) {
      const after = structuredClone(observerState(s, before.observer))
      expect(after, `${before.observer.handle} keeps its row, Binding, diagnostics, Inbox and Session (new events: ${JSON.stringify(newEvents(before.state, after))})`).toEqual(before.state)
      expect(observerState(s, before.observer).inbox.totalUnreadCount, `${before.observer.handle} still owns its unread`).toBeGreaterThan(0)
    }
    const window = notices.slice(noticesBeforeWindow)
    expect(window.filter(notice => notice.operationKind === 'team/member-binding-recycled'),
      `the repair edge adds no commit notice: ${JSON.stringify(window)}`).toEqual([])
    expect(window.every(notice => notice.kind !== 'no-cause'), 'the repair notifies with no cause of its own').toBe(true)
    expect(window.every(notice => notice.memberId === s.memberId), `only the recycled Member is notified inside the window: ${JSON.stringify(window)}`).toBe(true)
    await vi.waitFor(() => {
      if (s.team['recoveryEffects'].size !== 0) throw new Error('the repair effect is still registered')
    }, { timeout: 20_000 })
  }, 60_000)

  it('leaves the successful swap and its transition notice exactly as they were', async () => {
    const s = await scene('normal')
    let attempts = 0
    const real = s.harness.presets.mount.bind(s.harness.presets)
    vi.spyOn(s.harness.presets, 'mount').mockImplementation(async (...args) => {
      attempts += 1
      return real(...args)
    })
    const notices = watchNotifications(s)
    // Hold the durable write so the waking mention is still owed at commit time:
    // the swap's own transition notice is conditioned on pending notification
    // facts, and this keeps that precondition deterministic instead of racing
    // the delivery that consumed them.
    const write = holdBindingWrite(s)
    const repair = captureRepairEffect(s)

    await s.team.startThread({ kind: 'discussion', requestId: requestId('normal-wake'), workspaceId: s.harness.workspaceId, projectRef: s.projectRef, body: '@target work now' })
    await write.entered
    write.release()
    await awaitRepair(repair)
    const target = await vi.waitFor(() => {
      const agent = s.harness.ctx.agents.get(transitionOf(s).targetSessionId)
      if (agent === undefined) throw new Error('the successor has no Agent yet')
      return agent
    }, { timeout: 20_000 })
    await target.whenIdle()
    // The swap notifies from its own lifecycle operation after activation, so
    // the notice is asserted once it arrives instead of at the activation edge.
    await vi.waitFor(() => {
      if (!notices.some(notice => notice.kind === 'transition')) throw new Error('the swap has not emitted its transition notice yet')
    }, { timeout: 20_000 })
    await settleHost(s)
    expect(attempts, 'a successful swap activates once and the repair edge finds nothing to do').toBe(1)
    expect(notices.filter(notice => notice.operationKind === 'team/member-binding-recycled'),
      `a successful swap emits no commit notice for the recycle: ${JSON.stringify(notices)}`).toEqual([])
    // The repair edge for a successful swap still has to settle: it is
    // registered at the commit and returns as soon as it sees the live handle.
    await vi.waitFor(() => {
      if (s.team['recoveryEffects'].size !== 0) throw new Error('the repair effect is still registered')
    }, { timeout: 20_000 })
  }, 60_000)

  it('queues the repair behind a suspend already submitted, so the middle window cannot mount', async () => {
    const s = await scene('one-shot-failure')
    const mount = failFirstMount(s)
    const write = holdBindingWrite(s)
    const suspendEntered = Promise.withResolvers<void>()
    const suspendRelease = Promise.withResolvers<void>()
    let suspendPromise: Promise<unknown> = Promise.resolve()
    s.harness.ctx.on('agent-team/committed', ({ receipt }) => {
      const operation = s.ledger.getOperation(receipt.operationId)
      if (operation?.kind !== 'team/member-binding-recycled') return
      suspendPromise = s.team['enteredMemberChains'].run(new Set(), () => s.team['enqueueLifecycle'](s.memberId, async () => {
        suspendEntered.resolve()
        await suspendRelease.promise
        await s.team.suspendMember({ requestId: requestId('suspend-middle-window'), memberId: s.memberId })
      }))
    })

    const repairs = countTransitionRepairs(s)

    try {
      await s.team.startThread({ kind: 'discussion', requestId: requestId('suspend-wake'), workspaceId: s.harness.workspaceId, projectRef: s.projectRef, body: '@target work now' })
      await write.entered
      write.release()
      await suspendEntered.promise
      // The repair waits in the same lifecycle queue behind the submitted suspend.
      // Let the repair's own continuation run while the suspend is parked: an
      // undetached repair would re-enter its own Member's chain here and mount
      // the successor into the middle window.
      for (let tick = 0; tick < 4; tick += 1) await vi.advanceTimersByTimeAsync(0)
      expect(repairs.entries, 'an undetached repair re-enters its own Member chain and finishes the transition inside the middle window').toBe(0)
      expect(s.harness.ctx.agents.get(transitionOf(s).targetSessionId), 'the repair must not mount while the suspend is still queued ahead of it').toBeUndefined()
      expect(mount.attempts(), 'the failed activation is still the only mount').toBe(1)
      suspendRelease.resolve()
      await suspendPromise
      await vi.waitFor(() => {
        if (s.ledger.getMember(s.memberId)?.state !== 'suspended') throw new Error('suspend not applied yet')
      }, { timeout: 20_000 })
      await vi.waitFor(() => {
        if (s.team['recoveryEffects'].size !== 0) throw new Error('the repair effect has not settled yet')
      }, { timeout: 20_000 })
      expect(mount.attempts(), 'a suspended Member is never activated by the repair edge').toBe(1)
      expect(repairs.entries, 'the queued repair runs after the suspend and its enabled guard refuses').toBe(0)
      expect(s.harness.ctx.agents.get(transitionOf(s).targetSessionId)).toBeUndefined()
    } finally {
      suspendRelease.resolve()
      await suspendPromise
    }
  }, 60_000)

  it('stops after one bounded retry and keeps the real diagnostic', async () => {
    const s = await scene('persistent-failure')
    let attempts = 0
    vi.spyOn(s.harness.presets, 'mount').mockImplementation(async () => {
      attempts += 1
      throw new Error('binding selfheal spec: persistent successor mount failure')
    })
    const repair = captureRepairEffect(s)
    await s.team.startThread({ kind: 'discussion', requestId: requestId('persistent-wake'), workspaceId: s.harness.workspaceId, projectRef: s.projectRef, body: '@target work now' })
    await awaitRepair(repair)
    await vi.waitFor(() => {
      const row = s.team.members().find(candidate => candidate.member.memberId === s.memberId)
      if (row?.diagnostic === undefined) throw new Error('no diagnostic yet')
    }, { timeout: 20_000 })
    expect(attempts, 'the first activation plus exactly one repair attempt, never a loop').toBe(2)
    const target = transitionOf(s).targetSessionId
    expect(s.harness.ctx.agents.get(target), 'an honest failure leaves no successor Agent').toBeUndefined()
    expect(s.ledger.storedSessionOf(s.memberId), 'the durable binding still names the successor').toBe(target)
    expect(s.team.members().find(row => row.member.memberId === s.memberId)?.diagnostic?.class).toBe('preset-composition')
    expect(s.team.members().find(row => row.member.memberId === s.memberId)?.availability).not.toBe('active')
  }, 60_000)

  it('does not let the old repair act on a newer generation recorded after it started', async () => {
    const s = await scene('one-shot-failure')
    const mount = failFirstMount(s)
    const write = holdBindingWrite(s)
    // A real lifecycle operation parked ahead of the repair: it holds the queue
    // the repair must join, so the repair is still pending while the binding
    // legitimately advances.
    const gateEntered = Promise.withResolvers<void>()
    const gateRelease = Promise.withResolvers<void>()
    let parked: Promise<unknown> = Promise.resolve()
    s.harness.ctx.on('agent-team/committed', ({ receipt }) => {
      const operation = s.ledger.getOperation(receipt.operationId)
      if (operation?.kind !== 'team/member-binding-recycled') return
      parked = s.team['enteredMemberChains'].run(new Set(), () => s.team['enqueueLifecycle'](s.memberId, async () => {
        gateEntered.resolve()
        await gateRelease.promise
      }))
    })

    try {
      await s.team.startThread({ kind: 'discussion', requestId: requestId('stale-wake'), workspaceId: s.harness.workspaceId, projectRef: s.projectRef, body: '@target work now' })
      await write.entered
      write.release()
      await gateEntered.promise
      const captured = s.ledger.executionBindingOf(s.memberId, s.harness.workspaceId)!
      expect(captured.currentSessionId).toBe(transitionOf(s).targetSessionId)
      // A legitimate later recycle moves the durable binding onto generation 3
      // without emitting any repair edge of its own.
      const newer = SessionId('session:selfheal-generation-3')
      await s.ledger.recycleExecutionBinding({
        requestId: requestId('stale-generation-3'), workspaceId: s.harness.workspaceId, memberId: s.memberId,
        expectedSessionId: captured.currentSessionId, expectedGeneration: captured.generation,
        sessionId: newer, actor: { kind: 'host', handle: 'agent-team' },
      })
      expect(s.ledger.executionBindingOf(s.memberId, s.harness.workspaceId)?.currentSessionId).toBe(newer)
      gateRelease.resolve()
      await parked
      await vi.waitFor(() => {
        if (s.team['recoveryEffects'].size !== 0) throw new Error('the repair effect has not settled yet')
      }, { timeout: 20_000 })
      expect(mount.attempts(), 'the stale repair must not activate a generation its event never described').toBe(1)
      expect(s.harness.ctx.agents.get(newer), 'the newer generation is not activated by the stale event either').toBeUndefined()
      expect(s.ledger.executionBindingOf(s.memberId, s.harness.workspaceId)?.currentSessionId).toBe(newer)
    } finally {
      gateRelease.resolve()
      await parked
    }
  }, 60_000)
  it('drains the repair through the real unload order: the Host does not finish disposing while it is in flight', async () => {
    const s = await scene('one-shot-failure')
    let attempts = 0
    const gateEntered = Promise.withResolvers<void>()
    const gateRelease = Promise.withResolvers<void>()
    const real = s.harness.presets.mount.bind(s.harness.presets)
    vi.spyOn(s.harness.presets, 'mount').mockImplementation(async (...args) => {
      attempts += 1
      if (attempts === 1) throw new Error('binding selfheal spec: one-shot successor mount failure')
      gateEntered.resolve()
      await gateRelease.promise
      return real(...args)
    })
    const puts = { recycled: 0 }
    const table = s.ledger['table']
    const realPut = table.put.bind(table)
    vi.spyOn(table, 'put').mockImplementation(async (key, value) => {
      if (value.kind === 'team/member-binding-recycled') puts.recycled += 1
      return realPut(key, value)
    })
    try {
      await s.team.startThread({ kind: 'discussion', requestId: requestId('unload-wake'), workspaceId: s.harness.workspaceId, projectRef: s.projectRef, body: '@target work now' })
      await gateEntered.promise
      expect(attempts, 'the repair really reached its own activation mount').toBe(2)
      expect(s.team['recoveryEffects'].size, 'the whole repair Promise is registered from its start').toBe(1)
      expect(s.team['recoveryEffects'].size, 'the repair Promise is owned by the Host when the unload starts').toBe(1)
      await s.harness.teamFiber.dispose()
      // Real unload order, recorded as measured: shutdown settles the
      // transition waiters and cancels the in-flight activation, so the parked
      // repair ends inside the drain instead of holding it open. What the
      // registration buys here is ownership: the drain covers the entry, and it
      // is removed before dispose answers.
      expect(s.team['recoveryEffects'].size, 'the drain finished with the repair entry removed').toBe(0)
      gateRelease.resolve()
      await vi.waitFor(() => { if (s.team['recoveryEffects'].size !== 0) throw new Error('the drain has not finished') })
      expect(attempts, 'no mount is attempted after the unload began').toBe(2)
      expect(puts.recycled, 'the repair writes no second binding record').toBe(1)
      expect(s.harness.ctx.agents.get(transitionOf(s).targetSessionId), 'the interrupted repair leaves no successor Agent').toBeUndefined()
      boots.splice(boots.indexOf(s.harness), 1)
      await s.harness.dispose()
    } finally {
      gateRelease.resolve()
    }
  }, 60_000)

  it('proves the tracking mechanism on the pre-enqueue window: a parked repair Promise keeps the drain waiting', async () => {
    // Mechanism-level only: the substitute `whenSettled` parks the repair BEFORE
    // it joins the lifecycle queue, which is the one window the queue's own
    // drain cannot cover. The real unload order is measured by the test above.
    const s = await scene('one-shot-failure')
    const mount = failFirstMount(s)
    const parkEntered = Promise.withResolvers<void>()
    const parkRelease = Promise.withResolvers<void>()
    const whenSettled = s.team['contextManagement'].whenSettled.bind(s.team['contextManagement'])
    let committedBinding = false
    s.harness.ctx.on('agent-team/committed', ({ receipt }) => {
      if (s.ledger.getOperation(receipt.operationId)?.kind === 'team/member-binding-recycled') committedBinding = true
    })
    vi.spyOn(s.team['contextManagement'], 'whenSettled').mockImplementation(async (key: WorkspaceExecutionKey) => {
      // Only the repair's own wait is parked: the wake gate's wait, which runs
      // before the commit, must still see the real answer.
      if (!committedBinding) return whenSettled(key)
      parkEntered.resolve()
      await parkRelease.promise
    })
    const put = { recycled: 0 }
    const table = s.ledger['table']
    const realPut = table.put.bind(table)
    vi.spyOn(table, 'put').mockImplementation(async (key, value) => {
      if (value.kind === 'team/member-binding-recycled') put.recycled += 1
      return realPut(key, value)
    })
    try {
      await s.team.startThread({ kind: 'discussion', requestId: requestId('mechanism-wake'), workspaceId: s.harness.workspaceId, projectRef: s.projectRef, body: '@target work now' })
      await parkEntered.promise
      expect(s.team['recoveryEffects'].size, 'the parked repair is the one registered effect').toBe(1)
      const attemptsAtDispose = mount.attempts()
      const disposed = s.harness.teamFiber.dispose()
      let drainSettled = false
      void disposed.then(() => { drainSettled = true }, () => { drainSettled = true })
      await vi.advanceTimersByTimeAsync(50)
      expect(drainSettled, 'without the registration this returns here, with the repair still unfinished').toBe(false)
      parkRelease.resolve()
      await disposed
      await vi.waitFor(() => { if (s.team['recoveryEffects'].size !== 0) throw new Error('the entry was not removed') })
      expect(mount.attempts(), 'the parked repair adds no mount after the unload began').toBe(attemptsAtDispose)
      expect(put.recycled, 'and writes no second binding record').toBe(1)
      boots.splice(boots.indexOf(s.harness), 1)
      await s.harness.dispose()
    } finally {
      parkRelease.resolve()
    }
  }, 60_000)
})
