import { originSessionFor } from './helpers/member-session.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
vi.setConfig({ testTimeout: 60_000 })
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamAgentMember } from '../src/types/entities.ts'
import type { WakeRecyclePlan } from '../src/wake-recycle.ts'
import { bootMemberHarness, ScriptedAdapter, textResponse, requestId, type MemberBootResult } from './helpers/member-harness.ts'
import { agentTeamHostActor } from '../src/ledger.ts'

interface WakePlanning {
  planWakeForMember(member: AgentTeamAgentMember, agent: Agent | undefined): Promise<WakeRecyclePlan>
}

const planner = (boot: MemberBootResult): WakePlanning => boot.ctx.agentTeam as unknown as WakePlanning

/** The one durable Binding authority: the in-memory ledger is no longer a read or write path. */
const durableBindings = (boot: MemberBootResult) => {
  const ledger = boot.ctx.agentTeam['ledger']!
  const expected = (memberId: AgentTeamAgentMember['memberId'], workspaceId: WorkspaceId) => {
    const held = ledger.executionBindingOf(memberId, workspaceId)
    if (held === undefined) throw new Error(`the durable Binding must exist before a mid-read mutation`)
    return { actor: agentTeamHostActor(), memberId, workspaceId, expectedSessionId: held.currentSessionId, expectedGeneration: held.generation }
  }
  return {
    replace: (memberId: AgentTeamAgentMember['memberId'], workspaceId: WorkspaceId, sessionId: SessionId, id: string) =>
      ledger.replaceExecutionBinding({ ...expected(memberId, workspaceId), requestId: requestId(id), sessionId }),
    retire: (memberId: AgentTeamAgentMember['memberId'], workspaceId: WorkspaceId, id: string) =>
      ledger.retireExecutionBinding({ ...expected(memberId, workspaceId), requestId: requestId(id) }),
  }
}

async function activeMember(boot: MemberBootResult): Promise<AgentTeamAgentMember> {
  const added = await boot.ctx.agentTeam.addMember({
    requestId: requestId('wake-reader-add'), workspaceId: boot.workspaceId,
    handle: 'reader', description: 'Reads the wake plan', presetId: 'team-member', projectRefs: [],
  })
  return added.status.member
}

describe('Agent Team wake planning reads the origin Execution Binding', () => {
  const boots: Array<() => Promise<void>> = []
  afterEach(async () => {
    for (const dispose of boots.splice(0).reverse()) await dispose()
    vi.useRealTimers()
  })

  async function coldBoot(deadlineMs = 61 * 60_000): Promise<{ boot: MemberBootResult; member: AgentTeamAgentMember; sessionId: SessionId }> {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-20T08:00:00Z'))
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter)
    boots.push(() => boot.dispose())
    const member = await activeMember(boot)
    const agent = boot.ctx.agents.get(originSessionFor(boot.ctx.agentTeam, member) as SessionId)!
    adapter.enqueue(textResponse('First look done.'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Take a first look.' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    await vi.advanceTimersByTimeAsync(deadlineMs)
    return { boot, member, sessionId: originSessionFor(boot.ctx.agentTeam, member) as SessionId }
  }

  function gatedPlan(boot: MemberBootResult, member: AgentTeamAgentMember, sessionId: SessionId) {
    return async (during?: () => Promise<void>): Promise<{ plan: WakeRecyclePlan; entered: boolean }> => {
      const realOpen = boot.ctx.sessionPersistence.open.bind(boot.ctx.sessionPersistence)
      let release: (() => void) | undefined
      const held = new Promise<void>(resolve => { release = resolve })
      let entered: (() => void) | undefined
      const reached = new Promise<void>(resolve => { entered = resolve })
      let opened = false
      boot.ctx.sessionPersistence.open = async (id, access, options) => {
        if (id === sessionId) {
          opened = true
          entered?.()
          await held
        }
        return realOpen(id, access, options)
      }
      try {
        const pending = planner(boot).planWakeForMember(member, undefined)
        await reached
        await during?.()
        release?.()
        return { plan: await pending, entered: opened }
      } finally {
        boot.ctx.sessionPersistence.open = realOpen
      }
    }
  }

  it('prices the Session the Binding names, not the stale Member field', async () => {
    const { boot, member, sessionId } = await coldBoot()
    const binding = boot.ctx.agentTeam.executionBinding(member.memberId, boot.workspaceId)
    expect(binding?.currentSessionId).toBe(sessionId)
    boot.pressureState.bySession.set(sessionId, 130_000)

    const stale = { ...member, sessionId: SessionId('wrong-old-field') }
    const cold = await planner(boot).planWakeForMember(stale, undefined)
    expect(cold.action).toBe('recycle')
    expect(originSessionFor(boot.ctx.agentTeam, boot.ctx.agentTeam.members().find(entry => entry.member.memberId === member.memberId)!.member)).toBe(sessionId)

    boot.pressureState.bySession.set(sessionId, 40_000)
    const small = await planner(boot).planWakeForMember(stale, undefined)
    expect(small).toEqual({ action: 'resume', reason: 'context_below_threshold' })

    boot.pressureState.failFor.add(sessionId)
    const unpriced = await planner(boot).planWakeForMember(stale, undefined)
    expect(unpriced.action).toBe('measure-context')

    boot.pressureState.failFor.delete(sessionId)
    boot.pressureState.bySession.set(sessionId, 130_000)
    const restored = await planner(boot).planWakeForMember(member, undefined)
    expect(restored.action).toBe('recycle')
  })

  it('plans a live generation from the Binding and keeps a warm log on its own generation', async () => {
    const { boot, member, sessionId } = await coldBoot()
    const live = boot.ctx.agents.get(sessionId)!
    const staleLive = { ...member, sessionId: SessionId('wrong-old-field') }
    boot.pressureState.bySession.set(sessionId, 200_000)
    const coldHigh = await planner(boot).planWakeForMember(staleLive, live)
    expect(coldHigh.action).toBe('recycle')
    expect(coldHigh.action === 'recycle' ? coldHigh.contextTokens : undefined).toBe(200_000)

    boot.pressureState.bySession.set(sessionId, 40_000)
    const coldSmall = await planner(boot).planWakeForMember(staleLive, live)
    expect(coldSmall).toEqual({ action: 'resume', reason: 'context_below_threshold' })

    const warm = await coldBoot(10 * 60_000)
    warm.boot.pressureState.bySession.set(warm.sessionId, 200_000)
    const warmPlan = await planner(warm.boot).planWakeForMember({ ...warm.member } as never, undefined)
    expect(warmPlan).toEqual({ action: 'resume', reason: 'cache_possibly_warm' })
    const warmLive = await planner(warm.boot).planWakeForMember({ ...warm.member } as never, warm.boot.ctx.agents.get(warm.sessionId)!)
    expect(warmLive).toEqual({ action: 'resume', reason: 'cache_possibly_warm' })
  })

  it('keeps the generation when no active Binding can plan it', async () => {
    const { boot, member, sessionId } = await coldBoot()
    boot.pressureState.bySession.set(sessionId, 130_000)
    const foreignAgent = { id: SessionId('another-live-session') } as unknown as Agent
    const wrongAgent = await planner(boot).planWakeForMember(member, foreignAgent)
    expect(wrongAgent).toEqual({ action: 'resume', reason: 'facts_unavailable' })

    const elsewhere = { ...member, workspaceId: 'not-the-origin-workspace' as WorkspaceId }
    const noBinding = await planner(boot).planWakeForMember(elsewhere, undefined)
    expect(noBinding).toEqual({ action: 'resume', reason: 'facts_unavailable' })

    await durableBindings(boot).retire(member.memberId, boot.workspaceId, 'wake-reader-retire')
    const retired = await planner(boot).planWakeForMember(member, undefined)
    expect(retired).toEqual({ action: 'resume', reason: 'facts_unavailable' })

    expect(boot.ctx.agentTeam.members().filter(entry => entry.member.memberId === member.memberId)).toHaveLength(1)
    expect(boot.ctx.agentTeam.executionBinding(member.memberId, boot.workspaceId)?.state).toBe('retired')
    expect(boot.ctx.agents.get(sessionId)).toBeDefined()
  })

  it('drops the plan when the same Session is re-bound to a new generation during the read', async () => {
    const { boot, member, sessionId } = await coldBoot()
    boot.pressureState.bySession.set(sessionId, 130_000)
    const gated = gatedPlan(boot, member, sessionId)

    const unchanged = await gated()
    expect(unchanged.entered).toBe(true)
    expect(unchanged.plan.action).toBe('recycle')

    const generationOnly = await gated(async () => {
      await durableBindings(boot).replace(member.memberId, boot.workspaceId, sessionId, 'wake-reader-generation-only')
    })
    expect(generationOnly.entered).toBe(true)
    expect(generationOnly.plan).toEqual({ action: 'resume', reason: 'facts_unavailable' })
    expect(boot.ctx.agentTeam.executionBinding(member.memberId, boot.workspaceId)).toMatchObject({ currentSessionId: sessionId, generation: 2, state: 'active' })
  })

  it('drops the plan when the Binding moved to another Session during the read', async () => {
    const { boot, member, sessionId } = await coldBoot()
    boot.pressureState.bySession.set(sessionId, 130_000)
    const gated = gatedPlan(boot, member, sessionId)
    const successor = SessionId('agent-team-recycle-during-read')

    const moved = await gated(async () => {
      await durableBindings(boot).replace(member.memberId, boot.workspaceId, successor, 'wake-reader-moved-during-read')
    })
    expect(moved.entered).toBe(true)
    expect(moved.plan).toEqual({ action: 'resume', reason: 'facts_unavailable' })
    expect(boot.ctx.agentTeam.executionBinding(member.memberId, boot.workspaceId)).toMatchObject({ currentSessionId: successor, generation: 2, state: 'active' })
  })

  it('drops the plan when the Binding is retired during the read', async () => {
    const { boot, member, sessionId } = await coldBoot()
    boot.pressureState.bySession.set(sessionId, 130_000)
    const gated = gatedPlan(boot, member, sessionId)

    const stateOnly = await gated(async () => {
      await durableBindings(boot).retire(member.memberId, boot.workspaceId, 'wake-reader-retire-during-read')
    })
    expect(stateOnly.entered).toBe(true)
    expect(stateOnly.plan).toEqual({ action: 'resume', reason: 'facts_unavailable' })
    expect(boot.ctx.agentTeam.executionBinding(member.memberId, boot.workspaceId)).toMatchObject({ currentSessionId: sessionId, state: 'retired' })
  })

  it('seeds the origin Binding on the first legacy activation and never reseeds it', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-20T08:00:00Z'))
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter)
    boots.push(() => boot.dispose())

    const seeded = await activeMember(boot)
    const seededBinding = boot.ctx.agentTeam.executionBinding(seeded.memberId, boot.workspaceId)
    expect(seededBinding).toEqual({ memberId: seeded.memberId, workspaceId: boot.workspaceId, currentSessionId: originSessionFor(boot.ctx.agentTeam, seeded), generation: 1, state: 'active' })

    await boot.ctx.agentTeam.suspendMember({ requestId: requestId('wake-reader-suspend'), memberId: seeded.memberId })
    adapter.enqueue(textResponse('Resumed into the same generation.'))
    await boot.ctx.agentTeam.resumeMember({ requestId: requestId('wake-reader-resume'), memberId: seeded.memberId })
    expect(boot.ctx.agentTeam.executionBinding(seeded.memberId, boot.workspaceId)).toEqual(seededBinding)
  })
})
