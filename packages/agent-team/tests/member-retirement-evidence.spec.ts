/**
 * Card 173: a retired Member keeps the Artifact and rejection records it left on its Task.
 *
 * Card 96 already pins the attempt and checkpoint side of that promise; this file pins the two
 * collections it did not read. The snapshot is cloned before archival, so the comparison after it
 * runs on values rather than on the ledger handing the same frozen arrays back. The one cell
 * forbids dropping a Task's Artifact or rejection when its Member is archived, collectively or
 * per collection.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamArtifact, AgentTeamAttempt } from '../src/types/task-context.ts'
import { EmptyAdapter, cleanups, realHarness, requestId } from './helpers/member-harness.ts'

afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

describe('a retired Member keeps the Artifact and rejection records on its Task', () => {
  it('reads the same artifacts and rejections after archival as before it', async () => {
    const { ctx, workspaceId } = await realHarness(new EmptyAdapter())
    const team = ctx.agentTeam
    const ledger = (team as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const project = await team.createProject({
      requestId: requestId('173-project'), workspaceId, name: 'retirement-evidence', description: 'Evidence outlives the Member',
    })
    const started = await team.startThread({
      kind: 'task', requestId: requestId('173-task'), workspaceId, projectRef: project.project.projectRef, body: 'Evidence outlives the Member',
    })
    const taskRef = started.task?.taskRef
    if (taskRef === undefined) throw new Error('startThread produced no Task')
    const input = { workspaceId, taskRef }
    const checkpointId = 'checkpoint:173'
    await team.recordTaskCheckpoint({
      ...input, requestId: requestId('173-checkpoint'), checkpoint: {
        checkpointId, revision: 1, goal: 'keep the evidence after retirement',
        acceptanceContract: 'the Task records outlive the Member',
        facts: [{ statement: 'started from a Thread', source: { kind: 'thread' as const, threadRef: started.thread.threadRef } }],
      },
    })
    const source = await team.addMember({
      requestId: requestId('173-source'), workspaceId, handle: '173-source', description: '',
      presetId: 'team-member', projectRefs: [project.project.projectRef],
    })
    const sourceSessionId = source.sessions[0]?.sessionId
    if (sourceSessionId === undefined) throw new Error('source Member has no Session address')
    // The Worker is born from a real fork, so its Attempt arrives with the Member rather than being seeded.
    const worker = await team.addMember({
      requestId: requestId('173-worker'), workspaceId, handle: '173-worker', description: '',
      presetId: 'team-member', projectRefs: [project.project.projectRef],
      fork: { sourceSessionId, throughSeq: 0 },
      attempt: { taskRef, checkpointId, profileRevisionId: 'profile:synthetic-173', kind: 'implementation', candidateRevision: 1 },
    })
    const workerId = worker.status.member.memberId
    const born = ledger.taskContext(taskRef)?.attempts.find(entry => entry.memberId === workerId)
    if (born === undefined) throw new Error('the fork-born Worker Attempt is not in the Task context')

    const artifactOne: AgentTeamArtifact = {
      artifactId: 'artifact:173-1', attemptId: born.attemptId, candidateRevision: 1, kind: 'report', ref: 'synthetic://173/candidate-1',
    }
    const first = await team.recordTaskArtifact({ ...input, requestId: requestId('173-artifact-1'), artifact: artifactOne })
    expect(first.context.artifacts).toEqual([artifactOne])

    // The rejection is refused on another real Member's verification: the Worker must not both
    // implement revision 1 and verify it, and a retirement that sweeps the refusal away with the
    // Member would hide a record nobody can re-derive.
    const verifier = await team.addMember({
      requestId: requestId('173-verifier'), workspaceId, handle: '173-verifier', description: '',
      presetId: 'team-member', projectRefs: [project.project.projectRef],
    })
    const verifierId = verifier.status.member.memberId
    expect(verifierId).not.toBe(workerId)
    const verification: AgentTeamAttempt = {
      ...born, attemptId: 'attempt:173-verify-1', memberId: verifierId, kind: 'verification', status: 'completed',
    }
    await team.recordTaskAttempt({ ...input, requestId: requestId('173-verify-1'), attempt: verification })
    const finding = { findingId: 'finding:173-1', judgement: 'the candidate leaves one item unstated', observation: 'synthetic fixture item' }
    const rejection = { candidateRevision: 1, verifierAttemptId: verification.attemptId, findings: [finding] }
    const rejected = await team.recordTaskRejection({ ...input, requestId: requestId('173-reject-1'), rejection })
    expect(rejected.context.rejections).toEqual([rejection])

    // Revision 2 makes the snapshot cross revisions: the second Artifact hangs off a repair the
    // refusal above allowed, so dropping records per revision is caught by the same comparison.
    const repair: AgentTeamAttempt = { ...born, attemptId: 'attempt:173-repair-2', kind: 'repair', candidateRevision: 2, status: 'running' }
    await team.recordTaskAttempt({ ...input, requestId: requestId('173-repair-2'), attempt: repair })
    const artifactTwo: AgentTeamArtifact = {
      artifactId: 'artifact:173-2', attemptId: repair.attemptId, candidateRevision: 2, kind: 'report', ref: 'synthetic://173/candidate-2',
    }
    await team.recordTaskArtifact({ ...input, requestId: requestId('173-artifact-2'), artifact: artifactTwo })

    const before = ledger.taskContext(taskRef)
    if (before === undefined) throw new Error('the Task lost its context before archival')
    const artifactsBefore = structuredClone(before.artifacts)
    const rejectionsBefore = structuredClone(before.rejections)
    // The control: two empty collections would compare equal to two empty collections for every
    // state, so the snapshot itself must be non-empty and cross revisions before archival counts.
    expect(artifactsBefore).toHaveLength(2)
    expect(rejectionsBefore).toHaveLength(1)
    expect(artifactsBefore.map(entry => entry.candidateRevision)).toEqual([1, 2])
    expect(rejectionsBefore.map(entry => entry.candidateRevision)).toEqual([1])

    await team.archiveMember({ requestId: requestId('173-archive'), memberId: workerId })

    const after = ledger.taskContext(taskRef)
    // Named before the collections are read: a missing context is the failure, not a TypeError.
    expect(after, 'the Task context is gone after archival').toBeDefined()
    if (after === undefined) throw new Error('the Task lost its context at archival')
    expect(after.artifacts).toEqual(artifactsBefore)
    expect(after.rejections).toEqual(rejectionsBefore)
    // Both collections still point at the Attempts that produced them, the refusal at the other
    // Member's verification.
    expect(after.artifacts.map(entry => entry.attemptId)).toEqual([born.attemptId, repair.attemptId])
    expect(after.rejections[0]?.verifierAttemptId).toBe(verification.attemptId)
  })
})