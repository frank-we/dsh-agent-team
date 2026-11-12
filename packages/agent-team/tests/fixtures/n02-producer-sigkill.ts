/**
 * N02 ordinary Node ESM producer that stops at a durability barrier and stays
 * alive with NO cleanup path, so the parent's real SIGKILL is the only way it
 * leaves (M02/M03 hard exit). It must never dispose, close, flush, or write
 * after the barrier report — that is the whole point of the process-fault
 * boundary. It holds forever (no timer escape); the parent always kills it.
 *
 * N02_MODE=pending (default): a real next-step pending that survives the kill.
 * N02_MODE=reject:          a claimed-then-pre-step-rejected notice that is
 *                            spliced back out (durable dequeue) before the kill.
 */

import { bootMemberHarness, EmptyAdapter, GatedAdapter } from '../helpers/member-boot.ts'
import { drivePendingBarrier, driveClaimedRejectBarrier } from '../helpers/n02-scenario.ts'

async function main(): Promise<void> {
  const tag = process.env.N02_TAG ?? 'sigkill'
  const mode = process.env.N02_MODE ?? 'pending'
  process.stdout.write('') // stay flush-friendly

  if (mode === 'reject') {
    const boot = await bootMemberHarness(new EmptyAdapter(), 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimedRejectBarrier(boot, tag)
    const report = {
      ok: true,
      mode,
      root: boot.root,
      ledgerSqlitePath: boot.ledgerSqlitePath,
      projectRef: barrier.projectRef,
      memberId: barrier.memberId,
      sessionId: barrier.sessionId,
      targetMessageRef: barrier.targetMessageRef,
      noticeId: barrier.noticeId,
      liveOperationCount: barrier.liveOperationCount,
      liveEventCount: barrier.liveEventTypes.length,
      claimedObserved: barrier.claimedObserved,
      liveUserMessage: barrier.liveUserMessage,
      liveBlockedTurnEnd: barrier.liveBlockedTurnEnd,
      flushAllTrue: barrier.flushAllTrue,
      flushParticipants: barrier.flushParticipants,
    }
    process.stdout.write(JSON.stringify(report) + '\n')
  } else {
    const adapter = new GatedAdapter(1)
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await drivePendingBarrier(boot, adapter, tag)
    const report = {
      ok: true,
      mode,
      root: boot.root,
      ledgerSqlitePath: boot.ledgerSqlitePath,
      projectRef: barrier.projectRef,
      memberId: barrier.memberId,
      sessionId: barrier.sessionId,
      targetMessageRef: barrier.targetMessageRef,
      debtThreadRef: barrier.threadRef,
      // The real prepared row's attempt facts and plan, read from the durable
      // ledger BEFORE the kill — the parent freezes its expectation from these,
      // never from the recovery-side evidence.
      preparedAttempt: barrier.preparedAttempt,
      preparedPlan: barrier.preparedPlan,
      noticeId: barrier.noticeId,
      liveOperationCount: barrier.liveOperationCount,
      liveEventCount: barrier.liveEventTypes.length,
      livePending: barrier.livePending,
      liveUserMessage: barrier.liveUserMessage,
      targetAdapterRequests: barrier.targetAdapterRequests,
      setupAdapterRequests: barrier.setupAdapterRequests,
      flushAllTrue: barrier.flushAllTrue,
      flushParticipants: barrier.flushParticipants,
    }
    process.stdout.write(JSON.stringify(report) + '\n')
  }

  // Hold forever; the parent sends a real SIGKILL. No dispose/close/flush here.
  await new Promise<never>(() => { /* never resolves */ })
}

main().catch((error: unknown) => {
  const stack = error instanceof Error ? (error.stack ?? error.message) : String(error)
  process.stdout.write(JSON.stringify({ ok: false, error: stack }) + '\n')
  process.exit(1)
})
