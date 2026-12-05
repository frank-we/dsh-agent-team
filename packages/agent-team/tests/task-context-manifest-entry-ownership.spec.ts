/**
 * #332 — a manifest entry is authorized by what this Task holds, not by who recorded the manifest: a `fact` entry
 * must name a Checkpoint this Task holds and an `artifact` entry an Artifact it holds. Naming an id recorded on
 * another Task is the same refusal as naming nothing — a different answer would let a caller probe other Tasks.
 */
import { describe, expect, it } from 'vitest'
import { alpha, beta, harness, requestId } from './helpers/host-harness.ts'
import { MemoryMediaPool } from './helpers/memory-backend.ts'
import { agentTeamHostActor, type AgentTeamLedger, type AgentTeamLedgerResult } from '../src/ledger.ts'
import type { TeamHarness } from './helpers/host-harness.ts'
import type { AgentTeamProjectRef, AgentTeamTaskRef, AgentTeamThreadRef } from '../src/types/entities.ts'

const host = agentTeamHostActor()

const committed = <T>(result: AgentTeamLedgerResult<T>): T => {
  if (!result.committed) throw new Error('expected a committed ledger result')
  return result.value
}

interface World {
  readonly test: TeamHarness
  readonly ledger: AgentTeamLedger
  readonly taskRef: AgentTeamTaskRef
  readonly otherTaskRef: AgentTeamTaskRef
}

const checkpoint = (checkpointId: string, threadRef: AgentTeamThreadRef) => ({
  checkpointId,
  revision: 1,
  goal: 'hold the entries',
  acceptanceContract: 'the Task holds what it names',
  facts: [{ statement: 'the Task started from a Thread', source: { kind: 'thread' as const, threadRef } }],
})

const attempt = (attemptId: string, checkpointId: string) => ({
  attemptId,
  checkpointId,
  profileRevisionId: 'profile-revision:ownership',
  memberId: 'member:ownership' as never,
  kind: 'implementation' as const,
  candidateRevision: 1,
  inheritedPrefix: { fromSeq: 0, throughSeq: 4 } as never,
  status: 'completed' as const,
})

const artifact = (artifactId: string, attemptId: string) => ({ artifactId, attemptId, candidateRevision: 1, kind: 'code' as const, ref: 'src/index.ts' })

const start = async (test: TeamHarness, projectRef: AgentTeamProjectRef, tag: string): Promise<{ taskRef: AgentTeamTaskRef; threadRef: AgentTeamThreadRef }> => {
  const started = await test.ctx.agentTeam.startThread({ kind: 'task', requestId: requestId(`own-start-${tag}`), workspaceId: alpha, projectRef, body: tag })
  const result = started as unknown as { readonly task?: { readonly taskRef: AgentTeamTaskRef }; readonly thread?: { readonly threadRef: AgentTeamThreadRef } }
  if (result.task === undefined || result.thread === undefined) throw new Error('startThread produced no Task')
  return { taskRef: result.task.taskRef, threadRef: result.thread.threadRef }
}

/** Two Tasks of one Project in one Workspace: the subject, and the holder of ids the subject must not name. */
const boot = async (): Promise<World> => {
  const test = await harness(new MemoryMediaPool(), [alpha, beta])
  const project = await test.ctx.agentTeam.createProject({ requestId: requestId('own-project'), workspaceId: alpha, name: 'own', description: 'Entry ownership' })
  const subject = await start(test, project.project.projectRef, 'subject')
  const other = await start(test, project.project.projectRef, 'other')
  const ledger = (test.ctx.agentTeam as unknown as { ledger: AgentTeamLedger }).ledger
  for (const [taskRef, id, threadRef] of [[subject.taskRef, 'subject', subject.threadRef], [other.taskRef, 'other', other.threadRef]] as const) {
    committed(await ledger.recordTaskCheckpoint({ requestId: requestId(`own-checkpoint-${id}`), workspaceId: alpha, taskRef, actor: host, checkpoint: checkpoint(`checkpoint:${id}`, threadRef) }))
    committed(await ledger.recordTaskAttempt({ requestId: requestId(`own-attempt-${id}`), workspaceId: alpha, taskRef, actor: host, attempt: attempt(`attempt:${id}`, `checkpoint:${id}`) }))
    committed(await ledger.recordTaskArtifact({ requestId: requestId(`own-artifact-${id}`), workspaceId: alpha, taskRef, actor: host, artifact: artifact(`artifact:${id}`, `attempt:${id}`) }))
  }
  return { test, ledger, taskRef: subject.taskRef, otherTaskRef: other.taskRef }
}

const manifest = (manifestId: string, entries: readonly unknown[]) => ({ manifestId, entries })

/** The refusal names the entry's zero-based index, the kind, and the id — one predicate for both ways of missing. */
const refusesCheckpoint = (manifestId: string, index: number, checkpointId: string): Error =>
  new Error(`Inclusion Manifest '${manifestId}' entry ${index} names Checkpoint '${checkpointId}', which this Task does not hold`)
const refusesArtifact = (manifestId: string, index: number, artifactId: string): Error =>
  new Error(`Inclusion Manifest '${manifestId}' entry ${index} names Artifact '${artifactId}', which this Task does not hold`)

describe('Task Context manifest entries are owned by the Task that names them', () => {
  it('① a fact entry naming a Checkpoint this Task does not hold is refused and records nothing', async () => {
    const { test, ledger, taskRef } = await boot()
    try {
      await expect(ledger.recordTaskManifest({ requestId: requestId('own-manifest-missing-fact'), workspaceId: alpha, taskRef, actor: host,
        manifest: manifest('manifest:missing-fact', [{ kind: 'fact', checkpointId: 'checkpoint:nowhere', statement: 'nobody holds this' }]) as never }))
        .rejects.toThrow(refusesCheckpoint('manifest:missing-fact', 0, 'checkpoint:nowhere'))
      expect(ledger.taskContext(taskRef)?.manifests ?? []).toHaveLength(0)
    } finally {
      await test.fiber.dispose()
    }
  })

  it('② a fact entry naming another Task\'s Checkpoint is refused with the same word', async () => {
    const { test, ledger, taskRef, otherTaskRef } = await boot()
    try {
      expect(ledger.taskContext(otherTaskRef)?.checkpoints.map(entry => entry.checkpointId)).toEqual(['checkpoint:other'])
      await expect(ledger.recordTaskManifest({ requestId: requestId('own-manifest-elsewhere-fact'), workspaceId: alpha, taskRef, actor: host,
        manifest: manifest('manifest:elsewhere-fact', [{ kind: 'policy', statement: 'policy first' }, { kind: 'fact', checkpointId: 'checkpoint:other', statement: 'held next door' }]) as never }))
        .rejects.toThrow(refusesCheckpoint('manifest:elsewhere-fact', 1, 'checkpoint:other'))
      expect(ledger.taskContext(taskRef)?.manifests ?? []).toHaveLength(0)
    } finally {
      await test.fiber.dispose()
    }
  })

  it('③ an artifact entry naming an Artifact this Task does not hold is refused and records nothing', async () => {
    const { test, ledger, taskRef } = await boot()
    try {
      await expect(ledger.recordTaskManifest({ requestId: requestId('own-manifest-missing-artifact'), workspaceId: alpha, taskRef, actor: host,
        manifest: manifest('manifest:missing-artifact', [{ kind: 'artifact', artifactId: 'artifact:nowhere', ref: 'src/index.ts' }]) as never }))
        .rejects.toThrow(refusesArtifact('manifest:missing-artifact', 0, 'artifact:nowhere'))
      expect(ledger.taskContext(taskRef)?.manifests ?? []).toHaveLength(0)
    } finally {
      await test.fiber.dispose()
    }
  })

  it('④ an artifact entry naming another Task\'s Artifact is refused with the same word', async () => {
    const { test, ledger, taskRef, otherTaskRef } = await boot()
    try {
      expect(ledger.taskContext(otherTaskRef)?.artifacts.map(entry => entry.artifactId)).toEqual(['artifact:other'])
      await expect(ledger.recordTaskManifest({ requestId: requestId('own-manifest-elsewhere-artifact'), workspaceId: alpha, taskRef, actor: host,
        manifest: manifest('manifest:elsewhere-artifact', [{ kind: 'policy', statement: 'policy first' }, { kind: 'artifact', artifactId: 'artifact:other', ref: 'src/index.ts' }]) as never }))
        .rejects.toThrow(refusesArtifact('manifest:elsewhere-artifact', 1, 'artifact:other'))
      expect(ledger.taskContext(taskRef)?.manifests ?? []).toHaveLength(0)
    } finally {
      await test.fiber.dispose()
    }
  })

  it('⑤ a fact entry naming the Task\'s own Checkpoint still commits', async () => {
    const { test, ledger, taskRef } = await boot()
    try {
      committed(await ledger.recordTaskManifest({ requestId: requestId('own-manifest-own-fact'), workspaceId: alpha, taskRef, actor: host,
        manifest: manifest('manifest:own-fact', [{ kind: 'policy', statement: 'policy first' }, { kind: 'fact', checkpointId: 'checkpoint:subject', statement: 'held here' }]) as never }))
      expect(ledger.taskContext(taskRef)?.manifests.map(entry => entry.manifestId)).toEqual(['manifest:own-fact'])
    } finally {
      await test.fiber.dispose()
    }
  })

  it('⑥ an artifact entry naming the Task\'s own Artifact still commits', async () => {
    const { test, ledger, taskRef } = await boot()
    try {
      committed(await ledger.recordTaskManifest({ requestId: requestId('own-manifest-own-artifact'), workspaceId: alpha, taskRef, actor: host,
        manifest: manifest('manifest:own-artifact', [{ kind: 'artifact', artifactId: 'artifact:subject', ref: 'src/index.ts' }]) as never }))
      expect(ledger.taskContext(taskRef)?.manifests.map(entry => entry.manifestId)).toEqual(['manifest:own-artifact'])
    } finally {
      await test.fiber.dispose()
    }
  })

  it('⑦ a Workspace-wrong request is refused by the Workspace gate before the entry check can speak', async () => {
    const { test, ledger, taskRef } = await boot()
    try {
      await expect(ledger.recordTaskManifest({ requestId: requestId('own-manifest-wrong-workspace'), workspaceId: beta, taskRef, actor: host,
        manifest: manifest('manifest:wrong-workspace', [{ kind: 'fact', checkpointId: 'checkpoint:nowhere', statement: 'nobody holds this' }]) as never }))
        .rejects.toThrow(new Error(`Task '${taskRef}' does not belong to Workspace '${beta}'`))
      expect(ledger.taskContext(taskRef)?.manifests ?? []).toHaveLength(0)
    } finally {
      await test.fiber.dispose()
    }
  })
})
