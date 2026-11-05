/**
 * N02 ordinary Node ESM producer that stops at the save barrier and HOLDS.
 *
 * Drives to a real next-step pending + real-writer flush barrier, emits ONE JSON
 * report (identities + pre-read high-water/cutoff), then stays alive with the
 * occupancy gate held and no new Team actions. A separate observer process reads
 * the original medium while this is alive (M08). The parent later sends
 * "cleanup"; only then does this process normally dispose. Nothing auto-deletes.
 */

import { bootMemberHarness, GatedAdapter } from '../helpers/member-boot.ts'
import { drivePendingBarrier } from '../helpers/n02-scenario.ts'

async function main(): Promise<void> {
  const tag = process.env.N02_TAG ?? 'hold'
  const adapter = new GatedAdapter(1)
  const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  const barrier = await drivePendingBarrier(boot, adapter, tag)
  const report = {
    ok: true,
    root: boot.root,
    ledgerSqlitePath: boot.ledgerSqlitePath,
    projectRef: barrier.projectRef,
    memberId: barrier.memberId,
    sessionId: barrier.sessionId,
    targetMessageRef: barrier.targetMessageRef,
    noticeId: barrier.noticeId,
    liveOperationCount: barrier.liveOperationCount,
    liveEventCount: barrier.liveEventTypes.length,
    livePending: barrier.livePending,
    liveUserMessage: barrier.liveUserMessage,
    targetAdapterRequests: barrier.targetAdapterRequests,
    flushAllTrue: barrier.flushAllTrue,
    flushParticipants: barrier.flushParticipants,
  }
  process.stdout.write(JSON.stringify(report) + '\n')

  await new Promise<void>(resolve => {
    let settled = false
    const finish = () => { if (settled) return; settled = true; resolve() }
    process.stdin.on('data', (buffer: Buffer) => { if (buffer.toString().includes('cleanup')) finish() })
    process.stdin.on('end', finish)
    setTimeout(finish, 120_000)
  })
  await boot.dispose()
  process.stdout.write('CLEANED\n')
  process.exit(0)
}

main().catch((error: unknown) => {
  const stack = error instanceof Error ? (error.stack ?? error.message) : String(error)
  process.stdout.write(JSON.stringify({ ok: false, error: stack }) + '\n')
  process.exit(1)
})
