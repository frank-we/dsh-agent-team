import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'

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
import { foldNotificationRecovery } from '../../src/notification-recovery.ts'
import { logEventsOf } from '../../src/index.ts'

/** The producer's own trusted record, folded from its live Session prefix before the kill: the binding a recovery must re-attempt against. */
function ownTrustedSource(agent: Parameters<typeof logEventsOf>[0]) {
  const fold = foldNotificationRecovery(logEventsOf(agent) ?? [])
  const binding = (lane: 'timely' | 'ordinary') => {
    const source = fold[lane].source
    return { factRefs: [...(source?.factRefs ?? [])], omissions: [...(source?.omissions ?? [])] }
  }
  return { timely: binding('timely'), ordinary: binding('ordinary') }
}

async function main(): Promise<void> {
  const tag = process.env.N09_TAG ?? 'admitted'
  const mode = process.env.N09_MODE ?? 'admitted'
  if (mode === 'claimed') {
    // F13: the notice is claimed (removed from the durable queue) and the
    // Agent's pre-step hangs, so no `user/message` admission ever appends —
    // the real claimed-never-admitted window, gated at the public pre-step
    // seam rather than synthesized with adapter responses. The claim splice
    // and the turn boundaries are flushed with a real writer before the
    // parent's SIGKILL.
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('never reached'))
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
    let releasePreStep: (() => void) | undefined
    const preStepGate = Promise.withResolvers<void>()
    boot.ctx.on('agent/pre-step', async ({ agent: subject }, next) => {
      if (subject !== agent) return next()
      await preStepGate.promise
      releasePreStep = () => { preStepGate.resolve() }
      return next()
    })
    const thread = await boot.ctx.agentTeam.startThread({
      requestId: requestId(`${tag}-thread`), workspaceId: boot.workspaceId, projectRef, kind: 'discussion', body: '@claimed-worker claimed window body',
    })
    await new Promise(resolve => setTimeout(resolve, 100)) // the claim splice lands, the pre-step hangs
    const liveEvents = agent.session.ownEvents() as unknown as Array<{ type: string; data: { id?: string } }>
    const claimedObserved = liveEvents.some(event => event.type === 'agent/inbox/spliced')
    const liveAdmitted = liveEvents.some(event => event.type === 'user/message')
    let flushParticipants = 0
    const offFlush = boot.ctx.on('session/flush', () => { flushParticipants += 1 })
    const flushAllTrue = await boot.ctx.sessions.flush(agent.session)
    offFlush()
    const report = {
      ok: true, mode, root: boot.root, ledgerSqlitePath: boot.ledgerSqlitePath,
      projectRef, memberId: String(member.status.member.memberId), sessionId: String(agent.session.id),
      workspaceId: boot.workspaceId, handle: 'claimed-worker', threadRef: thread.thread.threadRef, targetMessageRef: thread.message.messageRef,
      noticeId: undefined as string | undefined, liveAdmitted, livePending: false,
      claimedObserved, targetAdapterRequests: adapter.requests.length, completedTurnEnd: false, flushAllTrue, flushParticipants,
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
    // Gate the inbox insertion itself: the steering never completes, so the
    // control commit is durable (SQLite autocommit) while the Agent inbox
    // insertion — the notice splice — has not happened at all.
    agent.steer = () => new Promise<never>(() => { /* hold forever */ }) as never
    const thread = await boot.ctx.agentTeam.startThread({
      requestId: requestId(`${tag}-thread`), workspaceId: boot.workspaceId, projectRef, kind: 'discussion', body: '@unflushed-worker unflushed body',
    })
    await new Promise(resolve => setTimeout(resolve, 100)) // the commit lands; the insertion is still hung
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
  if (mode === 'omitted') {
    // F14: a real Thread carries more direct mentions than one notice can
    // expand, so the delivered notice's binding records omissions. The turns
    // complete, the batches settle, and a real writer flushes before the
    // parent's SIGKILL.
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const project = await boot.ctx.agentTeam.createProject({
      requestId: requestId(`${tag}-project`), workspaceId: boot.workspaceId, name: `N09 ${tag}`, description: 'omission window',
    })
    const projectRef = project.project.projectRef
    const member = await boot.ctx.agentTeam.addMember({
      requestId: requestId(`${tag}-member`), workspaceId: boot.workspaceId, handle: 'omitted-worker', description: `N09 ${tag}`,
      presetId: 'team-member', projectRefs: [projectRef],
    })
    const agent = boot.ctx.agents.get(member.status.member.sessionId)!
    const thread = await boot.ctx.agentTeam.startThread({
      requestId: requestId(`${tag}-thread`), workspaceId: boot.workspaceId, projectRef, kind: 'discussion', body: '@omitted-worker first body',
    })
    const replies: string[] = []
    let baseRevision = thread.thread.revision
    for (let index = 0; index < 24; index += 1) {
      adapter.enqueue(textResponse(`Acknowledged ${index}.`))
      const reply = await boot.ctx.agentTeam.reply({
        requestId: requestId(`${tag}-reply-${index}`), workspaceId: boot.workspaceId, threadRef: thread.thread.threadRef,
        body: `@omitted-worker batch body ${index}`, baseRevision,
      })
      if (reply.kind !== 'committed') throw new Error(`omitted reply ${index} did not commit`)
      baseRevision = reply.thread.revision
      replies.push(`batch body ${index}`)
    }
    await agent.whenIdle()
    let flushParticipants = 0
    const offFlush = boot.ctx.on('session/flush', () => { flushParticipants += 1 })
    const flushAllTrue = await boot.ctx.sessions.flush(agent.session)
    offFlush()
    const report = {
      ok: true, mode, root: boot.root, ledgerSqlitePath: boot.ledgerSqlitePath,
      projectRef, memberId: String(member.status.member.memberId), sessionId: String(agent.session.id),
      workspaceId: boot.workspaceId, handle: 'omitted-worker', threadRef: thread.thread.threadRef, targetMessageRef: thread.message.messageRef,
      noticeId: undefined as string | undefined, liveAdmitted: true, livePending: false,
      targetAdapterRequests: 25, completedTurnEnd: true, flushAllTrue, flushParticipants,
      replies,
      trusted: ownTrustedSource(agent),
    }
    process.stdout.write(JSON.stringify(report) + '\n')
    await new Promise<never>(() => { /* hold forever */ })
  }
  if (mode === 'compacted') {
    // F15: a real admitted notice, then the durable log carries a compaction
    // that cropped the presented bodies — the write fence must hold through
    // the recovery: an active write is refused until an explicit read.
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveAdmittedBarrier(boot, adapter, tag)
    // The compaction-equivalent durable crop: replace the surface events so
    // the full bodies the notice rendered are no longer model-visible.
    const agent = boot.ctx.agents.get(barrier.sessionId as never)!
    const nodes = agent.session.surface.nodes.slice(1)
    if (nodes.length > 0) {
      // Cropping the presented bodies: the compaction engine's durable
      // shape, the same replace the spec-side crop uses.
      agent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Summary: the full bodies were cropped.' }], source: { kind: 'user' } }), {
        surfaceOp: { op: 'replace', startSeq: SessionSeq(nodes[0]!), endSeq: SessionSeq(nodes.at(-1)!) },
        sourceEventSeqs: [...nodes],
      } as never)
    }
    let flushParticipants = 0
    const offFlush = boot.ctx.on('session/flush', () => { flushParticipants += 1 })
    const flushAllTrue = await boot.ctx.sessions.flush(agent.session)
    offFlush()
    const report = {
      ok: true, mode, root: boot.root, ledgerSqlitePath: boot.ledgerSqlitePath,
      projectRef: barrier.projectRef, memberId: barrier.memberId, sessionId: barrier.sessionId,
      workspaceId: barrier.workspaceId, handle: barrier.handle, threadRef: barrier.threadRef, targetMessageRef: barrier.targetMessageRef,
      noticeId: barrier.noticeId, liveAdmitted: barrier.liveAdmitted, livePending: false,
      targetAdapterRequests: 1, completedTurnEnd: true, flushAllTrue, flushParticipants,
    }
    process.stdout.write(JSON.stringify(report) + '\n')
    await new Promise<never>(() => { /* hold forever */ })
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
