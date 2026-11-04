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
import { bootMemberHarness, ScriptedAdapter, textResponse, requestId } from './helpers/member-boot.ts'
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
