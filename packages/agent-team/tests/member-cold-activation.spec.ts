import { originSessionFor } from './helpers/member-session.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
// Slow CI machines (windows lane) can stretch multi-generation rollover
// chains past the default per-test budget. Every test here boots a real
// Host harness and waits on asynchronous session transitions, so both this
// per-test budget and the waitFor deadline below (kept equal) need headroom.
vi.setConfig({ testTimeout: 60_000 })
import AgentTeam from '../src/index.ts'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

import { SessionId } from '@deepseek-ai/dsh-session'

import { realHarness, ScriptedAdapter, textResponse, waitFor, waitForArchive, requestId } from './helpers/member-harness.ts'



describe('Agent Team cold-generation activation (ticket 05)', () => {
  it('starts a fresh generation at startup instead of resuming a cold, large Session', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-10-20T08:00:00Z'))
      const adapter = new ScriptedAdapter()
      const { ctx, workspaceId, pressureState, teamFiber } = await realHarness(adapter)
      const added = await ctx.agentTeam.addMember({ requestId: requestId('boot-wake-add'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', projectRefs: [] })
      const memberId = added.status.member.memberId
      const sessionId = originSessionFor(ctx.agentTeam, added.status.member)
      const agent = ctx.agents.get(sessionId)!
      adapter.enqueue(textResponse('First look done.'))
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Take a first look.' }], source: { kind: 'user' } }))
      await agent.whenIdle()

      pressureState.bySession.set(sessionId, 130_000)
      await vi.advanceTimersByTimeAsync(61 * 60_000)

      // A restart re-activates from the ledger binding alone: the stored log is
      // priced first, and a cold generation is never even resumed.
      await teamFiber.dispose()
      await ctx.plugin(AgentTeam)

      const successor = await vi.waitFor(() => {
        const current = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
        if (current === undefined || originSessionFor(ctx.agentTeam, current.member) === sessionId) throw new Error('swap not applied yet')
        return originSessionFor(ctx.agentTeam, current.member)
      }, { timeout: 20_000 })
      expect(ctx.agents.get(successor)).toBeDefined()
      expect(ctx.agents.get(sessionId)).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a cold Session that holds pending ordinary input instead of retiring it at startup', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-10-20T08:00:00Z'))
      const adapter = new ScriptedAdapter()
      const { ctx, workspaceId, pressureState, teamFiber } = await realHarness(adapter)
      const added = await ctx.agentTeam.addMember({ requestId: requestId('boot-pending-add'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', projectRefs: [] })
      const memberId = added.status.member.memberId
      const sessionId = originSessionFor(ctx.agentTeam, added.status.member)
      const agent = ctx.agents.get(sessionId)!
      adapter.enqueue(textResponse('First look done.'))
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Take a first look.' }], source: { kind: 'user' } }))
      await agent.whenIdle()

      pressureState.bySession.set(sessionId, 130_000)
      await vi.advanceTimersByTimeAsync(61 * 60_000)

      // The Host stops with one ordinary message still pending in the durable
      // inbox: the input was accepted, has no owning turn yet, and the swap must
      // not discard it. Written through the persistence seam so the log stays a
      // legal stored Session rather than a hand-built fixture.
      await teamFiber.dispose()
      const pending = createUserMessage({ content: [{ type: 'text', text: 'pending ordinary input across the restart' }], source: { kind: 'user' } })
      const handle = await ctx.sessionPersistence.open(sessionId, 'write')
      try {
        const stored = await handle.read()
        await handle.append([{
          type: 'agent/inbox/spliced', seq: stored.events.length, time: Date.now(),
          data: { target: 'next-turn', start: 0, removedCount: 0, inserted: [pending] },
        } as never])
        await handle.flush()
      } finally {
        await handle.close()
      }

      await ctx.plugin(AgentTeam)

      const resumed = await vi.waitFor(() => {
        const live = ctx.agents.get(sessionId)
        if (live === undefined) throw new Error('not reactivated yet')
        return live
      }, { timeout: 20_000 })
      // The pending input is the reason this cold, large Session was kept: a
      // generation holding accepted work is never swapped away from it.
      expect(originSessionFor(ctx.agentTeam, ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)!.member)).toBe(sessionId)
      expect(resumed.inbox.nextTurn.map(message => JSON.stringify(message.content))).toContain(JSON.stringify([{ type: 'text', text: 'pending ordinary input across the restart' }]))
      expect(ctx.agentTeam['ledger']!.lastTransitionForMember(memberId)).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('swaps a cold generation reached through resume, inside that request\'s own lifecycle chain', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-10-20T08:00:00Z'))
      const adapter = new ScriptedAdapter()
      const { ctx, workspaceId, pressureState } = await realHarness(adapter)
      const added = await ctx.agentTeam.addMember({ requestId: requestId('resume-wake-add'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', projectRefs: [] })
      const memberId = added.status.member.memberId
      const sessionId = originSessionFor(ctx.agentTeam, added.status.member)
      const agent = ctx.agents.get(sessionId)!
      adapter.enqueue(textResponse('First look done.'))
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Take a first look.' }], source: { kind: 'user' } }))
      await agent.whenIdle()

      pressureState.bySession.set(sessionId, 130_000)
      await vi.advanceTimersByTimeAsync(61 * 60_000)
      await ctx.agentTeam.suspendMember({ requestId: requestId('resume-wake-suspend'), memberId })
      adapter.enqueue(textResponse('Resumed into a fresh context.'))

      // Resume activates the stored, cold Session from inside its own lifecycle
      // chain; the swap that activation requests must run in that frame rather
      // than queue behind the operation awaiting it.
      const resumed = await ctx.agentTeam.resumeMember({ requestId: requestId('resume-wake'), memberId })
      const successor = await vi.waitFor(() => {
        const current = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
        if (current === undefined || originSessionFor(ctx.agentTeam, current.member) === sessionId) throw new Error('swap not applied yet')
        return originSessionFor(ctx.agentTeam, current.member)
      }, { timeout: 20_000 })
      expect(String(successor)).toMatch(/^agent-team-recycle-[0-9a-f]{64}$/)
      expect(ctx.agents.get(successor)).toBeDefined()
      await waitForArchive(ctx, sessionId)
      // The swap runs inside the request's own frame, so the address has already left the Session the resume
      // started from: the archived generation is no longer what the Member resolves to.
      expect(originSessionFor(ctx.agentTeam, resumed.status.member), 'the address left the archived Session').not.toBe(sessionId)
    } finally {
      vi.useRealTimers()
    }
  })

  it('resumes the stored Session at startup while the cache may still be warm', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-10-20T08:00:00Z'))
      const adapter = new ScriptedAdapter()
      const { ctx, workspaceId, pressureState, teamFiber } = await realHarness(adapter)
      const added = await ctx.agentTeam.addMember({ requestId: requestId('boot-warm-add'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', projectRefs: [] })
      const memberId = added.status.member.memberId
      const sessionId = originSessionFor(ctx.agentTeam, added.status.member)
      const agent = ctx.agents.get(sessionId)!
      adapter.enqueue(textResponse('First look done.'))
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Take a first look.' }], source: { kind: 'user' } }))
      await agent.whenIdle()

      pressureState.bySession.set(sessionId, 130_000)
      await vi.advanceTimersByTimeAsync(10 * 60_000)

      await teamFiber.dispose()
      await ctx.plugin(AgentTeam)

      await vi.waitFor(() => {
        const live = ctx.agents.get(sessionId)
        if (live === undefined) throw new Error('not reactivated yet')
      }, { timeout: 20_000 })
      expect(originSessionFor(ctx.agentTeam, ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)!.member)).toBe(sessionId)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports the recycle window as a rollover read from the binding, before the new Session is live', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-10-20T08:00:00Z'))
      const adapter = new ScriptedAdapter()
      const { ctx, workspaceId, pressureState } = await realHarness(adapter)
      const project = await ctx.agentTeam.createProject({ requestId: requestId('f5-window-project'), workspaceId, name: 'engineering', description: 'Engineering work' })
      const added = await ctx.agentTeam.addMember({ requestId: requestId('f5-window-add'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', projectRefs: [project.project.projectRef] })
      const memberId = added.status.member.memberId
      const sessionId = originSessionFor(ctx.agentTeam, added.status.member)
      const agent = ctx.agents.get(sessionId)!
      adapter.enqueue(textResponse('First look done.'))
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Take a first look.' }], source: { kind: 'user' } }))
      await agent.whenIdle()
      pressureState.bySession.set(sessionId, 130_000)
      await vi.advanceTimersByTimeAsync(61 * 60_000)

      // Sampling rides the commit event: the recycle receipt is dispatched
      // before the retired generation is disposed and dropped, so a read taken
      // here still finds the previous handle live under the successor row.
      const sampled: string[] = []
      const stopSampling = ctx.on('agent-team/committed', () => {
        const row = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
        if (row === undefined || originSessionFor(ctx.agentTeam, row.member) === sessionId) return
        sampled.push(`${row.availability}:${row.diagnostic?.class ?? 'none'}`)
      })
      try {
        adapter.enqueue(textResponse('Read the waking message in the fresh context.'))
        await ctx.agentTeam.startThread({ kind: 'discussion', requestId: requestId('f5-window-message'), workspaceId, projectRef: project.project.projectRef, body: '@builder Please pick this up now' })
        const successor = await vi.waitFor(() => {
          const current = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
          if (current === undefined || originSessionFor(ctx.agentTeam, current.member) === sessionId) throw new Error('swap not applied yet')
          return originSessionFor(ctx.agentTeam, current.member)
        }, { timeout: 20_000 })
        await waitForArchive(ctx, sessionId)
        await vi.waitFor(() => {
          const availability = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)?.availability
          if (availability !== 'active') throw new Error(`member not active yet: ${availability}`)
        }, { timeout: 20_000 })

        expect(sampled).toContain('unavailable:rollover')
        const settled = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)!
        expect(settled.availability).toBe('active')
        expect(ctx.agentTeam.executionBinding(memberId, workspaceId)?.currentSessionId).toBe(String(successor))
      } finally {
        stopSampling()
      }
    } finally {
      vi.useRealTimers()
    }
  })
})
