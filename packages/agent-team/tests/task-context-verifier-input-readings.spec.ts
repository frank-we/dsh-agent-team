/**
 * Card 143 / 320: the real Verifier input and answer of the existing Checkpoint Spawn.
 *
 * The spawn path is already read by `checkpoint-spawn.spec.ts` at the assembly face; the one
 * reading it does not hold is the real ordinary request the spawned Member's Agent sends and
 * the turn that answers it. That is this file: the Implementer first proves it carries
 * reasoning of its own (D), the spawn hands over only the recorded material (I), the same
 * reasoning marker is absent from the Verifier's real request (X), the turn after V_INPUT
 * answers and completes (A), and the ledger holds the manifest that names the candidate and
 * evidence (M).
 *
 * Every assertion reads a real request captured by the adapter or a real Session event slice —
 * the skeleton this realizes is the frozen card body, and the marker strings are unique enough
 * that a substring match cannot occur by accident.
 */
import { expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFile, realpath, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse, waitFor } from './helpers/member-boot.ts'

const REASONING = 'IMPLEMENTER_REASONING_143_DO_NOT_INHERIT'
const V_INPUT = 'VERIFY_CANDIDATE_143'
const V_ANSWER = '143 verifier ordinary answered'

/** Chooses a response per call; `super.stream` records the real request and owns streaming. */
class VerifierInputAdapter extends ScriptedAdapter {
  target: string | undefined

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const sessionId = (options as { readonly sessionId?: string }).sessionId
    const requested = options.messages.some(m => m.content.some(p => p.type === 'text' && p.text === V_INPUT))
    const implementation = options.messages.some(m => m.content.some(p => p.type === 'text' && p.text === REASONING))
    this.enqueue(textResponse(sessionId === this.target && options.purpose === undefined && requested
      ? V_ANSWER : implementation ? `143 synthetic implementation narrative: ${REASONING}` : '143 setup answered'))
    yield* super.stream(options)
  }
}

/** The ordinary (non-auxiliary) requests one real Agent's Session actually sent since a start index. */
const requestsOf = (adapter: VerifierInputAdapter, start: number, sessionId: string) =>
  adapter.requests.slice(start).flatMap((request, index) =>
    adapter.requestSessions[start + index] !== sessionId || request.purpose !== undefined ? [] : [request])

it('hands the recorded material, not the implementer reasoning, to the spawned verifier, and the verifier answers', async () => {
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
  console.log('143 assembly', JSON.stringify(assembly))
  const adapter = new VerifierInputAdapter()
  const h = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite', {
    ordinaryDelivery: { windowMs: 0, cooldownMs: 0 },
  })
  const readings: Array<{ cell: string; value: unknown }> = []
  const recordCell = (cell: string, value: unknown) => {
    readings.push({ cell, value: JSON.parse(JSON.stringify(value)) })
    console.log('143-reading', JSON.stringify({ cell, value: readings.at(-1)!.value }))
  }
  let phase = 'D: implementer reasoning positive control'
  try {
    const team = h.ctx.agentTeam
    const ledger = (team as unknown as { readonly ledger: AgentTeamLedger }).ledger
    const project = await team.createProject({
      requestId: requestId('143-project'), workspaceId: h.workspaceId,
      name: 'verifier-input', description: '',
    })
    const started = await team.startThread({
      kind: 'task', requestId: requestId('143-task'), workspaceId: h.workspaceId,
      projectRef: project.project.projectRef, body: 'bounded verifier input probe',
    })
    const taskRef = started.task?.taskRef
    if (taskRef === undefined) throw new Error('startThread produced no Task')
    const input = { workspaceId: h.workspaceId, taskRef }
    const checkpointId = 'checkpoint:143'
    const GOAL = 'VERIFY_GOAL_143'
    const AC = 'VERIFY_AC_143'
    await team.recordTaskCheckpoint({
      ...input, requestId: requestId('143-checkpoint'),
      checkpoint: {
        checkpointId, revision: 1, goal: GOAL, acceptanceContract: AC,
        facts: [{ statement: 'real Task anchor', source: { kind: 'thread' as const, threadRef: started.thread.threadRef } }],
      },
    })
    const add = (handle: string) => team.addMember({
      requestId: requestId(`143-${handle}`), workspaceId: h.workspaceId,
      handle, description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
    })
    const source = await add('research')
    const sourceSessionId = source.sessions[0]?.sessionId
    if (sourceSessionId === undefined) throw new Error('source Member has no Session address')
    const worker = await team.addMember({
      requestId: requestId('143-implementer'), workspaceId: h.workspaceId,
      handle: 'implementer', description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
      fork: { sourceSessionId, throughSeq: 0 },
      attempt: { taskRef, checkpointId, profileRevisionId: 'profile:synthetic-143', kind: 'implementation', candidateRevision: 1 },
    })
    const workerSessionId = worker.sessions[0]?.sessionId
    if (workerSessionId === undefined) throw new Error('fork-born Worker has no Session address')
    const w = h.ctx.agents.get(workerSessionId)!
    expect(w).toBeDefined()
    await w.whenIdle()
    await team.drainRouteWriters()

    phase = 'D: the implementer really sends its reasoning in a real ordinary request'
    const beforeW = w.session.ownEvents().length
    const reqW = adapter.requests.length
    w.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: REASONING }] }))
    await waitFor(() => w.session.ownEvents().slice(beforeW).some(e => e.type === 'turn/end') ? true : undefined, 10_000)
    await w.whenIdle()
    await team.drainRouteWriters()
    const wRequests = requestsOf(adapter, reqW, String(w.session.id))
    expect(wRequests.length, 'the implementer sent at least one real ordinary request').toBeGreaterThan(0)
    expect(JSON.stringify(wRequests.map(r => r.messages))).toContain(REASONING)
    const wEvents = w.session.ownEvents().slice(beforeW)
    expect(JSON.stringify(wEvents.filter(e => e.type === 'assistant/message'))).toContain(REASONING)
    expect(wEvents.filter(e => e.type === 'turn/end').at(-1)?.data.reason.kind).toBe('completed')
    recordCell('D', { phase: 'D', wRequests: wRequests.map(r => ({ sessionId: (r as { sessionId?: string }).sessionId, purpose: r.purpose, messages: r.messages })), events: wEvents })

    phase = 'setup: recorded candidate and evidence, and the born Attempt they hang off'
    const born = ledger.taskContext(taskRef)!.attempts.find(a => a.memberId === worker.status.member.memberId)!
    expect(born, 'setup only: the fork-born Attempt exists, no new automatic-birth claim').toBeDefined()
    const candidate = {
      artifactId: 'artifact:143-candidate-1', attemptId: born.attemptId, candidateRevision: 1,
      kind: 'report' as const, ref: 'synthetic://143/fixed-candidate-1',
    }
    const evidence = { ...candidate, artifactId: 'artifact:143-evidence-1', ref: 'synthetic://143/evidence-1' }
    await team.recordTaskArtifact({ ...input, requestId: requestId('143-candidate'), artifact: candidate })
    await team.recordTaskArtifact({ ...input, requestId: requestId('143-evidence'), artifact: evidence })
    const held = ledger.taskContext(taskRef)!
    const checkpoint = held.checkpoints[0]!
    const recordedCandidate = held.artifacts.find(a => a.artifactId === candidate.artifactId)!
    const recordedEvidence = held.artifacts.find(a => a.artifactId === evidence.artifactId)!
    expect(recordedCandidate).toEqual(candidate)
    expect(recordedEvidence).toEqual(evidence)

    phase = 'I+X: the spawn hands the recorded material, not the reasoning, to a real request'
    const manifest = {
      manifestId: 'manifest:143-verifier',
      entries: [
        { kind: 'fact' as const, checkpointId, statement: checkpoint.goal },
        { kind: 'fact' as const, checkpointId, statement: checkpoint.acceptanceContract },
        { kind: 'artifact' as const, artifactId: recordedCandidate.artifactId, ref: recordedCandidate.ref },
        { kind: 'artifact' as const, artifactId: recordedEvidence.artifactId, ref: recordedEvidence.ref },
      ],
    }
    const spawned = await team.checkpointSpawn({ ...input, requestId: requestId('143-verifier'), manifest,
      handle: 'verifier', description: '', presetId: 'team-member', projectRefs: [project.project.projectRef] })
    const spawnedSessionId = spawned.sessions[0]?.sessionId
    if (spawnedSessionId === undefined) throw new Error('spawned Member has no Session address')
    const v = h.ctx.agents.get(spawnedSessionId)!
    expect(spawned.status.member.memberId).not.toBe(worker.status.member.memberId)
    expect(v).toBeDefined()
    expect(v).not.toBe(w)
    expect(Number(v.session.inheritedEventCount)).toBe(0)
    await v.whenIdle()
    await team.drainRouteWriters()
    const reqV = adapter.requests.length
    const eventV = v.session.ownEvents().length
    adapter.target = String(v.session.id)
    v.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: V_INPUT }] }))
    await waitFor(() => v.session.ownEvents().slice(eventV).some(e => e.type === 'turn/end') ? true : undefined, 10_000)
    await v.whenIdle()
    await team.drainRouteWriters()
    const requests = adapter.requests.slice(reqV).filter((r, i) =>
      adapter.requestSessions[reqV + i] === String(v.session.id)
      && r.purpose === undefined
      && r.messages.some(m => m.content.some(p => p.type === 'text' && p.text === V_INPUT)))
    expect(requests.length, 'the Verifier really sent a request that carries V_INPUT').toBeGreaterThan(0)
    for (const [index, request] of requests.entries()) {
      const requestText = JSON.stringify(request.messages)
      for (const marker of [GOAL, AC, candidate.ref, evidence.ref]) {
        expect(requestText, `request ${index} carries ${marker}`).toContain(marker)
      }
      expect(requestText, `X: request ${index} carries no implementer reasoning`).not.toContain(REASONING)
    }
    const text = JSON.stringify(requests[0]!.messages)

    phase = 'A: the answer comes from the events after V_INPUT, and the turn completes'
    const events = v.session.ownEvents().slice(eventV)
    const answers = events.flatMap(e => e.type === 'assistant/message'
      ? e.data.message.content.flatMap(p => p.type === 'text' ? [p.text] : [])
      : [])
    expect(answers).toContain(V_ANSWER)
    expect(events.filter(e => e.type === 'turn/end').map(e => e.data.reason.kind)).toContain('completed')
    recordCell('I', { phase: 'I', manifest, spawned: { memberId: spawned.status.member.memberId, sessionId: spawnedSessionId }, request: requests[0] })
    recordCell('X', { phase: 'X', requestCount: requests.length, requestTexts: requests.map(r => JSON.stringify(r.messages)) })
    recordCell('A', { phase: 'A', events, answers })
    recordCell('M', { phase: 'M', context: ledger.taskContext(taskRef) })

    phase = 'M: the ledger holds the manifest that named the material'
    expect(ledger.taskContext(taskRef)!.manifests).toEqual([manifest])
  } catch (error) {
    console.error('143 first failure', phase, error)
    throw error
  } finally {
    try {
      const output = process.env.BE_143_READINGS
      if (output !== undefined) {
        await writeFile(output, JSON.stringify({
          sampledAt: new Date().toISOString(), phase, assembly, readings,
          context: readings.find(r => r.cell === 'M')?.value ?? null,
        }, null, 2) + '\n')
      }
    } finally {
      await h.dispose()
    }
  }
})
