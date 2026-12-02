import { describe, expect, it } from 'vitest'
import { bootMemberHarness } from './helpers/member-boot.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'

describe('one Task walks its whole context lineage', () => {
  it('records a Checkpoint on a real Task and forks a Temporary Member', async () => {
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
      const recorded = await ledger.recordTaskCheckpoint({ requestId: 'journey-checkpoint' as never, workspaceId: harness.workspaceId, taskRef, actor: { kind: 'host', handle: 'agent-team' },
        checkpoint: { checkpointId: 'checkpoint:journey', revision: 1, goal: 'ship the slice', acceptanceContract: 'every fact names its source',
          facts: [{ statement: 'the Task started from a Thread', source: { kind: 'thread', threadRef } }] as never } })
      expect(recorded.committed).toBe(true)
      const implementer = await team.addMember({ requestId: 'journey-implementer' as never, workspaceId: harness.workspaceId, handle: 'implementer',
        description: '', presetId: 'team-member', projectRefs: [project.project.projectRef] }) as unknown as { sessions: ReadonlyArray<{ sessionId: string }> }
      const temporary = await team.addMember({ requestId: 'journey-temporary' as never, workspaceId: harness.workspaceId, handle: 'temporary',
        description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
        fork: { sourceSessionId: implementer.sessions[0]!.sessionId, throughSeq: 0 },
        attempt: { taskRef, checkpointId: 'checkpoint:journey', profileRevisionId: 'profile:0', kind: 'implementation', candidateRevision: 1 } })
      expect(captured).toHaveLength(2)
      expect('seed' in captured[0]!).toBe(false)
      expect('seed' in captured[1]!).toBe(true)
      expect(ledger.taskContext(taskRef)?.checkpoints).toHaveLength(1)
      expect(temporary.status.member.memberId).toMatch(/^member:/)
      // The Attempt reaches the ledger from the product face: addMember's fork branch
      // writes it with the prefix the Host read back from the stored Session, so the
      // seed never has to cross the Remote face for the lineage to be recorded.
      const attempts = ledger.taskContext(taskRef)?.attempts ?? []
      expect(attempts.map(entry => [entry.kind, entry.candidateRevision, entry.memberId]))
        .toEqual([['implementation', 1, temporary.status.member.memberId]])
      expect(attempts[0]?.inheritedPrefix).toEqual({ fromSeq: 0, throughSeq: 0 })
    } finally {
      await harness.dispose()
    }
  })

  it.todo('has the Implementer deliver an Artifact for that candidate revision')
  it.todo('has a Standing Verifier refuse it with structured findings and no implementation reasoning')
  it.todo('runs exactly one repair on the next candidate revision and re-verifies it')
  it.todo('accepts through the existing Host governance and retires the Temporary Member')
})
