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
  const startedValue = started.value as unknown as { task: { taskRef: never }; thread: { revision: number } }
  return { table, ledger, actor, projectRef, taskRef: startedValue.task.taskRef, revision: startedValue.thread.revision }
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

const stripVersion = ({ version: _absent, ...rest }: Record<string, unknown>): Record<string, unknown> => rest

const defineOps = (table: Table): readonly AgentTeamOperation[] => [...table.entries()]
  .map(([, operation]) => operation)
  .filter(operation => operation.kind === 'team/task-whiteboard-changed')

const taskStartInstantOf = (table: Table): string => {
  const operation = [...table.entries()].map(([, stored]) => stored)
    .find(stored => stored.kind === 'team/thread-started' && 'whiteboard' in (stored.data as object))
  if (operation === undefined) throw new Error('the seeded Task carries no whiteboard record')
  return operation.occurredAt
}

const UNCHANGED = { kind: 'define' as const, goal: 'Ship the importer', gates: ['it imports', 'a reviewer signed'] }

type LegacyDefine = {
  readonly command: { readonly kind: string; readonly goal: string; readonly gates: readonly string[] }
  readonly whiteboard: { readonly goal: { readonly text: string; readonly author: string; readonly at: string } }
}

/** What an earlier release stored for a define: the whole board rebuilt from that record's own command, and no activity line. */
function legacyDefineData(operation: AgentTeamOperation, command?: LegacyDefine['command']): Record<string, unknown> {
  const { activity: _activity, ...rest } = operation.data as unknown as LegacyDefine & { readonly activity?: unknown }
  const written = command ?? rest.command
  return { ...rest, command: written, whiteboard: {
    goal: { text: written.goal.trim(), author: rest.whiteboard.goal.author, at: operation.occurredAt },
    gates: written.gates.map((label, index) => ({ gateId: `gate-${index + 1}`, label: label.trim() })),
  } }
}

async function rewriteDefines(table: Table, edit: (operation: AgentTeamOperation) => Record<string, unknown>): Promise<void> {
  const stored = defineOps(table)
  expect(stored.length, 'the define must have been recorded').toBe(1)
  for (const operation of stored) {
    await table.delete(operation.operationId)
    await table.put(operation.operationId, { ...operation, data: edit(operation) } as never)
  }
}

/** The seed plus one define written by today's release, an instant after creation. */
async function seedWithDefine() {
  const team = await seed()
  await new Promise(resolve => setTimeout(resolve, 25))
  const written = (await team.ledger.writeTaskWhiteboard({ requestId: requestId('define'), actor: team.actor as never,
    workspaceId: alpha, taskRef: team.taskRef, baseRevision: team.revision,
    write: { kind: 'define', goal: 'Ship the importer faster', gates: ['it imports', 'a reviewer signed'] } })).value
  if (written.kind !== 'committed') throw new Error(`the define did not commit: ${written.kind}`)
  // Same-millisecond writes would make the re-save shape unfalsifiable, so the fixture proves its own precondition.
  expect(written.whiteboard.goal?.at, 'the two writes must sit at different instants').not.toBe(taskStartInstantOf(team.table))
  return team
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

  it('replays a define an older writer saved even when the definition did not change', async () => {
    const team = await seedWithDefine()
    await rewriteWhiteboards(team.table, stripVersion)
    // The era rewrote the whole board for a re-save, so its bytes carry this record's own instant.
    await rewriteDefines(team.table, operation => legacyDefineData(operation, UNCHANGED))
    const before = defineOps(team.table)
    expect(JSON.stringify(before), 'the record must read as that era left it').not.toContain('"version"')
    const cold = await boot(team.table)
    expect(() => cold.validate()).not.toThrow()
    expect(defineOps(team.table), 'the reader aligns nothing back').toEqual(before)
  })

  it('replays a redefinition an older writer recorded, with no version and no re-check stamp', async () => {
    const team = await seedWithDefine()
    await rewriteWhiteboards(team.table, stripVersion)
    await rewriteDefines(team.table, operation => legacyDefineData(operation))
    const cold = await boot(team.table)
    expect(() => cold.validate()).not.toThrow()
  })

  it('replays a re-save today writes onto a board an older writer left, after the upgrade', async () => {
    const team = await seed()
    // The upgrade: one cold read of an older release's bytes by today's Host.
    await rewriteWhiteboards(team.table, stripVersion)
    const upgraded = await boot(team.table)
    expect(() => upgraded.validate()).not.toThrow()
    // Both instants must differ, or the era candidate would coincide with the prior bytes and this cell would prove nothing.
    await new Promise(resolve => setTimeout(resolve, 25))
    // A no-op define hands the board back as it stands, so today's writer records version-less bytes of its own.
    const resaved = (await upgraded.writeTaskWhiteboard({ requestId: requestId('resave'), actor: team.actor as never,
      workspaceId: alpha, taskRef: team.taskRef, baseRevision: team.revision, write: UNCHANGED })).value
    if (resaved.kind !== 'committed') throw new Error(`the re-save did not commit: ${resaved.kind}`)
    expect((resaved.whiteboard as { version?: number }).version, "today's writer hands the old bytes back").toBeUndefined()
    expect(defineOps(team.table).length, 'the re-save must have been recorded').toBe(1)
    // The next start must read what today's writer just wrote: a missing version is not proof of the old writer.
    const cold = await boot(team.table)
    expect(() => cold.validate()).not.toThrow()
  })

  it('names the version a version-less board reads as, instead of the version it does not carry', async () => {
    const team = await seed()
    // A signed gate is what a re-check stamp can name a previous version for.
    const signed = (await team.ledger.writeTaskWhiteboard({ requestId: requestId('sign'), actor: team.actor as never,
      workspaceId: alpha, taskRef: team.taskRef, baseRevision: team.revision,
      write: { kind: 'tick', gateId: 'gate-1', checked: true, version: 1 } })).value
    if (signed.kind !== 'committed') throw new Error(`the sign did not commit: ${signed.kind}`)
    // The era's bytes for the tick too: that writer rebuilt the whole board from the prior one, which had no version.
    const tick = defineOps(team.table)
    expect(tick.length, 'the sign must have been recorded').toBe(1)
    for (const operation of tick) {
      await team.table.delete(operation.operationId)
      const board = (operation.data as unknown as { whiteboard: Record<string, unknown> }).whiteboard
      await team.table.put(operation.operationId, { ...operation, data: { ...operation.data, whiteboard: stripVersion(board) } } as never)
    }
    await rewriteWhiteboards(team.table, stripVersion)
    const upgraded = await boot(team.table)
    expect(() => upgraded.validate()).not.toThrow()
    const redefined = (await upgraded.writeTaskWhiteboard({ requestId: requestId('redefine'), actor: team.actor as never,
      workspaceId: alpha, taskRef: team.taskRef, baseRevision: signed.thread.revision,
      write: { kind: 'define', goal: 'Ship the importer tonight', gates: ['it imports'] } })).value
    if (redefined.kind !== 'committed') throw new Error(`the redefinition did not commit: ${redefined.kind}`)
    // The audit line says what the reader says: the board it replaced read as version 1, not as no board at all.
    // The cold boot validates this record by recomputing the line, so reading it afterwards is reading what the
    // reader itself just re-derived rather than a number this cell invented.
    const cold = await boot(team.table)
    expect(() => cold.validate()).not.toThrow()
    const stored = defineOps(team.table).filter(operation =>
      (operation.data as unknown as { command: { kind: string } }).command.kind === 'define')
    expect(stored.length, 'the define must be recorded').toBe(1)
    const line = (stored[0]!.data as unknown as { activity: { version: number; previousVersion: number } }).activity
    expect(line, 'the audit line says what the reader says the previous board was').toMatchObject({ version: 2, previousVersion: 1 })
    // The other field that names a previous version is on the gate's own re-check stamp, and it agrees.
    const gate = (redefined.whiteboard.gates as readonly { readonly gateId: string; readonly recheckOf?: { readonly version: number } }[])[0]!
    expect(gate.recheckOf?.version, 'the re-check stamp names the same previous version').toBe(1)
  })

  it('says previous 0 only when there was no board to replace', async () => {
    const team = await seed()
    // A Human Task carries no goal or gates (an Agent's must), so it opens with no board at all.
    const bare = (await team.ledger.startThread({ requestId: requestId('bare'), actor: human,
      workspaceId: alpha, projectRef: team.projectRef, kind: 'task', body: 'a Task nobody defined yet' })).value as unknown as
      { readonly task: { readonly taskRef: never }; readonly thread: { readonly revision: number } }
    const defined = (await team.ledger.writeTaskWhiteboard({ requestId: requestId('first-define'), actor: human,
      workspaceId: alpha, taskRef: bare.task.taskRef, baseRevision: bare.thread.revision,
      write: { kind: 'define', goal: 'the first goal', gates: ['one rail'] } })).value
    if (defined.kind !== 'committed') throw new Error(`the first define did not commit: ${defined.kind}`)
    const cold = await boot(team.table)
    expect(() => cold.validate()).not.toThrow()
    const stored = defineOps(team.table).filter(operation =>
      (operation.data as unknown as { taskRef: string }).taskRef === bare.task.taskRef)
    expect(stored.length, 'the first define must be recorded').toBe(1)
    const line = (stored[0]!.data as unknown as { activity: { version: number; previousVersion: number } }).activity
    expect([line.version, line.previousVersion], 'no board to replace reads as previous 0').toEqual([1, 0])
  })

  it('still refuses a legacy-looking define whose board says what the record did not', async () => {
    const team = await seedWithDefine()
    await rewriteWhiteboards(team.table, stripVersion)
    // The era is aligned, the bytes are not waved through: a board whose goal is not this record's goal stays wrong.
    await rewriteDefines(team.table, operation => {
      const data = legacyDefineData(operation) as { whiteboard: { goal: Record<string, unknown> } }
      return { ...data, whiteboard: { ...data.whiteboard, goal: { ...data.whiteboard.goal, text: 'a promise nobody wrote' } } }
    })
    await expect(boot(team.table)).rejects.toThrow(/invalid Task whiteboard projection/)
  })

  it('keeps the board and the activity a current writer records, byte for byte', async () => {
    const team = await seedWithDefine()
    const stored = defineOps(team.table)
    expect(stored).toHaveLength(1)
    expect((stored[0]!.data as unknown as { whiteboard: { version?: number } }).whiteboard.version, 'a current writer stamps the version').toBe(2)
    expect((stored[0]!.data as unknown as { activity?: object }).activity, 'and the line that names it').toBeDefined()
    const cold = await boot(team.table)
    expect(() => cold.validate()).not.toThrow()
    expect(defineOps(team.table)).toEqual(stored)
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
