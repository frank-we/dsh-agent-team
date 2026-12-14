/**
 * #68 target: the five Member diagnostic slots live in ONE Module addressed by
 * Member × Workspace, and every producer, the Human projection and every
 * cleanup read that same address.
 *
 * Red at the fixed base where the Module is the subject: a cell that needs the
 * Module fails on the named Interface assertion, not on a crash. The two
 * cancellation cells read the stored slot through a test-only baseline
 * Adapter (`raw()`), so at the base they report the REAL write the old
 * Member-level map performs. That Adapter only observes: it never writes, never
 * stands in for the product, and is unreachable once the Module owns the slots.
 *
 * The error event in the runtime cell is a SYNTHETIC input emitted through the
 * Host's public `ctx.emit`; the projection, the request it causes and the clear
 * on the next legal input are the real implementation. Nothing here claims a
 * natural model failure happened, and nothing here runs the browser lane.
 */

import { afterEach, describe, expect, it } from 'vitest'

import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionId as SessionIdType } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'

import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import { currentWorkspaceBindingFor } from '../src/workspace-execution-qualification.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'
import type { AgentTeamMemberDiagnostic, AgentTeamMemberId, AgentTeamRequestId } from '../src/types.ts'

type Slot = 'activation' | 'runtime' | 'preTurnCancellation' | 'capabilityApply' | 'routePause' | 'compactionBudget'
type Slots = Readonly<{
  activation?: AgentTeamMemberDiagnostic
  runtime?: string
  preTurnCancellation?: AgentTeamMemberDiagnostic
  capabilityApply?: AgentTeamMemberDiagnostic
  routePause?: AgentTeamMemberDiagnostic
}>
/** The Interface this card freezes; the Module must satisfy it as written. */
interface DiagnosticPort {
  read(k: WorkspaceExecutionKey): Slots | undefined
  set(k: WorkspaceExecutionKey, slot: 'runtime', value: string): void
  set(k: WorkspaceExecutionKey, slot: Exclude<Slot, 'runtime'>, value: AgentTeamMemberDiagnostic): void
  clear(k: WorkspaceExecutionKey, slot: Slot): boolean
  clearAddress(k: WorkspaceExecutionKey): void
  clearMember(m: AgentTeamMemberId): void
  clearAll(): void
}
interface Host {
  diagnostics?: DiagnosticPort
  /** The pre-#68 store, present only while the migration has not landed. */
  memberFailures?: ReadonlyMap<AgentTeamMemberId, Slots>
  drainRouteWriters(): Promise<void>
  executeMemberTransition(m: AgentTeamMemberId,
    p: { workspaceId: WorkspaceId; previousSessionId: SessionIdType; newSessionId: SessionIdType; requestId: AgentTeamRequestId }): Promise<void>
}

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

/** One real Member on its real origin, plus every read this card needs. */
async function world(tag: string) {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 12; index += 1) adapter.enqueue(textResponse('Noted.'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId, name: tag, description: '',
  })
  const added = await team.addMember({
    requestId: requestId(`${tag}-member`), workspaceId: harness.workspaceId,
    handle: 'builder', description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId: AgentTeamMemberId = added.status.member.memberId
  const fixture = originExecutionFixture(team, memberId)
  const origin = fixture.read()!
  const host = team as unknown as Host
  await origin.agent.whenIdle()
  await host.drainRouteWriters()
  const key: WorkspaceExecutionKey = fixture.key
  const ledger = team['ledger']!
  /** The stored slot for the origin address: the Module once it exists, else the old map. */
  const raw = (): Slots | undefined => host.diagnostics?.read(key) ?? host.memberFailures?.get(memberId)
  const module = (): DiagnosticPort => {
    expect(host.diagnostics, 'the unique keyed diagnostic Module exists').toBeDefined()
    return host.diagnostics!
  }
  const row = () => team.members().find(entry => entry.member.memberId === memberId)!
  /**
   * Test-owned hold: a notice stays queued at the turn boundary instead of
   * waking the Agent, which is what makes a real `inbox.remove` land on a real
   * pending Team wake. The Agent, the queue and the removal are the product's.
   */
  const park = () => {
    const original = origin.agent.steer.bind(origin.agent)
    origin.agent.steer = ((message: Parameters<typeof origin.agent.steer>[0]) => {
      origin.agent.inbox.append('next-turn', message)
    }) as typeof origin.agent.steer
    return () => { origin.agent.steer = original }
  }
  /** One real Team notice for this Member, tracked as a pending wake. */
  const notice = async (token: string) => {
    const out = await team.startThread({
      requestId: requestId(token), workspaceId: harness.workspaceId,
      projectRef: project.project.projectRef, kind: 'task', body: `@builder ${token}`,
    })
    if (out.kind !== 'committed') throw new Error('source Thread did not commit')
    const message = origin.agent.inbox.nextTurn.at(-1)!
    expect(team['pendingTeamWakes'].has(message.id), 'the notice is tracked as a pending wake').toBe(true)
    return { message, threadRef: out.thread.threadRef }
  }
  return { harness, team, host, adapter, project, memberId, fixture, origin, key, ledger, raw, module, row, park, notice }
}

// One window, two qualifications: the only variable is whether the discarded
// source still holds the Member's current address.
for (const stale of [false, true]) {
  it(stale
    ? 'a superseded actual discard writes no cancellation'
    : 'a current actual discard writes and displays its own cancellation', async () => {
    const w = await world(stale ? 'diag-stale' : 'diag-current')
    const restore = w.park()
    const binding = w.ledger.executionBindingOf(w.memberId, w.key.workspaceId)!
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const original = w.ledger.recycleExecutionBinding
    const real = original.bind(w.ledger)
    let committed = false
    let transition: Promise<void> | undefined
    try {
      const sent = await w.notice(stale ? 'stale-notice' : 'current-notice')
      const before = w.raw()?.preTurnCancellation
      let discarded = false
      w.harness.ctx.on('agent/inbox/discarded', ({ agent, message }) => {
        if (agent === w.origin.agent && message.id === sent.message.id) discarded = true
      })
      if (stale) {
        // Commit the swap, then hold the window open: the old exact Agent is
        // still installed and its notice is still queued while the Binding
        // already names the successor.
        w.ledger.recycleExecutionBinding = async (...args: Parameters<typeof real>) => {
          const out = await real(...args)
          committed = out.committed
          entered.resolve()
          await release.promise
          return out
        }
        transition = w.host.executeMemberTransition(w.memberId, {
          workspaceId: w.key.workspaceId,
          previousSessionId: binding.currentSessionId,
          newSessionId: SessionId('session:diag-successor'),
          requestId: requestId('diag-recycle'),
        })
        await entered.promise
      }
      const current = w.ledger.executionBindingOf(w.memberId, w.key.workspaceId)
      expect(w.fixture.read(), 'the old exact Agent is still the installed one').toBe(w.origin)
      const qualified = currentWorkspaceBindingFor({
        memberId: w.memberId, workspaceId: w.key.workspaceId,
        actualSessionId: w.origin.agent.session.id, enabled: true, binding: current,
      })
      if (stale) {
        expect(committed, 'the swap really committed').toBe(true)
        expect(current?.currentSessionId, 'the Binding really moved').toBe(SessionId('session:diag-successor'))
        expect(qualified, 'and the old generation no longer qualifies').toBeUndefined()
      } else {
        expect(qualified, 'the current generation qualifies').toEqual(binding)
      }

      // The removal is the real one, and the discard event really fires: the
      // cell reads whether the Host WROTE, not whether the surface moved.
      expect(w.origin.agent.inbox.remove(sent.message.id)).toBe(true)
      expect(discarded, 'the discard really happened').toBe(true)

      if (stale) {
        // The surface cannot answer this question in the window: the rollover
        // branch outranks the cancellation slot, so only the stored slot can
        // report whether a write happened.
        expect(w.row().diagnostic?.class, 'the surface answers rollover, not the write').toBe('rollover')
        expect(w.raw()?.preTurnCancellation, 'a stale source makes no raw write').toEqual(before)
      } else {
        expect(w.raw()?.preTurnCancellation).toMatchObject({
          class: 'runtime', source: 'agent/inbox/discarded', sessionId: w.origin.agent.session.id,
        })
        expect(w.row().diagnostic, 'and the Human row shows it').toMatchObject({
          class: 'runtime', source: 'agent/inbox/discarded',
        })
      }
      // A cancellation is not an acknowledgement: the durable debt stays.
      // The debt is read through the ledger, not through the tool entry: this cell
      // proves a stale cancellation consumes nothing, and a superseded Agent no
      // longer holds the execution the tool entry requires. The ledger actor check
      // is Member-level (enabled, handle, participation) and says nothing about
      // Session generation, so it answers the question this cell asks.
      const owedHandle = w.ledger.getMember(w.memberId)!
      expect(w.ledger.inbox({ kind: 'member', memberId: w.memberId, handle: owedHandle.handle },
        { workspaceId: w.harness.workspaceId }).items
        .find(item => item.thread.threadRef === sent.threadRef)?.directCount, 'the fact stays owed').toBe(1)
    } finally {
      restore()
      release.resolve()
      try {
        await transition
      } finally {
        w.ledger.recycleExecutionBinding = original
      }
    }
    if (stale) {
      const current = w.ledger.executionBindingOf(w.memberId, w.key.workspaceId)!
      expect(w.harness.ctx.agents.get(current.currentSessionId),
        'the successor really runs after the held window closes').toBeDefined()
    }
  })
}

it('all five slots are independent by address, owned and cleared individually', async () => {
  const w = await world('diag-slots')
  const d = w.module()
  const beta: WorkspaceExecutionKey = { memberId: w.memberId, workspaceId: WorkspaceId('workspace:diag-test-owned-B') }
  // A mutable caller key and a mutable caller value: the Module indexes by the
  // two primitive fields it read at set time and copies what it stored.
  const supplied: { memberId: AgentTeamMemberId; workspaceId: WorkspaceId } = { memberId: w.memberId, workspaceId: w.key.workspaceId }
  for (const slot of ['activation', 'preTurnCancellation', 'capabilityApply', 'routePause'] as const) {
    const value = { class: 'activation' as const, detail: `A-${slot}`, location: { kind: 'test', path: 'A' } }
    d.set(supplied, slot, value)
    d.set(beta, slot, { class: 'activation', detail: `B-${slot}` })
    value.detail = 'caller changed'
    value.location.path = 'caller changed'
    expect(d.read(w.key)?.[slot]?.detail, 'the stored A value is not the caller object').toBe(`A-${slot}`)
    expect(d.read(w.key)?.[slot]?.location?.path, 'its location was copied too').toBe('A')
    expect(d.clear(w.key, slot), 'a present slot clears').toBe(true)
    expect(d.clear(w.key, slot), 'clearing an absent slot is false').toBe(false)
    expect(d.read(beta)?.[slot]?.detail, 'the other address keeps its own slot').toBe(`B-${slot}`)
  }
  d.set(supplied, 'runtime', 'A runtime')
  d.set(beta, 'runtime', 'B runtime')
  supplied.workspaceId = beta.workspaceId
  expect(d.read(w.key)?.runtime, 'the runtime slot follows the address captured at set time').toBe('A runtime')
  expect(d.read(beta)?.runtime).toBe('B runtime')
  expect(d.clear(w.key, 'runtime')).toBe(true)
  expect(d.read(w.key), 'an address with no slots reads as nothing').toBeUndefined()
  d.clearAddress(beta)
  expect(d.read(beta)).toBeUndefined()
})

it('the origin row retains the six-slot priority without using another address', async () => {
  const w = await world('diag-priority')
  const d = w.module()
  const beta: WorkspaceExecutionKey = { memberId: w.memberId, workspaceId: WorkspaceId('workspace:diag-priority-B') }
  d.set(beta, 'activation', { class: 'activation', detail: 'B hidden' })
  for (const slot of ['activation', 'preTurnCancellation', 'capabilityApply', 'routePause', 'compactionBudget'] as const) {
    d.set(w.key, slot, { class: 'activation', detail: slot })
  }
  // (the union above is narrowed per call by the compiler; no cast needed)
  d.set(w.key, 'runtime', 'runtime')
  // Activation, runtime, routePause, compactionBudget, preTurnCancellation,
  // capabilityApply: the budget stop outranks a turn cancellation because an
  // operator can act on a compaction that gave up before one that never ran.
  for (const slot of ['activation', 'runtime', 'routePause', 'compactionBudget', 'preTurnCancellation', 'capabilityApply'] as const) {
    expect(w.row().diagnostic?.detail, `the row shows ${slot} next`).toBe(slot)
    expect(d.clear(w.key, slot)).toBe(true)
  }
  expect(w.row().diagnostic).toBeUndefined()
  expect(d.read(beta)?.activation?.detail, 'the other address never reaches the row').toBe('B hidden')
})

it('a current runtime error remains visible and a real next request clears it', async () => {
  const w = await world('diag-runtime')
  w.harness.ctx.emit('agent/error', { agent: w.origin.agent, turn: 1, step: 1, error: new Error('current runtime marker') })
  expect(w.raw()?.runtime, 'the runtime slot holds the real message').toBe('current runtime marker')
  expect(w.row().diagnostic?.detail, 'and the Human row shows it').toBe('current runtime marker')
  const before = w.adapter.requests.length
  w.origin.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'next legal input' }], source: { kind: 'user' } }))
  await w.origin.agent.whenIdle()
  expect(w.adapter.requests.slice(before).some(request => request.sessionId === w.origin.agent.session.id
    && JSON.stringify(request.messages).includes('next legal input')),
  'the next legal input really runs a request').toBe(true)
  expect(w.raw()?.runtime, 'and the current runtime slot is cleared').toBeUndefined()
})

it('a Member-global suspension clears its whole state, not another Member', async () => {
  const w = await world('diag-global')
  const d = w.module()
  const beta: WorkspaceExecutionKey = { memberId: w.memberId, workspaceId: WorkspaceId('workspace:diag-global-B') }
  const other = await w.team.addMember({
    requestId: requestId('other'), workspaceId: w.harness.workspaceId,
    handle: 'other', description: '', presetId: 'team-member', projectRefs: [w.project.project.projectRef],
  })
  const otherKey: WorkspaceExecutionKey = { memberId: other.status.member.memberId, workspaceId: w.harness.workspaceId }
  for (const key of [w.key, beta]) {
    d.set(key, 'runtime', 'runtime')
    d.set(key, 'capabilityApply', { class: 'capability-apply', detail: 'pending' })
  }
  d.set(otherKey, 'runtime', 'other')
  await w.team.suspendMember({ requestId: requestId('suspend'), memberId: w.memberId })
  expect(d.read(w.key), 'the suspended Member keeps no diagnostic').toBeUndefined()
  expect(d.read(beta), 'on any address it held').toBeUndefined()
  expect(d.read(otherKey)?.runtime, 'and another Member keeps its own').toBe('other')
  expect(w.harness.ctx.agents.get(w.origin.agent.session.id), 'the live Session really went').toBeUndefined()
})

it('Host disposal clears every diagnostic address after real owners release', async () => {
  const w = await world('diag-host')
  const d = w.module()
  const beta: WorkspaceExecutionKey = { memberId: w.memberId, workspaceId: WorkspaceId('workspace:diag-host-B') }
  d.set(w.key, 'runtime', 'A')
  d.set(beta, 'runtime', 'B')
  await w.harness.teamFiber.dispose()
  expect(d.read(w.key), 'the origin address is empty').toBeUndefined()
  expect(d.read(beta), 'and so is every other address').toBeUndefined()
  expect(w.harness.ctx.agents.get(w.origin.agent.session.id), 'after the real owners released').toBeUndefined()
})

it('no Member-level diagnostic mirror survives the migration', async () => {
  const w = await world('diag-mirror')
  expect(w.module(), 'the keyed Module is the only store').toBeDefined()
  expect((w.team as unknown as { memberFailures?: unknown }).memberFailures,
    'the old Member-level map has left the Host, so no read can be served by it').toBeUndefined()
})

/**
 * A Member can be blocked for several reasons at once. The row states every one of
 * them with its own slot, so an orphaned preset can no longer be the only reason a
 * person ever sees while a paused route is the thing that stopped the turn.
 */
describe('a row states every blocking reason it holds', () => {
  it('reports each stored slot once and keeps the single `diagnostic` as the first', async () => {
    const w = await world('multi-slot')
    const port = w.module()
    // A construction, not a discovered state: no real instance reached both of
    // these at once, and the ledger before and after this write is what a reader
    // has to compare if they doubt it.
    port.set(w.key, 'routePause', {
      class: 'route-admission-paused', detail: 'the frozen route\'s context capacity is unknown', code: 'CAPACITY_UNKNOWN',
    })
    port.set(w.key, 'compactionBudget', { class: 'runtime', detail: 'the tool-result prune failed on this address' })
    const row = w.row()
    expect(row.diagnostic?.class, 'the single field keeps the first reason in row order').toBe('route-admission-paused')
    expect(row.diagnostics?.map(entry => entry.slot), 'and the list carries both, each once')
      .toEqual(['routePause', 'compactionBudget'])
    const paused = row.diagnostics?.find(entry => entry.slot === 'routePause')
    expect(paused).toMatchObject({ memberId: w.memberId, workspaceId: w.key.workspaceId, origin: 'slot', code: 'CAPACITY_UNKNOWN' })
    // Clearing one reason leaves the other; the row is not a single-slot store.
    port.clear(w.key, 'routePause')
    const after = w.row()
    expect(after.diagnostic?.class).toBe('runtime')
    expect(after.diagnostics, 'one reason keeps exactly the shape it always had').toBeUndefined()
  })
})
