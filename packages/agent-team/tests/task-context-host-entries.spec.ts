/**
 * Card 108 / 285: the Host write entries for Task Context — checkpoint, artifact, rejection.
 *
 * The three ledger writes were already there, fully guarded; what did not exist was a
 * door. Every cell here drives the **product face** — the new Remote entry — and then
 * reads the ledger, so a guard that only bites when the ledger is called directly cannot
 * pass as a guard. Each cell carries the lawful case beside the refused one: a guard that
 * refuses everything is not a guard, and a world where nothing was written is not a
 * passing run.
 *
 * The world is seeded through the ledger (the way card 95 seeded it) and the write under
 * test goes through the entry. The refusals name the ledger's own messages, so the red
 * cause is the guard that was supposed to bite — not a wrapper that happens to throw.
 */
import { describe, expect, it } from 'vitest'
import { MemoryMediaPool } from './helpers/memory-backend.ts'
import { alpha, harness, requestId } from './helpers/host-harness.ts'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger, AgentTeamLedgerResult } from '../src/ledger.ts'
import type { AgentTeamOperation } from '../src/types/operations.ts'
import type { TeamHarness } from './helpers/host-harness.ts'
import type { AgentTeamTaskRef, AgentTeamThreadRef } from '../src/types/entities.ts'
import type { AgentTeamInheritedPrefix } from '../src/types/task-context.ts'

const host = agentTeamHostActor()

/** The three Host entries, reached through the public Remote surface. */
type HostEntries = {
  recordTaskCheckpoint(request: unknown): Promise<unknown>
  recordTaskArtifact(request: unknown): Promise<unknown>
  readTaskArtifacts(request: unknown): unknown
  recordTaskRejection(request: unknown): Promise<unknown>
}

const committed = <T>(result: AgentTeamLedgerResult<T>): T => {
  if (!result.committed) throw new Error('expected a committed ledger result')
  return result.value
}

const boot = async (): Promise<{
  test: TeamHarness
  pool: MemoryMediaPool
  ledger: AgentTeamLedger
  taskRef: AgentTeamTaskRef
  threadRef: AgentTeamThreadRef
  team: HostEntries
}> => {
  const pool = new MemoryMediaPool()
  const test = await harness(pool, [alpha])
  const project = await test.ctx.agentTeam.createProject({
    requestId: requestId('host-entry-project'), workspaceId: alpha, name: 'host-entry', description: 'Host entry',
  })
  const started = await test.ctx.agentTeam.startThread({
    kind: 'task', requestId: requestId('host-entry-start'), workspaceId: alpha, projectRef: project.project.projectRef, body: 'Task',
  })
  const ledger = (test.ctx.agentTeam as unknown as { ledger: AgentTeamLedger }).ledger
  const outcome = started as unknown as {
    readonly task?: { readonly taskRef: AgentTeamTaskRef }
    readonly thread?: { readonly threadRef: AgentTeamThreadRef }
  }
  const taskRef = outcome.task?.taskRef
  const threadRef = outcome.thread?.threadRef
  if (taskRef === undefined || threadRef === undefined) throw new Error('startThread produced no Task')
  return { test, pool, ledger, taskRef, threadRef, team: test.ctx.agentTeam as unknown as HostEntries }
}

const prefix = (through: number): AgentTeamInheritedPrefix => ({ fromSeq: 0, throughSeq: through } as unknown as AgentTeamInheritedPrefix)

const checkpoint = (threadRef: AgentTeamThreadRef) => ({
  checkpointId: 'checkpoint:1',
  revision: 1,
  goal: 'open the Host write entries',
  acceptanceContract: 'the guards still bite when the write arrives through the product face',
  facts: [{ statement: 'this Task was started from a Thread', source: { kind: 'thread' as const, threadRef } }],
})

const attempt = (attemptId: string, memberId: string, overrides: Record<string, unknown> = {}) => ({
  attemptId,
  checkpointId: 'checkpoint:1',
  profileRevisionId: 'profile-revision:1',
  memberId: memberId as never,
  kind: 'implementation' as const,
  candidateRevision: 1,
  inheritedPrefix: prefix(4),
  status: 'completed' as const,
  ...overrides,
})

const finding = (findingId: string) => ({
  findingId, judgement: 'the candidate states its sources', observation: 'one fact carries none',
})

/** The durable operations table: what the ledger actually appended, in sequence order. */
function storedOperations(pool: MemoryMediaPool): AgentTeamOperation[] {
  return [...pool.media.get('agent_team')!.tables.get('operations')!.values()]
    .map(record => record as AgentTeamOperation)
    .sort((left, right) => left.sequence - right.sequence)
}

describe('Task Context Host write entries', () => {
  it('① records a Checkpoint through the Host entry and refuses a fact whose source does not exist', async () => {
    const { test, pool, ledger, taskRef, threadRef, team } = await boot()
    try {
      const recorded = await team.recordTaskCheckpoint({
        requestId: requestId('host-checkpoint-1'), workspaceId: alpha, taskRef, checkpoint: checkpoint(threadRef),
      }) as { readonly context: { readonly checkpoints: readonly unknown[] } }
      expect(recorded.context.checkpoints).toHaveLength(1)
      expect(storedOperations(pool).map(operation => operation.kind)).toContain('team/task-checkpoint-recorded')

      const operationsBefore = storedOperations(pool)
      const contextBefore = ledger.taskContext(taskRef)

      // A well-formed source naming a Thread this ledger does not hold: the product
      // face must refuse it by name and write nothing.
      await expect(team.recordTaskCheckpoint({
        requestId: requestId('host-checkpoint-missing-source'), workspaceId: alpha, taskRef,
        checkpoint: {
          checkpointId: 'checkpoint:2', revision: 2, goal: 'a fact with no source', acceptanceContract: 'named refusal',
          facts: [{ statement: 'a fact whose source does not exist', source: { kind: 'thread', threadRef: 'thread:nobody' } }],
        },
      })).rejects.toThrow(/Agent Team Checkpoint fact 0 source names Thread 'thread:nobody', which this ledger does not hold/)

      // The card's own example: a source that is not a recordable shape at all.
      await expect(team.recordTaskCheckpoint({
        requestId: requestId('host-checkpoint-empty-source'), workspaceId: alpha, taskRef,
        checkpoint: {
          checkpointId: 'checkpoint:2', revision: 2, goal: 'a fact with an empty source', acceptanceContract: 'named refusal',
          facts: [{ statement: 'a fact with an empty source', source: [] as unknown as never }],
        },
      })).rejects.toThrow(/Agent Team Task Context payload\.facts\.0\.source is not a recordable shape/)

      // Byte zero: neither refusal appended an operation or touched the context.
      expect(storedOperations(pool)).toEqual(operationsBefore)
      expect(ledger.taskContext(taskRef)).toEqual(contextBefore)
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('② bites the three Artifact guards through the Host entry, and still commits a lawful Artifact', async () => {
    const { test, pool, ledger, taskRef, threadRef, team } = await boot()
    try {
      committed(await ledger.recordTaskCheckpoint({
        requestId: requestId('checkpoint-1'), workspaceId: alpha, taskRef, actor: host, checkpoint: checkpoint(threadRef),
      }))
      committed(await ledger.recordTaskAttempt({
        requestId: requestId('implementation'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:implementation', 'member:implementer'),
      }))

      await expect(team.recordTaskArtifact({
        requestId: requestId('host-artifact-wrong-attempt'), workspaceId: alpha, taskRef,
        artifact: { artifactId: 'artifact:wrong-attempt', attemptId: 'attempt:nobody', candidateRevision: 1, kind: 'code', ref: 'src/index.ts' },
      })).rejects.toThrow(/Artifact 'artifact:wrong-attempt' names Attempt 'attempt:nobody', which this Task does not hold/)

      await expect(team.recordTaskArtifact({
        requestId: requestId('host-artifact-wrong-revision'), workspaceId: alpha, taskRef,
        artifact: { artifactId: 'artifact:wrong-revision', attemptId: 'attempt:implementation', candidateRevision: 2, kind: 'code', ref: 'src/index.ts' },
      })).rejects.toThrow(/Artifact 'artifact:wrong-revision' must belong to candidate revision 1/)

      const recorded = await team.recordTaskArtifact({
        requestId: requestId('host-artifact-1'), workspaceId: alpha, taskRef,
        artifact: { artifactId: 'artifact:1', attemptId: 'attempt:implementation', candidateRevision: 1, kind: 'code', ref: 'src/index.ts' },
      }) as { readonly context: { readonly artifacts: readonly unknown[] } }
      expect(recorded.context.artifacts).toHaveLength(1)
      expect(storedOperations(pool).map(operation => operation.kind)).toContain('team/task-artifact-recorded')

      await expect(team.recordTaskArtifact({
        requestId: requestId('host-artifact-duplicate'), workspaceId: alpha, taskRef,
        artifact: { artifactId: 'artifact:1', attemptId: 'attempt:implementation', candidateRevision: 1, kind: 'code', ref: 'src/index.ts' },
      })).rejects.toThrow(/Artifact 'artifact:1' is already recorded on this Task/)

      // One artifact, one refusal: the two guards did not swallow the lawful write.
      expect(ledger.taskContext(taskRef)?.artifacts.map(entry => entry.artifactId)).toEqual(['artifact:1'])
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('reads the complete Task artifact projection in commit order without accepting another Workspace', async () => {
    const { test, ledger, taskRef, threadRef, team } = await boot()
    try {
      committed(await ledger.recordTaskCheckpoint({
        requestId: requestId('read-artifacts-checkpoint'), workspaceId: alpha, taskRef, actor: host, checkpoint: checkpoint(threadRef),
      }))
      committed(await ledger.recordTaskAttempt({
        requestId: requestId('read-artifacts-attempt'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:read-artifacts', 'member:implementer'),
      }))
      committed(await ledger.recordTaskArtifact({
        requestId: requestId('read-artifacts-first'), workspaceId: alpha, taskRef, actor: host,
        artifact: { artifactId: 'artifact:first', attemptId: 'attempt:read-artifacts', candidateRevision: 1, kind: 'code', ref: 'index.html' },
      }))
      committed(await ledger.recordTaskArtifact({
        requestId: requestId('read-artifacts-second'), workspaceId: alpha, taskRef, actor: host,
        artifact: { artifactId: 'artifact:second', attemptId: 'attempt:read-artifacts', candidateRevision: 1, kind: 'report', ref: 'report.md' },
      }))

      const read = team.readTaskArtifacts({ workspaceId: alpha, taskRef }) as { readonly context: { readonly artifacts: readonly { readonly artifactId: string }[] } }
      expect(read.context.artifacts.map(artifact => artifact.artifactId)).toEqual(['artifact:first', 'artifact:second'])
      expect(() => team.readTaskArtifacts({ workspaceId: 'workspace:other', taskRef })).toThrow(/unknown Workspace|does not belong to Workspace/)
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('③ bites the two rejection guards through the Host entry, and still commits a lawful rejection', async () => {
    const { test, pool, ledger, taskRef, threadRef, team } = await boot()
    try {
      committed(await ledger.recordTaskCheckpoint({
        requestId: requestId('checkpoint-1'), workspaceId: alpha, taskRef, actor: host, checkpoint: checkpoint(threadRef),
      }))
      committed(await ledger.recordTaskAttempt({
        requestId: requestId('implementation'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:implementation', 'member:implementer'),
      }))
      committed(await ledger.recordTaskAttempt({
        requestId: requestId('verifier-1'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:verifier-1', 'member:reviewer', { kind: 'verification' }),
      }))

      // The journey's first refusal goes through the new entry too: a repair of
      // revision 2 may only exist once revision 1 has been refused.
      const firstRefusal = await team.recordTaskRejection({
        requestId: requestId('host-rejection-1'), workspaceId: alpha, taskRef,
        rejection: { candidateRevision: 1, verifierAttemptId: 'attempt:verifier-1', findings: [finding('finding:1')] },
      }) as { readonly context: { readonly rejections: readonly unknown[] } }
      expect(firstRefusal.context.rejections).toHaveLength(1)

      committed(await ledger.recordTaskAttempt({
        requestId: requestId('repair-1'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:repair-1', 'member:implementer', { kind: 'repair', candidateRevision: 2 }),
      }))
      committed(await ledger.recordTaskAttempt({
        requestId: requestId('verifier-2'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:verifier-2', 'member:reviewer', { kind: 'verification', candidateRevision: 2 }),
      }))

      // Refusing revision 2 on the strength of a review of revision 1 would record a
      // refusal nobody made.
      await expect(team.recordTaskRejection({
        requestId: requestId('host-rejection-cross-revision'), workspaceId: alpha, taskRef,
        rejection: { candidateRevision: 2, verifierAttemptId: 'attempt:verifier-1', findings: [finding('finding:2')] },
      })).rejects.toThrow(/names verification 'attempt:verifier-1', which verifies candidate revision 1/)

      // A revision no Member produced has no attempt to refuse on.
      await expect(team.recordTaskRejection({
        requestId: requestId('host-rejection-no-producer'), workspaceId: alpha, taskRef,
        rejection: { candidateRevision: 3, verifierAttemptId: 'attempt:verifier-2', findings: [finding('finding:3')] },
      })).rejects.toThrow(/needs an attempt that produced that candidate, which this Task does not hold/)

      // Neither refusal recorded anything.
      expect(ledger.taskContext(taskRef)?.rejections.map(entry => entry.candidateRevision)).toEqual([1])

      const recorded = await team.recordTaskRejection({
        requestId: requestId('host-rejection-2'), workspaceId: alpha, taskRef,
        rejection: { candidateRevision: 2, verifierAttemptId: 'attempt:verifier-2', findings: [finding('finding:4')] },
      }) as { readonly context: { readonly rejections: readonly unknown[] } }
      expect(recorded.context.rejections).toHaveLength(2)
      expect(storedOperations(pool).map(operation => operation.kind)).toContain('team/task-rejection-recorded')

      // Two refusals recorded — the one the entry committed, and the one it committed
      // after it: the two guards did not swallow the lawful write.
      expect(ledger.taskContext(taskRef)?.rejections.map(entry => entry.candidateRevision)).toEqual([1, 2])
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })
})
