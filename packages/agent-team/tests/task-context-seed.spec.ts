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
})
