/**
 * Card 94 / 268 first slice: Task Context lineage as ledger facts.
 *
 * What these cells rule out is not "it ran". Each one pins a fact the lineage
 * must be able to state: which source a Checkpoint fact came from, how much of a
 * parent Session an Attempt inherited, whether a repair followed a rejection and
 * what a Verifier refused.
 */
import { describe, expect, it } from 'vitest'
import { MemoryMediaPool } from './helpers/memory-backend.ts'
import { agentTeamHumanActor, alpha, harness, ledgerAtBoot, requestId } from './helpers/host-harness.ts'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger, AgentTeamLedgerResult } from '../src/ledger.ts'
import type { TeamHarness } from './helpers/host-harness.ts'
import type { AgentTeamTaskRef, AgentTeamThreadRef } from '../src/types/entities.ts'
import type { AgentTeamInheritedPrefix } from '../src/types/task-context.ts'

const host = agentTeamHostActor()

const committed = <T>(result: AgentTeamLedgerResult<T>): T => {
  if (!result.committed) throw new Error('expected a committed ledger result')
  return result.value
}

const boot = async (): Promise<{ test: TeamHarness; ledger: AgentTeamLedger; taskRef: AgentTeamTaskRef; threadRef: AgentTeamThreadRef }> => {
  const test = await harness(new MemoryMediaPool(), [alpha])
  const project = await test.ctx.agentTeam.createProject({ requestId: requestId('lineage-project'), workspaceId: alpha, name: 'lineage', description: 'Lineage work' })
  const started = await test.ctx.agentTeam.startThread({ kind: 'task', requestId: requestId('lineage-start'), workspaceId: alpha, projectRef: project.project.projectRef, body: 'Task' })
  const ledger = ledgerAtBoot(test)
  const result = started as unknown as { readonly task?: { readonly taskRef: AgentTeamTaskRef }; readonly thread?: { readonly threadRef: AgentTeamThreadRef } }
  const taskRef = result.task?.taskRef
  const threadRef = result.thread?.threadRef
  if (taskRef === undefined || threadRef === undefined) throw new Error('startThread produced no Task')
  return { test, ledger, taskRef, threadRef }
}

const prefix = (through: number): AgentTeamInheritedPrefix => ({ fromSeq: 0, throughSeq: through } as unknown as AgentTeamInheritedPrefix)

const checkpoint = (taskRef: AgentTeamTaskRef, revision: number, threadRef: AgentTeamThreadRef) => ({
  checkpointId: `checkpoint:${revision}`,
  revision,
  goal: 'ship the slice',
  acceptanceContract: 'every fact names its source',
  facts: [
    { statement: 'the gate counts whole comment lines only', source: { kind: 'file' as const, path: 'scripts/check-comments.mjs' } },
    { statement: 'this Task was started from a Thread', source: { kind: 'thread' as const, threadRef } },
  ],
})

const attempt = (checkpointId: string, overrides: Record<string, unknown> = {}) => ({
  attemptId: `attempt:${checkpointId}`,
  checkpointId,
  profileRevisionId: 'profile-revision:1',
  memberId: 'member:lineage' as never,
  kind: 'implementation' as const,
  candidateRevision: 1,
  inheritedPrefix: prefix(4),
  status: 'completed' as const,
  ...overrides,
})

describe('Task Context lineage', () => {
  it('records a Checkpoint whose every fact keeps its own source', async () => {
    const { test, ledger, taskRef, threadRef } = await boot()
    try {
      expect(ledger.taskContext(taskRef)).toBeUndefined()
      const recorded = committed(await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-1'), taskRef, actor: host, checkpoint: checkpoint(taskRef, 1, threadRef) }))
      expect(recorded.context.checkpoints).toHaveLength(1)
      const facts = recorded.context.checkpoints[0]?.facts ?? []
      expect(facts.map(fact => [fact.statement, fact.source])).toEqual([
        ['the gate counts whole comment lines only', { kind: 'file', path: 'scripts/check-comments.mjs' }],
        ['this Task was started from a Thread', { kind: 'thread', threadRef }],
      ])
      // A fact that cannot name where it came from is refused rather than recorded
      // with an empty source list beside it.
      await expect(ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-empty'), taskRef, actor: host,
        checkpoint: { ...checkpoint(taskRef, 2, threadRef), facts: [{ statement: '', source: { kind: 'file' as const, path: 'x' } }] } }))
        .rejects.toThrow(/fact must state something it found/)
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('refuses a Checkpoint revision that does not advance by exactly one', async () => {
    const { test, ledger, taskRef, threadRef } = await boot()
    try {
      committed(await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-1'), taskRef, actor: host, checkpoint: checkpoint(taskRef, 1, threadRef) }))
      await expect(ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-3'), taskRef, actor: host, checkpoint: checkpoint(taskRef, 3, threadRef) }))
        .rejects.toThrow(/next Checkpoint revision of this Task is 2/)
      committed(await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-2'), taskRef, actor: host, checkpoint: checkpoint(taskRef, 2, threadRef) }))
      expect(ledger.taskContext(taskRef)?.checkpoints.map(entry => entry.revision)).toEqual([1, 2])
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('records an inherited prefix that starts at seq 0 and does not run backwards', async () => {
    const { test, ledger, taskRef, threadRef } = await boot()
    try {
      committed(await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-1'), taskRef, actor: host, checkpoint: checkpoint(taskRef, 1, threadRef) }))
      await expect(ledger.recordTaskAttempt({ requestId: requestId('attempt-gap'), taskRef, actor: host,
        attempt: attempt('checkpoint:1', { inheritedPrefix: { fromSeq: 2, throughSeq: 6 } }) }))
        .rejects.toThrow(/inherited prefix must start at seq 0/)
      await expect(ledger.recordTaskAttempt({ requestId: requestId('attempt-backwards'), taskRef, actor: host,
        attempt: attempt('checkpoint:1', { inheritedPrefix: { fromSeq: 0, throughSeq: -1 } }) }))
        .rejects.toThrow(/inherited prefix must end at or after the seq it starts at/)
      const recorded = committed(await ledger.recordTaskAttempt({ requestId: requestId('attempt-ok'), taskRef, actor: host, attempt: attempt('checkpoint:1') }))
      expect(recorded.context.attempts[0]?.inheritedPrefix).toEqual({ fromSeq: 0, throughSeq: 4 })
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('allows exactly one repair on the revision after a rejection', async () => {
    const { test, ledger, taskRef, threadRef } = await boot()
    try {
      committed(await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-1'), taskRef, actor: host, checkpoint: checkpoint(taskRef, 1, threadRef) }))
      committed(await ledger.recordTaskAttempt({ requestId: requestId('implementation'), taskRef, actor: host, attempt: attempt('checkpoint:1') }))
      committed(await ledger.recordTaskArtifact({ requestId: requestId('artifact-1'), taskRef, actor: host,
        artifact: { artifactId: 'artifact:1', attemptId: 'attempt:checkpoint:1', candidateRevision: 1, kind: 'diff', ref: 'diff:1' } }))
      // A repair before any rejection would be a second attempt at an unrefused
      // candidate: it would move the revision without the lineage saying why.
      await expect(ledger.recordTaskAttempt({ requestId: requestId('repair-early'), taskRef, actor: host,
        attempt: attempt('checkpoint:1', { attemptId: 'attempt:repair-1', kind: 'repair', candidateRevision: 2 }) }))
        .rejects.toThrow(/repair needs a rejection of candidate revision 1/)
      committed(await ledger.recordTaskAttempt({ requestId: requestId('verifier-1'), taskRef, actor: host,
        attempt: attempt('checkpoint:1', { attemptId: 'attempt:verifier-1', kind: 'verification', memberId: 'member:verifier' as never }) }))
      committed(await ledger.recordTaskRejection({ requestId: requestId('rejection-1'), taskRef, actor: host,
        rejection: { candidateRevision: 1, verifierAttemptId: 'attempt:verifier-1',
          findings: [{ findingId: 'finding:1', judgement: 'facts carry sources', observation: 'second fact has no source' }] } }))
      committed(await ledger.recordTaskAttempt({ requestId: requestId('repair-1'), taskRef, actor: host,
        attempt: attempt('checkpoint:1', { attemptId: 'attempt:repair-1', kind: 'repair', candidateRevision: 2 }) }))
      await expect(ledger.recordTaskAttempt({ requestId: requestId('repair-2'), taskRef, actor: host,
        attempt: attempt('checkpoint:1', { attemptId: 'attempt:repair-2', kind: 'repair', candidateRevision: 2 }) }))
        .rejects.toThrow(/one repair per rejection of candidate revision 1/)
      expect(ledger.taskContext(taskRef)?.attempts.map(entry => entry.kind)).toEqual(['implementation', 'verification', 'repair'])
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('refuses a rejection with no findings or from an attempt that did not verify', async () => {
    const { test, ledger, taskRef, threadRef } = await boot()
    try {
      committed(await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-1'), taskRef, actor: host, checkpoint: checkpoint(taskRef, 1, threadRef) }))
      committed(await ledger.recordTaskAttempt({ requestId: requestId('implementation'), taskRef, actor: host, attempt: attempt('checkpoint:1') }))
      await expect(ledger.recordTaskRejection({ requestId: requestId('rejection-empty'), taskRef, actor: host,
        rejection: { candidateRevision: 1, verifierAttemptId: 'attempt:checkpoint:1', findings: [] } }))
        .rejects.toThrow(/must state at least one finding/)
      await expect(ledger.recordTaskRejection({ requestId: requestId('rejection-unverified'), taskRef, actor: host,
        rejection: { candidateRevision: 1, verifierAttemptId: 'attempt:checkpoint:1',
          findings: [{ findingId: 'finding:1', judgement: 'j', observation: 'o' }] } }))
        .rejects.toThrow(/needs a verification attempt, not/)
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('records only for Host authority', async () => {
    const { test, ledger, taskRef, threadRef } = await boot()
    try {
      await expect(ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-forged'), taskRef, actor: agentTeamHumanActor() as never,
        checkpoint: checkpoint(taskRef, 1, threadRef) }))
        .rejects.toThrow(/requires Host authority/)
      const first = await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-1'), taskRef, actor: host, checkpoint: checkpoint(taskRef, 1, threadRef) })
      expect(first.committed).toBe(true)
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('answers a repeated request from the record and refuses a different payload', async () => {
    const { test, ledger, taskRef, threadRef } = await boot()
    try {
      committed(await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-1'), taskRef, actor: host, checkpoint: checkpoint(taskRef, 1, threadRef) }))
      const replay = await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-1'), taskRef, actor: host, checkpoint: checkpoint(taskRef, 1, threadRef) })
      expect(replay.committed).toBe(false)
      expect(replay.value.context.checkpoints).toHaveLength(1)
      await expect(ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-1'), taskRef, actor: host,
        checkpoint: { ...checkpoint(taskRef, 1, threadRef), goal: 'a different goal' } }))
        .rejects.toThrow(/already committed with a different payload/)
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('refuses a source the fold could not read back', async () => {
    const { test, ledger, taskRef, threadRef } = await boot()
    try {
      const bad = (source: unknown) => ({ ...checkpoint(taskRef, 1, threadRef),
        facts: [{ statement: 'a fact', source: source as never }] })
      for (const source of [{}, { kind: 'particle', path: 'x' }, { kind: 'file' }, { kind: 'file', path: '' }, { kind: 'thread', threadRef: '' }]) {
        await expect(ledger.recordTaskCheckpoint({ requestId: requestId(`bad-${JSON.stringify(source)}`), taskRef, actor: host, checkpoint: bad(source) }))
          .rejects.toThrow(/source must name a known kind and the ref it points at/)
      }
      expect(ledger.taskContext(taskRef)).toBeUndefined()
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('accepts a retry whose source keys were written in another order', async () => {
    const { test, ledger, taskRef, threadRef } = await boot()
    try {
      committed(await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-order'), taskRef, actor: host, checkpoint: checkpoint(taskRef, 1, threadRef) }))
      const reordered = {
        ...checkpoint(taskRef, 1, threadRef),
        facts: [
          { statement: 'the gate counts whole comment lines only', source: { path: 'scripts/check-comments.mjs', kind: 'file' as const } },
          { statement: 'this Task was started from a Thread', source: { threadRef, kind: 'thread' as const } },
        ],
      }
      const replay = await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-order'), taskRef, actor: host, checkpoint: reordered })
      expect(replay.committed).toBe(false)
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('keeps the recorded inherited prefix when the caller edits its object afterwards', async () => {
    const { test, ledger, taskRef, threadRef } = await boot()
    try {
      committed(await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-1'), taskRef, actor: host, checkpoint: checkpoint(taskRef, 1, threadRef) }))
      const draft = attempt('checkpoint:1')
      committed(await ledger.recordTaskAttempt({ requestId: requestId('attempt-ok'), taskRef, actor: host, attempt: draft }))
      ;(draft.inheritedPrefix as { throughSeq: number }).throughSeq = 999
      expect(ledger.taskContext(taskRef)?.attempts[0]?.inheritedPrefix).toEqual({ fromSeq: 0, throughSeq: 4 })
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('refuses an artifact whose candidate revision is not its attempt', async () => {
    const { test, ledger, taskRef, threadRef } = await boot()
    try {
      committed(await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-1'), taskRef, actor: host, checkpoint: checkpoint(taskRef, 1, threadRef) }))
      committed(await ledger.recordTaskAttempt({ requestId: requestId('implementation'), taskRef, actor: host, attempt: attempt('checkpoint:1') }))
      await expect(ledger.recordTaskArtifact({ requestId: requestId('artifact-wrong'), taskRef, actor: host,
        artifact: { artifactId: 'artifact:x', attemptId: 'attempt:checkpoint:1', candidateRevision: 2, kind: 'diff', ref: 'diff:x' } }))
        .rejects.toThrow(/must belong to candidate revision 1/)
      committed(await ledger.recordTaskArtifact({ requestId: requestId('artifact-1'), taskRef, actor: host,
        artifact: { artifactId: 'artifact:1', attemptId: 'attempt:checkpoint:1', candidateRevision: 1, kind: 'diff', ref: 'diff:1' } }))
      expect(ledger.taskContext(taskRef)?.artifacts).toHaveLength(1)
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })
})
