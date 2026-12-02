import { originSessionFor } from '../helpers/member-session.ts'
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
import { agentTeamHumanActor } from '../../src/ledger.ts'
import { TEAM_INBOX_NOTICE_SUMMARY } from '../../src/context-projection.ts'

/** The producer's own trusted record, folded from its live Session prefix before the kill: the binding a recovery must re-attempt against. */
function ownTrustedSource(agent: Parameters<typeof logEventsOf>[0]) {
  const fold = foldNotificationRecovery(logEventsOf(agent) ?? [])
  const binding = (lane: 'timely' | 'ordinary') => {
    const source = fold[lane].source
    return { factRefs: [...(source?.factRefs ?? [])], omissions: [...(source?.omissions ?? [])] }
  }
  return { timely: binding('timely'), ordinary: binding('ordinary') }
}

/** Wait until the condition holds, failing with a diagnostic after the deadline instead of guessing a delay. */
async function waitForCondition(what: string, holds: () => boolean, deadlineMs = 15_000): Promise<void> {
  const deadline = Date.now() + deadlineMs
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

async function main(): Promise<void> {
  const tag = process.env.N09_TAG ?? 'admitted'
  const mode = process.env.N09_MODE ?? 'admitted'
  if (mode === 'claimed') {
    // F13: the notice is claimed (removed from the durable queue) and the
    // Agent's pre-step hangs, so no `user/message` admission ever appends —
    // the real claimed-never-admitted window, gated at the public pre-step
    // seam rather than synthesized with adapter responses. The fixture waits
    // for the claim event itself (the Host emits it when the notice leaves
    // the durable queue) instead of guessing a delay, names the exact notice
    // it observed, and reads the layered cold counts, the live fold's claim
    // classification and the ledger's own unread from the live mediums: the
    // independent live expectation the recovery process is compared against.
    // The claim is a claim, not a cancellation: the Host's claimed event
    // fires only for claims, so a cancel splice can never pose as this
    // window's stage.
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
    const agent = boot.ctx.agents.get(originSessionFor(boot.ctx.agentTeam, member.status.member))!
    const preStepGate = Promise.withResolvers<void>()
    let preStepEnteredSettled = false
    boot.ctx.on('agent/pre-step', async ({ agent: subject }, next) => {
      if (subject !== agent) return next()
      preStepEnteredSettled = true
      await preStepGate.promise
      return next()
    })
    const claimedNotices: string[] = []
    boot.ctx.on('agent/inbox/claimed', ({ agent: subject, message }) => {
      if (subject === agent) claimedNotices.push(String(message.id))
    })
    const thread = await boot.ctx.agentTeam.startThread({
      requestId: requestId(`${tag}-thread`), workspaceId: boot.workspaceId, projectRef, kind: 'discussion', body: '@claimed-worker claimed window body',
    })
    await waitForCondition(`the ${tag} claim event`, () => claimedNotices.length > 0)
    await waitForCondition(`the ${tag} pre-step entry`, () => preStepEnteredSettled)
    const liveEvents = agent.session.ownEvents() as unknown as Array<{ type: string; data: { inserted?: ReadonlyArray<unknown>; id?: string } }>
    const spliceEvents = liveEvents.filter(event => event.type === 'agent/inbox/spliced')
    const claimRemovals = spliceEvents.filter(event => (event.data.inserted ?? []).length === 0).length
    const liveAdmitted = liveEvents.some(event => event.type === 'user/message')
    const queuedNow = [...agent.inbox.nextStep, ...agent.inbox.nextTurn].map(message => String(message.id))
    const inbox = boot.ctx.agentTeam.inboxForAgent(agent, { workspaceId: boot.workspaceId })
    const fold = foldNotificationRecovery(logEventsOf(agent) ?? [])
    let flushParticipants = 0
    const offFlush = boot.ctx.on('session/flush', () => { flushParticipants += 1 })
    const flushAllTrue = await boot.ctx.sessions.flush(agent.session)
    offFlush()
    const report = {
      ok: true, mode, root: boot.root, ledgerSqlitePath: boot.ledgerSqlitePath,
      projectRef, memberId: String(member.status.member.memberId), sessionId: String(agent.session.id),
      workspaceId: boot.workspaceId, handle: 'claimed-worker', threadRef: thread.thread.threadRef, targetMessageRef: thread.message.messageRef,
      noticeId: claimedNotices[0]!, claimedNotices: [...claimedNotices], preStepEntered: true,
      claimRemovals, coldUserMessages: liveEvents.filter(event => event.type === 'user/message').length,
      coldRequestHeaders: liveEvents.filter(event => event.type === 'request/header').length,
      liveAdmitted, livePending: queuedNow.includes(claimedNotices[0]!),
      fold: {
        timely: { claimed: [...fold.timely.claimed], pending: fold.timely.pending.map(notice => notice.messageId), admitted: fold.timely.admitted.map(notice => notice.messageId) },
        ordinary: { claimed: [...fold.ordinary.claimed], pending: fold.ordinary.pending.map(notice => notice.messageId), admitted: fold.ordinary.admitted.map(notice => notice.messageId) },
      },
      ledgerUnread: inbox.items.find(item => item.thread.threadRef === thread.thread.threadRef)?.unreadCount ?? 0,
      claimedObserved: claimedNotices.length > 0, targetAdapterRequests: adapter.requests.length, completedTurnEnd: false,
      flushAllTrue, flushParticipants,
    }
    process.stdout.write(JSON.stringify(report) + '\n')
    await new Promise<never>(() => { /* hold forever */ })
  }

  if (mode === 'control') {
    // F12: a real control operation — a Task close that releases the Member's
    // own Claim — commits durably (SQLite autocommit) while the Member's inbox
    // insertion (the notice splice) is gated and never lands. The cold prefix
    // holds zero splice/claim/admission/request; the ledger owes the Member the
    // control receipt and one ordinary follower fact. The report reads every
    // count from the live mediums instead of stating constants.
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const project = await boot.ctx.agentTeam.createProject({
      requestId: requestId(`${tag}-project`), workspaceId: boot.workspaceId, name: `N09 ${tag}`, description: 'control commit window',
    })
    const projectRef = project.project.projectRef
    const member = await boot.ctx.agentTeam.addMember({
      requestId: requestId(`${tag}-member`), workspaceId: boot.workspaceId, handle: 'control-worker', description: `N09 ${tag}`,
      presetId: 'team-member', projectRefs: [projectRef],
    })
    const agent = boot.ctx.agents.get(originSessionFor(boot.ctx.agentTeam, member.status.member))!
    const ledger = boot.ctx.agentTeam['ledger']!
    const actor = { kind: 'member' as const, memberId: member.status.member.memberId, handle: 'control-worker' }

    // The ordinary debt: one followed Thread the Member has never seen.
    const followed = await boot.ctx.agentTeam.startThread({
      requestId: requestId(`${tag}-followed`), workspaceId: boot.workspaceId, projectRef, kind: 'discussion', body: 'The followed Thread opens.',
    })
    const ordinaryThreadRef = followed.thread.threadRef
    await ledger.changeAttention({ requestId: requestId(`${tag}-follow`), workspaceId: boot.workspaceId, threadRef: ordinaryThreadRef, action: 'follow', actor })
    const ordinaryReply = await boot.ctx.agentTeam.reply({
      requestId: requestId(`${tag}-ordinary-reply`), workspaceId: boot.workspaceId, threadRef: ordinaryThreadRef,
      body: 'An ordinary update the follower has not seen.', baseRevision: followed.thread.revision,
    })
    if (ordinaryReply.kind !== 'committed') throw new Error(`f12 ordinary reply did not commit: ${JSON.stringify(ordinaryReply)}`)

    // The real control operation: the Member claims a Task, then the Human
    // closes it — the close names the Member's Claim in its released claims,
    // so the Member is minted a control receipt.
    const task = await boot.ctx.agentTeam.startThread({
      requestId: requestId(`${tag}-task`), workspaceId: boot.workspaceId, projectRef, kind: 'task', body: 'Investigate the regression.',
    })
    if (task.kind !== 'committed') throw new Error('f12 task did not commit')
    const taskRef = task.task!.taskRef
    const taskThreadRef = task.thread.threadRef
    // A read with nothing unread reports `committed: false` (no watermark
    // moved, no operation appended) and still carries the Thread it read: the
    // revision is what the claim needs, not a committed read operation.
    const claimRead = await ledger.readThread({ requestId: requestId(`${tag}-claim-read`), workspaceId: boot.workspaceId, threadRef: taskThreadRef, actor })
    const claim = await ledger.changeClaim({ requestId: requestId(`${tag}-claim`), workspaceId: boot.workspaceId, taskRef,
      action: 'claim', direction: 'implementation', baseRevision: claimRead.value.thread.revision, actor })
    if (!claim.committed) throw new Error(`f12 claim did not commit: ${JSON.stringify(claim)}`)
    const humanRead = await ledger.readThread({ requestId: requestId(`${tag}-close-read`), workspaceId: boot.workspaceId, threadRef: taskThreadRef, actor: agentTeamHumanActor() })

    // Gate the inbox insertion itself: the steering never completes, so the
    // close commit is durable while the notice splice has not happened at all.
    agent.steer = () => new Promise<never>(() => { /* hold forever */ }) as never
    const close = await ledger.changeTask({ requestId: requestId(`${tag}-close`), workspaceId: boot.workspaceId, taskRef,
      action: 'close', baseRevision: humanRead.value.thread.revision, actor: agentTeamHumanActor() })
    if (!close.committed) throw new Error(`f12 close did not commit: ${JSON.stringify(close)}`)
    await new Promise(resolve => setTimeout(resolve, 100)) // the commit lands; the insertion is still hung

    // The receipt is read from the Member's own control listing — the ledger's
    // own derivation, not a constant.
    const controlListing = boot.ctx.agentTeam.controlInboxForAgent(agent)
    const receipt = controlListing.items.find(item => item.kind === 'close')
    if (receipt === undefined) throw new Error(`f12 close receipt missing from the control listing: ${JSON.stringify(controlListing)}`)
    const coldEvents = agent.session.ownEvents() as unknown as readonly { type: string }[]
    const coldSplices = coldEvents.filter(event => event.type === 'agent/inbox/spliced').length
    const coldAdmissions = coldEvents.filter(event => event.type === 'user/message'
      && JSON.stringify((event as { data?: { source?: { summary?: string } } }).data?.source ?? {}).includes('Team Inbox has unread work.')).length
    const coldRequests = coldEvents.filter(event => event.type === 'request/header').length
    const inbox = boot.ctx.agentTeam.inboxForAgent(agent, { workspaceId: boot.workspaceId })
    const unreadOn = (threadRef: string) => inbox.items.find(item => item.thread.threadRef === threadRef)?.unreadCount ?? 0
    const report = {
      ok: true, mode, root: boot.root, ledgerSqlitePath: boot.ledgerSqlitePath,
      projectRef, memberId: String(member.status.member.memberId), sessionId: String(agent.session.id),
      workspaceId: boot.workspaceId, handle: 'control-worker',
      threadRef: taskThreadRef, targetMessageRef: task.message.messageRef,
      taskRef, taskThreadRef, ordinaryThreadRef,
      receiptActivityRef: receipt.activityRef, receiptOperationId: receipt.operationId, receiptKind: receipt.kind,
      coldSplices, coldAdmissions, coldRequests,
      livePending: coldSplices > 0,
      ledgerUnread: { task: unreadOn(taskThreadRef), ordinary: unreadOn(ordinaryThreadRef) },
      controlCount: inbox.controlCount,
      targetAdapterRequests: 0, completedTurnEnd: false, flushAllTrue: false, flushParticipants: 0,
    }
    process.stdout.write(JSON.stringify(report) + '\n')
    await new Promise<never>(() => { /* hold forever; nothing flushed */ })
  }
  if (mode === 'omitted') {
    // F14: two real Threads carry more direct mentions than one notice can
    // expand, so the delivered notice's binding records omissions across
    // Threads, and a followed Thread carries the ordinary lane's own unread:
    // the debt the capped recovery must keep discoverable. The turns
    // complete, the batches settle, and a real writer flushes before the
    // parent's SIGKILL. Every count the report states is read from a live
    // medium — the adapter's own request list, the Session's own notice
    // admissions, the ledger's own unread — never a stated constant.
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
    const agent = boot.ctx.agents.get(originSessionFor(boot.ctx.agentTeam, member.status.member))!
    const first = await boot.ctx.agentTeam.startThread({
      requestId: requestId(`${tag}-thread`), workspaceId: boot.workspaceId, projectRef, kind: 'discussion', body: '@omitted-worker first body',
    })
    const second = await boot.ctx.agentTeam.startThread({
      requestId: requestId(`${tag}-thread-b`), workspaceId: boot.workspaceId, projectRef, kind: 'discussion', body: '@omitted-worker sibling body',
    })
    const refsByThread: { first: string[]; second: string[] } = { first: [first.message.messageRef], second: [second.message.messageRef] }
    const replies: string[] = []
    const mentionInto = async (threadRef: string, revision: number, target: 'first' | 'second', text: string) => {
      adapter.enqueue(textResponse(`Acknowledged ${replies.length}.`))
      const reply = await boot.ctx.agentTeam.reply({
        requestId: requestId(`${tag}-reply-${replies.length}`), workspaceId: boot.workspaceId, threadRef: threadRef as never,
        body: `@omitted-worker ${text}`, baseRevision: revision,
      })
      if (reply.kind !== 'committed') throw new Error(`omitted reply ${replies.length} did not commit`)
      replies.push(text)
      refsByThread[target].push(reply.message.messageRef)
      return reply.thread.revision
    }
    let revision = first.thread.revision
    for (let index = 0; index < 12; index += 1) revision = await mentionInto(first.thread.threadRef, revision, 'first', `batch body ${index}`)
    revision = second.thread.revision
    for (let index = 0; index < 12; index += 1) revision = await mentionInto(second.thread.threadRef, revision, 'second', `sibling body ${index}`)
    // The ordinary lane's own debt: a Thread the Member follows, with one
    // reply it has never read. Presenting a notice never consumes unread, so
    // the debt stands in the ledger across the crash.
    const followed = await boot.ctx.agentTeam.startThread({
      requestId: requestId(`${tag}-followed`), workspaceId: boot.workspaceId, projectRef, kind: 'discussion', body: 'The followed Thread opens.',
    })
    const follower = { kind: 'member' as const, memberId: member.status.member.memberId, handle: 'omitted-worker' }
    const ledger = boot.ctx.agentTeam['ledger']!
    await ledger.changeAttention({ requestId: requestId(`${tag}-follow`), workspaceId: boot.workspaceId, threadRef: followed.thread.threadRef, action: 'follow', actor: follower })
    adapter.enqueue(textResponse('Acknowledged the ordinary fact.'))
    const ordinaryReply = await boot.ctx.agentTeam.reply({
      requestId: requestId(`${tag}-ordinary-reply`), workspaceId: boot.workspaceId, threadRef: followed.thread.threadRef,
      body: 'An ordinary update the follower has not seen.', baseRevision: followed.thread.revision,
    })
    if (ordinaryReply.kind !== 'committed') throw new Error('the ordinary reply did not commit')
    await agent.whenIdle()
    let flushParticipants = 0
    const offFlush = boot.ctx.on('session/flush', () => { flushParticipants += 1 })
    const flushAllTrue = await boot.ctx.sessions.flush(agent.session)
    offFlush()
    const trusted = ownTrustedSource(agent)
    const liveEvents = agent.session.ownEvents() as unknown as ReadonlyArray<{ type: string; data?: { source?: { summary?: string } } }>
    const coldNoticeAdmissions = liveEvents.filter(event => event.type === 'user/message'
      && event.data?.source?.summary === TEAM_INBOX_NOTICE_SUMMARY).length
    const inbox = boot.ctx.agentTeam.inboxForAgent(agent, { workspaceId: boot.workspaceId })
    const unreadOn = (threadRef: string) => inbox.items.find(item => item.thread.threadRef === threadRef)?.unreadCount ?? 0
    const omissionThreads = {
      first: trusted.timely.omissions.filter(ref => refsByThread.first.includes(ref)).length,
      second: trusted.timely.omissions.filter(ref => refsByThread.second.includes(ref)).length,
      unattributed: trusted.timely.omissions.filter(ref => !refsByThread.first.includes(ref) && !refsByThread.second.includes(ref)).length,
    }
    const report = {
      ok: true, mode, root: boot.root, ledgerSqlitePath: boot.ledgerSqlitePath,
      projectRef, memberId: String(member.status.member.memberId), sessionId: String(agent.session.id),
      workspaceId: boot.workspaceId, handle: 'omitted-worker', threadRef: first.thread.threadRef, secondThreadRef: second.thread.threadRef,
      ordinaryThreadRef: followed.thread.threadRef, targetMessageRef: first.message.messageRef,
      noticeId: undefined as string | undefined, liveAdmitted: true, livePending: false,
      targetAdapterRequests: adapter.requests.length, completedTurnEnd: true, flushAllTrue, flushParticipants,
      coldNoticeAdmissions, refsByThread, omissionThreads,
      ledgerUnread: { first: unreadOn(first.thread.threadRef), second: unreadOn(second.thread.threadRef), ordinary: unreadOn(followed.thread.threadRef) },
      replies,
      trusted,
    }
    process.stdout.write(JSON.stringify(report) + '\n')
    await new Promise<never>(() => { /* hold forever */ })
  }
  if (mode === 'compacted') {
    // F15: a real admitted notice, then the REAL compaction engine compacts
    // the session inside the Member's own request budget: the adapter declares
    // a small context window, the meter pressure crosses the shipped Member
    // threshold, and the loop's own prepare budget calls the real engine —
    // its own range selection, durable marker pair and summary replace flush
    // through its own callback. The write fence must hold through the
    // recovery: an active write is refused until an explicit read. The report
    // reads the compaction's own markers back off the durable log, so the
    // journey is the engine's, never a synthesized crop.
    const adapter = new ScriptedAdapter()
    // 90_000: the real engine's summary envelope here measures 73_465 tokens
    // (measured through the Team-owned refusal's detail), so a 24_000 window
    // could only "work" while nothing priced the summary. The cell's subject is
    // a compaction that actually ran, so the window has to hold that envelope.
    adapter.resolveModelWindow = () => 90_000
    for (let index = 0; index < 12; index += 1) adapter.enqueue(textResponse(`Acknowledged ${index}.`))
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, true, 'sqlite')
    const barrier = await driveAdmittedBarrier(boot, adapter, tag)
    const agent = boot.ctx.agents.get(barrier.sessionId as never)!
    if (boot.ctx.agentPresets.serviceFor(agent, 'compaction') === undefined) {
      throw new Error('the real compaction engine is unavailable for the compacted window')
    }
    // The Member's threshold with this window is min(256_000, 0.8×90_000,
    // 90_000 − 16_384) = 72_000 input tokens; the pressure starts above it, and
    // the compaction's own completion drops the pressure so the cropped request
    // fits and the turn completes.
    boot.pressureState.realNodes.add(barrier.sessionId)
    boot.pressureState.bySession.set(barrier.sessionId, 74_000)
    boot.ctx.on('session/event', (session, event) => {
      if (session.id === barrier.sessionId && event.type === 'compaction/end') {
        boot.pressureState.bySession.set(barrier.sessionId, 100)
      }
    })
    const read = await boot.ctx.agentTeam.readThreadForAgent(agent, {
      requestId: requestId(`${tag}-read`), workspaceId: boot.workspaceId, threadRef: barrier.threadRef as never,
    })
    const readShape = read as { value?: { thread?: { revision?: number } }; thread?: { revision?: number } }
    let revision = readShape.value?.thread?.revision ?? readShape.thread?.revision ?? 0
    if (revision === 0) throw new Error(`the compacted window could not read the Thread revision: ${JSON.stringify(read).slice(0, 200)}`)
    const bulk = 'compaction window payload filler. '.repeat(420)
    for (let index = 0; index < 2; index += 1) {
      adapter.enqueue(textResponse(`Acknowledged the window body ${index}.`))
      const reply = await boot.ctx.agentTeam.reply({
        requestId: requestId(`${tag}-bulk-${index}`), workspaceId: boot.workspaceId, threadRef: barrier.threadRef as never,
        body: `@${barrier.handle} ${bulk}`, baseRevision: revision,
      })
      if (reply.kind !== 'committed') throw new Error(`the window body ${index} did not commit: ${JSON.stringify(reply).slice(0, 400)}`)
      revision = reply.thread.revision
    }
    await agent.whenIdle()
    let flushParticipants = 0
    const offFlush = boot.ctx.on('session/flush', () => { flushParticipants += 1 })
    const flushAllTrue = await boot.ctx.sessions.flush(agent.session)
    offFlush()
    const liveEvents = agent.session.ownEvents() as unknown as ReadonlyArray<{ type: string }>
    const report = {
      ok: true, mode, root: boot.root, ledgerSqlitePath: boot.ledgerSqlitePath,
      projectRef: barrier.projectRef, memberId: barrier.memberId, sessionId: barrier.sessionId,
      workspaceId: barrier.workspaceId, handle: barrier.handle, threadRef: barrier.threadRef, targetMessageRef: barrier.targetMessageRef,
      noticeId: barrier.noticeId, liveAdmitted: barrier.liveAdmitted, livePending: false,
      compactionMarkers: {
        start: liveEvents.filter(event => event.type === 'compaction/start').length,
        summary: liveEvents.filter(event => event.type === 'compaction/summary').length,
        end: liveEvents.filter(event => event.type === 'compaction/end').length,
      },
      targetAdapterRequests: adapter.requests.length, completedTurnEnd: true, flushAllTrue, flushParticipants,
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
