/**
 * Card 95 / 269: the review layer — a Standing Member reviews the same candidate,
 * and its refusal names the verification of the revision it refuses.
 *
 * Two predicates did not exist before this card: a verification Attempt whose
 * Member implemented the revision it reviews, and a rejection that points at the
 * verification of a different revision. Each cell carries the legal case beside
 * the refused one, so a guard that refuses everything cannot pass as a guard.
 */
import { describe, expect, it } from 'vitest'
import { MemoryMediaPool } from './helpers/memory-backend.ts'
import { alpha, harness, requestId } from './helpers/host-harness.ts'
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
  const project = await test.ctx.agentTeam.createProject({ requestId: requestId('review-project'), workspaceId: alpha, name: 'review', description: 'Review work' })
  const started = await test.ctx.agentTeam.startThread({ kind: 'task', requestId: requestId('review-start'), workspaceId: alpha, projectRef: project.project.projectRef, body: 'Task' })
  const ledger = (test.ctx.agentTeam as unknown as { ledger: AgentTeamLedger }).ledger
  const result = started as unknown as { readonly task?: { readonly taskRef: AgentTeamTaskRef }; readonly thread?: { readonly threadRef: AgentTeamThreadRef } }
  const taskRef = result.task?.taskRef
  const threadRef = result.thread?.threadRef
  if (taskRef === undefined || threadRef === undefined) throw new Error('startThread produced no Task')
  return { test, ledger, taskRef, threadRef }
}

const prefix = (through: number): AgentTeamInheritedPrefix => ({ fromSeq: 0, throughSeq: through } as unknown as AgentTeamInheritedPrefix)

const checkpoint = (threadRef: AgentTeamThreadRef) => ({
  checkpointId: 'checkpoint:1',
  revision: 1,
  goal: 'ship the review layer',
  acceptanceContract: 'a reviewer that did not implement the revision',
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

const finding = (findingId: string) => ({ findingId, judgement: 'the candidate states its sources', observation: 'one fact carries none' })

describe('Task Context review', () => {
  it('refuses a verification written by the Member that implemented the candidate', async () => {
    const { test, ledger, taskRef, threadRef } = await boot()
    try {
      committed(await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-1'), workspaceId: alpha, taskRef, actor: host, checkpoint: checkpoint(threadRef) }))
      committed(await ledger.recordTaskAttempt({ requestId: requestId('implementation'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:implementation', 'member:implementer') }))
      await expect(ledger.recordTaskAttempt({ requestId: requestId('self-review'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:self-review', 'member:implementer', { kind: 'verification' }) }))
        .rejects.toThrow(/verifies candidate revision 1, which Member 'member:implementer' implemented in 'attempt:implementation'/)
      expect(ledger.taskContext(taskRef)?.attempts.map(entry => entry.kind)).toEqual(['implementation'])
      // The positive control: an independent reviewer commits, so the guard cannot
      // pass by refusing every verification.
      committed(await ledger.recordTaskAttempt({ requestId: requestId('independent'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:independent', 'member:reviewer', { kind: 'verification' }) }))
      expect(ledger.taskContext(taskRef)?.attempts.map(entry => [entry.kind, entry.memberId]))
        .toEqual([['implementation', 'member:implementer'], ['verification', 'member:reviewer']])
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('refuses a repair whose own Member reviews it', async () => {
    const { test, ledger, taskRef, threadRef } = await boot()
    try {
      committed(await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-1'), workspaceId: alpha, taskRef, actor: host, checkpoint: checkpoint(threadRef) }))
      committed(await ledger.recordTaskAttempt({ requestId: requestId('implementation'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:implementation', 'member:implementer') }))
      committed(await ledger.recordTaskAttempt({ requestId: requestId('verifier-1'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:verifier-1', 'member:reviewer', { kind: 'verification' }) }))
      committed(await ledger.recordTaskRejection({ requestId: requestId('rejection-1'), workspaceId: alpha, taskRef, actor: host,
        rejection: { candidateRevision: 1, verifierAttemptId: 'attempt:verifier-1', findings: [finding('finding:1')] } }))
      committed(await ledger.recordTaskAttempt({ requestId: requestId('repair-1'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:repair-1', 'member:implementer', { kind: 'repair', candidateRevision: 2 }) }))
      await expect(ledger.recordTaskAttempt({ requestId: requestId('self-review-2'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:self-review-2', 'member:implementer', { kind: 'verification', candidateRevision: 2 }) }))
        .rejects.toThrow(/verifies candidate revision 2, which Member 'member:implementer' implemented in 'attempt:repair-1'/)
      committed(await ledger.recordTaskAttempt({ requestId: requestId('verifier-2'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:verifier-2', 'member:reviewer', { kind: 'verification', candidateRevision: 2 }) }))
      expect(ledger.taskContext(taskRef)?.attempts.map(entry => entry.candidateRevision)).toEqual([1, 1, 2, 2])
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('allows a verification on a revision no Member has implemented yet', async () => {
    const { test, ledger, taskRef, threadRef } = await boot()
    try {
      committed(await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-1'), workspaceId: alpha, taskRef, actor: host, checkpoint: checkpoint(threadRef) }))
      // An empty implementer set is not a violation: reviewing straight from a
      // Checkpoint has no implementer to be independent of.
      committed(await ledger.recordTaskAttempt({ requestId: requestId('verifier-1'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:verifier-1', 'member:reviewer', { kind: 'verification' }) }))
      expect(ledger.taskContext(taskRef)?.attempts).toHaveLength(1)
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('refuses a rejection that names the verification of another revision', async () => {
    const { test, ledger, taskRef, threadRef } = await boot()
    try {
      committed(await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-1'), workspaceId: alpha, taskRef, actor: host, checkpoint: checkpoint(threadRef) }))
      committed(await ledger.recordTaskAttempt({ requestId: requestId('implementation'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:implementation', 'member:implementer') }))
      committed(await ledger.recordTaskAttempt({ requestId: requestId('verifier-1'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:verifier-1', 'member:reviewer', { kind: 'verification' }) }))
      committed(await ledger.recordTaskRejection({ requestId: requestId('rejection-1'), workspaceId: alpha, taskRef, actor: host,
        rejection: { candidateRevision: 1, verifierAttemptId: 'attempt:verifier-1', findings: [finding('finding:1')] } }))
      committed(await ledger.recordTaskAttempt({ requestId: requestId('repair-1'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:repair-1', 'member:implementer', { kind: 'repair', candidateRevision: 2 }) }))
      committed(await ledger.recordTaskAttempt({ requestId: requestId('verifier-2'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:verifier-2', 'member:reviewer', { kind: 'verification', candidateRevision: 2 }) }))
      // Refusing revision 2 on the strength of a review of revision 1 would record a
      // refusal nobody made.
      await expect(ledger.recordTaskRejection({ requestId: requestId('rejection-stale'), workspaceId: alpha, taskRef, actor: host,
        rejection: { candidateRevision: 2, verifierAttemptId: 'attempt:verifier-1', findings: [finding('finding:2')] } }))
        .rejects.toThrow(/names verification 'attempt:verifier-1', which verifies candidate revision 1/)
      expect(ledger.taskContext(taskRef)?.rejections.map(entry => entry.candidateRevision)).toEqual([1])
      committed(await ledger.recordTaskRejection({ requestId: requestId('rejection-2'), workspaceId: alpha, taskRef, actor: host,
        rejection: { candidateRevision: 2, verifierAttemptId: 'attempt:verifier-2', findings: [finding('finding:2')] } }))
      expect(ledger.taskContext(taskRef)?.rejections.map(entry => entry.candidateRevision)).toEqual([1, 2])
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('refuses an implementation or repair written by a Member that already verified that revision', async () => {
    const { test, ledger, taskRef, threadRef } = await boot()
    try {
      committed(await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-1'), workspaceId: alpha, taskRef, actor: host, checkpoint: checkpoint(threadRef) }))
      // The other write order: the review is written first, so the implementer set is
      // empty at that moment. Which attempt lands first must not decide the verdict.
      committed(await ledger.recordTaskAttempt({ requestId: requestId('verifier-1'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:verifier-1', 'member:reviewer', { kind: 'verification' }) }))
      await expect(ledger.recordTaskAttempt({ requestId: requestId('implementation-after-review'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:implementation-after-review', 'member:reviewer') }))
        .rejects.toThrow(/writes candidate revision 1 as Member 'member:reviewer', which already reviewed it in 'attempt:verifier-1'/)
      committed(await ledger.recordTaskAttempt({ requestId: requestId('implementation'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:implementation', 'member:implementer') }))
      committed(await ledger.recordTaskRejection({ requestId: requestId('rejection-1'), workspaceId: alpha, taskRef, actor: host,
        rejection: { candidateRevision: 1, verifierAttemptId: 'attempt:verifier-1', findings: [finding('finding:1')] } }))
      committed(await ledger.recordTaskAttempt({ requestId: requestId('verifier-2'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:verifier-2', 'member:reviewer', { kind: 'verification', candidateRevision: 2 }) }))
      await expect(ledger.recordTaskAttempt({ requestId: requestId('repair-after-review'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:repair-after-review', 'member:reviewer', { kind: 'repair', candidateRevision: 2 }) }))
        .rejects.toThrow(/writes candidate revision 2 as Member 'member:reviewer', which already reviewed it in 'attempt:verifier-2'/)
      committed(await ledger.recordTaskAttempt({ requestId: requestId('repair-1'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:repair-1', 'member:implementer', { kind: 'repair', candidateRevision: 2 }) }))
      expect(ledger.taskContext(taskRef)?.attempts.map(entry => [entry.kind, entry.memberId])).toEqual([
        ['verification', 'member:reviewer'],
        ['implementation', 'member:implementer'],
        ['verification', 'member:reviewer'],
        ['repair', 'member:implementer'],
      ])
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('refuses a rejection of a candidate revision nothing produced', async () => {
    const { test, ledger, taskRef, threadRef } = await boot()
    try {
      committed(await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-1'), workspaceId: alpha, taskRef, actor: host, checkpoint: checkpoint(threadRef) }))
      // Reviewing a revision no attempt produced is still legal on its own; what must
      // not be legal is turning that review into a refusal, because the rejection is
      // what moves the revision counter forward.
      committed(await ledger.recordTaskAttempt({ requestId: requestId('verifier-5'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:verifier-5', 'member:reviewer', { kind: 'verification', candidateRevision: 5 }) }))
      await expect(ledger.recordTaskRejection({ requestId: requestId('rejection-5'), workspaceId: alpha, taskRef, actor: host,
        rejection: { candidateRevision: 5, verifierAttemptId: 'attempt:verifier-5', findings: [finding('finding:5')] } }))
        .rejects.toThrow(/rejection of candidate revision 5 needs an attempt that produced that candidate/)
      expect(ledger.taskContext(taskRef)?.rejections).toHaveLength(0)
      // The positive control: a revision that an attempt produced can be refused.
      committed(await ledger.recordTaskAttempt({ requestId: requestId('implementation'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:implementation', 'member:implementer') }))
      committed(await ledger.recordTaskAttempt({ requestId: requestId('verifier-1'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:verifier-1', 'member:reviewer', { kind: 'verification' }) }))
      committed(await ledger.recordTaskRejection({ requestId: requestId('rejection-1'), workspaceId: alpha, taskRef, actor: host,
        rejection: { candidateRevision: 1, verifierAttemptId: 'attempt:verifier-1', findings: [finding('finding:1')] } }))
      expect(ledger.taskContext(taskRef)?.rejections.map(entry => entry.candidateRevision)).toEqual([1])
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('walks one rejection into exactly one repair and one new revision', async () => {
    const { test, ledger, taskRef, threadRef } = await boot()
    try {
      committed(await ledger.recordTaskCheckpoint({ requestId: requestId('checkpoint-1'), workspaceId: alpha, taskRef, actor: host, checkpoint: checkpoint(threadRef) }))
      committed(await ledger.recordTaskAttempt({ requestId: requestId('implementation'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:implementation', 'member:implementer') }))
      committed(await ledger.recordTaskArtifact({ requestId: requestId('artifact-1'), workspaceId: alpha, taskRef, actor: host,
        artifact: { artifactId: 'artifact:1', attemptId: 'attempt:implementation', candidateRevision: 1, kind: 'diff', ref: 'diff:1' } }))
      committed(await ledger.recordTaskAttempt({ requestId: requestId('verifier-1'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:verifier-1', 'member:reviewer', { kind: 'verification' }) }))
      committed(await ledger.recordTaskRejection({ requestId: requestId('rejection-1'), workspaceId: alpha, taskRef, actor: host,
        rejection: { candidateRevision: 1, verifierAttemptId: 'attempt:verifier-1', findings: [finding('finding:1')] } }))
      // The refused revision cannot be retried in place; only a repair opens revision 2.
      await expect(ledger.recordTaskAttempt({ requestId: requestId('retry-1'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:retry-1', 'member:implementer', { candidateRevision: 1 }) }))
        .rejects.toThrow(/the revision after the last rejection is 2/)
      committed(await ledger.recordTaskAttempt({ requestId: requestId('repair-1'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:repair-1', 'member:implementer', { kind: 'repair', candidateRevision: 2 }) }))
      committed(await ledger.recordTaskAttempt({ requestId: requestId('verifier-2'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:verifier-2', 'member:reviewer', { kind: 'verification', candidateRevision: 2 }) }))
      const context = ledger.taskContext(taskRef)!
      // Both revision values, not "the counter went up by one".
      expect([...new Set(context.attempts.map(entry => entry.candidateRevision))].sort()).toEqual([1, 2])
      expect(context.attempts.map(entry => [entry.kind, entry.candidateRevision, entry.memberId])).toEqual([
        ['implementation', 1, 'member:implementer'],
        ['verification', 1, 'member:reviewer'],
        ['repair', 2, 'member:implementer'],
        ['verification', 2, 'member:reviewer'],
      ])
      expect(context.rejections.map(entry => [entry.candidateRevision, entry.verifierAttemptId])).toEqual([[1, 'attempt:verifier-1']])
      expect(context.rejections[0]?.findings.map(entry => entry.findingId)).toEqual(['finding:1'])
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })
})