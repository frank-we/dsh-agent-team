/**
 * Card 110 / 287: the Research Checkpoint records every content item decision 30
 * promises — value, explicit unknowns, non-goals — beside the four it already had.
 *
 * The three fields are optional, because the contract they change is the one old
 * ledgers are read back through: a stored record written before this card must open
 * the same pool it was written on and read back with no field the caller never gave
 * (the open path parses every stored record, so a required field or a default would
 * break or rewrite history). Every lawful write here goes through the Host entry —
 * the same door card 108 opened — and every refusal names the ledger's own message,
 * so a red cause is the guard that was supposed to bite.
 */
import { describe, expect, it } from 'vitest'
import { MemoryMediaPool } from './helpers/memory-backend.ts'
import { alpha, harness, requestId } from './helpers/host-harness.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamOperation } from '../src/types/operations.ts'
import type { TeamHarness } from './helpers/host-harness.ts'
import type { AgentTeamTaskRef, AgentTeamThreadRef } from '../src/types/entities.ts'

/** The Host entry card 108 opened; every write in this spec goes through it. */
type HostEntry = {
  recordTaskCheckpoint(request: unknown): Promise<unknown>
}

const checkpoint = (threadRef: AgentTeamThreadRef) => ({
  checkpointId: 'checkpoint:1',
  revision: 1,
  goal: 'freeze the verified background a fork can start from',
  acceptanceContract: 'every content item decision 30 names survives the round trip',
  facts: [{ statement: 'this Task was started from a Thread', source: { kind: 'thread' as const, threadRef } }],
})

/** The old payload shape: four content fields, none of the three this card adds. */
const oldCheckpoint = (threadRef: AgentTeamThreadRef) => checkpoint(threadRef)

const withValue = (threadRef: AgentTeamThreadRef, value: string) => ({
  ...checkpoint(threadRef),
  value,
  explicitUnknowns: ['whether the gate counts block comments'],
  nonGoals: ['display surfaces for the three fields'],
})

interface World {
  test: TeamHarness
  pool: MemoryMediaPool
  ledger: AgentTeamLedger
  taskRef: AgentTeamTaskRef
  threadRef: AgentTeamThreadRef
  entry: HostEntry
}

const boot = async (pool = new MemoryMediaPool()): Promise<World> => {
  const test = await harness(pool, [alpha])
  const project = await test.ctx.agentTeam.createProject({
    requestId: requestId('content-project'), workspaceId: alpha, name: 'content', description: 'Checkpoint content',
  })
  const started = await test.ctx.agentTeam.startThread({
    kind: 'task', requestId: requestId('content-start'), workspaceId: alpha, projectRef: project.project.projectRef, body: 'Task',
  })
  const ledger = (test.ctx.agentTeam as unknown as { ledger: AgentTeamLedger }).ledger
  const outcome = started as unknown as {
    readonly task?: { readonly taskRef: AgentTeamTaskRef }
    readonly thread?: { readonly threadRef: AgentTeamThreadRef }
  }
  const taskRef = outcome.task?.taskRef
  const threadRef = outcome.thread?.threadRef
  if (taskRef === undefined || threadRef === undefined) throw new Error('startThread produced no Task')
  return { test, pool, ledger, taskRef, threadRef, entry: test.ctx.agentTeam as unknown as HostEntry }
}

/** Close a world and return its pool, ready for a second harness to open. */
const seal = async (world: World): Promise<MemoryMediaPool> => {
  await world.test.fiber.dispose()
  await world.test.facility.closeAll()
  return world.pool
}

/** The durable operations table: what the ledger actually appended, in sequence order. */
function storedOperations(pool: MemoryMediaPool): AgentTeamOperation[] {
  return [...pool.media.get('agent_team')!.tables.get('operations')!.values()]
    .map(record => record as AgentTeamOperation)
    .sort((left, right) => left.sequence - right.sequence)
}

/** Make the stored records exactly what a pre-110 medium holds: no key the new fields would add.
 * The records are frozen and the freeze writes absent fields as key-present-undefined, so the
 * round trip is the strip: a serialized medium never carries an undefined-valued key. */
function stripNewFields(pool: MemoryMediaPool): void {
  const table = pool.media.get('agent_team')!.tables.get('operations')!
  for (const [key, record] of table) table.set(key, JSON.parse(JSON.stringify(record)))
}

describe('Research Checkpoint content completeness', () => {
  it('① opens a ledger written before the three fields existed and reads the Checkpoint back', async () => {
    const world = await boot()
    await world.entry.recordTaskCheckpoint({
      requestId: requestId('content-old-1'), workspaceId: alpha, taskRef: world.taskRef, checkpoint: oldCheckpoint(world.threadRef),
    })
    const pool = await seal(world)
    stripNewFields(pool)

    // The second harness opens the same medium: the open path parses every stored
    // record, so this boot is itself the assertion — a required field or a defaulted
    // one would fail or rewrite it here, before any read.
    const reopened = await boot(pool)
    try {
      const context = reopened.ledger.taskContext(reopened.taskRef)
      expect(context?.checkpoints).toHaveLength(1)
      expect(context?.checkpoints[0]).toEqual(oldCheckpoint(world.threadRef))
    } finally {
      await reopened.test.fiber.dispose()
      await reopened.test.facility.closeAll()
    }
  })

  it('① reads the reopened Checkpoint back with no field the caller never gave', async () => {
    const world = await boot()
    await world.entry.recordTaskCheckpoint({
      requestId: requestId('content-old-2'), workspaceId: alpha, taskRef: world.taskRef, checkpoint: oldCheckpoint(world.threadRef),
    })
    const pool = await seal(world)
    stripNewFields(pool)

    const reopened = await boot(pool)
    try {
      const entry = reopened.ledger.taskContext(reopened.taskRef)?.checkpoints[0]
      // The load-bearing half: absent stays absent. A default (schema or write side)
      // materializes an empty string here and turns this red.
      expect(entry?.value).toBeUndefined()
      expect(entry?.explicitUnknowns).toBeUndefined()
      expect(entry?.nonGoals).toBeUndefined()
    } finally {
      await reopened.test.fiber.dispose()
      await reopened.test.facility.closeAll()
    }
  })

  it('② refuses a resubmission whose new-field value differs, by name', async () => {
    const world = await boot()
    try {
      await world.entry.recordTaskCheckpoint({
        requestId: requestId('content-value'), workspaceId: alpha, taskRef: world.taskRef, checkpoint: withValue(world.threadRef, 'a fork starts from verified ground'),
      })
      // Same request, new-field value changed: the payload comparison must see the
      // field, or this replay would silently answer the first write.
      await expect(world.entry.recordTaskCheckpoint({
        requestId: requestId('content-value'), workspaceId: alpha, taskRef: world.taskRef,
        checkpoint: withValue(world.threadRef, 'a different value'),
      })).rejects.toThrow(/request '.*' was already committed with a different payload/)
      // The array fields are compared too, not just the scalar.
      await expect(world.entry.recordTaskCheckpoint({
        requestId: requestId('content-value'), workspaceId: alpha, taskRef: world.taskRef,
        checkpoint: { ...withValue(world.threadRef, 'a fork starts from verified ground'), explicitUnknowns: ['something else'] },
      })).rejects.toThrow(/request '.*' was already committed with a different payload/)
      expect(world.ledger.taskContext(world.taskRef)?.checkpoints).toHaveLength(1)
    } finally {
      await world.test.fiber.dispose()
      await world.test.facility.closeAll()
    }
  })

  it('③ accepts a payload without the three fields, reads back no field it never gave, and replays it idempotently', async () => {
    const world = await boot()
    try {
      // (a) The old payload shape is still a lawful write through the entry.
      const recorded = await world.entry.recordTaskCheckpoint({
        requestId: requestId('content-legacy'), workspaceId: alpha, taskRef: world.taskRef, checkpoint: oldCheckpoint(world.threadRef),
      }) as { readonly context: { readonly checkpoints: ReadonlyArray<{ readonly value?: unknown; readonly explicitUnknowns?: unknown; readonly nonGoals?: unknown }> } }
      // (b) The read-back carries no materialized substitute for the absent fields.
      expect(recorded.context.checkpoints[0]?.value).toBeUndefined()
      expect(recorded.context.checkpoints[0]?.explicitUnknowns).toBeUndefined()
      expect(recorded.context.checkpoints[0]?.nonGoals).toBeUndefined()
      // (c) The identical resubmission is idempotent: answered, not appended.
      const replay = await world.entry.recordTaskCheckpoint({
        requestId: requestId('content-legacy'), workspaceId: alpha, taskRef: world.taskRef, checkpoint: oldCheckpoint(world.threadRef),
      }) as { readonly context: { readonly checkpoints: readonly unknown[] } }
      expect(replay.context.checkpoints).toHaveLength(1)
      expect(world.ledger.taskContext(world.taskRef)?.checkpoints).toHaveLength(1)
    } finally {
      await world.test.fiber.dispose()
      await world.test.facility.closeAll()
    }
  })

  it('④ carries the three fields through the entry, the projection and the stored record verbatim', async () => {
    const world = await boot()
    try {
      const payload = withValue(world.threadRef, 'a fork starts from verified ground')
      const recorded = await world.entry.recordTaskCheckpoint({
        requestId: requestId('content-new-1'), workspaceId: alpha, taskRef: world.taskRef, checkpoint: payload,
      }) as { readonly context: { readonly checkpoints: readonly unknown[] } }
      expect(recorded.context.checkpoints[0]).toEqual(payload)
      expect(world.ledger.taskContext(world.taskRef)?.checkpoints[0]).toEqual(payload)
      const stored = storedOperations(world.pool).find(operation => operation.kind === 'team/task-checkpoint-recorded')
      expect(stored?.data.checkpoint).toEqual(payload)
    } finally {
      await world.test.fiber.dispose()
      await world.test.facility.closeAll()
    }
  })
})
