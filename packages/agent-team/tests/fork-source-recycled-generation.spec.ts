/**
 * #174 — after a Member's origin Binding is recycled onto a successor Session,
 * a fork sourced from the Session the recycle retired must still be refused by
 * name, because that Member already holds an Attempt on the Task being created.
 *
 * The gate resolves a fork source through two routes: the stored Member
 * snapshot and the Binding's current Session. A recycle moves both onto the
 * successor (`team/member-binding-recycled` writes the Member row and the
 * Binding in one record), so the retired Session is named on neither route —
 * only on the recycle record's `previousSessionId`. This cell measures whether
 * the gate still refuses it.
 *
 * The world recycles at the ledger level rather than through a wake swap: the
 * gate reads ledger facts and the stored Session only. The successor here is a
 * real, persisted Session of its own (a live agent publication), never another
 * Member's Session — the gate takes the first Member a route resolves, and a
 * second Member's stored snapshot would make the control ambiguous.
 *
 * #177 carries this spec forward verbatim and adds two observations: the named
 * refusal must add no Member and no Attempt to the ledger, and the retired
 * Session must stay legally forkable onto a Task its Member holds no Attempt
 * on — the history route names the source; the Attempt condition still gates.
 */
import { describe, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { bootMemberHarness, requestId } from './helpers/member-boot.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamMemberId, AgentTeamProjectRef, AgentTeamTaskRef } from '../src/types.ts'

interface TeamFacade {
  createProject(request: Record<string, unknown>): Promise<{ project: { projectRef: string } }>
  startThread(request: Record<string, unknown>): Promise<{ task?: { taskRef: unknown }; thread: { threadRef: string } }>
  addMember(request: Record<string, unknown>): Promise<{ status: { member: { memberId: string } }; sessions: ReadonlyArray<{ sessionId: string }> }>
  ledger: AgentTeamLedger
}

const host = { kind: 'host', handle: 'agent-team' } as const

/** One Workspace holding one Project, one Task Thread, and one Checkpoint the Attempts hang from. */
async function bootTaskWorld() {
  const harness = await bootMemberHarness(undefined, 'jsonl', undefined, false, 'memory')
  try {
    const team = harness.ctx.agentTeam as unknown as TeamFacade
    const ledger = team.ledger
    const workspaceId = harness.workspaceId
    const project = await team.createProject({ requestId: requestId('recycled-fork-project'), workspaceId, name: 'recycled fork', description: 'recycled fork' })
    const projectRef = project.project.projectRef as AgentTeamProjectRef
    const started = await team.startThread({ kind: 'task', requestId: requestId('recycled-fork-thread'), workspaceId, projectRef, body: 'recycled fork source' })
    const taskRef = started.task?.taskRef as AgentTeamTaskRef | undefined
    if (taskRef === undefined) throw new Error('startThread produced no Task')
    const checkpoint = await ledger.recordTaskCheckpoint({ requestId: requestId('recycled-fork-checkpoint'), workspaceId, taskRef, actor: host,
      checkpoint: { checkpointId: 'checkpoint:recycled', revision: 1, goal: 'record the recycled fork source', acceptanceContract: 'the ledger holds the fork source',
        facts: [{ statement: 'the Task started from a Thread', source: { kind: 'thread', threadRef: started.thread.threadRef } }] as never } })
    if (!checkpoint.committed) throw new Error('the Checkpoint was refused')
    const addMember = (name: string, extra: Record<string, unknown> = {}) => team.addMember({
      requestId: requestId(`recycled-fork-${name}`), workspaceId, handle: name, description: '', presetId: 'team-member', projectRefs: [projectRef], ...extra })
    const attemptOf = (memberId: string, kind: string, candidateRevision: number) => ({
      attemptId: `attempt:recycled:${candidateRevision}:${memberId}`, checkpointId: 'checkpoint:recycled', profileRevisionId: 'profile:0',
      memberId: memberId as AgentTeamMemberId, kind, candidateRevision, inheritedPrefix: { fromSeq: 0, throughSeq: 0 }, status: 'running' })
    return { harness, ledger, workspaceId, projectRef, taskRef, addMember, attemptOf }
  } catch (error) {
    await harness.dispose()
    throw error
  }
}

describe('a fork source retired by a Binding recycle is still refused by name', () => {
  it('refuses a fork of the Session a recycle retired, while the successor Session stays refused', async () => {
    const world = await bootTaskWorld()
    const { harness, ledger, workspaceId, taskRef, addMember, attemptOf } = world
    let successor: Awaited<ReturnType<typeof harness.ctx.agents.create>> | undefined
    try {
      const holder = await addMember('holder')
      const holderMemberId = holder.status.member.memberId
      const retiredSessionId = SessionId(holder.sessions[0]!.sessionId)
      const seeded = await ledger.recordTaskAttempt({ requestId: requestId('recycled-fork-attempt'), workspaceId, taskRef, actor: host,
        attempt: attemptOf(holderMemberId, 'verification', 1) as never })
      if (!seeded.committed) throw new Error('the holder Attempt was refused')

      // The successor is a real, persisted Session of its own, so both fork
      // probes get past `forkSeedOf`'s read and the gate is what answers. It
      // belongs to no Member, so the successor probe resolves through exactly
      // one route.
      const successorSessionId = SessionId('session:recycled-fork-successor')
      successor = await harness.ctx.agents.create({ sessionId: successorSessionId })
      successor.agent.session.append('turn/start', { turn: 1 })
      await harness.ctx.sessions.flush(successor.agent.session)

      const before = ledger.executionBindingOf(holderMemberId as AgentTeamMemberId, workspaceId)
      expect(before?.state, 'the holder has a live origin Binding to recycle').toBe('active')
      expect(before?.currentSessionId).toBe(retiredSessionId)
      const recycled = await ledger.recycleExecutionBinding({ requestId: requestId('recycled-fork-recycle'), actor: host,
        memberId: holderMemberId as AgentTeamMemberId, workspaceId,
        expectedSessionId: before!.currentSessionId, expectedGeneration: before!.generation, sessionId: successorSessionId })
      expect(recycled.committed).toBe(true)

      // The recycle reading comes before either probe: a red probe must not be
      // read as "the world never recycled".
      const after = ledger.executionBindingOf(holderMemberId as AgentTeamMemberId, workspaceId)
      expect(after?.currentSessionId, 'the Binding names the successor').toBe(successorSessionId)
      expect(ledger.storedSessionOf(holderMemberId as AgentTeamMemberId), 'and the stored snapshot names it too').toBe(successorSessionId)

      // The holder holds a verification Attempt, so this implementation at
      // revision 1 stands alone: no duplicate-revision guard can refuse it,
      // and a refused fork can only be the holder gate answering. At revision
      // 2 the Task context would refuse first and hide which guard spoke.
      const fork = (name: string, sourceSessionId: SessionId) => addMember(name, {
        fork: { sourceSessionId, throughSeq: 0 },
        attempt: { taskRef, checkpointId: 'checkpoint:recycled', profileRevisionId: 'profile:0', kind: 'implementation', candidateRevision: 1 },
      }).then((accepted: { status: { member: { memberId: string } } }) => ({ kind: 'accepted' as const, memberId: accepted.status.member.memberId }),
        (error: Error) => ({ kind: 'rejected' as const, message: error.message }))

      const successorProbe = await fork('successor-probe', successorSessionId)
      expect(successorProbe.kind, 'the successor Session is still refused: the world did not blind the gate').toBe('rejected')
      if (successorProbe.kind !== 'rejected') throw new Error('the fork of the successor Session was admitted')
      expect(successorProbe.message).toContain(holderMemberId)
      expect(successorProbe.message).toContain(taskRef)

      const beforeMembers = ledger.listMembers().map(member => member.memberId)
      const beforeAttempts = structuredClone(ledger.taskContext(taskRef)!.attempts)
      const retiredProbe = await fork('retired-probe', retiredSessionId)
      if (retiredProbe.kind === 'accepted') {
        const landed = ledger.taskContext(taskRef)?.attempts.find(entry => entry.memberId === retiredProbe.memberId)
        throw new Error(`the gate admitted a fork from the Session the recycle retired: source '${retiredSessionId}' of Member '${holderMemberId}' on Task '${taskRef}' produced Member '${retiredProbe.memberId}'${landed === undefined ? ' with no Attempt' : ` with Attempt '${landed.attemptId}' (${landed.kind}, revision ${landed.candidateRevision})`}`)
      }
      expect(retiredProbe.message, 'the retired Session is refused by name').toContain(holderMemberId)
      expect(retiredProbe.message).toContain(taskRef)
      // The refusal must add no fact: no Member was cast and the Task's
      // Attempt list is exactly what it was before the probe.
      expect(ledger.listMembers().map(member => member.memberId), 'the refusal casts no Member').toEqual(beforeMembers)
      expect(ledger.taskContext(taskRef)!.attempts, 'and records no Attempt').toEqual(beforeAttempts)
    } finally {
      await successor?.dispose()
      await harness.dispose()
    }
  })

  it('still forks the retired Session legally onto a Task its Member holds no Attempt on', async () => {
    const world = await bootTaskWorld()
    const { harness, ledger, workspaceId, projectRef, taskRef, addMember, attemptOf } = world
    try {
      const team = harness.ctx.agentTeam as unknown as TeamFacade
      const holder = await addMember('holder')
      const holderMemberId = holder.status.member.memberId
      const retiredSessionId = SessionId(holder.sessions[0]!.sessionId)
      const seeded = await ledger.recordTaskAttempt({ requestId: requestId('recycled-legal-attempt'), workspaceId, taskRef, actor: host,
        attempt: attemptOf(holderMemberId, 'verification', 1) as never })
      if (!seeded.committed) throw new Error('the holder Attempt was refused')

      // The recycle retires the source Session, so only the history route can
      // name it: whatever this cell observes is answered through that route.
      const recycled = await ledger.recycleExecutionBinding({ requestId: requestId('recycled-legal-recycle'), actor: host,
        memberId: holderMemberId as AgentTeamMemberId, workspaceId,
        expectedSessionId: ledger.executionBindingOf(holderMemberId as AgentTeamMemberId, workspaceId)!.currentSessionId,
        expectedGeneration: ledger.executionBindingOf(holderMemberId as AgentTeamMemberId, workspaceId)!.generation,
        sessionId: SessionId('session:recycled-legal-successor') })
      expect(recycled.committed, 'the origin Binding was recycled').toBe(true)
      expect(ledger.storedSessionOf(holderMemberId as AgentTeamMemberId), 'the stored snapshot names the successor').not.toBe(retiredSessionId)

      // A second Task with its own Checkpoint: the holder holds no Attempt
      // here, so the same retired source forks legally onto it.
      const started = await team.startThread({ kind: 'task', requestId: requestId('recycled-legal-thread'), workspaceId, projectRef, body: 'legal retired fork target' })
      const legalTaskRef = started.task?.taskRef as AgentTeamTaskRef | undefined
      if (legalTaskRef === undefined) throw new Error('the second startThread produced no Task')
      const checkpoint = await ledger.recordTaskCheckpoint({ requestId: requestId('recycled-legal-checkpoint'), workspaceId, taskRef: legalTaskRef, actor: host,
        checkpoint: { checkpointId: 'checkpoint:recycled-legal', revision: 1, goal: 'receive a fork of the retired Session', acceptanceContract: 'the ledger holds the fork source',
          facts: [{ statement: 'the Task started from a Thread', source: { kind: 'thread', threadRef: started.thread.threadRef } }] as never } })
      if (!checkpoint.committed) throw new Error('the legal-side Checkpoint was refused')

      const legal = await addMember('legal', {
        fork: { sourceSessionId: retiredSessionId, throughSeq: 0 },
        attempt: { taskRef: legalTaskRef, checkpointId: 'checkpoint:recycled-legal', profileRevisionId: 'profile:0', kind: 'implementation', candidateRevision: 1 },
      })
      expect(legal.status.member.memberId, 'the retired Session forks legally onto the Attempt-less Task').toMatch(/^member:/)
      expect(ledger.taskContext(legalTaskRef)!.attempts.some(entry => entry.memberId === legal.status.member.memberId), 'its Attempt lands on the target Task').toBe(true)

      // Same world, same retired source, the Task the holder does hold: still
      // refused by name — the source resolution and the Attempt condition are
      // two halves of one gate.
      const refused = await addMember('refused', {
        fork: { sourceSessionId: retiredSessionId, throughSeq: 0 },
        attempt: { taskRef, checkpointId: 'checkpoint:recycled', profileRevisionId: 'profile:0', kind: 'implementation', candidateRevision: 1 },
      }).then((accepted: { status: { member: { memberId: string } } }) => ({ kind: 'accepted' as const, memberId: accepted.status.member.memberId }),
        (error: Error) => ({ kind: 'rejected' as const, message: error.message }))
      expect(refused.kind, 'the same retired source stays refused onto the holder Task').toBe('rejected')
      if (refused.kind !== 'rejected') throw new Error('the fork onto the holder Task was admitted')
      expect(refused.message).toContain(holderMemberId)
      expect(refused.message).toContain(taskRef)
    } finally {
      await harness.dispose()
    }
  })
})
