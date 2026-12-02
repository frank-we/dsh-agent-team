import { originSessionFor } from '../helpers/member-session.ts'
/**
 * N02 M06 full-write control producer.
 *
 * The REAL shipped JSONL writer fully writes, while a SIBLING `session/flush`
 * listener fails, so the aggregate `ctx.sessions.flush` rejects — yet the real
 * writer already drained and flushed every event within that same allSettled.
 *
 * What makes that claim about THIS flush rather than about an earlier one: after
 * every other writer has been quiesced, the producer appends a real, genuinely
 * unsaved suffix to the Session and only then installs the sibling failure. The
 * failing aggregate flush therefore has real pending data to write, and the
 * snapshots below are taken from the original mediums after that flush's
 * consequences settled — never before, and never followed by a remedial flush.
 * It then holds forever so the parent's real SIGKILL is the only exit.
 */

import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { bootMemberHarness, ScriptedAdapter, textResponse, requestId } from '../helpers/member-boot.ts'
import { readLedger, readSession } from '../helpers/durable-reader.ts'

function userMessage(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

function reportLine(report: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify(report) + '\n')
}

async function main(): Promise<void> {
  const adapter = new ScriptedAdapter()
  const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')

  const project = await boot.ctx.agentTeam.createProject({ requestId: requestId('m06full-project'), workspaceId: boot.workspaceId, name: 'N02 m06full', description: 'full write + sibling listener failure' })
  const projectRef = project.project.projectRef
  const member = await boot.ctx.agentTeam.addMember({ requestId: requestId('m06full-member'), workspaceId: boot.workspaceId, handle: 'full-worker', description: 'm06full worker', presetId: 'team-member', projectRefs: [projectRef] })
  const agent = boot.ctx.agents.get(originSessionFor(boot.ctx.agentTeam, member.status.member))!
  const sessionId = String(agent.session.id)

  adapter.enqueue(textResponse('full done'))
  agent.followup(userMessage('m06 full-write body'))
  await agent.whenIdle()
  // Quiesce the other writers before the snapshot. An admission's settlement
  // association is written from an async stream listener the loop does not
  // await, so a snapshot taken at idle can still be one ledger record short:
  // the record lands after the capture and after the report, and the recovery
  // process would then read one MORE operation than this producer claims — a
  // raced oracle, not a real partial medium. Draining first puts the live
  // snapshot and the durable medium at the same instant.
  await (boot.ctx.agentTeam as unknown as { drainRouteWriters(): Promise<void> }).drainRouteWriters()

  // A real, genuinely unsaved suffix: appended through the public Session API,
  // observed by no gate, and written by no flush this producer performs until
  // the one under test. The durable prefix before it is the control.
  const durableBefore = await readSession(join(boot.root, 'sessions'), sessionId as never)
  const eventCountBefore = durableBefore.events.length
  await durableBefore.dispose()
  agent.session.append('user/message', userMessage('m06full unsaved suffix'), { surfaceOp: 'append' })
  const liveEventCount = agent.session.ownEvents().length
  // The suffix really is uncommitted at this instant: nothing has flushed it yet.
  const recheck = await readSession(join(boot.root, 'sessions'), sessionId as never)
  if (recheck.events.length !== eventCountBefore) throw new Error('the suffix was already committed before the flush under test')
  await recheck.dispose()

  // A sibling listener fails DURING the same flush the real writer participates
  // in. All of its consequences are awaited before anything is measured.
  const boom = new Error('m06 full-write sibling listener failed')
  const off = boot.ctx.on('session/flush', () => { throw boom })
  let flushRejected = false
  try {
    await boot.ctx.sessions.flush(agent.session)
  } catch {
    flushRejected = true
  }
  off()

  // Snapshots of the ORIGINAL mediums, taken only after the failing flush's
  // consequences settled, through the same public readers a recovery process
  // uses — never the live projection, and never followed by another flush.
  const durableAfter = await readSession(join(boot.root, 'sessions'), sessionId as never)
  const durableEventCount = durableAfter.events.length
  const suffixCommitted = durableAfter.events.some(event => event.type === 'user/message'
    && JSON.stringify((event.data as { content?: unknown }).content ?? '').includes('m06full unsaved suffix'))
  await durableAfter.dispose()
  const durableLedger = await readLedger(boot.ledgerSqlitePath!)
  const durableOperationCount = durableLedger.operations.length
  await durableLedger.dispose()

  reportLine({
    ok: true, mode: 'm06full', root: boot.root, ledgerSqlitePath: boot.ledgerSqlitePath, sessionId,
    liveEventCount, liveOperationCount: durableOperationCount, flushRejected,
    eventCountBefore, durableEventCount, suffixCommitted, durableOperationCount,
  })
  // Hold forever: the parent sends a real SIGKILL. No clean flush after the failure.
  await new Promise<never>(() => { /* never resolves */ })
}

main().catch((error: unknown) => {
  const stack = error instanceof Error ? (error.stack ?? error.message) : String(error)
  process.stdout.write(JSON.stringify({ ok: false, error: stack }) + '\n')
  process.exit(1)
})
