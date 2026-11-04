/**
 * Runner-neutral public readers for the durable medium.
 *
 * Every read here uses only public Harness surfaces:
 *   - the vendored SQLite backend + `DomainFacility.open(agentTeamDomainSpec)`
 *     to replay the real ledger operations (`AgentTeamLedger` validates them);
 *   - the public JSONL persistence read handle for the real Session header,
 *     `inheritedEventCount` and complete `seq`-ordered events;
 *   - a fresh Context that mounts the public `AgentLoop` (`agents: []`) so the
 *     standard `inbox` projection unit is registered, then
 *     `SessionProjectionRegistry.restore({}, events, 0, header, inherited)`
 *     folds the durable `agent/inbox/spliced` events back into pending input.
 *
 * It imports NO test runner and no private `inbox.ts`/queue fold: the pending
 * state is the shipped projection, not a hand-rolled reduction.
 */

import { Context } from '@deepseek-ai/cordis'
import { access } from 'node:fs/promises'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader, UserMessage } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { AgentTeamLedger } from '../../src/ledger.ts'
import { agentTeamDomainSpec } from '../../src/spec.ts'
import type { AgentTeamOperation } from '../../src/types.ts'
import { SqliteStorageBackend } from '../../src/vendor/storage-sqlite/index.ts'

export interface RecordedEvent { readonly type: string; readonly data: Record<string, unknown>; readonly seq?: number }
export interface NoticeSource { readonly form?: string; readonly teamFacts?: { readonly messages?: ReadonlyArray<{ readonly messageRef: string }> } }
interface SpliceMessage { readonly id: string; readonly source?: NoticeSource }
interface SpliceData { readonly target: 'next-step' | 'next-turn'; readonly start: number; readonly removedCount?: number; readonly inserted: ReadonlyArray<SpliceMessage> }
export interface InboxState { readonly 'next-step': ReadonlyArray<UserMessage>; readonly 'next-turn': ReadonlyArray<UserMessage> }

/** Real Team Message refs a notice source binds (`teamFacts.messages[].messageRef`). */
export function factRefs(source: NoticeSource | undefined): string[] {
  return (source?.teamFacts?.messages ?? []).map(message => message.messageRef)
}

/**
 * Session-side id of the delivered notice whose `teamFacts` bind `messageRef`,
 * whether still a queued `agent/inbox/spliced` insert or an admitted `user/message`.
 * Pure event inspection, not a queue fold.
 */
export function noticeIdForRef(events: readonly RecordedEvent[], messageRef: string): string | undefined {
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

export function hasUserMessage(events: readonly RecordedEvent[], messageId: string): boolean {
  return events.some(event => event.type === 'user/message' && (event.data as { id?: string }).id === messageId)
}

export function typesOf(events: readonly RecordedEvent[]): string[] {
  return events.map(event => event.type)
}

export function ledgerShape(operations: readonly AgentTeamOperation[]): Array<{ id: string; sequence: number; kind: string }> {
  return operations.map(operation => ({ id: operation.operationId, sequence: operation.sequence, kind: operation.kind }))
}

/** Every real Team Thread anchor Message ref the ledger committed (`team/thread-started`). */
export function threadAnchorRefs(operations: readonly AgentTeamOperation[]): string[] {
  const refs: string[] = []
  for (const operation of operations) {
    if (operation.kind !== 'team/thread-started') continue
    const anchor = (operation.data as { anchor?: { messageRef?: string } }).anchor
    if (typeof anchor?.messageRef === 'string') refs.push(anchor.messageRef)
  }
  return refs
}

/**
 * Replay the on-disk SQLite ledger through a fresh storage assembly on the same
 * file. Returns the committed operations exactly as recorded (never the live
 * projection) plus a validated ledger. Caller owns the disposable context.
 */
export async function readLedger(sqlitePath: string): Promise<{
  operations: AgentTeamOperation[]
  ledger: AgentTeamLedger
  dispose: () => Promise<void>
}> {
  // Precondition: the original medium must already exist. The vendored backend
  // creates a database file on open, so opening a missing path would silently
  // produce an empty ledger — refuse instead so a missing medium is a real fail.
  try { await access(sqlitePath) } catch { throw new Error(`ledger medium does not exist at "${sqlitePath}" (refusing to create it)`) }
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('sqlite', new SqliteStorageBackend({ path: sqlitePath, journalMode: 'wal' }))
  const facility = new DomainFacility(ctx, { backend: 'sqlite', routes: {} })
  ctx.storage.mount('domain', facility)
  const domain = await facility.open(agentTeamDomainSpec)
  const operations = [...domain.table('operations').entries()].map(([, operation]) => operation as AgentTeamOperation)
  const ledger = new AgentTeamLedger(domain.table('operations') as never)
  return { operations, ledger, dispose: async () => { await ctx.fiber.dispose() } }
}

/** Read the real Session header, inherited prefix length and complete event prefix via the public JSONL read handle. */
export async function readSession(sessionRoot: string, sessionId: SessionId): Promise<{
  header: SessionHeader
  inheritedEventCount: number
  events: RecordedEvent[]
  dispose: () => Promise<void>
}> {
  const ctx = new Context()
  await ctx.plugin(JsonlSessionPersistence, { root: sessionRoot })
  const persistence = ctx.get('sessionPersistence') as {
    open: (id: SessionId, access: 'read') => Promise<{ header: SessionHeader; inheritedEventCount: number; read: (offset?: number) => Promise<{ events: readonly unknown[] }>; close: () => Promise<void> }>
  }
  const handle = await persistence.open(sessionId, 'read')
  const result = await handle.read(0)
  const events = result.events.map(event => event as RecordedEvent)
  const header = handle.header
  const inheritedEventCount = handle.inheritedEventCount
  await handle.close()
  return { header, inheritedEventCount, events, dispose: async () => { await ctx.fiber.dispose() } }
}

/**
 * Fold the durable inbox through the SHIPPED standard projection: mount the
 * public AgentLoop (`agents: []`) so its `inbox` unit registers, then
 * `SessionProjectionRegistry.restore({}, events, 0, header, inherited)`.
 * `baseSeq=0` + empty checkpoint = full replay from seq 0, so a partial tail
 * read cannot masquerade as pending.
 */
export async function readInboxProjection(
  events: readonly SessionEvent[],
  header: SessionHeader,
  inheritedEventCount: number,
): Promise<{ inbox: InboxState | undefined; dispose: () => Promise<void> }> {
  const ctx = new Context()
  await ctx.plugin(Loader)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  const restored = ctx.sessionProjections.restore({}, events, 0 as never, header, inheritedEventCount as never)
  const inbox = restored.snapshot.values['inbox'] as unknown as InboxState | undefined
  return { inbox, dispose: async () => { await ctx.fiber.dispose() } }
}

/** The Thread ref a committed `team/thread-started` anchor Message ref belongs to. */
export function threadRefForAnchor(operations: readonly AgentTeamOperation[], messageRef: string): string | undefined {
  for (const operation of operations) {
    if (operation.kind !== 'team/thread-started') continue
    const data = operation.data as { anchor?: { messageRef?: string }; thread?: { threadRef?: string } }
    if (data.anchor?.messageRef === messageRef) return data.thread?.threadRef
  }
  return undefined
}

/**
 * One Member's Team unread Thread set as the LEDGER re-derives it through the
 * shipped `notificationSnapshot`, keyed by Thread ref. This is Team Inbox
 * unread — never the Session's projected pending input, which is a different
 * mechanism and says nothing about what the Team still owes the Member.
 */
export function unreadThreadFacts(ledger: AgentTeamLedger, memberId: string): Array<{ threadRef: string; unreadCount: number; newestSequence: number }> {
  return ledger.notificationSnapshot(memberId as never).threads
    .map(entry => ({ threadRef: String(entry.item.thread.threadRef), unreadCount: entry.item.unreadCount, newestSequence: entry.item.newestSequence }))
    .sort((left, right) => left.threadRef.localeCompare(right.threadRef))
}

/** Pending notice ids still present in a projected inbox state. */
export function pendingIds(inbox: InboxState | undefined): Set<string> {
  return new Set([...(inbox?.['next-step'] ?? []), ...(inbox?.['next-turn'] ?? [])].map(message => message.id))
}
