/**
 * #111 — the fork source Session becomes a durable fact, and the write side
 * refuses to cast a Member from the Session of a Member that already holds an
 * Attempt on the same Task.
 *
 * The durable half reads the recorded `team/member-added` operation back
 * through a fresh storage assembly over the harness's own SQLite medium — a
 * real read of the on-disk ledger, never the live projection. The gate half
 * exercises the one creation path (`addMember`) with the two-path Session →
 * Member resolution the product face already uses for submissions.
 */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { bootMemberHarness, requestId } from './helpers/member-boot.ts'
import { SqliteStorageBackend } from '../src/vendor/storage-sqlite/index.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import { AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import type { AgentTeamMemberAddedOperation, AgentTeamOperation, AgentTeamMemberId, AgentTeamProjectRef, AgentTeamTaskRef } from '../src/types.ts'

/** Open the durable SQLite medium through a fresh storage assembly and replay every recorded operation. */
async function coldLedgerOperations(sqlitePath: string): Promise<AgentTeamOperation[]> {
  const ctx = new Context()
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('sqlite', new SqliteStorageBackend({ path: sqlitePath, journalMode: 'wal' }))
    const facility = new DomainFacility(ctx, { backend: 'sqlite', routes: {} })
    ctx.storage.mount('domain', facility)
    const domain = await facility.open(agentTeamDomainSpec)
    return [...domain.table('operations').entries()].map(([, operation]) => operation as AgentTeamOperation)
  } finally {
    await ctx.fiber.dispose()
  }
}

interface TeamFacade {
  createProject(request: Record<string, unknown>): Promise<{ project: { projectRef: string } }>
  startThread(request: Record<string, unknown>): Promise<{ task?: { taskRef: unknown }; thread: { threadRef: string } }>
  addMember(request: Record<string, unknown>): Promise<{ status: { member: { memberId: string } }; sessions: ReadonlyArray<{ sessionId: string }> }>
  ledger: AgentTeamLedger
}

/** One Workspace holding one Project, one Task Thread, and one recorded Checkpoint — the lineage a forked Attempt hangs from. */
async function bootTaskWorld() {
  const harness = await bootMemberHarness(undefined, 'jsonl', undefined, false, 'sqlite')
  try {
    const team = harness.ctx.agentTeam as unknown as TeamFacade
    const ledger = team.ledger
    const workspaceId = harness.workspaceId
    const project = await team.createProject({ requestId: requestId('fork-project'), workspaceId, name: 'fork', description: 'fork' })
    const projectRef = project.project.projectRef as AgentTeamProjectRef
    const started = await team.startThread({ kind: 'task', requestId: requestId('fork-thread'), workspaceId, projectRef, body: 'fork source lineage' })
    const taskRef = started.task?.taskRef as AgentTeamTaskRef | undefined
    if (taskRef === undefined) throw new Error('startThread produced no Task')
    const checkpoint = await ledger.recordTaskCheckpoint({ requestId: requestId('fork-checkpoint'), workspaceId, taskRef, actor: { kind: 'host', handle: 'agent-team' },
      checkpoint: { checkpointId: 'checkpoint:fork', revision: 1, goal: 'record the fork source', acceptanceContract: 'the ledger holds the fork source',
        facts: [{ statement: 'the Task started from a Thread', source: { kind: 'thread', threadRef: started.thread.threadRef } }] as never } })
    if (!checkpoint.committed) throw new Error('the Checkpoint was refused')
    const addMember = (name: string, extra: Record<string, unknown> = {}) => team.addMember({
      requestId: requestId(`fork-${name}`), workspaceId, handle: name, description: '', presetId: 'team-member', projectRefs: [projectRef], ...extra })
    const attemptOf = (memberId: string, kind: string, candidateRevision: number) => ({
      attemptId: `attempt:${candidateRevision}:${memberId}`, checkpointId: 'checkpoint:fork', profileRevisionId: 'profile:0',
      memberId: memberId as AgentTeamMemberId, kind, candidateRevision, inheritedPrefix: { fromSeq: 0, throughSeq: 0 }, status: 'running' })
    return { harness, ledger, workspaceId, projectRef, taskRef, addMember, attemptOf }
  } catch (error) {
    await harness.dispose()
    throw error
  }
}

describe('the fork source Session is a durable fact with a write-side gate', () => {
  it('records the fork source Session on the member-added operation and on the cold medium', async () => {
    const world = await bootTaskWorld()
    const { harness, ledger, taskRef, addMember } = world
    try {
      const implementer = await addMember('implementer')
      const sourceSessionId = SessionId(implementer.sessions[0]!.sessionId)
      await addMember('temporary', {
        fork: { sourceSessionId, throughSeq: 0 },
        attempt: { taskRef, checkpointId: 'checkpoint:fork', profileRevisionId: 'profile:0', kind: 'implementation', candidateRevision: 1 },
      })
      const operations = await coldLedgerOperations(harness.ledgerSqlitePath!)
      const added = operations.find(operation => operation.kind === 'team/member-added'
        && operation.requestId === 'fork-temporary') as AgentTeamMemberAddedOperation | undefined
      expect(added?.data.fork).toEqual({ sourceSessionId, throughSeq: 0 })
      const attempt = ledger.taskContext(taskRef)?.attempts[0]
      expect(attempt?.inheritedPrefix).toEqual({ fromSeq: 0, throughSeq: 0 })
      expect(added?.data.fork?.throughSeq).toBe(attempt?.inheritedPrefix.throughSeq)
    } finally {
      await harness.dispose()
    }
  })

  it('replays a member-added record that carries no fork unchanged', async () => {
    const world = await bootTaskWorld()
    const { harness, addMember } = world
    try {
      await addMember('plain')
      const operations = await coldLedgerOperations(harness.ledgerSqlitePath!)
      const added = operations.filter(operation => operation.kind === 'team/member-added') as AgentTeamMemberAddedOperation[]
      expect(added.length).toBeGreaterThanOrEqual(1)
      for (const operation of added) expect('fork' in operation.data).toBe(false)
    } finally {
      await harness.dispose()
    }
  })

  it('compares the recorded fork source when one request id is replayed', async () => {
    const world = await bootTaskWorld()
    const { harness, ledger, taskRef, addMember } = world
    try {
      const implementer = await addMember('implementer')
      const sourceSessionId = SessionId(implementer.sessions[0]!.sessionId)
      await addMember('temporary', {
        fork: { sourceSessionId, throughSeq: 0 },
        attempt: { taskRef, checkpointId: 'checkpoint:fork', profileRevisionId: 'profile:0', kind: 'implementation', candidateRevision: 1 },
      })
      const stored = (await coldLedgerOperations(harness.ledgerSqlitePath!)).find(operation => operation.kind === 'team/member-added'
        && operation.requestId === 'fork-temporary') as AgentTeamMemberAddedOperation | undefined
      const fork = stored?.data.fork
      if (stored === undefined || fork === undefined) throw new Error('the forked creation was not stored with its fork source')
      const replay = { requestId: requestId('fork-temporary'), actor: agentTeamHumanActor(), workspaceId: world.workspaceId, handle: 'temporary',
        description: '', presetId: 'team-member', projectRefs: [world.projectRef], member: stored.data.member, fork }
      const again = await ledger.addMember({ ...replay, sessionId: stored.data.member.sessionId })
      expect(again.committed).toBe(false)
      expect(again.value.member.memberId).toBe(stored.data.member.memberId)
      expect((await coldLedgerOperations(harness.ledgerSqlitePath!)).filter(operation => operation.requestId === 'fork-temporary')).toHaveLength(1)
      await expect(ledger.addMember({ ...replay, sessionId: stored.data.member.sessionId, fork: { sourceSessionId: SessionId('session:not-the-fork-source'), throughSeq: 0 } }))
        .rejects.toThrow("agent-team request id 'fork-temporary' was reused with a different operation or payload")
    } finally {
      await harness.dispose()
    }
  })

  it('refuses to cast a Member from the Session of a Member holding an Attempt on the same Task', async () => {
    const world = await bootTaskWorld()
    const { ledger, workspaceId, taskRef, addMember, attemptOf } = world
    try {
      const holder = await addMember('holder')
      const holderMemberId = holder.status.member.memberId
      const recorded = await ledger.recordTaskAttempt({ requestId: requestId('fork-holder-attempt'), workspaceId, taskRef, actor: { kind: 'host', handle: 'agent-team' },
        attempt: attemptOf(holderMemberId, 'implementation', 1) as never })
      if (!recorded.committed) throw new Error('the holder Attempt was refused')
      const failure = await addMember('blocked', {
        fork: { sourceSessionId: SessionId(holder.sessions[0]!.sessionId), throughSeq: 0 },
        attempt: { taskRef, checkpointId: 'checkpoint:fork', profileRevisionId: 'profile:0', kind: 'implementation', candidateRevision: 1 },
      }).then(() => { throw new Error('the cross-member fork of an Attempt holder was accepted') }, (error: Error) => error)
      expect(failure.message).toContain(holderMemberId)
      expect(failure.message).toContain(taskRef)
    } finally {
      await world.harness.dispose()
    }
  })

  it('keeps a fork of a Member without Attempts and an Attempt-less fork open', async () => {
    const world = await bootTaskWorld()
    const { ledger, workspaceId, taskRef, addMember, attemptOf } = world
    try {
      const holder = await addMember('holder')
      const recorded = await ledger.recordTaskAttempt({ requestId: requestId('fork-holder-attempt'), workspaceId, taskRef, actor: { kind: 'host', handle: 'agent-team' },
        attempt: attemptOf(holder.status.member.memberId, 'verification', 1) as never })
      if (!recorded.committed) throw new Error('the holder Attempt was refused')
      const bystander = await addMember('bystander')
      const allowed = await addMember('allowed', {
        fork: { sourceSessionId: SessionId(bystander.sessions[0]!.sessionId), throughSeq: 0 },
        attempt: { taskRef, checkpointId: 'checkpoint:fork', profileRevisionId: 'profile:0', kind: 'implementation', candidateRevision: 1 },
      })
      expect(allowed.status.member.memberId).toMatch(/^member:/)
      const attemptless = await addMember('attemptless', {
        fork: { sourceSessionId: SessionId(holder.sessions[0]!.sessionId), throughSeq: 0 },
      })
      expect(attemptless.status.member.memberId).toMatch(/^member:/)
    } finally {
      await world.harness.dispose()
    }
  })
})
