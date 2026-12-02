import { originSessionFor } from '../helpers/member-session.ts'
/**
 * N02 ordinary Node ESM producer for the PUBLIC SEAM unsaved-tail windows
 * (M05, M06 partial write), per the architect ruling.
 *
 * It mounts a test-owned `SessionPersistence` ADAPTER on the main Context over a
 * REAL JSONL backend hosted in an independent Context (see `n02-seam.ts`): the
 * shipped backend's private 200ms router never sees main live events, so a
 * flushed prefix / accepted sub-batch is durable while a gated tail stays only in
 * JS memory. Reaches the window, emits ONE JSON report, then holds forever so the
 * parent's real SIGKILL is the only exit — no dispose/close/final flush.
 *
 * N02_MODE=m05: a real committed prefix, then a REAL Team Thread mention runs to
 *               completion in the LIVE session (notice + user/message + Adapter
 *               input + turn/end) while the underlying medium still holds only
 *               the prefix — the ledger anchor is durable, the Session source is
 *               not. No checkpoint policy.
 * N02_MODE=m06: a committed prefix, then a target turn forwards an accepted
 *               contiguous sub-batch (`N02_FORWARD` events) and holds the rest —
 *               a real partial logical prefix on the medium.
 */

import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { bootMemberHarness, ScriptedAdapter, textResponse, requestId, waitFor } from '../helpers/member-boot.ts'
import { noticeIdForRef, hasUserMessage, readSession, type RecordedEvent } from '../helpers/durable-reader.ts'

function userMessage(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

function hasBody(adapter: ScriptedAdapter, body: string): number {
  return adapter.requests.filter(request => JSON.stringify(request).includes(body)).length
}

function operationCount(boot: { storageDomain: { get: (name: string) => { table: (name: string) => { entries: () => Iterable<[unknown, unknown]> } } | undefined } }): number {
  const domain = boot.storageDomain.get('agent_team')
  return domain === undefined ? 0 : [...domain.table('operations').entries()].length
}

function reportLine(report: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify(report) + '\n')
}

async function holdForever(): Promise<never> {
  // Parent sends a real SIGKILL. No dispose/close/flush here.
  await new Promise<never>(() => { /* never resolves */ })
  throw new Error('unreachable')
}

async function main(): Promise<void> {
  const mode = process.env.N02_MODE ?? 'm05'
  const targetBody = process.env.N02_BODY ?? `${mode} target body`
  const worker = `${mode}-seam-worker`

  const adapter = new ScriptedAdapter()
  const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite', { seamPersistence: true })
  const seam = boot.seam
  if (seam === undefined) throw new Error('seam persistence was not mounted')

  const project = await boot.ctx.agentTeam.createProject({ requestId: requestId(`${mode}-project`), workspaceId: boot.workspaceId, name: `N02 ${mode}`, description: 'public seam unsaved tail' })
  const projectRef = project.project.projectRef
  const member = await boot.ctx.agentTeam.addMember({ requestId: requestId(`${mode}-member`), workspaceId: boot.workspaceId, handle: worker, description: `N02 ${mode} worker`, presetId: 'team-member', projectRefs: [projectRef] })
  const agent = boot.ctx.agents.get(originSessionFor(boot.ctx.agentTeam, member.status.member))!
  const sessionId = String(agent.session.id)

  // 1) Real committed prefix: append + real flush, record the contiguous cutoff,
  //    and cold-read the ORIGINAL medium to confirm the prefix really landed.
  adapter.enqueue(textResponse('prefix done'))
  agent.followup(userMessage(`${mode} prefix body`))
  await agent.whenIdle()
  const flushTrue = await boot.ctx.sessions.flush(agent.session)
  const cutoff = agent.session.ownEvents().length
  const pre = await readSession(join(boot.root, 'sessions'), sessionId as never)
  const prefixDisk = pre.events.length
  await pre.dispose()

  if (mode === 'm06') {
    // 2) Arm a sub-batch allowance: the first N post-cutoff events still forward
    //    durably, the remaining tail is held in memory (a real partial write).
    const forwardTailCount = Number(process.env.N02_FORWARD ?? '3')
    seam.armGate(cutoff, forwardTailCount)
    adapter.enqueue(textResponse('partial tail done'))
    agent.followup(userMessage(targetBody))
    await agent.whenIdle()
    await waitFor(() => (seam.gateHolding ? true : undefined), 30_000)
    // Persist only what was ACCEPTED into the underlying handle (prefix + sub-batch).
    await seam.persistAccepted()
    const liveEvents = agent.session.ownEvents() as unknown as RecordedEvent[]
    const accepted = await readSession(join(boot.root, 'sessions'), sessionId as never)
    const acceptedDisk = accepted.events.length
    await accepted.dispose()
    reportLine({
      ok: true, mode, root: boot.root, ledgerSqlitePath: boot.ledgerSqlitePath, sessionId,
      flushTrue, cutoff, prefixDisk, forwardTailCount, acceptedDisk,
      liveEventCount: liveEvents.length, gateHolding: seam.gateHolding,
      liveOperationCount: operationCount(boot),
    })
    await holdForever()
  }

  // M05: arm the gate to hold the WHOLE tail (no checkpoint policy).
  seam.armGate(cutoff, 0)
  // 3) Deliver a REAL Team Thread mention to the idle Member and let it run to
  //    completion in the live session: notice, user/message, Adapter input,
  //    turn/end all become live — while the underlying medium keeps the prefix.
  adapter.enqueue(textResponse('target done'))
  const thread = await boot.ctx.agentTeam.startThread({ requestId: requestId(`${mode}-thread`), workspaceId: boot.workspaceId, projectRef, kind: 'discussion', body: `@${worker} ${targetBody}` })
  const targetMessageRef = thread.message.messageRef
  await waitFor(() => (hasBody(adapter, targetBody) > 0 ? true : undefined), 30_000)
  await agent.whenIdle()
  await waitFor(() => (seam.gateHolding ? true : undefined), 30_000)

  const liveEvents = agent.session.ownEvents() as unknown as RecordedEvent[]
  const noticeId = noticeIdForRef(liveEvents, targetMessageRef)
  const liveUserMessage = noticeId !== undefined && hasUserMessage(liveEvents, noticeId)
  const liveTurnEnd = liveEvents.some(event => event.type === 'turn/end')
  // The underlying medium must still hold ONLY the prefix (tail not advanced).
  const mid = await readSession(join(boot.root, 'sessions'), sessionId as never)
  const underlyingEventCount = mid.events.length
  await mid.dispose()

  reportLine({
    ok: true, mode, root: boot.root, ledgerSqlitePath: boot.ledgerSqlitePath, sessionId,
    flushTrue, cutoff, prefixDisk, targetMessageRef, noticeId,
    liveUserMessage, liveTurnEnd, targetAdapterRequests: hasBody(adapter, targetBody),
    liveEventCount: liveEvents.length, underlyingEventCount, gateHolding: seam.gateHolding,
    liveOperationCount: operationCount(boot),
  })
  await holdForever()
}

main().catch((error: unknown) => {
  const stack = error instanceof Error ? (error.stack ?? error.message) : String(error)
  process.stdout.write(JSON.stringify({ ok: false, error: stack }) + '\n')
  process.exit(1)
})
