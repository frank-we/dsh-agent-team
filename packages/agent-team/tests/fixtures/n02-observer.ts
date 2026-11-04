/**
 * N02 independent observer process (M08, and the fresh recovery for M05/M06).
 *
 * Reads the two ORIGINAL mediums left by a still-alive or hard-killed producer
 * through the public readers only — no Team Host mount, no Agent resume, no
 * flush, and NO test logical writes (an opening of the SQLite WAL may still take
 * its standard physical side effects) — and emits ONE JSON report. Its values
 * come from disk, never a producer snapshot.
 */

import { join } from 'node:path'
import {
  readLedger,
  readSession,
  readInboxProjection,
  noticeIdForRef,
  hasUserMessage,
  pendingIds,
  threadAnchorRefs,
} from '../helpers/durable-reader.ts'

async function main(): Promise<void> {
  const root = process.env.N02_ROOT
  const ledgerPath = process.env.N02_LEDGER
  const sessionId = process.env.N02_SESSION
  const ref = process.env.N02_REF
  const notice = process.env.N02_NOTICE
  if (root === undefined || ledgerPath === undefined || sessionId === undefined || ref === undefined) {
    throw new Error('observer missing N02_ROOT/N02_LEDGER/N02_SESSION/N02_REF')
  }
  const ledger = await readLedger(ledgerPath)
  const session = await readSession(join(root, 'sessions'), sessionId as never)
  const projection = await readInboxProjection(session.events as never, session.header, session.inheritedEventCount)
  const pending = pendingIds(projection.inbox).has(notice ?? '')
  const userMsg = notice !== undefined && hasUserMessage(session.events, notice)
  const foundRef = noticeIdForRef(session.events, ref)
  const everSpliced = notice !== undefined && session.events.some(event => event.type === 'agent/inbox/spliced'
    && (event.data as unknown as { inserted?: ReadonlyArray<{ id?: string }> }).inserted?.some(message => message.id === notice))
  const blockedTurnEnd = session.events.some(event => event.type === 'turn/end'
    && (event.data as { reason?: { kind?: string } }).reason?.kind === 'blocked')
  // Identity join BELOW must incorporate the ledger anchor, not just the caller's
  // claimed ref: a Session source only counts if some durable `team/thread-started`
  // anchor actually resolves to it in the Session log.
  const ledgerAnchorRefs = threadAnchorRefs(ledger.operations)
  const ledgerAnchorInSession = ledgerAnchorRefs.length > 0
    && ledgerAnchorRefs.every(anchorRef => noticeIdForRef(session.events, anchorRef) !== undefined)
  const report = {
    ok: true,
    operationCount: ledger.operations.length,
    eventCount: session.events.length,
    ledgerAnchorRefs,
    ledgerAnchorInSession,
    coldInboxPending: pending,
    coldUserMessage: userMsg,
    coldNoticeId: foundRef,
    messageRefMatches: foundRef === notice,
    everSpliced,
    blockedTurnEnd,
  }
  await ledger.dispose()
  await session.dispose()
  await projection.dispose()
  process.stdout.write(JSON.stringify(report) + '\n')
  process.exit(0)
}

main().catch((error: unknown) => {
  const stack = error instanceof Error ? (error.stack ?? error.message) : String(error)
  process.stdout.write(JSON.stringify({ ok: false, error: stack }) + '\n')
  process.exit(1)
})
