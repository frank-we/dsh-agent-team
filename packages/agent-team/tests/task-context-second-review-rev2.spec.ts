/**
 * Card 176 / 373: after a repair, the second review of revision 2 can land new Findings.
 *
 * The already-delivered world of Card 141: a real fork-born Worker Attempt, a first artifact, a real
 * other-Member verification of revision 1, a revision-1 rejection, a revision-2 repair Attempt, and
 * the second artifact. 141 stops at artifact2; the guard ledger is registered elsewhere
 * (task-context-verification / task-context-host-entries) on seeded worlds. What no cell runs is the
 * combination this file adds: that same delivered world carried through a full second review — a real
 * other Member's verification of revision 2 and a Host-entry revision-2 rejection with new Findings —
 * while every first-round record stays verbatim.
 *
 * Cell discipline (card 176 §4, red-set readings corrected by ⑤ preflight 52523): one cell, three
 * assertion faces in a fixed order — R2 (rejections) first, W (attempts[3]) second, H1 (first-round
 * records) last — so a fold knife reddens R2 and the later faces are never executed. Both knives
 * (fold rejection branch no-op; replace instead of append) redden exactly {C2-R2}; the two knives are
 * distinguished by the diff content of the same face, and H1's rej1 half is recorded as a
 * same-mechanism observation face with no knife of its own (its tooth lives in the R2 diff plus 141's
 * registered cell), never as two independent proofs. The "rejections [1,2]" of host-entries ③ is the
 * same append mechanism on a seeded world; this cell is the real-birth world observation face.
 */
import { expect, it } from 'vitest'
import type { AgentTeamArtifact, AgentTeamAttempt } from '../src/types/task-context.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { bootMemberHarness, requestId } from './helpers/member-boot.ts'

it('a second review after repair lands new Findings on revision 2 and keeps the first round verbatim', async () => {
  const h = await bootMemberHarness(undefined, 'jsonl', undefined, false, 'sqlite')
  let phase = 'setup: the delivered 141 world through artifact2'
  try {
    const team = h.ctx.agentTeam
    const ledger = (team as unknown as { readonly ledger: AgentTeamLedger }).ledger
    const project = await team.createProject({
      requestId: requestId('176-project'), workspaceId: h.workspaceId,
      name: 'second-review-rev2', description: '',
    })
    const started = await team.startThread({
      kind: 'task', requestId: requestId('176-task'), workspaceId: h.workspaceId,
      projectRef: project.project.projectRef, body: 'second review on repair revision journey',
    })
    const taskRef = started.task?.taskRef
    if (taskRef === undefined) throw new Error('startThread produced no Task')
    const input = { workspaceId: h.workspaceId, taskRef }
    const checkpointId = 'checkpoint:176'
    const checkpoint = {
      checkpointId, revision: 1, goal: 'second review lands on repair revision', acceptanceContract: 'same Task lineage',
      facts: [{ statement: 'the actual Task anchor', source: { kind: 'thread' as const, threadRef: started.thread.threadRef } }],
    }
    await team.recordTaskCheckpoint({ ...input, requestId: requestId('176-checkpoint'), checkpoint })
    const add = (handle: string) => team.addMember({
      requestId: requestId(`176-${handle}`), workspaceId: h.workspaceId,
      handle, description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
    })
    const source = await add('source')
    const sourceSessionId = source.sessions[0]?.sessionId
    if (sourceSessionId === undefined) throw new Error('source Member has no Session address')
    const sourceAgent = h.ctx.agents.get(sourceSessionId)!
    expect(sourceAgent.session.snapshotEvents().slice(0, 1), 'setup: the source Session has a real prefix').toHaveLength(1)
    const worker = await team.addMember({
      requestId: requestId('176-worker'), workspaceId: h.workspaceId,
      handle: 'worker', description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
      fork: { sourceSessionId, throughSeq: 0 },
      attempt: { taskRef, checkpointId, profileRevisionId: 'profile:synthetic-176', kind: 'implementation', candidateRevision: 1 },
    })
    const workerId = worker.status.member.memberId
    const born = ledger.taskContext(taskRef)!.attempts.find(entry => entry.memberId === workerId)!
    expect(born, 'setup only: the real fork-born Attempt exists').toBeDefined()

    const artifact1: AgentTeamArtifact = {
      artifactId: 'artifact:176-1', attemptId: born.attemptId, candidateRevision: 1,
      kind: 'report', ref: 'synthetic://176/candidate-1',
    }
    await team.recordTaskArtifact({ ...input, requestId: requestId('176-artifact1'), artifact: artifact1 })
    const verifier = await add('verifier')
    expect(verifier.status.member.memberId).not.toBe(workerId)
    const verification1: AgentTeamAttempt = {
      ...born, attemptId: 'attempt:verify-176-1', memberId: verifier.status.member.memberId,
      kind: 'verification', status: 'completed',
    }
    await team.recordTaskAttempt({ ...input, requestId: requestId('176-verify1'), attempt: verification1 })
    const finding1 = { findingId: 'finding:176-1', judgement: 'synthetic candidate has a missing item', observation: 'fixture missing item' }
    const rejection1 = { candidateRevision: 1, verifierAttemptId: verification1.attemptId, findings: [finding1] }
    await team.recordTaskRejection({ ...input, requestId: requestId('176-reject1'), rejection: rejection1 })
    const repair: AgentTeamAttempt = { ...born, attemptId: 'attempt:repair-176-2', kind: 'repair', candidateRevision: 2, status: 'running' }
    await team.recordTaskAttempt({ ...input, requestId: requestId('176-repair2'), attempt: repair })
    const artifact2: AgentTeamArtifact = {
      artifactId: 'artifact:176-2', attemptId: repair.attemptId, candidateRevision: 2,
      kind: 'report', ref: 'synthetic://176/candidate-2',
    }
    await team.recordTaskArtifact({ ...input, requestId: requestId('176-artifact2'), artifact: artifact2 })

    phase = 'positive control: before the second review the Task matches the 141 final shape'
    const snapshot = structuredClone(ledger.taskContext(taskRef)!)
    expect(snapshot.attempts, 'positive control: three first-round Attempts, non-empty baseline').toHaveLength(3)
    expect(snapshot.rejections, 'positive control: the first-round rejection is on record').toEqual([rejection1])
    expect(snapshot.artifacts, 'positive control: both candidate artifacts are on record').toEqual([artifact1, artifact2])

    phase = 'C2: the second review — a real other Member verifies revision 2, the Host lands its rejection'
    const verifier2 = await add('verifier-2')
    expect(verifier2.status.member.memberId).not.toBe(workerId)
    expect(verifier2.status.member.memberId).not.toBe(verifier.status.member.memberId)
    const verification2: AgentTeamAttempt = {
      ...born, attemptId: 'attempt:verify-176-2', memberId: verifier2.status.member.memberId,
      kind: 'verification', candidateRevision: 2, status: 'completed',
    }
    const verified2 = await team.recordTaskAttempt({ ...input, requestId: requestId('176-verify2'), attempt: verification2 })
    expect(verified2.context.taskRef, 'world liveness: the second verification committed').toBe(taskRef)
    const finding2 = { findingId: 'finding:176-2', judgement: 'repair still misses the item', observation: 'second-round fixture finding' }
    const rejection2 = { candidateRevision: 2, verifierAttemptId: verification2.attemptId, findings: [finding2] }
    const rejected2 = await team.recordTaskRejection({ ...input, requestId: requestId('176-reject2'), rejection: rejection2 })
    expect(rejected2.context.taskRef, 'world liveness: the second rejection committed').toBe(taskRef)

    phase = 'C2: the three faces, in the fixed order R2 then W then H1'
    const context = ledger.taskContext(taskRef)!
    console.log('176-readings', JSON.stringify({ attempts: context.attempts, rejections: context.rejections }))
    // Order is the point (card 176 §4): R2 first so each fold knife reddens here; W and H1 below
    // are never executed by a knife run.
    expect(context.rejections, 'R2: both rejections are on record, the second with its new Findings')
      .toEqual([rejection1, rejection2])
    expect(context.attempts[3], 'W: the fourth Attempt is the real other Member\'s revision-2 verification')
      .toEqual(verification2)
    expect(context.rejections[0], 'H1: the first-round rejection is unchanged').toEqual(snapshot.rejections[0])
    expect(context.artifacts, 'H1: both first-round artifacts are unchanged').toEqual(snapshot.artifacts)
    expect(context.attempts.slice(0, 3), 'H1: the three first-round Attempts are unchanged')
      .toEqual(snapshot.attempts)
  } catch (error) {
    console.error('176 first failure', phase, error)
    throw error
  } finally {
    await h.dispose()
  }
})
