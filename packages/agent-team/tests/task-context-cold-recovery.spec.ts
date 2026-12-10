/**
 * Card 378 — Story 66: a cold second Host reads a non-terminal Task Context
 * back from the same SQLite root without appending that Task's operations.
 *
 * Every write goes through the product face (the Remote entries on
 * ctx.agentTeam). The two Hosts are real member-harness boots over one durable
 * SQLite medium: the first Host is shut down with fiber dispose + facility
 * closeAll (NOT the harness dispose, which would delete the root), and the
 * second Host boots over the same root. Operation sets are read from the
 * ledger's own domain table at three ordered moments — before the close, after
 * the second boot, after the recovery read — and cross-checked against the
 * committed medium itself, so P3 answers a taskRef-scoped [kind, operationId]
 * set, never a global count.
 */
import { rm } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { bootMemberHarness, EmptyAdapter, requestId } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { readLedger } from './helpers/durable-reader.ts'
import type { AgentTeamOperation } from '../src/types/operations.ts'
import type { AgentTeamTaskRef } from '../src/types/entities.ts'

type Remote = {
  createProject(request: unknown): Promise<{ project: { projectRef: string } }>
  startThread(request: unknown): Promise<{ kind?: string; task?: { taskRef: AgentTeamTaskRef }; thread: { threadRef: string; revision: number } }>
  recordTaskCheckpoint(request: unknown): Promise<unknown>
  recordTaskAttempt(request: unknown): Promise<unknown>
  recordTaskArtifact(request: unknown): Promise<unknown>
  recordTaskRejection(request: unknown): Promise<unknown>
}

/** Per-Task operation identities, filtered by the operation's own taskRef field. */
function taskOperations(table: { entries(): Iterable<[unknown, unknown]> }, taskRef: AgentTeamTaskRef): Array<readonly [string, string]> {
  return [...table.entries()]
    .map(([, record]) => record as AgentTeamOperation)
    .filter(operation => {
      const data = operation.data as unknown as { readonly taskRef?: AgentTeamTaskRef; readonly task?: { readonly taskRef?: AgentTeamTaskRef } }
      return data.taskRef === taskRef || data.task?.taskRef === taskRef
    })
    .sort((left, right) => left.sequence - right.sequence)
    .map(operation => [operation.kind, operation.operationId] as const)
}

const deepJson = (value: unknown): string => JSON.stringify(value)

describe('card 378 — Task Context cold recovery over one SQLite root', () => {
  it('a second Host over the same root reads the first Host Task Context back, appending nothing', async () => {
    // ── First Host: real boot over a fresh durable SQLite root. ──────────────
    const adapter1 = new EmptyAdapter()
    const first = await bootMemberHarness(adapter1, 'jsonl', undefined, false, 'sqlite')
    expect(first.ledgerSqlitePath, 'the first Host runs on a durable SQLite medium').toBeDefined()
    let rootDeleted = false
    try {
      const team1 = first.ctx.agentTeam as unknown as Remote
      const project = await team1.createProject({
        requestId: requestId('card378-project'), workspaceId: first.workspaceId, name: 'card378', description: 'cold recovery regression',
      })
      const started = await team1.startThread({
        kind: 'task', requestId: requestId('card378-start'), workspaceId: first.workspaceId,
        projectRef: project.project.projectRef, body: 'cold recovery regression task',
      })
      const taskRef = started.task?.taskRef
      const threadRef = started.thread.threadRef
      expect(started.kind, 'the Task thread committed on the first Host').toBe('committed')
      if (taskRef === undefined) throw new Error('startThread produced no Task')

      // ── P1: non-empty durable premise — five lawful writes, product face. ──
      const checkpoint = {
        checkpointId: 'checkpoint:1', revision: 1,
        goal: 'survive a cold reboot with its evidence',
        acceptanceContract: 'the second Host reads every entry back unchanged',
        facts: [{ statement: 'this Task was started from a Thread', source: { kind: 'thread' as const, threadRef } }],
      }
      const implAttempt = {
        attemptId: 'attempt:impl', checkpointId: 'checkpoint:1', profileRevisionId: 'profile-revision:1',
        memberId: 'member:impl' as never, kind: 'implementation' as const, candidateRevision: 1,
        inheritedPrefix: { fromSeq: 0, throughSeq: 0 } as never, status: 'completed' as const,
      }
      const verAttempt = { ...implAttempt, attemptId: 'attempt:ver', memberId: 'member:ver' as never, kind: 'verification' as const }
      const artifact = { artifactId: 'artifact:1', attemptId: 'attempt:impl', candidateRevision: 1, kind: 'code' as const, ref: 'src/index.ts' }
      const rejection = {
        candidateRevision: 1, verifierAttemptId: 'attempt:ver',
        findings: [{ findingId: 'finding:1', judgement: 'the candidate states its sources', observation: 'one fact carries none' }],
      }
      const writes: Array<Record<string, unknown>> = []
      const record = async (name: string, call: () => Promise<unknown>): Promise<void> => {
        try {
          await call()
          writes.push({ entry: name, outcome: 'committed' })
        } catch (error) {
          writes.push({ entry: name, outcome: 'thrown', message: error instanceof Error ? error.message : String(error) })
        }
      }
      await record('checkpoint', () => team1.recordTaskCheckpoint({ requestId: requestId('card378-checkpoint'), workspaceId: first.workspaceId, taskRef, checkpoint }))
      await record('attempt-impl', () => team1.recordTaskAttempt({ requestId: requestId('card378-attempt-impl'), workspaceId: first.workspaceId, taskRef, attempt: implAttempt }))
      await record('attempt-verifier', () => team1.recordTaskAttempt({ requestId: requestId('card378-attempt-ver'), workspaceId: first.workspaceId, taskRef, attempt: verAttempt }))
      await record('rejection', () => team1.recordTaskRejection({ requestId: requestId('card378-rejection'), workspaceId: first.workspaceId, taskRef, rejection }))
      await record('artifact', () => team1.recordTaskArtifact({ requestId: requestId('card378-artifact'), workspaceId: first.workspaceId, taskRef, artifact }))

      const ledger1 = (first.ctx.agentTeam as unknown as { readonly ledger: { taskContext(taskRef: AgentTeamTaskRef): unknown } }).ledger
      const contextBefore = JSON.parse(deepJson(ledger1.taskContext(taskRef)))
      const table1 = first.storageDomain.get('agent_team')!.table('operations')
      const opsBeforeClose = taskOperations(table1, taskRef!)
      expect(writes.every(entry => entry.outcome === 'committed'), 'P1: every lawful write committed on the first Host').toBe(true)
      expect(contextBefore?.checkpoints?.length).toBe(1)
      expect(contextBefore?.attempts?.length).toBe(2)
      expect(contextBefore?.rejections?.length).toBe(1)
      expect(contextBefore?.artifacts?.length).toBe(1)

      // ── Close the first Host WITHOUT deleting the root. ─────────────────────
      await first.ctx.fiber.dispose()
      await first.storageDomain.closeAll()

      // ── §5-2: the second Host boots over the SAME root. ────────────────────
      let second: MemberBootResult | undefined
      try {
        second = await bootMemberHarness(new EmptyAdapter(), 'jsonl', { root: first.root }, false, 'sqlite')
      } catch (error) {
        await rm(first.root, { recursive: true, force: true })
        rootDeleted = true
        throw error
      }
      expect(second.root).toBe(first.root)

      // ── §5-3 / P2: the recovery read on the second Host. ───────────────────
      const ledger2 = (second.ctx.agentTeam as unknown as { readonly ledger: { taskContext(taskRef: AgentTeamTaskRef): unknown } }).ledger
      const opsAfterBoot = taskOperations(second.storageDomain.get('agent_team')!.table('operations'), taskRef!)
      const contextAfterBoot = JSON.parse(deepJson(ledger2.taskContext(taskRef)))
      expect(contextAfterBoot).toBeDefined()
      expect(deepJson(contextAfterBoot)).toBe(deepJson(contextBefore))

      // ── P3: per-Task operation set, before close vs after boot vs after read.
      expect(opsAfterBoot, 'P3: booting the second Host appended none of this Task operations')
        .toEqual(opsBeforeClose)
      const readAgain = JSON.parse(deepJson(ledger2.taskContext(taskRef)))
      const opsAfterRead = taskOperations(second.storageDomain.get('agent_team')!.table('operations'), taskRef!)
      expect(opsAfterRead, 'P3: the recovery read itself appended none of this Task operations')
        .toEqual(opsBeforeClose)
      expect(deepJson(readAgain)).toBe(deepJson(contextBefore))

      // ── P4: candidate/evidence references hold after recovery. ─────────────
      const attempts = contextAfterBoot.attempts
      const rejections = contextAfterBoot.rejections
      const artifacts = contextAfterBoot.artifacts
      const checkpoints = contextAfterBoot.checkpoints
      const implBack = attempts.find((entry: { attemptId: string }) => entry.attemptId === 'attempt:impl')
      const verBack = attempts.find((entry: { attemptId: string }) => entry.attemptId === 'attempt:ver')
      const artifactBack = artifacts[0]
      const rejectionBack = rejections[0]
      const references = {
        impl: { attemptId: implBack?.attemptId, candidateRevision: implBack?.candidateRevision, checkpointId: implBack?.checkpointId, kind: implBack?.kind },
        verifier: { attemptId: verBack?.attemptId, candidateRevision: verBack?.candidateRevision, kind: verBack?.kind },
        artifact: { artifactId: artifactBack?.artifactId, attemptId: artifactBack?.attemptId, candidateRevision: artifactBack?.candidateRevision },
        rejection: { candidateRevision: rejectionBack?.candidateRevision, verifierAttemptId: rejectionBack?.verifierAttemptId },
        checkpoint: { checkpointId: checkpoints[0]?.checkpointId, revision: checkpoints[0]?.revision },
      }
      expect(implBack?.candidateRevision).toBe(1)
      expect(implBack?.checkpointId).toBe(checkpoints[0]?.checkpointId)
      expect(implBack?.kind).toBe('implementation')
      expect(verBack?.kind).toBe('verification')
      expect(verBack?.candidateRevision).toBe(1)
      expect(artifactBack.attemptId).toBe(implBack?.attemptId)
      expect(artifactBack.candidateRevision).toBe(implBack?.candidateRevision)
      expect(rejectionBack.verifierAttemptId).toBe(verBack?.attemptId)
      expect(rejectionBack.candidateRevision).toBe(verBack?.candidateRevision)

      // ── Durable-medium cross-check: the committed file itself. ─────────────
      const cold = await readLedger(second.ledgerSqlitePath!)
      try {
        const mediumTable = { entries: () => cold.operations.map(operation => [operation.operationId, operation] as [unknown, unknown]) }
        const mediumSet = taskOperations(mediumTable as never, taskRef!)
        expect(mediumSet).toEqual(opsBeforeClose)
        const mediumContext = cold.ledger.taskContext(taskRef)
        expect(JSON.parse(deepJson(mediumContext))).toEqual(contextBefore)
      } finally {
        await cold.dispose()
      }

      await second.ctx.fiber.dispose()
      await second.storageDomain.closeAll()
      await rm(first.root, { recursive: true, force: true })
      rootDeleted = true
    } finally {
      if (!rootDeleted) {
        await first.ctx.fiber.dispose().catch(() => {})
        await first.storageDomain.closeAll().catch(() => {})
      }
    }
  })
})
