/**
 * N09 ordinary Node ESM producer that drives a real ADMITTED notice journey —
 * a Thread mention delivered to an idle Member, the notice admitted as a
 * `user/message`, the turn completing — flushes with a real writer, and then
 * holds forever with NO cleanup path so the parent's real SIGKILL is the only
 * way it leaves. It must never dispose, close, or flush after the barrier
 * report: that is the process-fault boundary the recovery journey reads from.
 */

import { bootMemberHarness, GatedAdapter, ScriptedAdapter, textResponse } from '../helpers/member-boot.ts'
import { driveAdmittedBarrier } from '../helpers/n09-scenario.ts'
import { requestId } from '../helpers/member-boot.ts'

async function main(): Promise<void> {
  const tag = process.env.N09_TAG ?? 'admitted'
  const mode = process.env.N09_MODE ?? 'admitted'
  if (mode === 'claimed') {
    // F13: the notice is claimed (removed from the durable queue, pre-step
    // passed) but the gated Adapter holds the request, so no `user/message`
    // admission ever lands. The claim splices and the turn boundaries are
    // flushed with a real writer before the parent's SIGKILL.
    const adapter = new GatedAdapter(1)
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const project = await boot.ctx.agentTeam.createProject({
      requestId: requestId(`${tag}-project`), workspaceId: boot.workspaceId, name: `N09 ${tag}`, description: 'claimed window',
    })
    const projectRef = project.project.projectRef
    const member = await boot.ctx.agentTeam.addMember({
      requestId: requestId(`${tag}-member`), workspaceId: boot.workspaceId, handle: 'claimed-worker', description: `N09 ${tag}`,
      presetId: 'team-member', projectRefs: [projectRef],
    })
    const agent = boot.ctx.agents.get(member.status.member.sessionId)!
    const thread = await boot.ctx.agentTeam.startThread({
      requestId: requestId(`${tag}-thread`), workspaceId: boot.workspaceId, projectRef, kind: 'discussion', body: '@claimed-worker claimed window body',
    })
    await adapter.started.promise // claimed, gated before admission
    let flushParticipants = 0
    const offFlush = boot.ctx.on('session/flush', () => { flushParticipants += 1 })
    const flushAllTrue = await boot.ctx.sessions.flush(agent.session)
    offFlush()
    const report = {
      ok: true, mode, root: boot.root, ledgerSqlitePath: boot.ledgerSqlitePath,
      projectRef, memberId: String(member.status.member.memberId), sessionId: String(agent.session.id),
      workspaceId: boot.workspaceId, threadRef: thread.thread.threadRef, targetMessageRef: thread.message.messageRef,
      noticeId: undefined as string | undefined, liveAdmitted: false, livePending: false,
      targetAdapterRequests: 1, completedTurnEnd: false, flushAllTrue, flushParticipants,
    }
    process.stdout.write(JSON.stringify(report) + '\n')
    await new Promise<never>(() => { /* hold forever */ })
  }
  if (mode === 'unflushed') {
    // F12: the control commit is durable (SQLite autocommit) while the
    // Session's notice splice still sits unflushed in the dead process's
    // buffer — commit completed, inbox insertion never becomes durable.
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const project = await boot.ctx.agentTeam.createProject({
      requestId: requestId(`${tag}-project`), workspaceId: boot.workspaceId, name: `N09 ${tag}`, description: 'unflushed commit window',
    })
    const projectRef = project.project.projectRef
    const member = await boot.ctx.agentTeam.addMember({
      requestId: requestId(`${tag}-member`), workspaceId: boot.workspaceId, handle: 'unflushed-worker', description: `N09 ${tag}`,
      presetId: 'team-member', projectRefs: [projectRef],
    })
    const agent = boot.ctx.agents.get(member.status.member.sessionId)!
    const thread = await boot.ctx.agentTeam.startThread({
      requestId: requestId(`${tag}-thread`), workspaceId: boot.workspaceId, projectRef, kind: 'discussion', body: '@unflushed-worker unflushed body',
    })
    await new Promise(resolve => setTimeout(resolve, 25)) // the commit lands; the splice stays buffered
    const report = {
      ok: true, mode, root: boot.root, ledgerSqlitePath: boot.ledgerSqlitePath,
      projectRef, memberId: String(member.status.member.memberId), sessionId: String(agent.session.id),
      workspaceId: boot.workspaceId, threadRef: thread.thread.threadRef, targetMessageRef: thread.message.messageRef,
      noticeId: undefined as string | undefined, liveAdmitted: false, livePending: true,
      targetAdapterRequests: 0, completedTurnEnd: false, flushAllTrue: false, flushParticipants: 0,
    }
    process.stdout.write(JSON.stringify(report) + '\n')
    await new Promise<never>(() => { /* hold forever; nothing flushed */ })
  }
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
    handle: barrier.handle,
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
