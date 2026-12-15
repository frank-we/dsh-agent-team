/**
 * #453 — a whiteboard written before versions existed must replay as it was written. The reader may align the
 * absent field for comparison only; it never rewrites the record, and every other field stays byte-strict.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import { AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import { storedMember } from '../src/types/entities.ts'
import type {
  AgentTeamMemberId,
  AgentTeamOperation,
  AgentTeamOperationId,
  AgentTeamRequestId,
} from '../src/types.ts'

const alpha = WorkspaceId('workspace:alpha')
const human = agentTeamHumanActor()
const cleanups: Array<() => Promise<void>> = []
let counter = 0
const requestId = (label: string) => `test:legacy-whiteboard:${label}:${++counter}` as AgentTeamRequestId

afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

type Table = KvTable<AgentTeamOperationId, AgentTeamOperation>

async function openTable(): Promise<Table> {
  const pool = new MemoryMediaPool()
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  cleanups.push(async () => { await facility.closeAll() })
  return await (await ctx.storageDomain.open(agentTeamDomainSpec)).table('operations') as unknown as Table
}

/** One Project whose owner is an Agent, so both creation paths record a whiteboard. */
async function seed() {
  const table = await openTable()
  const ledger = new AgentTeamLedger(table, { rulesVersion: 2 })
  await ledger.initialize()
  const created = await ledger.createProject({ requestId: requestId('project'), actor: human, workspaceId: alpha,
    name: 'legacy', description: 'Old shapes' })
  const projectRef = created.value.project.projectRef
  const memberId = 'member:owner' as AgentTeamMemberId
  const member = storedMember({ memberId, workspaceId: alpha, handle: 'owner', description: '',
    presetId: 'team-member', privateMemoryPath: '/tmp/legacy-owner', state: 'enabled' as const }, SessionId('session:owner'))
  await ledger.addMember({ requestId: requestId('add'), actor: human, member, sessionId: member.sessionId,
    handle: 'owner', description: '', presetId: 'team-member', workspaceId: alpha, projectRefs: [projectRef] })
  await ledger.addProjectOwner({ requestId: requestId('own'), actor: human, workspaceId: alpha, projectRef, memberId })
  const actor = { kind: 'member', memberId, handle: 'owner' } as const
  const started = await ledger.startThread({ requestId: requestId('start'), actor: actor as never, workspaceId: alpha,
    projectRef, kind: 'task', body: 'Ship the importer', goal: 'Ship the importer', gates: ['it imports', 'a reviewer signed'] })
  const discussion = await ledger.startThread({ requestId: requestId('discussion'), actor: actor as never, workspaceId: alpha,
    projectRef, kind: 'discussion', body: 'Promote me' })
  const thread = (discussion.value as unknown as { thread: { threadRef: never; revision: number } }).thread
  await ledger.promoteThread({ requestId: requestId('promote'), actor: actor as never, workspaceId: alpha,
    threadRef: thread.threadRef, baseRevision: thread.revision,
    goal: 'the decision is recorded', gates: ['the Thread names the decision'] })
  return { table, ledger }
}

const whiteboardKinds = new Set(['team/thread-started', 'team/thread-promoted'])
const whiteboardOps = (table: Table): readonly AgentTeamOperation[] => [...table.entries()]
  .map(([, operation]) => operation)
  .filter(operation => whiteboardKinds.has(operation.kind) && 'whiteboard' in (operation.data as object))

/** Rewrite every stored whiteboard record through `edit`, the way an earlier release's bytes would read. */
async function rewriteWhiteboards(table: Table, edit: (board: Record<string, unknown>) => Record<string, unknown>): Promise<void> {
  const stored = whiteboardOps(table)
  expect(stored.length, 'both creation paths must have recorded a whiteboard').toBe(2)
  for (const operation of stored) {
    await table.delete(operation.operationId)
    const board = (operation.data as unknown as { whiteboard: Record<string, unknown> }).whiteboard
    await table.put(operation.operationId, { ...operation, data: { ...operation.data, whiteboard: edit(board) } } as never)
  }
}

const boot = async (table: Table): Promise<AgentTeamLedger> => {
  const ledger = new AgentTeamLedger(table, { rulesVersion: 2 })
  await ledger.initialize()
  return ledger
}

describe('a whiteboard recorded before versions existed', () => {
  it('replays without the field, and the record keeps the bytes it was written with', async () => {
    const { table } = await seed()
    await rewriteWhiteboards(table, ({ version: _absent, ...rest }) => rest)
    const before = whiteboardOps(table)
    for (const operation of before) expect('version' in (operation.data as { whiteboard: object }).whiteboard).toBe(false)
    // The Host must come up: a missing version is an older writer's shape, not a corrupt record.
    const cold = await boot(table)
    expect(() => cold.validate()).not.toThrow()
    const after = whiteboardOps(table)
    // The reader aligns the absent field for comparison only; it never writes the record back.
    for (const operation of after) expect('version' in (operation.data as { whiteboard: object }).whiteboard).toBe(false)
    expect(after).toEqual(before)
  })

  it('still refuses a record that is really wrong, and one whose version is not the one any writer wrote', async () => {
    const blankLabel = await seed()
    await rewriteWhiteboards(blankLabel.table, board => ({
      ...board,
      gates: (board.gates as Array<Record<string, unknown>>).map((gate, index) => index === 0 ? { ...gate, label: '   ' } : gate),
    }))
    await expect(boot(blankLabel.table)).rejects.toThrow(/invalid Task whiteboard|gates/i)

    const wrongVersion = await seed()
    await rewriteWhiteboards(wrongVersion.table, board => ({ ...board, version: 7 }))
    await expect(boot(wrongVersion.table)).rejects.toThrow(/invalid Task whiteboard/)
  })

  it('keeps the version a current writer records, byte for byte', async () => {
    const { table } = await seed()
    const stored = whiteboardOps(table)
    for (const operation of stored) expect((operation.data as { whiteboard: { version?: number } }).whiteboard.version).toBe(1)
    const cold = await boot(table)
    expect(() => cold.validate()).not.toThrow()
    expect(whiteboardOps(table)).toEqual(stored)
  })
})
