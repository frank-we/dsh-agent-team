/**
 * Card 109 / 286: the Host write entry for Task Context — attempt.
 *
 * The ledger already had a guarded `recordTaskAttempt`, but the product face had
 * exactly one place that could reach it: `index.ts:1856`, the branch that writes
 * an attempt together with a fork, where the inherited prefix is computed from
 * the forked Session. A second attempt on the same Task had no door at all, so
 * the guards below could not bite through the product face — they were only
 * reachable by a caller holding the ledger itself.
 *
 * Every cell here drives the write under test through the new Remote entry and
 * then reads the ledger back, so a guard that only bites when the ledger is
 * called directly cannot pass as a guard. Each cell carries the lawful case
 * beside the refused one: a guard that refuses everything is not a guard, and a
 * world where nothing was written is not a passing run.
 *
 * The world is seeded through the ledger (the way card 95 seeded it) and the
 * writes under test go through the entry. The refusals name the ledger's own
 * messages, so the red cause is the guard that was supposed to bite — not a
 * wrapper that happens to throw.
 *
 * Task Context is not partitioned by Workspace: an attempt's author is its
 * `memberId`, and `requireWorkspace` guards only that the caller acts from a
 * known Workspace — not that the Task belongs to it. P4 shows that author shape
 * (actor host/agent-team, attempt carrying `memberId`); P6 shows the existence
 * gate biting on an unknown Workspace while the Task still records by
 * `memberId`. A Task's governance boundary is its Project: the ownership
 * relation exists and is derived (Task → Project → Workspace), and the
 * thread/claim family enforces it by name, while these entries only check that
 * the Workspace exists — a family-internal inconsistency, not a documented
 * design fact. Whether this family should also check ownership depends on what
 * a write's `workspaceId` means across addresses, which is still open.
 */
import { describe, expect, it } from 'vitest'
import { MemoryMediaPool } from './helpers/memory-backend.ts'
import { alpha, harness, requestId } from './helpers/host-harness.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamOperation } from '../src/types/operations.ts'
import type { TeamHarness } from './helpers/host-harness.ts'
import type { AgentTeamTaskRef, AgentTeamThreadRef } from '../src/types/entities.ts'
import type { AgentTeamInheritedPrefix } from '../src/types/task-context.ts'

/** The Host entry under test, reached through the public Remote surface. */
type HostEntries = {
  recordTaskCheckpoint(request: unknown): Promise<unknown>
  recordTaskAttempt(request: unknown): Promise<unknown>
  recordTaskRejection(request: unknown): Promise<unknown>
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
    requestId: requestId('attempt-entry-project'), workspaceId: alpha, name: 'attempt-entry', description: 'Host entry',
  })
  const started = await test.ctx.agentTeam.startThread({
    kind: 'task', requestId: requestId('attempt-entry-start'), workspaceId: alpha, projectRef: project.project.projectRef, body: 'Task',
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
  goal: 'open the Host write entry for attempts',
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

describe('Task Context Host write entry for attempts', () => {
  it('① bites the self-review guard through the Host entry, and still commits an independent review', async () => {
    const { test, pool, ledger, taskRef, threadRef, team } = await boot()
    try {
      await team.recordTaskCheckpoint({
        requestId: requestId('host-checkpoint-1'), workspaceId: alpha, taskRef, checkpoint: checkpoint(threadRef),
      })

      const implemented = await team.recordTaskAttempt({
        requestId: requestId('host-attempt-implementation'), workspaceId: alpha, taskRef,
        attempt: attempt('attempt:implementation', 'member:implementer'),
      }) as { readonly context: { readonly attempts: readonly unknown[] } }
      expect(implemented.context.attempts).toHaveLength(1)
      expect(storedOperations(pool).map(operation => operation.kind)).toContain('team/task-attempt-recorded')

      // The Member that implemented the candidate may not review it: the refusal
      // names the implementation it collides with.
      await expect(team.recordTaskAttempt({
        requestId: requestId('host-attempt-self-review'), workspaceId: alpha, taskRef,
        attempt: attempt('attempt:self-review', 'member:implementer', { kind: 'verification' }),
      })).rejects.toThrow(/verifies candidate revision 1, which Member 'member:implementer' implemented in 'attempt:implementation'/)

      // The positive control: an independent reviewer commits through the same entry.
      const reviewed = await team.recordTaskAttempt({
        requestId: requestId('host-attempt-independent'), workspaceId: alpha, taskRef,
        attempt: attempt('attempt:independent', 'member:reviewer', { kind: 'verification' }),
      }) as { readonly context: { readonly attempts: readonly unknown[] } }
      expect(reviewed.context.attempts).toHaveLength(2)
      expect(ledger.taskContext(taskRef)?.attempts.map(entry => [entry.kind, entry.memberId])).toEqual([
        ['implementation', 'member:implementer'],
        ['verification', 'member:reviewer'],
      ])
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('② bites the reverse-order guard through the Host entry, and still commits the other Member\'s implementation', async () => {
    const { test, ledger, taskRef, threadRef, team } = await boot()
    try {
      await team.recordTaskCheckpoint({
        requestId: requestId('host-checkpoint-1'), workspaceId: alpha, taskRef, checkpoint: checkpoint(threadRef),
      })

      // The other write order: the review lands first, so the implementer set is
      // empty at that moment. Which attempt lands first must not decide the verdict.
      await team.recordTaskAttempt({
        requestId: requestId('host-attempt-verifier'), workspaceId: alpha, taskRef,
        attempt: attempt('attempt:verifier', 'member:reviewer', { kind: 'verification' }),
      })

      await expect(team.recordTaskAttempt({
        requestId: requestId('host-attempt-after-review'), workspaceId: alpha, taskRef,
        attempt: attempt('attempt:after-review', 'member:reviewer'),
      })).rejects.toThrow(/writes candidate revision 1 as Member 'member:reviewer', which already reviewed it in 'attempt:verifier'/)

      const implemented = await team.recordTaskAttempt({
        requestId: requestId('host-attempt-implementation'), workspaceId: alpha, taskRef,
        attempt: attempt('attempt:implementation', 'member:implementer'),
      }) as { readonly context: { readonly attempts: readonly unknown[] } }
      expect(implemented.context.attempts).toHaveLength(2)
      expect(ledger.taskContext(taskRef)?.attempts.map(entry => [entry.kind, entry.memberId])).toEqual([
        ['verification', 'member:reviewer'],
        ['implementation', 'member:implementer'],
      ])
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('③ bites the revision-skip guard through the Host entry, and still commits the repair it allows', async () => {
    const { test, pool, ledger, taskRef, threadRef, team } = await boot()
    try {
      await team.recordTaskCheckpoint({
        requestId: requestId('host-checkpoint-1'), workspaceId: alpha, taskRef, checkpoint: checkpoint(threadRef),
      })
      await team.recordTaskAttempt({
        requestId: requestId('host-attempt-implementation'), workspaceId: alpha, taskRef,
        attempt: attempt('attempt:implementation', 'member:implementer'),
      })
      await team.recordTaskAttempt({
        requestId: requestId('host-attempt-verifier'), workspaceId: alpha, taskRef,
        attempt: attempt('attempt:verifier', 'member:reviewer', { kind: 'verification' }),
      })
      await team.recordTaskRejection({
        requestId: requestId('host-rejection-1'), workspaceId: alpha, taskRef,
        rejection: { candidateRevision: 1, verifierAttemptId: 'attempt:verifier', findings: [finding('finding:1')] },
      })

      const attemptsBefore = storedOperations(pool)
      const contextBefore = ledger.taskContext(taskRef)

      // Revision 3 skips revision 2, which the refusal opened.
      await expect(team.recordTaskAttempt({
        requestId: requestId('host-attempt-skip'), workspaceId: alpha, taskRef,
        attempt: attempt('attempt:skip', 'member:implementer', { candidateRevision: 3 }),
      })).rejects.toThrow(/targets candidate revision 3, but the revision after the last rejection is 2/)

      // Revision 2 is the one the refusal allows, but only as a repair.
      await expect(team.recordTaskAttempt({
        requestId: requestId('host-attempt-not-a-repair'), workspaceId: alpha, taskRef,
        attempt: attempt('attempt:not-a-repair', 'member:implementer', { candidateRevision: 2 }),
      })).rejects.toThrow(/advances candidate revision 2 after a rejection, so its kind must be repair/)

      // Neither refusal appended an operation or touched the context.
      expect(storedOperations(pool)).toEqual(attemptsBefore)
      expect(ledger.taskContext(taskRef)).toEqual(contextBefore)

      const repaired = await team.recordTaskAttempt({
        requestId: requestId('host-attempt-repair'), workspaceId: alpha, taskRef,
        attempt: attempt('attempt:repair', 'member:implementer', { kind: 'repair', candidateRevision: 2 }),
      }) as { readonly context: { readonly attempts: readonly unknown[] } }
      expect(repaired.context.attempts).toHaveLength(3)
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('④ carries the same worker\'s repair into revision 2 through the Host entry', async () => {
    const { test, ledger, taskRef, threadRef, team } = await boot()
    try {
      await team.recordTaskCheckpoint({
        requestId: requestId('host-checkpoint-1'), workspaceId: alpha, taskRef, checkpoint: checkpoint(threadRef),
      })
      await team.recordTaskAttempt({
        requestId: requestId('host-attempt-implementation'), workspaceId: alpha, taskRef,
        attempt: attempt('attempt:implementation', 'member:worker'),
      })
      await team.recordTaskAttempt({
        requestId: requestId('host-attempt-verifier'), workspaceId: alpha, taskRef,
        attempt: attempt('attempt:verifier', 'member:reviewer', { kind: 'verification' }),
      })
      await team.recordTaskRejection({
        requestId: requestId('host-rejection-1'), workspaceId: alpha, taskRef,
        rejection: { candidateRevision: 1, verifierAttemptId: 'attempt:verifier', findings: [finding('finding:1')] },
      })

      const repaired = await team.recordTaskAttempt({
        requestId: requestId('host-attempt-repair'), workspaceId: alpha, taskRef,
        attempt: attempt('attempt:repair', 'member:worker', { kind: 'repair', candidateRevision: 2 }),
      }) as { readonly context: { readonly attempts: readonly unknown[] } }
      expect(repaired.context.attempts).toHaveLength(3)

      const context = ledger.taskContext(taskRef)!
      // The worker's own two attempts, in the order they were recorded.
      const worker = context.attempts.filter(entry => entry.memberId === 'member:worker')
      expect(worker.map(entry => entry.candidateRevision)).toEqual([1, 2])
      expect(worker.map(entry => entry.memberId)).toEqual(['member:worker', 'member:worker'])
      // The whole Task's attempts, in the order they were appended.
      expect(context.attempts.map(entry => [entry.kind, entry.candidateRevision])).toEqual([
        ['implementation', 1],
        ['verification', 1],
        ['repair', 2],
      ])
      expect(new Set(context.attempts.map(entry => entry.candidateRevision))).toEqual(new Set([1, 2]))
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('⑤ keeps the attempts in the order they landed, not in revision order', async () => {
    const { test, ledger, taskRef, threadRef, team } = await boot()
    try {
      await team.recordTaskCheckpoint({
        requestId: requestId('host-checkpoint-1'), workspaceId: alpha, taskRef, checkpoint: checkpoint(threadRef),
      })
      // A review of revision 2 may land before revision 1 was implemented: reviewing a
      // revision no Member produced is legal on its own.
      await team.recordTaskAttempt({
        requestId: requestId('host-attempt-verifier-2'), workspaceId: alpha, taskRef,
        attempt: attempt('attempt:verifier-2', 'member:reviewer', { kind: 'verification', candidateRevision: 2 }),
      })
      await team.recordTaskAttempt({
        requestId: requestId('host-attempt-implementation-1'), workspaceId: alpha, taskRef,
        attempt: attempt('attempt:implementation-1', 'member:implementer'),
      })

      // The revision values read 2 then 1. A projection that sorted by revision would
      // read 1 then 2, so this is the order of the landings, not an ordering rule.
      expect(ledger.taskContext(taskRef)?.attempts.map(entry => entry.candidateRevision)).toEqual([2, 1])
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })
})
