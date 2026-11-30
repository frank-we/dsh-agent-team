import { describe, expect, it } from 'vitest'
import { bootMemberHarness } from './helpers/member-boot.ts'

describe('bounded genesis seed on the activation create branch', () => {
  it('passes exactly the same create argument set as before when no seed is given', async () => {
    const harness = await bootMemberHarness()
    try {
      const captured: Array<Record<string, unknown>> = []
      const agents = (harness.ctx as unknown as { agents: { create: (options: Record<string, unknown>) => Promise<unknown> } }).agents
      const real = agents.create.bind(agents)
      agents.create = async (options: Record<string, unknown>) => {
        captured.push(options)
        return real(options)
      }
      const team = harness.ctx.agentTeam as unknown as {
        createProject(request: unknown): Promise<{ project: { projectRef: string } }>
        addMember(request: unknown): Promise<{ status: { member: unknown } }>
      }
      const project = await team.createProject({ requestId: 'seed-project' as never, workspaceId: harness.workspaceId, name: 'seed', description: 'seed' })
      await team.addMember({ requestId: 'seed-add' as never, workspaceId: harness.workspaceId, handle: 'seed', description: '', presetId: 'team-member', projectRefs: [project.project.projectRef] })
      expect(captured).toHaveLength(1)
      expect(Object.keys(captured[0]!).sort()).toEqual(['agentOptions', 'meta', 'sessionId', 'setup'])
      expect('seed' in captured[0]!).toBe(false)
    } finally {
      await harness.dispose()
    }
  })
})
