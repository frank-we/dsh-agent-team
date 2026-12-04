import { expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFile, realpath, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamArtifact, AgentTeamAttempt, AgentTeamTaskContextResult } from '../src/types/task-context.ts'
import { bootMemberHarness, requestId } from './helpers/member-boot.ts'

it('links a real fork-born Worker to synthetic Host Artifact, Findings and revision-2 repair records on one Task', async () => {
  const require = createRequire(import.meta.url)
  const checkout = resolve(import.meta.dirname, '../../..')
  const assembly = await Promise.all([
    ['@contexera/dsh-agent-team/member-context', 'packages/agent-team/lib/member-context.js'],
    ['@contexera/dsh-agent-team/member-time-context', 'packages/agent-team/lib/member-time-context.js'],
    ['@contexera/dsh-agent-team/tools', 'packages/tool-agent-team/lib/index.js'],
  ].map(async ([specifier, relativePath]) => {
    const path = await realpath(require.resolve(specifier!))
    expect(path, `${specifier} must resolve to this checkout's real lib`).toBe(join(checkout, relativePath!))
    return { specifier, path, sha256: createHash('sha256').update(await readFile(path)).digest('hex') }
  }))
  console.log('141 assembly', JSON.stringify(assembly))
  const h = await bootMemberHarness(undefined, 'jsonl', undefined, false, 'sqlite')
  const readings: Array<{ phase: string; value: unknown }> = []
  let phase = 'W: real Task and Checkpoint'
  const record = (value: unknown) => {
    readings.push({ phase, value: JSON.parse(JSON.stringify(value)) })
    console.log('141 reading', JSON.stringify(readings.at(-1)))
  }
  try {
    const team = h.ctx.agentTeam
    const ledger = (team as unknown as { readonly ledger: AgentTeamLedger }).ledger
    const project = await team.createProject({
      requestId: requestId('141-project'), workspaceId: h.workspaceId,
      name: 'repair-readings', description: '',
    })
    const started = await team.startThread({
      kind: 'task', requestId: requestId('141-task'), workspaceId: h.workspaceId,
      projectRef: project.project.projectRef, body: 'synthetic Host record journey',
    })
    const taskRef = started.task?.taskRef
    if (taskRef === undefined) throw new Error('startThread produced no Task')
    const input = { workspaceId: h.workspaceId, taskRef }
    const checkpointId = 'checkpoint:141'
    const checkpoint = {
      checkpointId, revision: 1, goal: 'record one linked journey', acceptanceContract: 'same Task lineage',
      facts: [{ statement: 'the actual Task anchor', source: { kind: 'thread' as const, threadRef: started.thread.threadRef } }],
    }
    const checkpointResult = await team.recordTaskCheckpoint({ ...input, requestId: requestId('141-checkpoint'), checkpoint })
    record(checkpointResult)
    expect(checkpointResult.context.taskRef).toBe(taskRef)
    expect(checkpointResult.context.checkpoints).toEqual([checkpoint])
    const add = (handle: string) => team.addMember({
      requestId: requestId(`141-${handle}`), workspaceId: h.workspaceId,
      handle, description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
    })
    const source = await add('source')
    const sourceSessionId = source.sessions[0]?.sessionId
    if (sourceSessionId === undefined) throw new Error('source Member has no Session address')
    const sourceAgent = h.ctx.agents.get(sourceSessionId)!
    expect(sourceAgent).toBeDefined()
    const sourcePrefix = sourceAgent.session.snapshotEvents().slice(0, 1)
    expect(sourcePrefix).toHaveLength(1)

    phase = 'W: fork-born automatic Attempt'
    const worker = await team.addMember({
      requestId: requestId('141-worker'), workspaceId: h.workspaceId,
      handle: 'worker', description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
      fork: { sourceSessionId, throughSeq: 0 },
      attempt: { taskRef, checkpointId, profileRevisionId: 'profile:synthetic-141', kind: 'implementation', candidateRevision: 1 },
    })
    const workerId = worker.status.member.memberId
    const workerSessionId = worker.sessions[0]?.sessionId
    if (workerSessionId === undefined) throw new Error('fork-born Worker has no Session address')
    const workerAgent = h.ctx.agents.get(workerSessionId)!
    expect(workerAgent, 'the fork-born Worker must have a real Agent').toBeDefined()
    const bornContext = ledger.taskContext(taskRef)!
    expect(bornContext, 'the original Task must retain its context').toBeDefined()
    const born = bornContext.attempts.find(entry => entry.memberId === workerId)!
    expect(born, 'addMember fork must automatically record the Worker Attempt').toBeDefined()
    record({ taskRef, source, worker, bornContext, inheritedEvents: workerAgent.session.snapshotEvents().slice(0, 2) })
    expect(workerId).not.toBe(source.status.member.memberId)
    expect(workerSessionId).not.toBe(sourceSessionId)
    expect(workerAgent).toBeDefined()
    expect(bornContext.taskRef).toBe(taskRef)
    expect(bornContext.attempts).toHaveLength(1)
    expect(born).toMatchObject({ memberId: workerId, checkpointId, profileRevisionId: 'profile:synthetic-141', kind: 'implementation', candidateRevision: 1, status: 'running' })
    expect(born.attemptId).toMatch(/^attempt:/)
    expect(born.inheritedPrefix).toEqual(worker.inheritedPrefix)
    expect(born.inheritedPrefix).toEqual({ fromSeq: 0, throughSeq: 0 })
    expect(workerAgent.session.inheritedEventCount).toBe(1)
    expect(workerAgent.session.snapshotEvents().slice(0, 1)).toEqual(sourcePrefix)
    expect(workerAgent.session.snapshotEvents()[1]).toMatchObject({ seq: 1, type: 'session/end-seed', data: { inherited: true } })
    const bornSnapshot = structuredClone(born)

    phase = 'A: first synthetic Artifact on the running born Attempt'
    const artifact1: AgentTeamArtifact = {
      artifactId: 'artifact:141-1', attemptId: born.attemptId, candidateRevision: 1,
      kind: 'report', ref: 'synthetic://141/candidate-1',
    }
    const first = await team.recordTaskArtifact({ ...input, requestId: requestId('141-artifact1'), artifact: artifact1 })
    record(first)
    expect(first.context.artifacts).toEqual([artifact1])
    expect(first.context.attempts).toEqual([bornSnapshot])

    phase = 'R: another real Member and synthetic verification Findings'
    const verifier = await add('verifier')
    expect(verifier.status.member.memberId).not.toBe(workerId)
    const verifierSessionId = verifier.sessions[0]?.sessionId
    if (verifierSessionId === undefined) throw new Error('Verifier Member has no Session address')
    expect(h.ctx.agents.get(verifierSessionId)).toBeDefined()
    const verification: AgentTeamAttempt = {
      ...born, attemptId: 'attempt:verify-141-1', memberId: verifier.status.member.memberId,
      kind: 'verification', status: 'completed',
    }
    const verified = await team.recordTaskAttempt({ ...input, requestId: requestId('141-verify1'), attempt: verification })
    record({ verifier, verified })
    expect(verified.context.attempts).toEqual([bornSnapshot, verification])
    const finding = { findingId: 'finding:141-1', judgement: 'synthetic candidate has a missing item', observation: 'fixture missing item' }
    const rejection = { candidateRevision: 1, verifierAttemptId: verification.attemptId, findings: [finding] }
    const rejected = await team.recordTaskRejection({ ...input, requestId: requestId('141-reject1'), rejection })
    record(rejected)
    expect(rejected.context.rejections).toEqual([rejection])
    const beforeRepair = structuredClone(ledger.taskContext(taskRef)!)
    expect(beforeRepair.artifacts).toEqual([artifact1])

    phase = 'R: revision-2 repair and second synthetic Artifact'
    const repair: AgentTeamAttempt = { ...born, attemptId: 'attempt:repair-141-2', kind: 'repair', candidateRevision: 2, status: 'running' }
    const repaired = await team.recordTaskAttempt({ ...input, requestId: requestId('141-repair2'), attempt: repair })
    record(repaired)
    expect(repaired.context.attempts).toEqual([bornSnapshot, verification, repair])
    const artifact2: AgentTeamArtifact = {
      artifactId: 'artifact:141-2', attemptId: repair.attemptId, candidateRevision: 2,
      kind: 'report', ref: 'synthetic://141/candidate-2',
    }
    const delivered = await team.recordTaskArtifact({ ...input, requestId: requestId('141-artifact2'), artifact: artifact2 })
    record(delivered)

    phase = 'H: original facts retained in the same Task'
    const context = ledger.taskContext(taskRef)!
    const expected: AgentTeamTaskContextResult['context'] = {
      taskRef, checkpoints: [checkpoint], attempts: [bornSnapshot, verification, repair],
      artifacts: [artifact1, artifact2], rejections: [rejection], manifests: [],
    }
    expect(delivered.context).toEqual(expected)
    expect(context).toEqual(expected)
    expect(context.attempts[0]).toEqual(beforeRepair.attempts[0])
    expect(context.artifacts[0]).toEqual(beforeRepair.artifacts[0])
    expect(context.attempts[0]?.status).toBe('running')
    record({ taskRef, workerId, verifierId: verifier.status.member.memberId, context })
  } catch (error) {
    console.error('141 first failure', phase, error)
    throw error
  } finally {
    try {
      const output = process.env.RE2_141_READINGS
      if (output !== undefined) await writeFile(output, JSON.stringify({ sampledAt: new Date().toISOString(), phase, assembly, readings }, null, 2) + '\n')
    } finally {
      await h.dispose()
    }
  }
})
