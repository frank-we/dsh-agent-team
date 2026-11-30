import { describe, expect, it } from 'vitest'
import { bootMemberHarness } from './helpers/member-boot.ts'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { AgentTeamLedger } from '../src/ledger.ts'

describe('one Task walks its whole context lineage', () => {
  it('records a Checkpoint on a real Task and forks a Temporary Member from a bounded seed', async () => {
    const harness = await bootMemberHarness()
    try {
      const team = harness.ctx.agentTeam as unknown as {
        createProject(request: unknown): Promise<{ project: { projectRef: string } }>
        startThread(request: unknown): Promise<{ task?: { taskRef: unknown }; thread: { threadRef: string } }>
        addMember(request: unknown): Promise<{ status: { member: { memberId: string } } }>
        ledger: AgentTeamLedger
      }
      const ledger = team.ledger
      const captured: Array<Record<string, unknown>> = []
      const agents = (harness.ctx as unknown as { agents: { create: (options: Record<string, unknown>) => Promise<unknown> } }).agents
      const real = agents.create.bind(agents)
      agents.create = async (options: Record<string, unknown>) => {
        captured.push(options)
        return real(options)
      }
      const project = await team.createProject({ requestId: 'journey-project' as never, workspaceId: harness.workspaceId, name: 'journey', description: 'journey' })
      const started = await team.startThread({ kind: 'task', requestId: 'journey-start' as never, workspaceId: harness.workspaceId, projectRef: project.project.projectRef, body: 'Journey' })
      const taskRef = started.task?.taskRef as never
      if (taskRef === undefined) throw new Error('startThread produced no Task')
      const threadRef = started.thread.threadRef
      const recorded = await ledger.recordTaskCheckpoint({ requestId: 'journey-checkpoint' as never, taskRef, actor: { kind: 'host', handle: 'agent-team' },
        checkpoint: { checkpointId: 'checkpoint:journey', revision: 1, goal: 'ship the slice', acceptanceContract: 'every fact names its source',
          facts: [{ statement: 'the Task started from a Thread', source: { kind: 'thread', threadRef } }] as never } })
      expect(recorded.committed).toBe(true)
      const seed = [{ type: 'session/end-seed', seq: 3, data: { inherited: true } }] as unknown as readonly SessionEvent[]
      const temporary = await team.addMember({ requestId: 'journey-temporary' as never, workspaceId: harness.workspaceId, handle: 'temporary',
        description: '', presetId: 'team-member', projectRefs: [project.project.projectRef], seed })
      expect(captured).toHaveLength(1)
      expect(captured[0]!.seed).toBe(seed)
      expect(ledger.taskContext(taskRef)?.checkpoints).toHaveLength(1)
      expect(temporary.status.member.memberId).toMatch(/^member:/)
    } finally {
      await harness.dispose()
    }
  })

  it.todo('records the Attempt with its inherited prefix taken from the seed marker')
  it.todo('has the Implementer deliver an Artifact for that candidate revision')
  it.todo('has a Standing Verifier refuse it with structured findings and no implementation reasoning')
  it.todo('runs exactly one repair on the next candidate revision and re-verifies it')
  it.todo('accepts through the existing Host governance and retires the Temporary Member')
})
