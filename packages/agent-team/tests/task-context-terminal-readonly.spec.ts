/**
 * #179 — once a Task's resolution is `accepted` or `closed`, its Context is a read-only
 * archive: the shared precondition `requireContextTask` refuses every Context write with
 * the named terminal rejection, before any payload guard can run, and appends nothing.
 * The gate lives at the one precondition all five entries share (checkpoint, attempt,
 * artifact, rejection, plus the manifest entry the card leaves outside its own judgement
 * set), so one judgement and one mutation knife cover the whole write face; the refusals
 * keep the family's priority — unknown Task first, wrong Workspace second, terminal
 * resolution third — and a lawful write before resolution still commits.
 *
 * Every cell drives the ledger through the same read-side source #178 measured: the
 * durable operations table (via the open harness's own ledger, not a cached return) is
 * the commit oracle — a terminal refusal must leave the whole array byte-identical — and
 * `taskContext()` must still read the pre-terminal history afterwards.
 */
import { describe, expect, it } from 'vitest'
import { MemoryMediaPool } from './helpers/memory-backend.ts'
import { alpha, beta, harness, requestId } from './helpers/host-harness.ts'
import { agentTeamHostActor, agentTeamHumanActor } from '../src/ledger.ts'
import type { AgentTeamLedger, AgentTeamLedgerResult } from '../src/ledger.ts'
import type { AgentTeamOperation } from '../src/types/operations.ts'
import type { TeamHarness } from './helpers/host-harness.ts'
import type { AgentTeamTaskRef, AgentTeamThreadRef } from '../src/types/entities.ts'
import type { AgentTeamInheritedPrefix } from '../src/types/task-context.ts'

const host = agentTeamHostActor()

const committed = <T>(result: AgentTeamLedgerResult<T>): T => {
  if (!result.committed) throw new Error('expected a committed ledger result')
  return result.value
}

interface World {
  readonly test: TeamHarness
  readonly pool: MemoryMediaPool
  readonly ledger: AgentTeamLedger
  readonly taskRef: AgentTeamTaskRef
  readonly threadRef: AgentTeamThreadRef
}

/** One Project in alpha, one Task Thread, and the ledger reached through the plugin. */
const boot = async (tag: string): Promise<World> => {
  const pool = new MemoryMediaPool()
  const test = await harness(pool, [alpha])
  const project = await test.ctx.agentTeam.createProject({ requestId: requestId(`terminal-project-${tag}`), workspaceId: alpha, name: 'terminal', description: 'Terminal Context gate' })
  const started = await test.ctx.agentTeam.startThread({ kind: 'task', requestId: requestId(`terminal-start-${tag}`), workspaceId: alpha, projectRef: project.project.projectRef, body: 'Terminal' })
  const ledger = (test.ctx.agentTeam as unknown as { ledger: AgentTeamLedger }).ledger
  const outcome = started as unknown as {
    readonly task?: { readonly taskRef: AgentTeamTaskRef; readonly threadRef: AgentTeamThreadRef }
    readonly thread?: { readonly threadRef: AgentTeamThreadRef }
  }
  const taskRef = outcome.task?.taskRef
  const threadRef = outcome.thread?.threadRef
  if (taskRef === undefined || threadRef === undefined) throw new Error('startThread produced no Task')
  return { test, pool, ledger, taskRef, threadRef }
}

const checkpoint = (threadRef: AgentTeamThreadRef, revision = 1) => ({
  checkpointId: `checkpoint:terminal-${revision}`,
  revision,
  goal: 'hold the terminal gate',
  acceptanceContract: 'a resolved Task keeps its Context read-only',
  facts: [{ statement: 'the Task started from a Thread', source: { kind: 'thread' as const, threadRef } }],
})

const attempt = (attemptId: string, overrides: Record<string, unknown> = {}) => ({
  attemptId,
  checkpointId: 'checkpoint:terminal-1',
  profileRevisionId: 'profile-revision:terminal',
  memberId: (overrides.kind === 'verification' ? 'member:terminal-verifier' : 'member:terminal') as never,
  kind: 'implementation' as const,
  candidateRevision: 1,
  inheritedPrefix: { fromSeq: 0, throughSeq: 0 } as unknown as AgentTeamInheritedPrefix,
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

const rejection = (verifierAttemptId: string, candidateRevision = 1) => ({
  candidateRevision,
  verifierAttemptId,
  findings: [{ findingId: `finding:${verifierAttemptId}`, judgement: 'the candidate states its sources', observation: 'one fact carries none' }],
})

const manifest = () => ({
  manifestId: 'manifest:terminal-1',
  entries: [{ kind: 'policy' as const, statement: 'terminal-gate-marker-policy' }],
})

/** The gate's exact refusal: the family's priority kept, the resolution named, no unknown-Task disguise. */
const terminalRefusal = (taskRef: AgentTeamTaskRef, resolution: string): Error =>
  new Error(`Task '${taskRef}' is ${resolution}; its Context is read-only after resolution`)

/** The lawful records every pre-terminal world holds before its Task resolves. */
const seedPreTerminal = async (world: World): Promise<void> => {
  const { ledger, taskRef, threadRef } = world
  committed(await ledger.recordTaskCheckpoint({ requestId: requestId('terminal-seed-checkpoint'), workspaceId: alpha, taskRef, actor: host, checkpoint: checkpoint(threadRef) }))
  committed(await ledger.recordTaskAttempt({ requestId: requestId('terminal-seed-attempt'), workspaceId: alpha, taskRef, actor: host, attempt: attempt('attempt:terminal-implementation') }))
  committed(await ledger.recordTaskArtifact({ requestId: requestId('terminal-seed-artifact'), workspaceId: alpha, taskRef, actor: host, artifact: artifact('attempt:terminal-implementation') }))
  committed(await ledger.recordTaskAttempt({ requestId: requestId('terminal-seed-verifier'), workspaceId: alpha, taskRef, actor: host, attempt: attempt('attempt:terminal-verifier', { kind: 'verification' }) }))
  committed(await ledger.recordTaskRejection({ requestId: requestId('terminal-seed-rejection'), workspaceId: alpha, taskRef, actor: host, rejection: rejection('attempt:terminal-verifier') }))
}

/** The durable operations array, read fresh through the pool's own medium — not a cached return value. */
const operations = (pool: MemoryMediaPool): readonly AgentTeamOperation[] =>
  [...pool.media.get('agent_team')!.tables.get('operations')!.values()]
    .map(record => record as AgentTeamOperation)
    .sort((left, right) => left.sequence - right.sequence)

/** Resolve the Task through the existing governance entry, at the Thread revision read back first. */
const resolveTask = async (world: World, action: 'accept' | 'close'): Promise<void> => {
  const read = await world.test.ctx.agentTeam.readThread({ requestId: requestId(`terminal-read-${action}`), workspaceId: alpha, taskRef: world.taskRef })
  const resolved = await world.test.ctx.agentTeam.changeTask({ requestId: requestId(`terminal-${action}`), workspaceId: alpha, taskRef: world.taskRef, action, baseRevision: (read as { thread: { revision: number } }).thread.revision })
  if (resolved.kind !== 'committed') throw new Error(`changeTask ${action} did not commit, received ${resolved.kind}`)
}

describe('Task Context writes are read-only once the Task reaches a terminal resolution', () => {
  it('① an accepted Task refuses all five Context writes by name and keeps the Context untouched', async () => {
    const world = await boot('accept')
    const { ledger, taskRef, threadRef } = world
    try {
      await seedPreTerminal(world)
      await resolveTask(world, 'accept')
      expect(ledger.getTask(taskRef)?.resolution).toBe('accepted')

      const operationsBefore = operations(world.pool)
      const contextBefore = ledger.taskContext(taskRef)

      // Terminal refusals arrive through the product face's Host actor, at the shape a
      // lawful write would carry — the gate bites before any payload guard can run.
      await expect(ledger.recordTaskCheckpoint({ requestId: requestId('terminal-accept-checkpoint'), workspaceId: alpha, taskRef, actor: host, checkpoint: checkpoint(threadRef, 2) }))
        .rejects.toThrow(terminalRefusal(taskRef, 'accepted'))
      await expect(ledger.recordTaskAttempt({ requestId: requestId('terminal-accept-attempt'), workspaceId: alpha, taskRef, actor: host, attempt: attempt('attempt:terminal-after') }))
        .rejects.toThrow(terminalRefusal(taskRef, 'accepted'))
      await expect(ledger.recordTaskArtifact({ requestId: requestId('terminal-accept-artifact'), workspaceId: alpha, taskRef, actor: host, artifact: artifact('attempt:terminal-after') }))
        .rejects.toThrow(terminalRefusal(taskRef, 'accepted'))
      await expect(ledger.recordTaskRejection({ requestId: requestId('terminal-accept-rejection'), workspaceId: alpha, taskRef, actor: host, rejection: rejection('attempt:terminal-after') }))
        .rejects.toThrow(terminalRefusal(taskRef, 'accepted'))
      // The manifest entry is the fifth shared consumer: refused by the same judgement,
      // not a fourth mechanism, and still red under the same knife.
      await expect(ledger.recordTaskManifest({ requestId: requestId('terminal-accept-manifest'), workspaceId: alpha, taskRef, actor: host, manifest: manifest() as never }))
        .rejects.toThrow(terminalRefusal(taskRef, 'accepted'))

      expect(operations(world.pool)).toEqual(operationsBefore)
      expect(ledger.taskContext(taskRef)).toEqual(contextBefore)
    } finally {
      await world.test.fiber.dispose()
      await world.test.facility.closeAll()
    }
  })

  it('② a closed Task refuses the same five writes and the pre-terminal history stays readable', async () => {
    const world = await boot('close')
    const { ledger, taskRef, threadRef } = world
    try {
      await seedPreTerminal(world)
      const historyBefore = ledger.taskContext(taskRef)
      await resolveTask(world, 'close')
      expect(ledger.getTask(taskRef)?.resolution).toBe('closed')

      const operationsBefore = operations(world.pool)

      await expect(ledger.recordTaskCheckpoint({ requestId: requestId('terminal-close-checkpoint'), workspaceId: alpha, taskRef, actor: host, checkpoint: checkpoint(threadRef, 2) }))
        .rejects.toThrow(terminalRefusal(taskRef, 'closed'))
      await expect(ledger.recordTaskAttempt({ requestId: requestId('terminal-close-attempt'), workspaceId: alpha, taskRef, actor: host, attempt: attempt('attempt:terminal-after') }))
        .rejects.toThrow(terminalRefusal(taskRef, 'closed'))
      await expect(ledger.recordTaskArtifact({ requestId: requestId('terminal-close-artifact'), workspaceId: alpha, taskRef, actor: host, artifact: artifact('attempt:terminal-after') }))
        .rejects.toThrow(terminalRefusal(taskRef, 'closed'))
      await expect(ledger.recordTaskRejection({ requestId: requestId('terminal-close-rejection'), workspaceId: alpha, taskRef, actor: host, rejection: rejection('attempt:terminal-after') }))
        .rejects.toThrow(terminalRefusal(taskRef, 'closed'))
      await expect(ledger.recordTaskManifest({ requestId: requestId('terminal-close-manifest'), workspaceId: alpha, taskRef, actor: host, manifest: manifest() as never }))
        .rejects.toThrow(terminalRefusal(taskRef, 'closed'))

      expect(operations(world.pool)).toEqual(operationsBefore)
      // The archive is still the pre-terminal one, read through the same read-side source.
      expect(ledger.taskContext(taskRef)).toEqual(historyBefore)
    } finally {
      await world.test.fiber.dispose()
      await world.test.facility.closeAll()
    }
  })

  it('③ the gate keeps the family priority and still commits every lawful pre-terminal write', async () => {
    const world = await boot('priority')
    const { ledger, taskRef, threadRef } = world
    try {
      // Unknown Task and wrong Workspace keep their named refusals ahead of the terminal
      // check; a Task that has not resolved is written exactly as before.
      await expect(ledger.recordTaskCheckpoint({ requestId: requestId('terminal-unknown-task'), workspaceId: alpha, taskRef: 'task:nobody' as never, actor: host, checkpoint: checkpoint(threadRef, 1) }))
        .rejects.toThrow("Task 'task:nobody' is not in this ledger")
      await expect(ledger.recordTaskAttempt({ requestId: requestId('terminal-wrong-workspace'), workspaceId: beta, taskRef, actor: host, attempt: attempt('attempt:elsewhere') }))
        .rejects.toThrow(new Error(`Task '${taskRef}' does not belong to Workspace '${beta}'`))

      await seedPreTerminal(world)
      expect(ledger.taskContext(taskRef)?.checkpoints.map(entry => entry.revision)).toEqual([1])
      expect(ledger.taskContext(taskRef)?.attempts.map(entry => entry.attemptId)).toEqual(['attempt:terminal-implementation', 'attempt:terminal-verifier'])
      expect(ledger.taskContext(taskRef)?.artifacts).toHaveLength(1)
      expect(ledger.taskContext(taskRef)?.rejections.map(entry => entry.candidateRevision)).toEqual([1])
    } finally {
      await world.test.fiber.dispose()
      await world.test.facility.closeAll()
    }
  })
})
