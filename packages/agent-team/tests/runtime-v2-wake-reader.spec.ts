import { afterEach, describe, expect, it, vi } from 'vitest'
vi.setConfig({ testTimeout: 60_000 })
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamAgentMember } from '../src/types/entities.ts'
import type { WakeRecyclePlan } from '../src/wake-recycle.ts'
import { bootMemberHarness, ScriptedAdapter, textResponse, requestId, type MemberBootResult } from './helpers/member-harness.ts'

interface WakePlanning {
  planWakeForMember(member: AgentTeamAgentMember, agent: Agent | undefined): Promise<WakeRecyclePlan>
}

const planner = (boot: MemberBootResult): WakePlanning => boot.ctx.agentTeam as unknown as WakePlanning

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
    const agent = boot.ctx.agents.get(member.sessionId as SessionId)!
    adapter.enqueue(textResponse('First look done.'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Take a first look.' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    await vi.advanceTimersByTimeAsync(deadlineMs)
    return { boot, member, sessionId: member.sessionId as SessionId }
  }

  it('prices the Session the Binding names, not the stale Member field', async () => {
    const { boot, member, sessionId } = await coldBoot()
    const binding = boot.ctx.agentTeam.executionBinding(member.memberId, boot.workspaceId)
    expect(binding?.currentSessionId).toBe(sessionId)
    boot.pressureState.bySession.set(sessionId, 130_000)

    const stale = { ...member, sessionId: SessionId('wrong-old-field') }
    const cold = await planner(boot).planWakeForMember(stale, undefined)
    expect(cold.action).toBe('recycle')
    expect(boot.ctx.agentTeam.members().find(entry => entry.member.memberId === member.memberId)?.member.sessionId).toBe(sessionId)

    boot.pressureState.bySession.set(sessionId, 40_000)
    const warm = await planner(boot).planWakeForMember(stale, undefined)
    expect(warm).toEqual({ action: 'resume', reason: 'context_below_threshold' })

    boot.pressureState.failFor.add(sessionId)
    const unpriced = await planner(boot).planWakeForMember(stale, undefined)
    expect(unpriced.action).toBe('measure-context')

    boot.pressureState.failFor.delete(sessionId)
    boot.pressureState.bySession.set(sessionId, 130_000)
    const restored = await planner(boot).planWakeForMember(member, undefined)
    expect(restored.action).toBe('recycle')
  })

  it('keeps the generation when no active Binding can plan it', async () => {
    const { boot, member, sessionId } = await coldBoot()
    boot.pressureState.bySession.set(sessionId, 130_000)
    const foreignAgent = { id: SessionId('another-live-session') } as unknown as Agent
    const wrongAgent = await planner(boot).planWakeForMember(member, foreignAgent)
    expect(wrongAgent).toEqual({ action: 'resume', reason: 'facts_unavailable' })

    const bindings = boot.ctx.agentTeam['executionBindings'] as unknown as {
      retire(request: { memberId: AgentTeamAgentMember['memberId']; workspaceId: WorkspaceId }): Promise<unknown>
    }
    await bindings.retire({ memberId: member.memberId, workspaceId: boot.workspaceId })
    const retired = await planner(boot).planWakeForMember(member, undefined)
    expect(retired).toEqual({ action: 'resume', reason: 'facts_unavailable' })

    expect(boot.ctx.agentTeam.members().filter(entry => entry.member.memberId === member.memberId)).toHaveLength(1)
    expect(boot.ctx.agentTeam.executionBinding(member.memberId, boot.workspaceId)?.state).toBe('retired')
    expect(boot.ctx.agents.get(sessionId)).toBeDefined()
  })

  it('drops the plan when the Binding moves on during the stored read', async () => {
    const { boot, member, sessionId } = await coldBoot()
    boot.pressureState.bySession.set(sessionId, 130_000)
    const realOpen = boot.ctx.sessionPersistence.open.bind(boot.ctx.sessionPersistence)
    let release: (() => void) | undefined
    const held = new Promise<void>(resolve => { release = resolve })
    let entered: (() => void) | undefined
    const reached = new Promise<void>(resolve => { entered = resolve })
    let gated = false
    boot.ctx.sessionPersistence.open = async (id, access, options) => {
      if (gated && id === sessionId) {
        entered?.()
        await held
      }
      return realOpen(id, access, options)
    }

    gated = true
    const pending = planner(boot).planWakeForMember(member, undefined)
    await reached
    const successor = SessionId('agent-team-recycle-during-read')
    await boot.ctx.agentTeam['executionBindings'].replace({ memberId: member.memberId, workspaceId: boot.workspaceId, sessionId: successor })
    release?.()
    expect(await pending).toEqual({ action: 'resume', reason: 'facts_unavailable' })

    gated = false
    await boot.ctx.agentTeam['executionBindings'].replace({ memberId: member.memberId, workspaceId: boot.workspaceId, sessionId: sessionId })
    const steady = await planner(boot).planWakeForMember(member, undefined)
    expect(steady.action).toBe('recycle')
  })

  it('seeds the origin Binding on the first legacy activation and never reseeds it', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-20T08:00:00Z'))
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter)
    boots.push(() => boot.dispose())

    const seeded = await activeMember(boot)
    const seededBinding = boot.ctx.agentTeam.executionBinding(seeded.memberId, boot.workspaceId)
    expect(seededBinding).toEqual({ memberId: seeded.memberId, workspaceId: boot.workspaceId, currentSessionId: seeded.memberId === undefined ? undefined : seeded.sessionId, generation: 1, state: 'active' })

    await boot.ctx.agentTeam.suspendMember({ requestId: requestId('wake-reader-suspend'), memberId: seeded.memberId })
    adapter.enqueue(textResponse('Resumed into the same generation.'))
    await boot.ctx.agentTeam.resumeMember({ requestId: requestId('wake-reader-resume'), memberId: seeded.memberId })
    expect(boot.ctx.agentTeam.executionBinding(seeded.memberId, boot.workspaceId)).toEqual(seededBinding)

  })
})
