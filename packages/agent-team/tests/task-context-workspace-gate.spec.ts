/**
 * #112 — the Task Context write entries share one ownership gate: `requireContextTask`
 * derives the Task's Workspace (Task → Project → Workspace) and refuses a request whose
 * `workspaceId` is not it, with the named rejection the thread/claim family already uses.
 * The gate lives at the shared precondition, so all five entries (checkpoint, attempt,
 * artifact, rejection, manifest) bite through one judgement; the zero-schema half reads
 * the durable medium back and asserts the gate's input never reached an operation's data.
 */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { MemoryMediaPool } from './helpers/memory-backend.ts'
import { alpha, beta, harness, requestId } from './helpers/host-harness.ts'
import { bootMemberHarness } from './helpers/member-boot.ts'
import { SqliteStorageBackend } from '../src/vendor/storage-sqlite/index.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger, AgentTeamLedgerResult } from '../src/ledger.ts'
import type { TeamHarness } from './helpers/host-harness.ts'
import type { AgentTeamOperation } from '../src/types/operations.ts'
import type { AgentTeamTaskRef, AgentTeamThreadRef } from '../src/types/entities.ts'
import type { AgentTeamInheritedPrefix } from '../src/types/task-context.ts'

const host = agentTeamHostActor()

const committed = <T>(result: AgentTeamLedgerResult<T>): T => {
  if (!result.committed) throw new Error('expected a committed ledger result')
  return result.value
}

interface GateWorld {
  readonly test: TeamHarness
  readonly ledger: AgentTeamLedger
  readonly taskRef: AgentTeamTaskRef
  readonly threadRef: AgentTeamThreadRef
}

/** One Project in alpha, its Task Thread, and both alpha and beta registered Workspaces. */
const boot = async (): Promise<GateWorld> => {
  const test = await harness(new MemoryMediaPool(), [alpha, beta])
  const project = await test.ctx.agentTeam.createProject({ requestId: requestId('gate-project'), workspaceId: alpha, name: 'gate', description: 'Ownership gate' })
  const started = await test.ctx.agentTeam.startThread({ kind: 'task', requestId: requestId('gate-start'), workspaceId: alpha, projectRef: project.project.projectRef, body: 'Gate' })
  const ledger = (test.ctx.agentTeam as unknown as { ledger: AgentTeamLedger }).ledger
  const result = started as unknown as { readonly task?: { readonly taskRef: AgentTeamTaskRef }; readonly thread?: { readonly threadRef: AgentTeamThreadRef } }
  const taskRef = result.task?.taskRef
  const threadRef = result.thread?.threadRef
  if (taskRef === undefined || threadRef === undefined) throw new Error('startThread produced no Task')
  return { test, ledger, taskRef, threadRef }
}

const checkpoint = (threadRef: AgentTeamThreadRef) => ({
  checkpointId: 'checkpoint:gate-1',
  revision: 1,
  goal: 'hold the gate',
  acceptanceContract: 'the Workspace names the Task',
  facts: [{ statement: 'the Task started from a Thread', source: { kind: 'thread' as const, threadRef } }],
})

const attempt = (attemptId: string, overrides: Record<string, unknown> = {}) => ({
  attemptId,
  checkpointId: 'checkpoint:gate-1',
  profileRevisionId: 'profile-revision:gate',
  memberId: 'member:gate' as never,
  kind: 'implementation' as const,
  candidateRevision: 1,
  inheritedPrefix: { fromSeq: 0, throughSeq: 4 } as unknown as AgentTeamInheritedPrefix,
  status: 'completed' as const,
  ...overrides,
})

const artifact = (attemptId: string) => ({
  artifactId: `artifact:${attemptId}`,
  attemptId,
  candidateRevision: 1,
  kind: 'code' as const,
  ref: 'src/index.ts',
})

const rejection = (verifierAttemptId: string) => ({
  candidateRevision: 1,
  verifierAttemptId,
  findings: [{ findingId: 'finding:gate', judgement: 'the candidate states its sources', observation: 'one fact carries none' }],
})

const manifest = () => ({
  manifestId: 'manifest:gate-1',
  entries: [{ kind: 'policy' as const, statement: 'gate-marker-policy' }],
})

/** The gate's exact rejection word, asserted as a whole message, not a substring. */
const refusesWith = (taskRef: AgentTeamTaskRef, workspaceId: WorkspaceId): Error =>
  new Error(`Task '${taskRef}' does not belong to Workspace '${workspaceId}'`)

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

describe('Task Context writes are gated on Task ownership', () => {
  it('① refuses every Remote write whose Workspace is not the Task\'s, with the family\'s named rejection', async () => {
    const { test, taskRef, threadRef } = await boot()
    try {
      await expect(test.ctx.agentTeam.recordTaskCheckpoint({ requestId: requestId('gate-checkpoint-beta'), workspaceId: beta, taskRef, checkpoint: checkpoint(threadRef) }))
        .rejects.toThrow(refusesWith(taskRef, beta))
      await expect(test.ctx.agentTeam.recordTaskArtifact({ requestId: requestId('gate-artifact-beta'), workspaceId: beta, taskRef, artifact: artifact('attempt:nobody') }))
        .rejects.toThrow(refusesWith(taskRef, beta))
      await expect(test.ctx.agentTeam.recordTaskAttempt({ requestId: requestId('gate-attempt-beta'), workspaceId: beta, taskRef, attempt: attempt('attempt:beta') }))
        .rejects.toThrow(refusesWith(taskRef, beta))
      await expect(test.ctx.agentTeam.recordTaskRejection({ requestId: requestId('gate-rejection-beta'), workspaceId: beta, taskRef, rejection: rejection('attempt:nobody') }))
        .rejects.toThrow(refusesWith(taskRef, beta))
    } finally {
      await test.fiber.dispose()
    }
  })

  it('② the manifest record entry rides the same gate at the ledger face', async () => {
    const { test, ledger, taskRef } = await boot()
    try {
      await expect(ledger.recordTaskManifest({ requestId: requestId('gate-manifest-beta'), workspaceId: beta, taskRef, actor: host, manifest: manifest() }))
        .rejects.toThrow(refusesWith(taskRef, beta))
    } finally {
      await test.fiber.dispose()
    }
  })

  it('③ lawful same-Workspace writes commit on all five entries', async () => {
    const { test, ledger, taskRef, threadRef } = await boot()
    try {
      committed(await ledger.recordTaskCheckpoint({ requestId: requestId('gate-ok-checkpoint'), workspaceId: alpha, taskRef, actor: host, checkpoint: checkpoint(threadRef) }))
      committed(await ledger.recordTaskAttempt({ requestId: requestId('gate-ok-implementation'), workspaceId: alpha, taskRef, actor: host, attempt: attempt('attempt:impl') }))
      committed(await ledger.recordTaskArtifact({ requestId: requestId('gate-ok-artifact'), workspaceId: alpha, taskRef, actor: host, artifact: artifact('attempt:impl') }))
      committed(await ledger.recordTaskAttempt({ requestId: requestId('gate-ok-verifier'), workspaceId: alpha, taskRef, actor: host,
        attempt: attempt('attempt:verifier', { kind: 'verification', memberId: 'member:reviewer' as never }) }))
      committed(await ledger.recordTaskRejection({ requestId: requestId('gate-ok-rejection'), workspaceId: alpha, taskRef, actor: host, rejection: rejection('attempt:verifier') }))
      committed(await ledger.recordTaskManifest({ requestId: requestId('gate-ok-manifest'), workspaceId: alpha, taskRef, actor: host, manifest: manifest() }))
      const context = ledger.taskContext(taskRef)
      expect(context?.checkpoints).toHaveLength(1)
      expect(context?.attempts.map(entry => [entry.kind, entry.memberId])).toEqual([['implementation', 'member:gate'], ['verification', 'member:reviewer']])
      expect(context?.artifacts).toHaveLength(1)
      expect(context?.rejections).toHaveLength(1)
      expect(context?.manifests).toHaveLength(1)
    } finally {
      await test.fiber.dispose()
    }
  })

  it('④ the gate adds nothing to the ledger: operation data keeps its pre-card shape and replays cold', async () => {
    const boot = await bootMemberHarness(undefined, 'jsonl', undefined, false, 'sqlite')
    try {
      const team = boot.ctx.agentTeam as unknown as {
        createProject(request: Record<string, unknown>): Promise<{ project: { projectRef: string } }>
        startThread(request: Record<string, unknown>): Promise<{ task?: { taskRef: unknown }; thread: { threadRef: string } }>
        ledger: AgentTeamLedger
      }
      const project = await team.createProject({ requestId: requestId('gate-durable-project'), workspaceId: boot.workspaceId, name: 'gate-durable', description: 'Gate durable' })
      const started = await team.startThread({ kind: 'task', requestId: requestId('gate-durable-start'), workspaceId: boot.workspaceId, projectRef: project.project.projectRef, body: 'Gate durable' })
      const taskRef = started.task?.taskRef as AgentTeamTaskRef
      const threadRef = started.thread.threadRef as AgentTeamThreadRef
      const ledger = team.ledger
      committed(await ledger.recordTaskCheckpoint({ requestId: requestId('gate-durable-checkpoint'), workspaceId: boot.workspaceId, taskRef, actor: host,
        checkpoint: { checkpointId: 'checkpoint:gate-durable', revision: 1, goal: 'durable gate', acceptanceContract: 'no Workspace in the data',
          facts: [{ statement: 'the Task started from a Thread', source: { kind: 'thread', threadRef } }] as never } }))
      committed(await ledger.recordTaskManifest({ requestId: requestId('gate-durable-manifest'), workspaceId: boot.workspaceId, taskRef, actor: host, manifest: manifest() }))
      const operations = await coldLedgerOperations(boot.ledgerSqlitePath!)
      const contextOperations = operations.filter(operation => operation.kind.startsWith('team/task-'))
      expect(contextOperations.length).toBeGreaterThanOrEqual(2)
      const checkpointed = contextOperations.find(operation => operation.kind === 'team/task-checkpoint-recorded')
      const manifested = contextOperations.find(operation => operation.kind === 'team/task-manifest-recorded')
      expect(Object.keys(checkpointed?.data ?? {})).toEqual(['taskRef', 'checkpoint'])
      expect(Object.keys(manifested?.data ?? {})).toEqual(['taskRef', 'manifest'])
      for (const operation of contextOperations) expect('workspaceId' in operation.data).toBe(false)
    } finally {
      await boot.dispose()
    }
  })
})
