/**
 * Card 175 / 372: the existing Checkpoint Spawn leaves no verdict behind.
 *
 * The already-delivered world of Card 143: a recorded checkpoint, a fork-born implementer Attempt, a
 * candidate and an evidence Artifact, and a `checkpointSpawn` whose manifest names that material.
 * What no cell in the register asserts is the negative side of the same path: the spawn plus one
 * ordinary answered turn must record no rejection and birth no `kind:'verification'` Attempt by
 * itself. That is this file's one cell, and its two assertion faces are asserted in a fixed order —
 * `rejections` first, `attempts` second — so that a knife injecting a whole verdict (attempt plus
 * rejection) reddens the rejections face while the attempts face is never executed, and a knife
 * injecting only an attempt reddens the attempts face with the rejections face green.
 *
 * Intersection self-check with the register (card 175 §2): this file's assertion set is exactly
 * {rejections toEqual([]), attempts toEqual([born])} plus world-liveness evidence (spawn returned a
 * spawned Member address, and the spawned Member's own turn reached `turn/end` completed). It does
 * not repeat 143's D (implementer reasoning), I (manifest material delivered), X (no inheritance),
 * A (answer text) or M (manifests toEqual) faces, and does not repeat `checkpoint-spawn.spec.ts`'s
 * inheritance-count and two-birth-path cells.
 */
import { expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse, waitFor } from './helpers/member-boot.ts'

const V_INPUT = 'VERIFY_CANDIDATE_175'

/** Answers the spawned Member's ordinary turn; every other request gets a neutral reply. */
class SpawnNoVerdictAdapter extends ScriptedAdapter {
  target: string | undefined

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const sessionId = (options as { readonly sessionId?: string }).sessionId
    const requested = options.messages.some(m => m.content.some(p => p.type === 'text' && p.text === V_INPUT))
    this.enqueue(textResponse(sessionId === this.target && options.purpose === undefined && requested
      ? '175 spawned ordinary answered' : '175 setup answered'))
    yield* super.stream(options)
  }
}

it('spawn plus an answered turn records no rejection and births no verification Attempt', async () => {
  const adapter = new SpawnNoVerdictAdapter()
  const h = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite', {
    ordinaryDelivery: { windowMs: 0, cooldownMs: 0 },
  })
  let phase = 'setup: checkpoint, fork-born implementer, candidate and evidence'
  try {
    const team = h.ctx.agentTeam
    const ledger = (team as unknown as { readonly ledger: AgentTeamLedger }).ledger
    const project = await team.createProject({
      requestId: requestId('175-project'), workspaceId: h.workspaceId,
      name: 'spawn-no-verdict', description: '',
    })
    const started = await team.startThread({
      kind: 'task', requestId: requestId('175-task'), workspaceId: h.workspaceId,
      projectRef: project.project.projectRef, body: 'spawn leaves no verdict probe',
    })
    const taskRef = started.task?.taskRef
    if (taskRef === undefined) throw new Error('startThread produced no Task')
    const input = { workspaceId: h.workspaceId, taskRef }
    const checkpointId = 'checkpoint:175'
    await team.recordTaskCheckpoint({
      ...input, requestId: requestId('175-checkpoint'),
      checkpoint: {
        checkpointId, revision: 1, goal: 'SPAWN_NO_VERDICT_GOAL_175', acceptanceContract: 'SPAWN_NO_VERDICT_AC_175',
        facts: [{ statement: 'real Task anchor', source: { kind: 'thread' as const, threadRef: started.thread.threadRef } }],
      },
    })
    const source = await team.addMember({
      requestId: requestId('175-research'), workspaceId: h.workspaceId,
      handle: 'research', description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
    })
    const sourceSessionId = source.sessions[0]?.sessionId
    if (sourceSessionId === undefined) throw new Error('source Member has no Session address')
    const worker = await team.addMember({
      requestId: requestId('175-implementer'), workspaceId: h.workspaceId,
      handle: 'implementer', description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
      fork: { sourceSessionId, throughSeq: 0 },
      attempt: { taskRef, checkpointId, profileRevisionId: 'profile:synthetic-175', kind: 'implementation', candidateRevision: 1 },
    })
    const born = ledger.taskContext(taskRef)!.attempts.find(a => a.memberId === worker.status.member.memberId)!
    expect(born, 'setup only: the fork-born Attempt exists; this file claims no automatic birth').toBeDefined()
    const candidate = {
      artifactId: 'artifact:175-candidate-1', attemptId: born.attemptId, candidateRevision: 1,
      kind: 'report' as const, ref: 'synthetic://175/fixed-candidate-1',
    }
    const evidence = { ...candidate, artifactId: 'artifact:175-evidence-1', ref: 'synthetic://175/evidence-1' }
    await team.recordTaskArtifact({ ...input, requestId: requestId('175-candidate'), artifact: candidate })
    await team.recordTaskArtifact({ ...input, requestId: requestId('175-evidence'), artifact: evidence })
    const held = ledger.taskContext(taskRef)!
    const checkpoint = held.checkpoints[0]!

    phase = 'positive control: before the spawn the Task holds exactly the born Attempt'
    expect(ledger.taskContext(taskRef)!.attempts,
      'positive control: the non-empty baseline the two faces are compared against').toEqual([born])

    phase = 'spawn: a manifest-only inclusion spawn, then one ordinary answered turn'
    const manifest = {
      manifestId: 'manifest:175-verifier',
      entries: [
        { kind: 'fact' as const, checkpointId, statement: checkpoint.goal },
        { kind: 'fact' as const, checkpointId, statement: checkpoint.acceptanceContract },
        { kind: 'artifact' as const, artifactId: candidate.artifactId, ref: candidate.ref },
        { kind: 'artifact' as const, artifactId: evidence.artifactId, ref: evidence.ref },
      ],
    }
    const spawned = await team.checkpointSpawn({ ...input, requestId: requestId('175-verifier'), manifest,
      handle: 'verifier', description: '', presetId: 'team-member', projectRefs: [project.project.projectRef] })
    const spawnedSessionId = spawned.sessions[0]?.sessionId
    if (spawnedSessionId === undefined) throw new Error('spawned Member has no Session address')
    expect(spawned.status.member.handle, 'spawn committed: the spawned Member is the verifier').toBe('verifier')
    const v = h.ctx.agents.get(spawnedSessionId)!
    expect(v).toBeDefined()
    await v.whenIdle()
    await team.drainRouteWriters()
    const eventV = v.session.ownEvents().length
    adapter.target = String(v.session.id)
    v.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: V_INPUT }] }))
    await waitFor(() => v.session.ownEvents().slice(eventV).some(e => e.type === 'turn/end') ? true : undefined, 10_000)
    await v.whenIdle()
    await team.drainRouteWriters()
    const events = v.session.ownEvents().slice(eventV)
    expect(events.filter(e => e.type === 'turn/end').map(e => e.data.reason.kind),
      'world liveness: the spawned Member answered in a completed turn').toContain('completed')

    phase = 'cell: the spawn plus answer recorded no rejection and no verification Attempt'
    const after = ledger.taskContext(taskRef)!
    console.log('175-readings', JSON.stringify({
      spawnedMemberId: spawned.status.member.memberId, spawnedSessionId,
      attempts: after.attempts, rejections: after.rejections,
      turnEnds: events.filter(e => e.type === 'turn/end').map(e => e.data.reason.kind),
    }))
    // Order is the point (card 175 §4): a whole-verdict knife reddens rejections first, so the
    // attempts face below is never executed and cannot borrow the rejections knife's tooth.
    expect(after.rejections, 'spawn plus an answered turn records no rejection').toEqual([])
    expect(after.attempts, 'spawn plus an answered turn births no verification Attempt').toEqual([born])
  } catch (error) {
    console.error('175 first failure', phase, error)
    throw error
  } finally {
    await h.dispose()
  }
})
