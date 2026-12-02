import { originSessionFor } from '../helpers/member-session.ts'
/**
 * N02 ordinary Node ESM producer for the request-checkpoint / unsaved-tail
 * windows (M04, M05, M07). It reaches the target window, emits ONE JSON report,
 * then holds forever so the parent's real SIGKILL is the only exit — no
 * dispose/close/final flush. A fresh recovery process reads the original
 * mediums afterwards.
 *
 * N02_MODE=m04: real session-checkpoint-policy + a controlled delayed flush
 *               listener. While delayed the target Adapter is not constructed;
 *               once released the Adapter starts with the target body, and the
 *               request prefix is durable before the kill.
 * N02_MODE=m05: NO policy. A real prefix is committed, then a target turn is
 *               appended to memory but never flushed — an unsaved tail.
 * N02_MODE=m07: real policy + a controlled FAILING request-checkpoint flush.
 *               The flush rejects, the target Adapter never starts, yet intake
 *               metadata/body may already be durable.
 */

import { bootMemberHarness, ScriptedAdapter, textResponse, requestId, waitFor } from '../helpers/member-boot.ts'
import { FlushGate } from '../helpers/n02-policy.ts'
import { noticeIdForRef } from '../helpers/durable-reader.ts'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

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
  const mode = process.env.N02_MODE ?? 'm04'
  const targetBody = process.env.N02_BODY ?? `${mode} target body`

  const adapter = new ScriptedAdapter()
  const usePolicy = mode === 'm04' || mode === 'm07'
  const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite', { checkpointPolicy: usePolicy })

  const project = await boot.ctx.agentTeam.createProject({ requestId: requestId(`${mode}-project`), workspaceId: boot.workspaceId, name: `N02 ${mode}`, description: 'request checkpoint window' })
  const projectRef = project.project.projectRef
  const member = await boot.ctx.agentTeam.addMember({ requestId: requestId(`${mode}-member`), workspaceId: boot.workspaceId, handle: `${mode}-worker`, description: `N02 ${mode} worker`, presetId: 'team-member', projectRefs: [projectRef] })
  const agent = boot.ctx.agents.get(originSessionFor(boot.ctx.agentTeam, member.status.member))!
  const sessionId = String(agent.session.id)

  if (mode === 'm05') {
    // Real committed prefix first.
    adapter.enqueue(textResponse('prefix done'))
    agent.followup(userMessage('m05 prefix body'))
    await agent.whenIdle()
    await boot.ctx.sessions.flush(agent.session)
    const prefixEventCount = agent.session.ownEvents().length
    // Target turn appended to memory only; NO flush afterwards (unsaved tail).
    const target = userMessage(targetBody)
    adapter.enqueue(textResponse('tail done'))
    agent.followup(target)
    await agent.whenIdle()
    const liveEvents = agent.session.ownEvents() as unknown as Array<{ type: string }>
    reportLine({
      ok: true, mode, root: boot.root, ledgerSqlitePath: boot.ledgerSqlitePath, sessionId,
      targetMessageId: target.id, prefixEventCount, liveEventCount: liveEvents.length,
      liveOperationCount: operationCount(boot),
    })
    await holdForever()
  }

  // m04 / m07 deliver a real Team Thread mention into the idle Member.
  const gate = new FlushGate()
  gate.install(boot.ctx)
  if (mode === 'm07') gate.armedFail = new Error('m07 request-checkpoint flush failed (test seam)')
  // Arm the gate AFTER the policy's own pre-step flush, so the REQUEST
  // checkpoint is the affected flush — not the pre-step one.
  boot.ctx.on('agent/pre-step', async (_payload, next) => { gate.mode = mode === 'm07' ? 'fail' : 'stall'; return next() })

  adapter.enqueue(textResponse(`${mode} response`))
  const thread = await boot.ctx.agentTeam.startThread({ requestId: requestId(`${mode}-thread`), workspaceId: boot.workspaceId, projectRef, kind: 'discussion', body: `@${mode}-worker ${targetBody}` })
  const targetMessageRef = thread.message.messageRef

  if (mode === 'm04') {
    await waitFor(() => (gate.stalledCount > 0 ? true : undefined), 30_000)
    const adapterDuringStall = hasBody(adapter, targetBody) // expect 0: policy blocked before Adapter
    gate.release()
    await waitFor(() => (hasBody(adapter, targetBody) > 0 ? true : undefined), 30_000)
    // The high-water below must be the kill-time truth, not a mid-flight read:
    // let the Member's turn and its in-flight ledger writers settle BEFORE the
    // count is taken (the release already let the request checkpoint flush
    // through, so the remaining chains are the response's own settlement).
    await agent.whenIdle()
    await (boot.ctx.agentTeam as unknown as { drainRouteWriters(): Promise<void> }).drainRouteWriters()
    const liveEvents = agent.session.ownEvents() as unknown as Array<{ type: string }>
    const noticeId = noticeIdForRef(liveEvents as never, targetMessageRef)
    reportLine({
      ok: true, mode, root: boot.root, ledgerSqlitePath: boot.ledgerSqlitePath, sessionId,
      targetMessageRef, noticeId, targetBody, adapterDuringStall, adapterAfterRelease: hasBody(adapter, targetBody),
      liveEventCount: liveEvents.length, liveOperationCount: operationCount(boot),
    })
    await holdForever()
  }

  // m07: the request checkpoint flush rejects; the Adapter must never start.
  await waitFor(() => (agent.status === 'idle' ? true : undefined), 30_000)
  const liveEvents = agent.session.ownEvents() as unknown as Array<{ type: string }>
  const noticeId = noticeIdForRef(liveEvents as never, targetMessageRef)
  reportLine({
    ok: true, mode, root: boot.root, ledgerSqlitePath: boot.ledgerSqlitePath, sessionId,
    targetMessageRef, noticeId, targetBody, adapterCalls: hasBody(adapter, targetBody),
    liveEventTypes: liveEvents.map(event => event.type), liveEventCount: liveEvents.length,
    liveOperationCount: operationCount(boot),
  })
  await holdForever()
}

main().catch((error: unknown) => {
  const stack = error instanceof Error ? (error.stack ?? error.message) : String(error)
  process.stdout.write(JSON.stringify({ ok: false, error: stack }) + '\n')
  process.exit(1)
})
