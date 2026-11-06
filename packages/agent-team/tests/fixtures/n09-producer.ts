/**
 * N09 ordinary Node ESM producer that drives a real ADMITTED notice journey —
 * a Thread mention delivered to an idle Member, the notice admitted as a
 * `user/message`, the turn completing — flushes with a real writer, and then
 * holds forever with NO cleanup path so the parent's real SIGKILL is the only
 * way it leaves. It must never dispose, close, or flush after the barrier
 * report: that is the process-fault boundary the recovery journey reads from.
 */

import { bootMemberHarness, ScriptedAdapter, textResponse } from '../helpers/member-boot.ts'
import { driveAdmittedBarrier } from '../helpers/n09-scenario.ts'

async function main(): Promise<void> {
  const tag = process.env.N09_TAG ?? 'admitted'
  const adapter = new ScriptedAdapter()
  adapter.enqueue(textResponse('Acknowledged.'))
  const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  const barrier = await driveAdmittedBarrier(boot, adapter, tag)
  const report = {
    ok: true,
    mode: 'admitted',
    root: boot.root,
    ledgerSqlitePath: boot.ledgerSqlitePath,
    projectRef: barrier.projectRef,
    memberId: barrier.memberId,
    sessionId: barrier.sessionId,
    workspaceId: barrier.workspaceId,
    threadRef: barrier.threadRef,
    targetMessageRef: barrier.targetMessageRef,
    noticeId: barrier.noticeId,
    liveEventCount: barrier.liveEventCount,
    liveAdmitted: barrier.liveAdmitted,
    livePending: barrier.livePending,
    targetAdapterRequests: barrier.targetAdapterRequests,
    completedTurnEnd: barrier.completedTurnEnd,
    flushAllTrue: barrier.flushAllTrue,
    flushParticipants: barrier.flushParticipants,
  }
  process.stdout.write(JSON.stringify(report) + '\n')

  // Hold forever; the parent sends a real SIGKILL. No dispose/close/flush here.
  await new Promise<never>(() => { /* never resolves */ })
}

main().catch((error: unknown) => {
  const stack = error instanceof Error ? (error.stack ?? error.message) : String(error)
  process.stdout.write(JSON.stringify({ ok: false, error: stack }) + '\n')
  process.exit(1)
})
