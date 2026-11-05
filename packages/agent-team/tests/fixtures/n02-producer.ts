/**
 * N02 ordinary Node ESM producer.
 *
 * Runs the SAME runner-neutral journey as the current-process M01 spec, but in a
 * separate Node process launched with `node --import tsx`. It drives to a real
 * next-step pending, flushes with a real writer, and cold-reads both original
 * mediums through the public readers, then emits ONE JSON report line as a phase
 * barrier. It stays alive until the parent sends "cleanup" (bounded), then disposes
 * normally. The parent owns the medium cleanup; nothing here auto-deletes.
 *
 * This proves ordinary-ESM boot/persist/observe — import success alone is not boot.
 */

import { bootMemberHarness, GatedAdapter } from '../helpers/member-boot.ts'
import { drivePendingSave } from '../helpers/n02-scenario.ts'

async function main(): Promise<void> {
  const tag = process.env.N02_TAG ?? 'esm'
  const adapter = new GatedAdapter(1)
  const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  const obs = await drivePendingSave(boot, adapter, tag)
  const report = {
    ok: true,
    root: boot.root,
    ledgerSqlitePath: boot.ledgerSqlitePath,
    projectRef: obs.projectRef,
    memberId: obs.memberId,
    sessionId: obs.sessionId,
    targetMessageRef: obs.targetMessageRef,
    noticeId: obs.noticeId,
    livePending: obs.livePending,
    liveUserMessage: obs.liveUserMessage,
    targetAdapterRequests: obs.targetAdapterRequests,
    setupAdapterRequests: obs.setupAdapterRequests,
    flushAllTrue: obs.flushAllTrue,
    flushParticipants: obs.flushParticipants,
    ledgerValid: obs.ledgerValid,
    anchorHasTarget: obs.ledgerAnchorRefs.includes(obs.targetMessageRef),
    coldInboxPending: obs.coldInboxPending,
    coldUserMessage: obs.coldUserMessage,
    coldNoticeId: obs.coldNoticeId,
    committedSplicePending: obs.committedSplicePending,
  }
  process.stdout.write(JSON.stringify(report) + '\n')

  // Wait for parent cleanup permission. Bounded so a lost parent cannot hang forever.
  await new Promise<void>(resolve => {
    let settled = false
    const finish = () => { if (settled) return; settled = true; resolve() }
    process.stdin.on('data', (buffer: Buffer) => { if (buffer.toString().includes('cleanup')) finish() })
    process.stdin.on('end', finish)
    setTimeout(finish, 15_000)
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
