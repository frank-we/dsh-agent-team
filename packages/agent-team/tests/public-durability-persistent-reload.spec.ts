/**
 * 02a — 真实持久接线后的正常保存与重载对照。
 *
 * This is the first behaviour journey of the parent 02 durability check. It
 * gives the shipped composition a real durable medium instead of the in-memory
 * test default, then proves a *normal* save-and-reload: at least one real
 * persistence listener participates in `ctx.sessions.flush` for every Session,
 * the Team ledger operations land on a vendored SQLite (WAL) medium, and after
 * a clean dispose a fresh storage instance cold-reads both stores.
 *
 * The wiring is a test-owned storageDomain seam: the programmatic Team mount
 * consumes the public `ctx.storageDomain` facility, so the fixture swaps only
 * that medium (memory → vendored SQLite) without touching Host routing,
 * Harness internals, or the loop. Session keeps its real JSONL persistence.
 *
 * What this proves and what it does NOT:
 *   - it distinguishes a queued inbox splice, a message claimed then rejected at
 *     `agent/pre-step`, and a `user/message` that reached model request input —
 *     all from the durable Session prefix — while the real ledger operations are
 *     replayed from disk and match the pre-exit committed facts;
 *   - the reference values ("oracle") are the facts committed before exit — the
 *     live ledger table and the live Session event prefixes; recovery reads the
 *     stores afresh and never back-fills from the oracle;
 *   - it is a NORMAL dispose/flush reload, not a process hard exit. A clean
 *     shutdown cancels any *un-admitted* queue input (a clear splice), which is
 *     reported rather than hidden. The independent-process hard-exit journeys are
 *     delivered by the 02b–02e sub-tickets, not here. Passing this alone does not
 *     accept the parent 02 ticket nor open 03 / the control domain.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { SqliteStorageBackend } from '../src/vendor/storage-sqlite/index.ts'
import { AgentTeamLedger } from '../src/ledger.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import type { AgentTeamOperation } from '../src/types.ts'
import { cleanups, realHarness, ScriptedAdapter, textResponse, requestId } from './helpers/member-harness.ts'

vi.setConfig({ testTimeout: 120_000 })

afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

interface RecordedEvent { readonly type: string; readonly data: Record<string, unknown> }
interface SpliceData {
  readonly target: 'next-step' | 'next-turn'
  readonly start: number
  readonly removedCount?: number
  readonly inserted: ReadonlyArray<{ readonly id: string }>
}

function userMessage(text: string): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

/**
 * Open the durable SQLite ledger medium through a *fresh* storage assembly
 * (new Storage plugin + new backend instance on the same file), replay the
 * `agent_team` domain, and return the operations exactly as the ledger recorded
 * them. This is a real read of the on-disk medium, never the live projection.
 */
async function coldLedgerOperations(sqlitePath: string): Promise<AgentTeamOperation[]> {
  const ctx = new Context()
  cleanups.push(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(Storage)
  ctx.storage.backend.register('sqlite', new SqliteStorageBackend({ path: sqlitePath, journalMode: 'wal' }))
  const facility = new DomainFacility(ctx, { backend: 'sqlite', routes: {} })
  ctx.storage.mount('domain', facility)
  const domain = await facility.open(agentTeamDomainSpec)
  return [...domain.table('operations').entries()].map(([, operation]) => operation as AgentTeamOperation)
}

/** A fresh JSONL persistence instance over the same store root, read-only. */
async function coldSessionPrefix(root: string, sessionId: SessionId): Promise<RecordedEvent[]> {
  const ctx = new Context()
  cleanups.push(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(JsonlSessionPersistence, { root: `${root}/sessions` })
  const persistence = ctx.get('sessionPersistence') as {
    open: (id: SessionId, access: 'read') => Promise<{ read: () => Promise<{ events: readonly unknown[] }>; close: () => Promise<void> }>
  }
  const handle = await persistence.open(sessionId, 'read')
  try {
    const result = await handle.read()
    return result.events.map(event => event as RecordedEvent)
  } finally {
    await handle.close()
  }
}

/** Fold the durable `agent/inbox/spliced` records into the still-pending id set. */
function foldInbox(events: readonly RecordedEvent[]): { readonly pending: Set<string>; readonly everSpliced: Set<string> } {
  const lists: Record<'next-step' | 'next-turn', string[]> = { 'next-step': [], 'next-turn': [] }
  const everSpliced = new Set<string>()
  for (const event of events) {
    if (event.type !== 'agent/inbox/spliced') continue
    const splice = event.data as unknown as SpliceData
    lists[splice.target] = lists[splice.target].toSpliced(splice.start, splice.removedCount ?? 0, ...splice.inserted.map(message => message.id))
    for (const message of splice.inserted) everSpliced.add(message.id)
  }
  return { pending: new Set([...lists['next-step'], ...lists['next-turn']]), everSpliced }
}

function admitted(events: readonly RecordedEvent[], messageId: string): boolean {
  return events.some(event => event.type === 'user/message' && (event.data as { id?: string }).id === messageId)
}

function typesOf(events: readonly RecordedEvent[]): string[] {
  return events.map(event => event.type)
}

function ledgerShape(operations: readonly AgentTeamOperation[]): Array<{ id: string; sequence: number; kind: string }> {
  return operations.map(operation => ({ id: operation.operationId, sequence: operation.sequence, kind: operation.kind }))
}

describe('02a — real durable ledger + normal dispose/flush reload', () => {
  it('saves the real ledger and the three Session stages to disk, and fresh instances cold-read them after a normal dispose', async () => {
    const adapter = new ScriptedAdapter()
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    expect(test.ledgerSqlitePath).toBeDefined()
    const sqlitePath = test.ledgerSqlitePath!
    const root = test.root

    const project = await test.ctx.agentTeam.createProject({
      requestId: requestId('02a-project'), workspaceId: test.workspaceId, name: 'Durability 02a', description: 'persistent reload baseline',
    })
    const addMember = async (handle: string) => test.ctx.agentTeam.addMember({
      requestId: requestId(`02a-member-${handle}`), workspaceId: test.workspaceId, handle, description: `02a ${handle}`,
      presetId: 'team-member', projectRefs: [project.project.projectRef],
    })
    const pendingMember = await addMember('pending-worker')
    const rejectMember = await addMember('reject-worker')
    const admittedMember = await addMember('admitted-worker')
    const pendingAgent = test.ctx.agents.get(pendingMember.status.member.sessionId)!
    const rejectAgent = test.ctx.agents.get(rejectMember.status.member.sessionId)!
    const admittedAgent = test.ctx.agents.get(admittedMember.status.member.sessionId)!

    // --- 1. queue: an injected message is a durable inbox splice, no admission ---
    const pendingMessage = userMessage('pending queue body')
    pendingAgent.inject(pendingMessage)
    expect(pendingAgent.inbox.nextStep.map(message => message.id)).toContain(pendingMessage.id)

    // --- 2. claimed then rejected at pre-step: no step, no admission, no request ---
    const rejectMessage = userMessage('rejected body')
    const claimedIds: string[] = []
    test.ctx.on('agent/inbox/claimed', ({ agent: subject, message }) => { if (subject === rejectAgent) claimedIds.push(message.id) })
    let rejected = false
    const offReject = test.ctx.on('agent/pre-step', async ({ agent: subject }, next) => {
      if (subject !== rejectAgent || rejected) return next()
      rejected = true
      return { kind: 'reject' as const }
    })
    rejectAgent.followup(rejectMessage)
    await rejectAgent.whenIdle()
    offReject()

    // --- 3. admission: a user/message plus a real model request ---
    const admittedMessage = userMessage('admitted body')
    adapter.enqueue(textResponse('Acknowledged.'))
    admittedAgent.followup(admittedMessage)
    await admittedAgent.whenIdle()

    // Live, pre-exit observations (the oracle inputs).
    expect(claimedIds).toContain(rejectMessage.id)
    expect(adapter.requests).toHaveLength(1)
    expect(JSON.stringify(adapter.requests[0]!.messages)).toContain('admitted body')
    expect(admitted(pendingAgent.session.ownEvents() as unknown as RecordedEvent[], pendingMessage.id)).toBe(false)
    expect(admitted(rejectAgent.session.ownEvents() as unknown as RecordedEvent[], rejectMessage.id)).toBe(false)
    expect(admitted(admittedAgent.session.ownEvents() as unknown as RecordedEvent[], admittedMessage.id)).toBe(true)
    const rejectTurnEnd = rejectAgent.session.ownEvents().find(event => event.type === 'turn/end')
    expect((rejectTurnEnd!.data as { reason?: { kind?: string } }).reason?.kind).toBe('blocked')
    // Neither queued nor rejected body ever reached a model request.
    const requestsJson = JSON.stringify(adapter.requests)
    expect(requestsJson).not.toContain('rejected body')
    expect(requestsJson).not.toContain('pending queue body')

    // --- flush every Session; a real persistence listener must participate ---
    let participants = 0
    const offFlushProbe = test.ctx.on('session/flush', () => { participants += 1 })
    for (const agent of [pendingAgent, rejectAgent, admittedAgent]) {
      expect(await test.ctx.sessions.flush(agent.session)).toBe(true)
    }
    expect(participants).toBe(3) // one real participant counted per flush
    offFlushProbe()

    // Oracle: the committed live ledger operations and the live Session prefixes.
    const liveOperations = [...test.storageDomain.get('agent_team')!.table('operations').entries()].map(([, operation]) => operation as AgentTeamOperation)
    expect(ledgerShape(liveOperations).map(entry => entry.kind)).toEqual(expect.arrayContaining(['team/project-created', 'team/member-added']))
    const livePrefixes = {
      pending: typesOf(pendingAgent.session.ownEvents() as unknown as RecordedEvent[]),
      reject: typesOf(rejectAgent.session.ownEvents() as unknown as RecordedEvent[]),
      admitted: typesOf(admittedAgent.session.ownEvents() as unknown as RecordedEvent[]),
    }

    // --- stage A: same-process, second-instance cold read (producer still live) ---
    // The durable medium already holds exactly the pre-exit committed facts.
    const durableBeforeDispose = ledgerShape(await coldLedgerOperations(sqlitePath))
    expect(durableBeforeDispose).toEqual(ledgerShape(liveOperations))
    const pendingDurable = await coldSessionPrefix(root, pendingAgent.session.id)
    expect(foldInbox(pendingDurable).pending.has(pendingMessage.id)).toBe(true) // queued, not admitted
    expect(admitted(pendingDurable, pendingMessage.id)).toBe(false)
    expect(typesOf(pendingDurable)).toEqual(livePrefixes.pending)
    const rejectDurable = await coldSessionPrefix(root, rejectAgent.session.id)
    expect(admitted(rejectDurable, rejectMessage.id)).toBe(false)
    expect(typesOf(rejectDurable)).toEqual(livePrefixes.reject)
    const admittedDurable = await coldSessionPrefix(root, admittedAgent.session.id)
    expect(admitted(admittedDurable, admittedMessage.id)).toBe(true)
    expect(typesOf(admittedDurable)).toEqual(livePrefixes.admitted)

    // --- normal dispose, then a fresh assembly cold-reads both stores ---
    await test.ctx.fiber.dispose()

    const reloadedOperations = await coldLedgerOperations(sqlitePath)
    expect(ledgerShape(reloadedOperations)).toEqual(ledgerShape(liveOperations))
    // The replayed ledger is a real Team ledger: it validates and resolves the member.
    const replayed = new AgentTeamLedger((await (async () => {
      const ctx = new Context()
      cleanups.push(async () => { await ctx.fiber.dispose() })
      await ctx.plugin(Storage)
      ctx.storage.backend.register('sqlite', new SqliteStorageBackend({ path: sqlitePath, journalMode: 'wal' }))
      const facility = new DomainFacility(ctx, { backend: 'sqlite', routes: {} })
      ctx.storage.mount('domain', facility)
      const domain = await facility.open(agentTeamDomainSpec)
      return domain.table('operations')
    })()) as never)
    replayed.validate()
    expect(replayed.getMember(admittedMember.status.member.memberId)?.handle).toBe('admitted-worker')

    // Admission and rejection survive a normal reload unchanged; the request
    // input itself was in-process (adapter.requests), not durable Session state.
    const rejectReloaded = await coldSessionPrefix(root, rejectAgent.session.id)
    expect(typesOf(rejectReloaded)).toEqual(livePrefixes.reject)
    expect(admitted(rejectReloaded, rejectMessage.id)).toBe(false)
    const admittedReloaded = await coldSessionPrefix(root, admittedAgent.session.id)
    expect(typesOf(admittedReloaded)).toEqual(livePrefixes.admitted)
    expect(admitted(admittedReloaded, admittedMessage.id)).toBe(true)

    // The clean shutdown cancels the never-admitted queued input: the durable
    // prefix gains one trailing clear splice and the item is no longer pending —
    // it was queued, never admitted. (02b exercises the crash case where the
    // shutdown does not run and the queue record remains.)
    const pendingReloaded = await coldSessionPrefix(root, pendingAgent.session.id)
    expect(typesOf(pendingReloaded).slice(0, livePrefixes.pending.length)).toEqual(livePrefixes.pending)
    expect(admitted(pendingReloaded, pendingMessage.id)).toBe(false)
    expect(foldInbox(pendingReloaded).pending.has(pendingMessage.id)).toBe(false)
    expect(foldInbox(pendingReloaded).everSpliced.has(pendingMessage.id)).toBe(true)
  })
})
