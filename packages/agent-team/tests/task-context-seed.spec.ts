import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { bootMemberHarness } from './helpers/member-boot.ts'

interface CreationHost {
  createProject(request: unknown): Promise<{ project: { projectRef: string } }>
  addMember(request: unknown): Promise<{ status: { member: { memberId: string } } }>
}

const captureCreate = (harness: { ctx: unknown }): Array<Record<string, unknown>> => {
  const captured: Array<Record<string, unknown>> = []
  const agents = (harness.ctx as { agents: { create: (options: Record<string, unknown>) => Promise<unknown> } }).agents
  const real = agents.create.bind(agents)
  agents.create = async (options: Record<string, unknown>) => {
    captured.push(options)
    return real(options)
  }
  return captured
}

const creation = async (tag: string) => {
  const harness = await bootMemberHarness()
  const team = harness.ctx.agentTeam as unknown as CreationHost
  const project = await team.createProject({ requestId: `${tag}-project` as never, workspaceId: harness.workspaceId, name: tag, description: tag })
  return { harness, team, projectRef: project.project.projectRef }
}

describe('bounded genesis seed on the activation create branch', () => {
  it('passes exactly the same create argument set as before when no seed is given', async () => {
    const { harness, team, projectRef } = await creation('noseed')
    try {
      const captured = captureCreate(harness)
      await team.addMember({ requestId: 'noseed-add' as never, workspaceId: harness.workspaceId, handle: 'noseed', description: '', presetId: 'team-member', projectRefs: [projectRef] })
      expect(captured).toHaveLength(1)
      expect(Object.keys(captured[0]!).sort()).toEqual(['agentOptions', 'meta', 'sessionId', 'setup'])
      expect('seed' in captured[0]!).toBe(false)
    } finally {
      await harness.dispose()
    }
  })

  it('names the source Session when a fork points at one that cannot be read', async () => {
    const { harness, team, projectRef } = await creation('forkunreadable')
    try {
      const captured = captureCreate(harness)
      const attempt = team.addMember({ requestId: 'forkunreadable-add' as never, workspaceId: harness.workspaceId, handle: 'forkunreadable',
        description: '', presetId: 'team-member', projectRefs: [projectRef], fork: { sourceSessionId: 'no-such-session', throughSeq: 0 } })
      await expect(attempt).rejects.toThrow(/the fork source Session 'no-such-session' cannot be read: /)
      expect(captured).toHaveLength(0)
    } finally {
      await harness.dispose()
    }
  })

  it('names the boundary and the event count when a fork boundary is out of range', async () => {
    const { harness, team, projectRef } = await creation('forkrange')
    try {
      const parent = await team.addMember({ requestId: 'forkrange-parent' as never, workspaceId: harness.workspaceId, handle: 'forkrange-parent',
        description: '', presetId: 'team-member', projectRefs: [projectRef] }) as unknown as { sessions: ReadonlyArray<{ sessionId: string }> }
      const sourceSessionId = parent.sessions[0]!.sessionId
      const captured = captureCreate(harness)
      const attempt = team.addMember({ requestId: 'forkrange-child' as never, workspaceId: harness.workspaceId, handle: 'forkrange-child',
        description: '', presetId: 'team-member', projectRefs: [projectRef], fork: { sourceSessionId, throughSeq: 1 } })
      await expect(attempt).rejects.toThrow(new RegExp(`the fork boundary 1 is outside the 1 events of Session '${sourceSessionId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`))
      expect(captured).toHaveLength(0)
    } finally {
      await harness.dispose()
    }
  })

  it('passes a bounded seed and reports the prefix the created Session proves about itself', async () => {
    const { harness, team, projectRef } = await creation('forkok')
    try {
      const parent = await team.addMember({ requestId: 'forkok-parent' as never, workspaceId: harness.workspaceId, handle: 'forkok-parent',
        description: '', presetId: 'team-member', projectRefs: [projectRef] }) as unknown as { sessions: ReadonlyArray<{ sessionId: string }> }
      const sourceSessionId = parent.sessions[0]!.sessionId
      const captured = captureCreate(harness)
      const child = await team.addMember({ requestId: 'forkok-child' as never, workspaceId: harness.workspaceId, handle: 'forkok-child',
        description: '', presetId: 'team-member', projectRefs: [projectRef], fork: { sourceSessionId, throughSeq: 0 } }) as unknown as { inheritedPrefix?: { fromSeq: number; throughSeq: number } }
      expect(captured).toHaveLength(1)
      expect('seed' in captured[0]!).toBe(true)
      const seeded = captured[0]!.seed as ReadonlyArray<{ seq: number; type: string; data: Record<string, unknown> }>
      expect(seeded).toHaveLength(2)
      expect(seeded[1]).toMatchObject({ seq: 1, type: 'session/end-seed', data: { inherited: true } })
      expect(child.inheritedPrefix).toEqual({ fromSeq: 0, throughSeq: 0 })
    } finally {
      await harness.dispose()
    }
  })

  it.todo('rejects a fork whose declared inherited count does not match the marker position (no input object: both numbers derive from fork.throughSeq, so the guard is proved live only by knife K3)')

  it.todo('names a source Session that holds no events (unreachable today: a Member Session always holds its creation sandbox/mode event, so the guard is fail-closed with no object)')
})
