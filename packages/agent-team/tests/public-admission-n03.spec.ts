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
import { bootMemberHarness, ScriptedAdapter, GatedAdapter, textResponse, requestId } from './helpers/member-boot.ts'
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
  const agent = boot.ctx.agents.get(member.status.member.sessionId)!
  await agent.whenIdle()
  return agent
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

      // Resume: the preserved carried user is admitted; the removed probe never is.
      adapter.enqueue(textResponse('p03 resume done'))
      const wake = new CandidateController('P03 resume wake body', 'p03-wake')
      wake.deliverFollowup(agent)
      await agent.whenIdle()
      expect(obs.reachedAdapter('P03 carried user body')).toBe(true)
      expect(obs.reachedAdapter('P03 own pending probe body')).toBe(false)
    } finally {
      await boot.dispose()
    }
  }, 60_000)
})

describe('N03 P04 — default cancel clears pending; carried user continues only via trusted re-establishment', () => {
  it('clears queued pending on default cancel, then carried user re-established from the original message is admitted ahead of the probe', async () => {
    const adapter = new GatedAdapter(1)
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
    try {
      const agent = await makeIdleMember(boot, adapter, 'p04-worker')
      const obs = new AdmissionObserver().install(boot.ctx, agent, adapter)
      const running = new CandidateController('P04 running turn body', 'p04-run')
      const carried = new CandidateController('P04 carried user body', 'p04-user')
      const probe = new CandidateController('P04 own pending probe body', 'p04-probe')

      running.deliverFollowup(agent)
      await adapter.started.promise
      carried.deliverFollowup(agent)
      probe.deliverFollowup(agent)
      await until(() => (obs.insertedIds().includes(carried.id) && obs.insertedIds().includes(probe.id) ? true : undefined))

      // Default cancel: aborts the active turn AND clears pending (not admission, not read).
      agent.cancel({ kind: 'user' })
      await agent.whenIdle()
      expect(obs.turnEndKinds()).toContain('aborted')
      const afterCancel = new Set([...agent.inbox.nextTurn.map(m => m.id), ...agent.inbox.nextStep.map(m => m.id)])
      expect(afterCancel.size).toBe(0) // default cancel really cleared it
      expect(obs.discardedIds()).toEqual(expect.arrayContaining([carried.id, probe.id]))

      // Trusted continuation: re-establish carried user from the ORIGINAL message, first.
      adapter.enqueue(textResponse('p04 carried done'))
      carried.deliverFollowup(agent)
      await agent.whenIdle()
      expect(obs.reachedAdapter('P04 carried user body')).toBe(true)
      // Only after the carried user completes do we deliver the probe (never leapfrogs).
      adapter.enqueue(textResponse('p04 probe done'))
      probe.deliverFollowup(agent)
      await agent.whenIdle()
      expect(obs.adapterRequestCount('P04 own pending probe body')).toBe(1)
      const reqs = adapter.requests
      const carriedIdx = reqs.findIndex(r => JSON.stringify(r).includes('P04 carried user body'))
      const probeIdx = reqs.findIndex(r => JSON.stringify(r).includes('P04 own pending probe body'))
      expect(carriedIdx).toBeGreaterThanOrEqual(0)
      expect(probeIdx).toBeGreaterThan(carriedIdx) // carried admitted first; probe only afterwards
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
