/**
 * A boot replay over a ledger that already repeats an entity ref.
 *
 * The write seam refuses a second mint of the same ref, so the only way such a
 * record exists is a ledger recorded before that gate did — 3191's seq 177／190.
 * Loading it must report the repeat and keep going, while `validate()` still
 * raises every repeat boot did not record: history is diagnosed, not rewritten,
 * and the instance stays loadable.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import { AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import type { AgentTeamOperation, AgentTeamOperationId, AgentTeamRequestId } from '../src/types.ts'

const alpha = WorkspaceId('workspace:alpha')
const human = agentTeamHumanActor()
const cleanups: Array<() => Promise<void>> = []
let counter = 0
const requestId = (label: string) => `test:repeated-ref-replay:${label}:${++counter}` as AgentTeamRequestId
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

type Table = KvTable<AgentTeamOperationId, AgentTeamOperation> & { entries(): Iterable<[string, AgentTeamOperation]> }
type StoredOperation = AgentTeamOperation & { readonly previousOperationId: string | null }

async function openTable(): Promise<{ pool: MemoryMediaPool; table: Table }> {
  const pool = new MemoryMediaPool()
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  cleanups.push(async () => { await facility.closeAll() })
  const table = await (await ctx.storageDomain.open(agentTeamDomainSpec)).table('operations') as unknown as Table
  return { pool, table }
}

/** The table as a boot would read it: sequence order, one line per record. */
function digest(table: Table): string {
  return [...table.entries()].map(([, operation]) => operation)
    .sort((left, right) => left.sequence - right.sequence)
    .map(operation => `${operation.sequence}|${operation.operationId}|${JSON.stringify(operation)}`)
    .join('\n')
}

async function seed() {
  const { pool, table } = await openTable()
  const ledger = new AgentTeamLedger(table)
  await ledger.initialize()
  const projectRef = (await ledger.createProject({ requestId: requestId('project'), actor: human,
    workspaceId: alpha, name: 'replay', description: '', memberIds: [] })).value.project.projectRef
  await ledger.postMainMessage({ requestId: requestId('post'), actor: human, workspaceId: alpha, projectRef, body: 'posted once' })
  return { pool, table, ledger, projectRef }
}

/** Re-record the newest operation under its own id, request id and next sequence, keeping its entity ref. */
async function duplicateNewest(table: Table): Promise<{ sequence: number; operationId: string; ref: string }> {
  const records = [...table.entries()].map(([, operation]) => operation)
    .sort((left, right) => left.sequence - right.sequence)
  const stored = records.at(-1)! as StoredOperation & { data: { message: { messageRef: string; sequence: number } } }
  const sequence = stored.sequence + 1
  const operationId = `${stored.operationId}-again`
  await table.put(operationId as AgentTeamOperationId, {
    ...stored,
    operationId: operationId as AgentTeamOperationId,
    requestId: `${stored.requestId}-again` as AgentTeamRequestId,
    sequence,
    previousOperationId: stored.operationId,
    data: { ...stored.data, message: { ...stored.data.message, sequence } },
  } as AgentTeamOperation)
  return { sequence, operationId, ref: stored.data.message.messageRef }
}

describe('a ledger that already repeats an entity ref', () => {
  it('loads, reports the repeat it found and leaves the recorded history untouched', async () => {
    const team = await seed()
    const repeat = await duplicateNewest(team.table)
    const before = digest(team.table)
    const operations = [...team.table.entries()].length

    const reloaded = new AgentTeamLedger(team.table)
    await reloaded.initialize()

    expect(reloaded.repeatedEntityRefs()).toStrictEqual([
      { ref: repeat.ref, sequence: repeat.sequence, operationId: repeat.operationId },
    ])
    expect(reloaded.getProject(team.projectRef)?.name).toBe('replay')
    expect(digest(team.table)).toBe(before)
    expect([...team.table.entries()].length).toBe(operations)
  })

  it('re-raises a repeat boot never recorded, so the tolerance opens no write', async () => {
    const team = await seed()
    const recorded = await duplicateNewest(team.table)
    const reloaded = new AgentTeamLedger(team.table)
    await reloaded.initialize()
    expect(() => reloaded.validate()).not.toThrow()

    const fresh = await duplicateNewest(team.table)
    let thrown: unknown
    try {
      reloaded.validate()
    } catch (error) {
      thrown = error
    }
    expect(String(thrown)).toContain(`repeats entity ref '${fresh.ref}'`)
    expect(fresh.sequence).not.toBe(recorded.sequence)
  })

  it('reports nothing for a ledger without a repeat', async () => {
    const team = await seed()
    const reloaded = new AgentTeamLedger(team.table)
    await reloaded.initialize()
    expect(reloaded.repeatedEntityRefs()).toStrictEqual([])
    expect(() => reloaded.validate()).not.toThrow()
  })
})
