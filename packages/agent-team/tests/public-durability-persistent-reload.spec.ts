import { originSessionFor } from './helpers/member-session.ts'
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
 * The three target inputs are NOT synthetic `source.kind=user` messages: each is
 * a real Team Thread Message committed through the public `startThread` API,
 * whose mention delivers a notice into the Member Session. That gives every
 * target a durable identity on both sides — the ledger operation
 * `team/thread-started` (with `data.anchor.messageRef`) and the Session notice
 * (`source.teamFacts.messages[].messageRef`). The test proves those refs are the
 * same value, so the persisted Team fact and the controlled input are the same
 * fact, not merely two stores that each hold "some identity setting".
 *
 * What this proves and what it does NOT:
 *   - it distinguishes a queued inbox splice, a message claimed then rejected at
 *     `agent/pre-step`, and a `user/message` that reached model request input —
 *     all from the durable Session prefix — while the real ledger operations are
 *     replayed from disk and match the pre-exit committed facts, including each
 *     target Message's `messageRef`;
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
import { cleanups, realHarness, GatedAdapter, textResponse, requestId } from './helpers/member-harness.ts'

vi.setConfig({ testTimeout: 120_000 })

afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

interface RecordedEvent { readonly type: string; readonly data: Record<string, unknown> }
interface NoticeSource { readonly form?: string; readonly teamFacts?: { readonly messages?: ReadonlyArray<{ readonly messageRef: string }> } }
interface SpliceMessage { readonly id: string; readonly source?: NoticeSource }
interface SpliceData { readonly target: 'next-step' | 'next-turn'; readonly start: number; readonly removedCount?: number; readonly inserted: ReadonlyArray<SpliceMessage> }

function factRefs(source: NoticeSource | undefined): string[] {
  return (source?.teamFacts?.messages ?? []).map(message => message.messageRef)
}

/**
 * The Session-side id of the delivered Team-Inbox notice whose `teamFacts` bind
 * the given real Team Message `messageRef`. This is the join key between the
 * durable ledger fact (`team/thread-started` `data.anchor.messageRef`) and the
 * exact input the loop saw (the notice `UserMessage`), whether it is still a
 * queued splice record or has been admitted as a `user/message`.
 */
function noticeIdForRef(events: readonly RecordedEvent[], messageRef: string): string | undefined {
  for (const event of events) {
    if (event.type === 'user/message') {
      const data = event.data as { id?: string; source?: NoticeSource }
      if (data.source?.form === 'notice' && factRefs(data.source).includes(messageRef)) return data.id
    } else if (event.type === 'agent/inbox/spliced') {
      for (const message of (event.data as unknown as SpliceData).inserted) {
        if (message.source?.form === 'notice' && factRefs(message.source).includes(messageRef)) return message.id
      }
    }
  }
  return undefined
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

function hasUserMessage(events: readonly RecordedEvent[], messageId: string): boolean {
  return events.some(event => event.type === 'user/message' && (event.data as { id?: string }).id === messageId)
}

function typesOf(events: readonly RecordedEvent[]): string[] {
  return events.map(event => event.type)
}

/**
 * Let an admission's settlement association land: the gate writes it from an
 * async stream listener, which the agent loop does not await, so a ledger
 * snapshot taken immediately after a turn can race the record.
 */
/** Await the Host's in-flight route-writer chains — the real drain, never a clock guess. */
async function settleAssociations(test: { readonly ctx: { agentTeam: unknown } }): Promise<void> {
  const team = test.ctx.agentTeam as unknown as { drainRouteWriters(): Promise<void> }
  await team.drainRouteWriters()
}

function ledgerShape(operations: readonly AgentTeamOperation[]): Array<{ id: string; sequence: number; kind: string }> {
  return operations.map(operation => ({ id: operation.operationId, sequence: operation.sequence, kind: operation.kind }))
}

/** Every real Team Thread anchor Message ref the ledger committed (`team/thread-started`). */
function threadAnchorRefs(operations: readonly AgentTeamOperation[]): string[] {
  const refs: string[] = []
  for (const operation of operations) {
    if (operation.kind !== 'team/thread-started') continue
    const anchor = (operation.data as { anchor?: { messageRef?: string } }).anchor
    if (typeof anchor?.messageRef === 'string') refs.push(anchor.messageRef)
  }
  return refs
}

describe('02a — real durable ledger + normal dispose/flush reload', () => {
  it('saves the real ledger and the three real Team-Message Session stages to disk, and fresh instances cold-read them after a normal dispose', async () => {
    // Gate the pending Member's first model call so its turn stays *running*
    // while a real Team Thread mention is delivered as a queued next-step: that
    // is the only way a legitimate notice parks un-admitted instead of starting
    // its own turn. Every later model call falls through to the scripted queue.
    const adapter = new GatedAdapter(1)
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    expect(test.ledgerSqlitePath).toBeDefined()
    const sqlitePath = test.ledgerSqlitePath!
    const root = test.root
    const workspaceId = test.workspaceId

    const project = await test.ctx.agentTeam.createProject({
      requestId: requestId('02a-project'), workspaceId, name: 'Durability 02a', description: 'persistent reload baseline',
    })
    const projectRef = project.project.projectRef
    const addMember = async (handle: string) => test.ctx.agentTeam.addMember({
      requestId: requestId(`02a-member-${handle}`), workspaceId, handle, description: `02a ${handle}`,
      presetId: 'team-member', projectRefs: [projectRef],
    })
    const pendingMember = await addMember('pending-worker')
    const rejectMember = await addMember('reject-worker')
    const admittedMember = await addMember('admitted-worker')
    const pendingAgent = test.ctx.agents.get(originSessionFor(test.ctx.agentTeam, pendingMember.status.member))!
    const rejectAgent = test.ctx.agents.get(originSessionFor(test.ctx.agentTeam, rejectMember.status.member))!
    const admittedAgent = test.ctx.agents.get(originSessionFor(test.ctx.agentTeam, admittedMember.status.member))!

    const startThread = async (id: string, body: string) => test.ctx.agentTeam.startThread({
      requestId: requestId(id), workspaceId, projectRef, kind: 'discussion', body,
    })
    const tick = () => new Promise<void>(resolve => { setTimeout(resolve, 0) })

    // --- 1. queued: a REAL Thread mention delivered into a running Member stays a
    // durable inbox splice (no admission). A plain user seed only occupies the
    // Member's turn; the *target* is the Team notice it parks. ---
    const pendingSeed = userMessage('occupancy seed for the pending Member')
    pendingAgent.followup(pendingSeed)
    await adapter.started.promise // the gated first call: the Member is now running
    const pendingThread = await startThread('02a-pending-thread', '@pending-worker pending target body')
    const pendingRef = pendingThread.message.messageRef
    await tick()
    const pendingLive = pendingAgent.session.ownEvents() as unknown as RecordedEvent[]
    const pendingNoticeId = noticeIdForRef(pendingLive, pendingRef)
    expect(pendingNoticeId).toBeDefined()
    expect(pendingAgent.inbox.nextStep.map(message => message.id)).toContain(pendingNoticeId)
    expect(foldInbox(pendingLive).pending.has(pendingNoticeId!)).toBe(true)
    expect(hasUserMessage(pendingLive, pendingNoticeId!)).toBe(false)

    // --- 2. claimed then rejected at pre-step: no step, no admission, no request ---
    const claimedIds: string[] = []
    test.ctx.on('agent/inbox/claimed', ({ agent: subject, message }) => { if (subject === rejectAgent) claimedIds.push(message.id) })
    let rejected = false
    const offReject = test.ctx.on('agent/pre-step', async ({ agent: subject }, next) => {
      if (subject !== rejectAgent || rejected) return next()
      rejected = true
      return { kind: 'reject' as const }
    })
    const rejectThread = await startThread('02a-reject-thread', '@reject-worker rejected target body')
    const rejectRef = rejectThread.message.messageRef
    await rejectAgent.whenIdle()
    offReject()
    const rejectLive = rejectAgent.session.ownEvents() as unknown as RecordedEvent[]
    const rejectNoticeId = noticeIdForRef(rejectLive, rejectRef)
    expect(rejectNoticeId).toBeDefined()
    expect(claimedIds).toContain(rejectNoticeId)
    expect(hasUserMessage(rejectLive, rejectNoticeId!)).toBe(false)

    // --- 3. admission: a REAL Thread mention admitted as a user/message plus a
    // real model request that carries the notice text ---
    adapter.enqueue(textResponse('Acknowledged.'))
    const admittedThread = await startThread('02a-admitted-thread', '@admitted-worker admitted target body')
    const admittedRef = admittedThread.message.messageRef
    await admittedAgent.whenIdle()
    const admittedLive = admittedAgent.session.ownEvents() as unknown as RecordedEvent[]
    const admittedNoticeId = noticeIdForRef(admittedLive, admittedRef)
    expect(admittedNoticeId).toBeDefined()
    expect(hasUserMessage(admittedLive, admittedNoticeId!)).toBe(true)

    // Live, pre-exit observations (the oracle inputs). The admitted notice
    // reached real model request input; the queued and the rejected notices
    // never did (a pre-step reject issues no model call at all).
    const requestJson = JSON.stringify(adapter.requests)
    expect(requestJson).toContain('admitted target body')
    expect(requestJson).not.toContain('rejected target body')
    expect(requestJson).not.toContain('pending target body')
    const rejectTurnEnd = rejectLive.find(event => event.type === 'turn/end')
    expect((rejectTurnEnd!.data as { reason?: { kind?: string } }).reason?.kind).toBe('blocked')

    // --- flush every Session; a real persistence listener must participate ---
    let participants = 0
    const offFlushProbe = test.ctx.on('session/flush', () => { participants += 1 })
    for (const agent of [pendingAgent, rejectAgent, admittedAgent]) {
      expect(await test.ctx.sessions.flush(agent.session)).toBe(true)
    }
    expect(participants).toBe(3) // one real participant counted per flush
    offFlushProbe()

    // Oracle: the committed live ledger operations (with each target Message's
    // real messageRef). Read after the turns have settled: an admission's
    // settlement association is written by an async listener, so a snapshot
    // taken too early races it and misses the record the durable copy has.
    const liveOperations = [...test.storageDomain.get('agent_team')!.table('operations').entries()].map(([, operation]) => operation as AgentTeamOperation)
    expect(ledgerShape(liveOperations).map(entry => entry.kind)).toEqual(expect.arrayContaining([
      'team/project-created', 'team/member-added', 'team/thread-started',
    ]))
    expect(threadAnchorRefs(liveOperations)).toEqual(expect.arrayContaining([pendingRef, rejectRef, admittedRef]))
    await settleAssociations(test)
    const livePrefixes = {
      pending: typesOf(pendingLive),
      reject: typesOf(rejectLive),
      admitted: typesOf(admittedLive),
    }

    // --- stage A: same-process, second-instance cold read (producer still live) ---
    // The durable medium already holds exactly the pre-exit committed facts, and
    // each target Message ref is discoverable on BOTH sides.
    // The live oracle is re-read here, after the association writes drained: the
    // durable medium and the live ledger must agree at the same instant.
    const durableBeforeDispose = await coldLedgerOperations(sqlitePath)
    // The live oracle is read after the cold read so neither side can outrun the
    // other: with the writer drained, both must hold the same instant.
    const liveOperationsAfterDrain = [...test.storageDomain.get('agent_team')!.table('operations').entries()].map(([, operation]) => operation as AgentTeamOperation)
    expect(ledgerShape(durableBeforeDispose)).toEqual(ledgerShape(liveOperationsAfterDrain))
    expect(threadAnchorRefs(durableBeforeDispose)).toEqual(expect.arrayContaining([pendingRef, rejectRef, admittedRef]))
    const pendingDurable = await coldSessionPrefix(root, pendingAgent.session.id)
    expect(foldInbox(pendingDurable).pending.has(pendingNoticeId!)).toBe(true) // queued, not admitted
    expect(hasUserMessage(pendingDurable, pendingNoticeId!)).toBe(false)
    expect(noticeIdForRef(pendingDurable, pendingRef)).toBe(pendingNoticeId) // ref survives on the Session side
    expect(typesOf(pendingDurable)).toEqual(livePrefixes.pending)
    const rejectDurable = await coldSessionPrefix(root, rejectAgent.session.id)
    expect(hasUserMessage(rejectDurable, rejectNoticeId!)).toBe(false)
    expect(noticeIdForRef(rejectDurable, rejectRef)).toBe(rejectNoticeId)
    expect(typesOf(rejectDurable)).toEqual(livePrefixes.reject)
    const admittedDurable = await coldSessionPrefix(root, admittedAgent.session.id)
    expect(hasUserMessage(admittedDurable, admittedNoticeId!)).toBe(true)
    expect(noticeIdForRef(admittedDurable, admittedRef)).toBe(admittedNoticeId)
    expect(typesOf(admittedDurable)).toEqual(livePrefixes.admitted)

    // --- normal dispose, then a fresh assembly cold-reads both stores ---
    await test.ctx.fiber.dispose()

    const reloadedOperations = await coldLedgerOperations(sqlitePath)
    // The dispose aborts the gated call that had already reached the model: its
    // admission's outcome is unprovable, so §17.3 stops the Session and this
    // shutdown writes the one durable pause that says so. Everything else is
    // exactly the pre-shutdown ledger.
    const reloadedShapes = ledgerShape(reloadedOperations)
    const liveShapes = ledgerShape(liveOperationsAfterDrain)
    expect(reloadedShapes.filter(entry => entry.kind !== 'team/route-admission-paused')).toEqual(liveShapes)
    const pauses = reloadedShapes.filter(entry => entry.kind === 'team/route-admission-paused')
    expect(pauses).toHaveLength(1)
    expect(pauses[0]!.sequence).toBe(liveShapes.length + 1)
    // The target Team facts survive replay: each real Thread anchor Message ref
    // is still resolvable from the replayed ledger, not just the projection.
    expect(threadAnchorRefs(reloadedOperations)).toEqual(expect.arrayContaining([pendingRef, rejectRef, admittedRef]))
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

    // Admission and rejection survive a normal reload unchanged; the Session-side
    // notice for each target still binds the same real Message ref. The oracle is
    // the FULL snapshot taken after shutdown, not the mid-flight one: the abort of
    // the gated call lands during dispose, so only a post-shutdown live prefix is
    // at the same instant as the flushed medium.
    const afterShutdown = {
      reject: rejectAgent.session.ownEvents() as unknown as RecordedEvent[],
      admitted: admittedAgent.session.ownEvents() as unknown as RecordedEvent[],
      pending: pendingAgent.session.ownEvents() as unknown as RecordedEvent[],
    }
    const rejectReloaded = await coldSessionPrefix(root, rejectAgent.session.id)
    expect(rejectReloaded).toEqual(afterShutdown.reject)
    expect(hasUserMessage(rejectReloaded, rejectNoticeId!)).toBe(false)
    expect(noticeIdForRef(rejectReloaded, rejectRef)).toBe(rejectNoticeId)
    const admittedReloaded = await coldSessionPrefix(root, admittedAgent.session.id)
    expect(admittedReloaded).toEqual(afterShutdown.admitted)
    expect(hasUserMessage(admittedReloaded, admittedNoticeId!)).toBe(true)
    expect(noticeIdForRef(admittedReloaded, admittedRef)).toBe(admittedNoticeId)

    // The clean shutdown cancels the never-admitted queued input: the durable
    // prefix gains one trailing clear splice and the item is no longer pending —
    // it was queued, never admitted. Its splice record (and the matching ledger
    // Message ref) stays durable, so this is a clean-reload cancel, not the crash
    // recovery 02b covers.
    const pendingReloaded = await coldSessionPrefix(root, pendingAgent.session.id)
    expect(pendingReloaded).toEqual(afterShutdown.pending)
    expect(hasUserMessage(pendingReloaded, pendingNoticeId!)).toBe(false)
    expect(foldInbox(pendingReloaded).pending.has(pendingNoticeId!)).toBe(false)
    expect(foldInbox(pendingReloaded).everSpliced.has(pendingNoticeId!)).toBe(true)
    expect(noticeIdForRef(pendingReloaded, pendingRef)).toBe(pendingNoticeId)

    // The gated turn really ran and really ended: its own request reached the
    // model (one `request/header`), and dispose aborted it into a closed
    // `turn/end` — so the durable prefix records a gated call that never answered,
    // not a turn that never started. Nothing it did admitted the notice.
    const pendingTypes = typesOf(pendingReloaded)
    expect(pendingTypes.filter(type => type === 'request/header')).toHaveLength(1)
    expect(pendingTypes.at(-1)).toBe('turn/end')
    expect(pendingTypes.slice(livePrefixes.pending.length)).toEqual([
      'agent/inbox/spliced', 'assistant/attempt', 'step/end', 'turn/end',
    ])
  })
})
