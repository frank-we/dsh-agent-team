/**
 * N02 M06 full-write control producer.
 *
 * The REAL shipped JSONL writer fully writes, while a SIBLING `session/flush`
 * listener fails, so the aggregate `ctx.sessions.flush` rejects — yet the real
 * writer already drained and flushed every event within that same allSettled.
 * It then holds forever so the parent's real SIGKILL is the only exit: NO clean
 * flush may follow to "save" anything before the kill. A fresh recovery process
 * reads both original stores and must find the FULL durable data.
 */

import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { bootMemberHarness, ScriptedAdapter, textResponse, requestId } from '../helpers/member-boot.ts'

function userMessage(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

function operationCount(boot: { storageDomain: { get: (name: string) => { table: (name: string) => { entries: () => Iterable<[unknown, unknown]> } } | undefined } }): number {
  const domain = boot.storageDomain.get('agent_team')
  return domain === undefined ? 0 : [...domain.table('operations').entries()].length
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
  const agent = boot.ctx.agents.get(member.status.member.sessionId)!
  const sessionId = String(agent.session.id)

  adapter.enqueue(textResponse('full done'))
  agent.followup(userMessage('m06 full-write body'))
  await agent.whenIdle()
  const liveEventCount = agent.session.ownEvents().length
  const liveOperationCount = operationCount(boot)

  // A sibling listener fails DURING the same flush the real writer participates in.
  const boom = new Error('m06 full-write sibling listener failed')
  const off = boot.ctx.on('session/flush', () => { throw boom })
  let flushRejected = false
  try {
    await boot.ctx.sessions.flush(agent.session)
  } catch {
    flushRejected = true
  }
  off()

  reportLine({
    ok: true, mode: 'm06full', root: boot.root, ledgerSqlitePath: boot.ledgerSqlitePath, sessionId,
    liveEventCount, liveOperationCount, flushRejected,
  })
  // Hold forever: the parent sends a real SIGKILL. No clean flush after the failure.
  await new Promise<never>(() => { /* never resolves */ })
}

main().catch((error: unknown) => {
  const stack = error instanceof Error ? (error.stack ?? error.message) : String(error)
  process.stdout.write(JSON.stringify({ ok: false, error: stack }) + '\n')
  process.exit(1)
})
