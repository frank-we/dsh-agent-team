/**
 * Card ① cells (Q1–Q4) for the memory-host qualification adapter over a real Host.
 *
 * The adapter's whole job is to answer from the Host store at call time, so every cell here drives a
 * real `addMember` Agent against the real ledger rather than a stand-in: a cached `current` would still
 * pass a stubbed port, and that is exactly the failure these cells exist to catch.
 */
import { describe, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { memoryPluginWorld } from './helpers/memory-plugin-world.ts'
import { requestId } from './helpers/member-boot.ts'
import { agentTeamHostActor } from '../src/ledger.ts'
import { HostMemoryQualification } from '../src/memory-host/qualification.ts'

describe('memory-host qualification: exact Agent to Team memory target', () => {
  it('Q1: a qualified Agent gets every target field, all derived from the Host store', async () => {
    const world = await memoryPluginWorld()
    try {
      const host = world.boot.ctx.agentTeam
      const port = new HostMemoryQualification(world.boot.ctx, { submissionTool: 'team_memory' })
      const member = host.memberForAgent(world.agentA)
      expect(member, 'Q1: the world Agent is a real Member').toBeDefined()
      const binding = host.executionBinding(member!.memberId, member!.workspaceId)
      expect(binding, 'Q1: the Member holds a live Binding').toBeDefined()

      const target = port.qualify(world.agentA)
      expect(target, 'Q1: a qualified Agent gets a target').toBeDefined()
      expect(target!.memberId).toBe(member!.memberId)
      expect(target!.binding).toEqual(binding)
      expect(target!.canonicalRoot).toBe(member!.privateMemoryPath)
      expect(target!.copiesRoot, 'Q1: copies are not the canonical root').not.toBe(target!.canonicalRoot)
      expect(target!.copiesRoot.length).toBeGreaterThan(0)
      expect(target!.currentDirectory(), 'Q1: currentDirectory reads the Member Workspace')
        .toBe(world.boot.ctx.workspaceRegistry.get(member!.workspaceId)?.path)
      expect(target!.shellHome.length, 'Q1: the shell home is not empty').toBeGreaterThan(0)
      expect(target!.submissionTool).toBe('team_memory')
      expect(typeof target!.assertCurrent).toBe('function')
      expect(target!.revoked instanceof AbortSignal, 'Q1: revoked is a real signal').toBe(true)
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('Q2: an Agent the Host does not own qualifies as undefined and never throws', async () => {
    const world = await memoryPluginWorld()
    try {
      const port = new HostMemoryQualification(world.boot.ctx, { submissionTool: 'team_memory' })
      // The refusal is a value, not an exception: callers branch on `undefined`.
      expect(port.qualify(world.agentOut)).toBeUndefined()
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('Q3: a captured target rejects a Binding generation that has moved on', async () => {
    const world = await memoryPluginWorld()
    try {
      const host = world.boot.ctx.agentTeam
      const port = new HostMemoryQualification(world.boot.ctx, { submissionTool: 'team_memory' })
      const member = host.memberForAgent(world.agentA)!
      const binding = host.executionBinding(member.memberId, member.workspaceId)!
      const captured = port.qualify(world.agentA)!
      expect(() => captured.assertCurrent(), 'Q3: the fresh capture is current').not.toThrow()

      // A real generation bump that keeps the same Session: only the generation clause can catch this.
      await host['ledger']!.replaceExecutionBinding({
        requestId: requestId('memory-qualification-bump'),
        actor: agentTeamHostActor(),
        memberId: member.memberId,
        workspaceId: member.workspaceId,
        expectedSessionId: binding.currentSessionId,
        expectedGeneration: binding.generation,
        sessionId: binding.currentSessionId,
      })
      expect(host.executionBinding(member.memberId, member.workspaceId)!.generation).toBe(binding.generation + 1)
      expect(() => captured.assertCurrent(), 'Q3: the captured target refuses a moved generation').toThrow()
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('Q4: two calls each read the store instead of replaying the first snapshot', async () => {
    const world = await memoryPluginWorld()
    try {
      const host = world.boot.ctx.agentTeam
      const port = new HostMemoryQualification(world.boot.ctx, { submissionTool: 'team_memory' })
      const member = host.memberForAgent(world.agentA)!
      const binding = host.executionBinding(member.memberId, member.workspaceId)!
      expect(port.qualify(world.agentA)!.binding.generation).toBe(binding.generation)

      await host['ledger']!.replaceExecutionBinding({
        requestId: requestId('memory-qualification-reread'),
        actor: agentTeamHostActor(),
        memberId: member.memberId,
        workspaceId: member.workspaceId,
        expectedSessionId: binding.currentSessionId,
        expectedGeneration: binding.generation,
        sessionId: binding.currentSessionId,
      })

      const fresh = port.qualify(world.agentA)
      expect(fresh, 'Q4: the second call still qualifies').toBeDefined()
      expect(fresh!.binding.generation, 'Q4: the second call sees the new generation').toBe(binding.generation + 1)
      expect(fresh!.binding).toEqual(host.executionBinding(member.memberId, member.workspaceId))
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('Q1b: shellHome is the value injected at construction, not a constant', async () => {
    const world = await memoryPluginWorld()
    try {
      const port = new HostMemoryQualification(world.boot.ctx, {
        submissionTool: 'team_memory',
        shellHome: () => '/tmp/probe-home',
      })
      const target = port.qualify(world.agentA)
      expect(target, 'Q1b: the Agent still qualifies with an injected home').toBeDefined()
      // A value, not a shape: 37's target recognition resolves `~/…` against exactly this string.
      expect(target!.shellHome).toBe('/tmp/probe-home')
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('Q2b: a retired Binding qualifies as undefined and never throws', async () => {
    const world = await memoryPluginWorld()
    try {
      const host = world.boot.ctx.agentTeam
      const port = new HostMemoryQualification(world.boot.ctx, { submissionTool: 'team_memory' })
      const member = host.memberForAgent(world.agentA)!
      const binding = host.executionBinding(member.memberId, member.workspaceId)!
      expect(port.qualify(world.agentA), 'Q2b: the Agent qualifies before retirement').toBeDefined()

      await host['ledger']!.retireExecutionBinding({
        requestId: requestId('memory-qualification-retire'),
        actor: agentTeamHostActor(),
        memberId: member.memberId,
        workspaceId: member.workspaceId,
        expectedSessionId: binding.currentSessionId,
        expectedGeneration: binding.generation,
      })
      expect(host.executionBinding(member.memberId, member.workspaceId)!.state).toBe('retired')
      // A retired Binding is a refusal by value, on its own branch of #capture.
      expect(port.qualify(world.agentA)).toBeUndefined()
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('Q2c: an active Binding does not qualify an Agent whose Member has left', async () => {
    const world = await memoryPluginWorld()
    try {
      const host = world.boot.ctx.agentTeam
      const port = new HostMemoryQualification(world.boot.ctx, { submissionTool: 'team_memory' })
      const member = host.memberForAgent(world.agentA)!
      const binding = host.executionBinding(member.memberId, member.workspaceId)!
      expect(port.qualify(world.agentA), 'Q2c: the Agent qualifies while the Member is present').toBeDefined()

      await host.removeMember({ requestId: requestId('memory-qualification-remove'), memberId: member.memberId })

      // The Binding survives the removal, so nothing here may be read as "the Binding expired".
      expect(host.executionBinding(member.memberId, member.workspaceId)?.state,
        'Q2c: the Binding is still active after the Member leaves').toBe('active')
      expect(host.memberForAgent(world.agentA), 'Q2c: the exact Agent no longer resolves to a Member').toBeUndefined()
      expect(port.qualify(world.agentA), 'Q2c: a live Binding alone never qualifies an Agent').toBeUndefined()
    } finally {
      await world.dispose()
    }
  }, 60_000)
})
