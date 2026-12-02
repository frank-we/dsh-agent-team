import { originSessionFor } from './helpers/member-session.ts'
/**
 * N03 — maintenance & cancel must not let ordinary candidates preempt user work.
 *
 * Public-only verification over the real assembly (Loader, AgentLoop, Session,
 * Team preset, deterministic Adapter). It reuses N01/N02's runner-neutral boot
 * and proves what the PUBLIC Agent Interface can express; it does NOT implement
 * production ordinary-suppression and does NOT fabricate Team markers.
 *
 * Matrix (ticket §2): P01 maintenance normal release, P02 new-work competition,
 * P03 keepInbox cancel, P04 default cancel, P05 non-completed turn ends, P06
 * timely does not cancel in-flight request, P07 independent waiters + unload.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import { SessionId } from '@deepseek-ai/dsh-session'
import { bootMemberHarness, ScriptedAdapter, GatedAdapter, textResponse, toolCallResponse, requestId } from './helpers/member-boot.ts'
import {
  AdmissionObserver,
  CandidateController,
  startHoldableMaintenance,
  maxTokensResponse,
  until,
  type Agent,
} from './helpers/n03-admission.ts'

afterEach(() => { /* boot dispose awaited per test */ })

async function makeIdleMember(boot: Awaited<ReturnType<typeof bootMemberHarness>>, adapter: ScriptedAdapter, handle: string): Promise<Agent> {
  const project = await boot.ctx.agentTeam.createProject({ requestId: requestId(`${handle}-project`), workspaceId: boot.workspaceId, name: `N03 ${handle}`, description: 'admission' })
  const member = await boot.ctx.agentTeam.addMember({ requestId: requestId(`${handle}-member`), workspaceId: boot.workspaceId, handle, description: 'n03', presetId: 'team-member', projectRefs: [project.project.projectRef] })
  const agent = boot.ctx.agents.get(originSessionFor(boot.ctx.agentTeam, member.status.member))!
  await agent.whenIdle()
  return agent
}

/**
 * Install a real, holdable tool on one public Agent. The team-member preset
 * surfaces only non-blocking Team tools, so a holdable tool is exercised on a
 * plain public AgentLoop agent under the same public Interface. The tool honours
 * `exec.signal` exactly like a cooperative real tool: an abort rejects the body
 * so the loop records a cancellation instead of pinning the disposer.
 */
function installHoldableTool(agent: Agent) {
  const started = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  let signal: AbortSignal | undefined
  let finished = false
  const dispose = agent.ctx.tools.register(defineContentToolFixture({
    name: 'hold_tool', description: 'holds until released or aborted', parameters: {},
    execute: async (_args, exec) => {
      signal = exec.signal
      started.resolve()
      const aborted = new Promise<'abort'>(resolve => {
        if (exec.signal.aborted) { resolve('abort'); return }
        exec.signal.addEventListener('abort', () => resolve('abort'), { once: true })
      })
      const outcome = await Promise.race([gate.promise.then(() => 'release' as const), aborted])
      if (outcome === 'abort') exec.signal.throwIfAborted()
      finished = true
      return [{ type: 'text', text: 'hold_tool done' }]
    },
  }))
  return { started: started.promise, release: () => gate.resolve(), signal: () => signal, finished: () => finished, dispose }
}

describe('N03 P01 — maintenance normal release: ordinary candidate waits, not armed by maintenance', () => {
  it('holds the true idle phase, keeps the candidate out of the inbox, and delivers it only after release when no user work appeared', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
    try {
      const agent = await makeIdleMember(boot, adapter, 'p01-worker')
      const obs = new AdmissionObserver().install(boot.ctx, agent, adapter)
      const candidate = new CandidateController('P01 ordinary candidate body', 'p01')

      const maintenance = startHoldableMaintenance(agent)
      await maintenance.started
      // Real maintenance holds the true idle phase: public status stays idle.
      expect(agent.status).toBe('idle')
      // The candidate is retained EXTERNALLY (revocable controller) — never enqueued.
      expect(agent.inbox.nextTurn.length + agent.inbox.nextStep.length).toBe(0)
      expect(obs.insertedIds()).toEqual([])
      expect(obs.reachedAdapter('P01 ordinary candidate body')).toBe(false)

      // Release; the maintenance itself must not arm a turn or a candidate.
      maintenance.release()
      expect((await maintenance.settled).ok).toBe(true)
      await agent.whenIdle()
      expect(obs.turnEndKinds()).toEqual([]) // no turn was armed by maintenance
      expect(obs.reachedAdapter('P01 ordinary candidate body')).toBe(false)

      // Re-verify: no new user work → deliver the candidate exactly once.
      adapter.enqueue(textResponse('p01 done'))
      candidate.deliverFollowup(agent)
      await agent.whenIdle()
      expect(candidate.deliveryCount).toBe(1)
      expect(obs.adapterRequestCount('P01 ordinary candidate body')).toBe(1)
      expect(obs.turnEndKinds()).toContain('completed')
    } finally {
      await boot.dispose()
    }
  }, 60_000)
})

describe('N03 P02 — new work competition: user work wins, ordinary candidate does not insert its turn', () => {
  it('queues real user work behind maintenance hold and admits it first; the candidate is delivered only after the user turn completes', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
    try {
      const agent = await makeIdleMember(boot, adapter, 'p02-worker')
      const obs = new AdmissionObserver().install(boot.ctx, agent, adapter)
      const candidate = new CandidateController('P02 ordinary candidate body', 'p02')

      const maintenance = startHoldableMaintenance(agent)
      await maintenance.started

      // Submit REAL user work while maintenance still holds: it is queued, not run.
      adapter.enqueue(textResponse('user work done'))
      const user = new CandidateController('P02 real user work body', 'p02-user')
      user.deliverFollowup(agent)
      await until(() => (obs.insertedIds().includes(user.id) ? true : undefined))
      expect(agent.status).toBe('idle') // still maintenance, user work only queued
      expect(obs.claimedIds()).toEqual([])
      expect(obs.reachedAdapter('P02 real user work body')).toBe(false)

      // Release: the latched wake admits the user work first, into a real Adapter.
      maintenance.release()
      await maintenance.settled
      await agent.whenIdle()
      expect(obs.reachedAdapter('P02 real user work body')).toBe(true)
      expect(obs.turnEndKinds()).toContain('completed')
      // The candidate is still not delivered, so it cannot insert the user's turn.
      expect(candidate.deliveryCount).toBe(0)
      const firstAdapterBody = JSON.stringify((adapter.requests[0] ?? {}))
      expect(firstAdapterBody).toContain('P02 real user work body')
      expect(firstAdapterBody).not.toContain('P02 ordinary candidate body')

      // Only AFTER the user turn completes do we deliver the candidate once.
      const userCompletedAt = obs.facts.filter(f => f.type === 'turn-end' && f.turnEndKind === 'completed').length
      expect(userCompletedAt).toBeGreaterThanOrEqual(1)
      adapter.enqueue(textResponse('candidate done'))
      candidate.deliverFollowup(agent)
      await agent.whenIdle()
      expect(candidate.deliveryCount).toBe(1)
      expect(obs.adapterRequestCount('P02 ordinary candidate body')).toBe(1)
      // The candidate's request came after the user's completed turn.
      expect(obs.completedCount()).toBeGreaterThanOrEqual(2)
    } finally {
      await boot.dispose()
    }
  }, 60_000)

  it('a real user work item submitted between maintenance settle and candidate delivery still wins', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
    try {
      const agent = await makeIdleMember(boot, adapter, 'p02b-worker')
      const obs = new AdmissionObserver().install(boot.ctx, agent, adapter)
      const candidate = new CandidateController('P02b ordinary candidate body', 'p02b')

      const maintenance = startHoldableMaintenance(agent)
      await maintenance.started
      maintenance.release()
      await maintenance.settled
      await agent.whenIdle()

      // Between settle and candidate delivery, real user work arrives → it must win.
      adapter.enqueue(textResponse('late user done'))
      const lateUser = new CandidateController('P02b late user work body', 'p02b-user')
      lateUser.deliverFollowup(agent)
      await until(() => (obs.reachedAdapter('P02b late user work body') ? true : undefined))
      await agent.whenIdle()
      expect(obs.reachedAdapter('P02b late user work body')).toBe(true)
      expect(candidate.deliveryCount).toBe(0) // candidate held back by re-verification
      expect(JSON.stringify(adapter.requests[0] ?? {})).not.toContain('P02b ordinary candidate body')
    } finally {
      await boot.dispose()
    }
  }, 60_000)
})

describe('N03 P03 — keepInbox cancel aborts active but preserves pending; notifier removes only its own', () => {
  it('aborts the in-flight turn, keeps carried user + probe, and the probe is removed by id while the user survives', async () => {
    const adapter = new GatedAdapter(1)
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
    try {
      const agent = await makeIdleMember(boot, adapter, 'p03-worker')
      const obs = new AdmissionObserver().install(boot.ctx, agent, adapter)
      const running = new CandidateController('P03 running turn body', 'p03-run')
      const carried = new CandidateController('P03 carried user body', 'p03-user')
      const probe = new CandidateController('P03 own pending probe body', 'p03-probe')

      running.deliverFollowup(agent)
      await adapter.started.promise // a real turn is in-flight at the Adapter
      carried.deliverFollowup(agent) // carried user queued for later
      probe.deliverFollowup(agent) // the notifier's own pending probe, also queued
      await until(() => (obs.insertedIds().includes(carried.id) && obs.insertedIds().includes(probe.id) ? true : undefined))

      // External lifecycle/user cancel with keepInbox: real abort, pending preserved.
      agent.cancel({ kind: 'user' }, { keepInbox: true })
      await agent.whenIdle()
      expect(obs.turnEndKinds()).toContain('aborted')
      const pending = new Set([...agent.inbox.nextTurn.map(m => m.id), ...agent.inbox.nextStep.map(m => m.id)])
      expect(pending.has(carried.id)).toBe(true)
      expect(pending.has(probe.id)).toBe(true)

      // The notifier removes ONLY its own pending probe — never the user's.
      expect(agent.inbox.remove(probe.id)).toBe(true)
      const after = new Set([...agent.inbox.nextTurn.map(m => m.id), ...agent.inbox.nextStep.map(m => m.id)])
      expect(after.has(probe.id)).toBe(false)
      expect(after.has(carried.id)).toBe(true)

      // §18: the cancelled in-flight request had already reached the adapter, so
      // its outcome is unprovable and the Member's new normal stops rather than
      // resuming over it. The preserved carried user keeps its identity in the
      // pending set — nothing was dropped to make room — and the removed probe
      // never returns. (The pre-M05 expectation here was "the preserved carried
      // user is admitted on resume"; that resume-and-send layer is what §18.3
      // voids, and the input, notification and identity assertions above are the
      // layers that stand.)
      const memberId = boot.ctx.agentTeam.members().find(status => originSessionFor(boot.ctx.agentTeam, status.member) === agent.session.id)!.member.memberId
      adapter.enqueue(textResponse('p03 resume done'))
      const wake = new CandidateController('P03 resume wake body', 'p03-wake')
      wake.deliverFollowup(agent)
      await agent.whenIdle()
      expect(obs.reachedAdapter('P03 carried user body')).toBe(false)
      expect(obs.reachedAdapter('P03 own pending probe body')).toBe(false)
      expect(obs.reachedAdapter('P03 resume wake body')).toBe(false)
      expect(boot.ctx.agentTeam.memberModelTarget({ memberId, workspaceId: boot.workspaceId }).application.kind).toBe('paused')
      // Every identity the cancel preserved is still the pending one — the
      // carried user's and the wake's own — and only the removed probe is gone.
      const kept = new Set([...agent.inbox.nextTurn.map(m => m.id), ...agent.inbox.nextStep.map(m => m.id)])
      expect(kept.has(carried.id)).toBe(true)
      expect(kept.has(wake.id)).toBe(true)
      expect(kept.has(probe.id)).toBe(false)
    } finally {
      await boot.dispose()
    }
  }, 60_000)
})

describe('N03 P04 — default cancel clears pending; admitted carried user survives in the original Session', () => {
  it('clears the pending probe on default cancel while the in-flight carried user (already a Session user/message) persists, and continuation resumes from that original Session ahead of the probe', async () => {
    const adapter = new GatedAdapter(1)
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
    try {
      const agent = await makeIdleMember(boot, adapter, 'p04-worker')
      const obs = new AdmissionObserver().install(boot.ctx, agent, adapter)
      // carried = the in-flight user message that started the active turn, so it
      // is genuinely admitted to the Session before any cancel — an original
      // Session basis, never an oracle re-seed.
      const carried = new CandidateController('P04 carried user body', 'p04-user')
      const probe = new CandidateController('P04 own pending probe body', 'p04-probe')

      carried.deliverFollowup(agent)
      await adapter.started.promise // the carried user turn is in flight/admitted
      // Original Session basis exists at cancel time: the carried user is a user/message.
      expect(agent.session.deriveMessages().some(m => JSON.stringify(m).includes('P04 carried user body'))).toBe(true)
      probe.deliverFollowup(agent) // the notifier's own pending probe, queued
      await until(() => (obs.insertedIds().includes(probe.id) ? true : undefined))

      // Default cancel: aborts the active turn AND clears the pending probe.
      agent.cancel({ kind: 'user' })
      await agent.whenIdle()
      expect(obs.turnEndKinds()).toContain('aborted')
      const afterCancel = new Set([...agent.inbox.nextTurn.map(m => m.id), ...agent.inbox.nextStep.map(m => m.id)])
      expect(afterCancel.size).toBe(0) // default cancel really cleared pending
      expect(obs.discardedIds()).toContain(probe.id)
      // Clearing the queue is not admission and not read: the probe was never a
      // user/message and never reached the Adapter; the carried user is intact.
      expect(agent.session.deriveMessages().some(m => JSON.stringify(m).includes('P04 own pending probe body'))).toBe(false)
      expect(obs.adapterRequestCount('P04 own pending probe body')).toBe(0)
      expect(agent.session.deriveMessages().some(m => JSON.stringify(m).includes('P04 carried user body'))).toBe(true)

      // §18: the cancelled in-flight request had already reached the adapter, so
      // the Member's next normal stops instead of resuming from the original
      // Session — the "trusted continuation resumes from the original Session"
      // layer is what §18.3 voids. Everything it was built on still stands and is
      // asserted above: the original Session basis (the carried user is a durable
      // user/message), the default cancel clearing the pending probe, the probe
      // never admitted and never reaching the adapter.
      const memberId = boot.ctx.agentTeam.members().find(status => originSessionFor(boot.ctx.agentTeam, status.member) === agent.session.id)!.member.memberId
      adapter.enqueue(textResponse('p04 continuation done'))
      const continuation = new CandidateController('P04 continuation body', 'p04-cont')
      continuation.deliverFollowup(agent)
      await agent.whenIdle()
      // No new model call of any kind: neither the continuation nor the probe.
      expect(obs.adapterRequestCount('P04 continuation body')).toBe(0)
      expect(obs.adapterRequestCount('P04 own pending probe body')).toBe(0)
      expect(boot.ctx.agentTeam.memberModelTarget({ memberId, workspaceId: boot.workspaceId }).application.kind).toBe('paused')
      // The original Session basis is untouched by the stop: the carried user is
      // still the durable user/message it was at cancel time.
      expect(agent.session.deriveMessages().some(m => JSON.stringify(m).includes('P04 carried user body'))).toBe(true)
      // The continuation input is kept as pending, under its own identity: the
      // stop consumed nothing to make room.
      const keptAfterStop = new Set([...agent.inbox.nextTurn.map(m => m.id), ...agent.inbox.nextStep.map(m => m.id)])
      expect(keptAfterStop.has(continuation.id)).toBe(true)
    } finally {
      await boot.dispose()
    }
  }, 60_000)

  it('rebuilds the carried-then-continuation order through an ordinary normal, with no Team gate in the way', async () => {
    // The positive that makes the P04 order assertions about input order rather
    // than about the Team gate: one ordinary Session — no Team Member, no route
    // admission — carries a user message, cancels by default, and continues,
    // keeping the carried message first and the probe absent.
    const adapter = new GatedAdapter(1)
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
    try {
      const ordinary = (await boot.ctx.agents.create({ sessionId: SessionId('p04-ordinary-order'), agentOptions: { provider: 'mock', model: 'mock' } })).agent
      const carried = new CandidateController('P04 ordinary carried body', 'p04-ordinary-user')
      const probe = new CandidateController('P04 ordinary probe body', 'p04-ordinary-probe')
      carried.deliverFollowup(ordinary)
      await adapter.started.promise // the carried turn is really in flight
      expect(ordinary.session.deriveMessages().some(m => JSON.stringify(m).includes('P04 ordinary carried body'))).toBe(true)
      probe.deliverFollowup(ordinary)
      await until(() => (new Set([...ordinary.inbox.nextTurn.map(m => m.id), ...ordinary.inbox.nextStep.map(m => m.id)]).has(probe.id) ? true : undefined))
      ordinary.cancel({ kind: 'user' })
      await ordinary.whenIdle()
      const afterCancel = new Set([...ordinary.inbox.nextTurn.map(m => m.id), ...ordinary.inbox.nextStep.map(m => m.id)])
      expect(afterCancel.size).toBe(0)
      // The ordinary Session really sends after a default cancel: the order the
      // P04 assertions describe is ordinary input order, not a gate's behaviour.
      adapter.enqueue(textResponse('p04 ordinary continuation answer'))
      const continuation = new CandidateController('P04 ordinary continuation body', 'p04-ordinary-cont')
      continuation.deliverFollowup(ordinary)
      await ordinary.whenIdle()
      const last = JSON.stringify(adapter.requests.at(-1) ?? {})
      expect(last).toContain('P04 ordinary carried body')
      expect(last).toContain('P04 ordinary continuation body')
      expect(last).not.toContain('P04 ordinary probe body')
      expect(last.indexOf('P04 ordinary carried body')).toBeGreaterThanOrEqual(0)
      expect(last.indexOf('P04 ordinary continuation body')).toBeGreaterThan(last.indexOf('P04 ordinary carried body'))
    } finally {
      await boot.dispose()
    }
  }, 60_000)
})

describe('N03 P05 — non-completed turn ends never arm or release the ordinary candidate', () => {
  async function classify(kind: 'completed' | 'error' | 'blocked' | 'aborted' | 'max-tokens'): Promise<{ turnEnd: string[]; candidateDelivered: boolean; candidateReached: boolean }> {
    const gated = kind === 'aborted'
    const adapter = gated ? new GatedAdapter(1) : new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
    try {
      const agent = await makeIdleMember(boot, adapter, `p05-${kind}`)
      const obs = new AdmissionObserver().install(boot.ctx, agent, adapter)
      const candidate = new CandidateController(`P05 candidate for ${kind}`, `p05-${kind}`)
      if (kind === 'error') (adapter as ScriptedAdapter).failWith = new Error('p05 forced error')
      if (kind === 'blocked') {
        boot.ctx.on('agent/pre-step', async (_p, next) => ({ kind: 'reject' as const }))
      }
      if (kind === 'max-tokens') (adapter as ScriptedAdapter).enqueue(maxTokensResponse('cap'))
      if (kind === 'completed') (adapter as ScriptedAdapter).enqueue(textResponse('p05 work done'))
      const work = new CandidateController(`P05 work ${kind}`, `p05-${kind}-work`)
      work.deliverFollowup(agent)
      if (gated) {
        await (adapter as GatedAdapter).started.promise
        agent.cancel({ kind: 'user' })
      }
      await agent.whenIdle()
      const turnEnd = obs.turnEndKinds()
      // The test policy: only a real `completed` may release the candidate.
      const releaseOn = turnEnd.includes('completed')
      if (releaseOn) {
        adapter.enqueue(textResponse('released'))
        candidate.deliverFollowup(agent)
        await agent.whenIdle()
      }
      return { turnEnd, candidateDelivered: candidate.deliveryCount > 0, candidateReached: obs.reachedAdapter(`P05 candidate for ${kind}`) }
    } finally {
      await boot.dispose()
    }
  }

  it('classifies each real turn/end kind and releases the candidate only on completed', async () => {
    const completed = await classify('completed')
    expect(completed.turnEnd).toContain('completed')
    expect(completed.candidateReached).toBe(true)

    const error = await classify('error')
    expect(error.turnEnd).toContain('error')
    expect(error.candidateDelivered).toBe(false)

    const blocked = await classify('blocked')
    expect(blocked.turnEnd).toContain('blocked')
    expect(blocked.candidateDelivered).toBe(false)

    const aborted = await classify('aborted')
    expect(aborted.turnEnd).toContain('aborted')
    expect(aborted.candidateDelivered).toBe(false)

    const maxTokens = await classify('max-tokens')
    expect(maxTokens.turnEnd).toContain('max-tokens')
    expect(maxTokens.candidateDelivered).toBe(false)
  }, 120_000)
})

describe('N03 P06 — a timely probe does not cancel an in-flight request', () => {
  it('submitting a timely next-step probe while the request is held does not abort it; the original turn completes', async () => {
    const adapter = new GatedAdapter(1)
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
    try {
      const agent = await makeIdleMember(boot, adapter, 'p06-worker')
      const obs = new AdmissionObserver().install(boot.ctx, agent, adapter)
      const running = new CandidateController('P06 running request body', 'p06-run')
      const probe = new CandidateController('P06 timely probe body', 'p06-probe')

      running.deliverFollowup(agent)
      await adapter.started.promise // the request is genuinely in-flight/held
      probe.deliverSend(agent, 'next-step', true) // a timely delivery attempt while the request holds
      // The in-flight request must NOT be aborted by the timely probe.
      expect(agent.status).toBe('running')
      expect(obs.turnEndKinds()).not.toContain('aborted')

      adapter.enqueue(textResponse('P06 probe handled')) // response for the probe's next-step
      adapter.release.resolve() // let the original request finish normally
      await agent.whenIdle()
      expect(obs.turnEndKinds()).toContain('completed') // original completed, never aborted
      expect(obs.reachedAdapter('P06 running request body')).toBe(true)
      // The timely probe is consumed at the next available pre-step, not lost and not canceling.
      expect(obs.reachedAdapter('P06 timely probe body')).toBe(true)
    } finally {
      await boot.dispose()
    }
  }, 60_000)
})

describe('N03 P07 — independent waiters across members; unload releases an unsettled maintenance wait', () => {
  it('member B completes while member A holds maintenance; disposing the host releases A and the stale release delivers nothing', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
    let disposed = false
    try {
      const agentA = await makeIdleMember(boot, adapter, 'p07a-worker')
      const agentB = await makeIdleMember(boot, adapter, 'p07b-worker')
      const obsB = new AdmissionObserver().install(boot.ctx, agentB, adapter)

      const maintenanceA = startHoldableMaintenance(agentA)
      await maintenanceA.started

      // B's real work completes while A's maintenance wait is still unsettled.
      adapter.enqueue(textResponse('B done'))
      const bwork = new CandidateController('P07 B work body', 'p07b-work')
      bwork.deliverFollowup(agentB)
      await agentB.whenIdle()
      expect(obsB.reachedAdapter('P07 B work body')).toBe(true)
      expect(obsB.turnEndKinds()).toContain('completed')
      // A is still holding, not blocked by B.
      expect(agentA.status).toBe('idle')
      expect(maintenanceA.wasAborted()).toBe(false)

      // Real host/plugin unload: disposing the composition releases A's unsettled wait.
      const reqCountBefore = adapter.requests.length
      disposed = true
      const disposing = boot.dispose()
      const settledA = await maintenanceA.settled
      expect(settledA.ok).toBe(false) // the wait was released by disposal, not fulfilled
      expect(maintenanceA.wasAborted()).toBe(true)
      // A stale release after unload delivers nothing (no new Adapter request).
      maintenanceA.release()
      await disposing
      expect(adapter.requests.length).toBe(reqCountBefore)
    } finally {
      if (!disposed) await boot.dispose()
    }
  }, 60_000)
})

describe('N03 P06 (tool journey) — a timely probe does not cancel an in-flight tool', () => {
  it('keeps the tool signal un-aborted, lets the tool finish, and consumes the probe at the next pre-step', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
    const ordinary = await boot.ctx.agents.create({ sessionId: SessionId('p06-tool-timely'), agentOptions: { provider: 'mock', model: 'mock' } })
    const agent = ordinary.agent
    const tool = installHoldableTool(agent)
    try {
      const obs = new AdmissionObserver().install(boot.ctx, agent, adapter)
      const work = new CandidateController('P06 tool work body', 'p06-tool')
      const probe = new CandidateController('P06 tool timely probe body', 'p06-tool-probe')
      adapter.enqueue(toolCallResponse('p06-tool-call', 'hold_tool', {}))
      work.deliverFollowup(agent)
      await tool.started // the tool is genuinely executing / holding
      expect(agent.status).toBe('running')
      probe.deliverSend(agent, 'next-step', true) // a timely delivery attempt while the tool holds
      // The tool's own signal must NOT be aborted by the notification.
      expect(tool.signal()?.aborted).toBe(false)
      expect(obs.turnEndKinds()).not.toContain('aborted')

      adapter.enqueue(textResponse('P06 tool turn done'))
      tool.release() // let the tool finish normally
      await agent.whenIdle()
      expect(tool.finished()).toBe(true) // the tool completed
      expect(obs.turnEndKinds()).toContain('completed')
      expect(obs.reachedAdapter('P06 tool work body')).toBe(true)
      expect(obs.reachedAdapter('P06 tool timely probe body')).toBe(true) // probe consumed at the next pre-step
    } finally {
      tool.dispose()
      await ordinary.dispose()
      await boot.dispose()
    }
  }, 60_000)
})

describe('N03 P06 (tool journey) — cancel during a tool hold preserves carried order', () => {
  it('aborts the in-flight tool with keepInbox, keeps carried user + probe, and the carried user resumes ahead of the probe', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
    const ordinary = await boot.ctx.agents.create({ sessionId: SessionId('p06-tool-cancel'), agentOptions: { provider: 'mock', model: 'mock' } })
    const agent = ordinary.agent
    const tool = installHoldableTool(agent)
    try {
      const obs = new AdmissionObserver().install(boot.ctx, agent, adapter)
      const work = new CandidateController('P06c tool work body', 'p06c')
      const carried = new CandidateController('P06c carried user body', 'p06c-user')
      const probe = new CandidateController('P06c own probe body', 'p06c-probe')
      adapter.enqueue(toolCallResponse('p06c-call', 'hold_tool', {}))
      work.deliverFollowup(agent) // starts the turn and holds inside the tool
      await tool.started
      carried.deliverFollowup(agent) // genuine queued user continuation
      probe.deliverFollowup(agent) // the notifier's own pending probe
      await until(() => (obs.insertedIds().includes(carried.id) && obs.insertedIds().includes(probe.id) ? true : undefined))

      agent.cancel({ kind: 'user' }, { keepInbox: true })
      await agent.whenIdle()
      expect(obs.turnEndKinds()).toContain('aborted')
      expect(tool.signal()?.aborted).toBe(true) // cancel aborts the in-flight tool's signal
      const pending = new Set([...agent.inbox.nextTurn.map(m => m.id), ...agent.inbox.nextStep.map(m => m.id)])
      expect(pending.has(carried.id)).toBe(true)
      expect(pending.has(probe.id)).toBe(true)

      // The notifier removes only its own pending by id.
      expect(agent.inbox.remove(probe.id)).toBe(true)
      const after = new Set([...agent.inbox.nextTurn.map(m => m.id), ...agent.inbox.nextStep.map(m => m.id)])
      expect(after.has(probe.id)).toBe(false)
      expect(after.has(carried.id)).toBe(true)

      // Resume: the carried user is admitted; the removed probe never is.
      adapter.enqueue(textResponse('P06c resume'))
      const wake = new CandidateController('P06c wake body', 'p06c-wake')
      wake.deliverFollowup(agent)
      await agent.whenIdle()
      expect(obs.reachedAdapter('P06c carried user body')).toBe(true)
      expect(obs.reachedAdapter('P06c own probe body')).toBe(false)
    } finally {
      tool.dispose()
      await ordinary.dispose()
      await boot.dispose()
    }
  }, 60_000)
})
