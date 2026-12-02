import { originSessionFor } from './helpers/member-session.ts'
import { afterEach, describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import { AGENT_TEAM_PLUGIN_ID } from '../src/context-source.ts'
import { ordinaryNoticeSummary } from '../src/index.ts'
import { splitInboxLanes } from '../src/notification-lanes.ts'
import { TEAM_INBOX_NOTICE_SUMMARY } from '../src/context-projection.ts'
import { formatTeamTimestamp } from '../src/time-format.ts'
import type { AgentTeamThreadReadFact } from '../src/types/entities.ts'
import type { AgentTeamMainTimelineEntry } from '../src/types/requests-results.ts'
import type { AgentTeamMemberId, AgentTeamProjectRef, AgentTeamTaskRef, AgentTeamThreadRef } from '../src/types.ts'
import { realHarnessFastRelease, cleanups, realHarness, requestId, ScriptedAdapter, textResponse, toolCallResponse, waitFor } from './helpers/member-harness.ts'

afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

/** The last Inbox notice the Member's Session actually carries. */
function latestNotice(agent: Agent): string {
  return agent.session.deriveMessages().filter(message => message.role === 'user'
    && message.source.kind === AGENT_TEAM_PLUGIN_ID && message.source.form === 'notice'
    && message.source.summary === TEAM_INBOX_NOTICE_SUMMARY).at(-1)!
    .content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
}

async function runTurn(agent: Agent, adapter: ScriptedAdapter, requests: number): Promise<void> {
  await waitFor(() => adapter.requests.length === requests ? true : undefined)
  await agent.whenIdle()
}

describe('Main notices attribute ordinary facts and keep the reader relation', () => {
  it('counts a non-target ownership change as an ordinary update instead of telling the follower it owns the Project', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarnessFastRelease(adapter)
    const project = await ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId,
      name: 'Packaging', description: 'Release verification' })
    const projectRef = project.project.projectRef
    const follower = await ctx.agentTeam.addMember({ requestId: requestId('follower'), workspaceId,
      handle: 'follower', description: 'Watches the Main stream', presetId: 'team-member', projectRefs: [projectRef] })
    const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, follower.status.member))!
    await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('follow'), workspaceId, projectRef, action: 'follow' })
    const target = await ctx.agentTeam.addMember({ requestId: requestId('target'), workspaceId,
      handle: 'target', description: 'Takes ownership', presetId: 'team-member', projectRefs: [projectRef] })
    // A suspended target owns the Project without running a turn of its own.
    await ctx.agentTeam.suspendMember({ requestId: requestId('suspend'), memberId: target.status.member.memberId })
    expect(ctx.agentTeam.mainStreamHistoryForAgent(agent, { workspaceId, projectRef }).standing)
      .toMatchObject({ unreadCount: 0, directCount: 0 })

    adapter.enqueue(textResponse('Noted the Main stream change.'))
    await ctx.agentTeam.addProjectOwner({ requestId: requestId('owner'), workspaceId, projectRef,
      memberId: target.status.member.memberId })
    await runTurn(agent, adapter, 1)

    const notice = latestNotice(agent)
    expect(notice).not.toContain('made you an owner')
    expect(notice).not.toContain('You can still take part')
    expect(notice).toContain(`Main stream: 1 unread update · Project ${projectRef}`)
    // Delivery is context, not acknowledgment: the ordinary fact stays unread.
    expect(ctx.agentTeam.mainStreamHistoryForAgent(agent, { workspaceId, projectRef }).standing)
      .toMatchObject({ unreadCount: 1, directCount: 0 })

    // An ordinary Message and the ownership Activity share one count, so each
    // ordinary fact keeps an entry without being expanded into direct text.
    adapter.enqueue(textResponse('Noted the ordinary update.'))
    await ctx.agentTeam.postMainMessage({ requestId: requestId('ordinary'), workspaceId,
      projectRef, body: 'Ordinary Main update' })
    await runTurn(agent, adapter, 2)
    const combined = latestNotice(agent)
    expect(combined).not.toContain('made you an owner')
    expect(combined).toContain(`Main stream: 2 unread updates · Project ${projectRef}`)
    expect(ctx.agentTeam.mainStreamHistoryForAgent(agent, { workspaceId, projectRef }).standing)
      .toMatchObject({ unreadCount: 2, directCount: 0 })
  })

  it('names each Project on its own ordinary Main stream count when two Projects differ', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarnessFastRelease(adapter)
    const alpha = await ctx.agentTeam.createProject({ requestId: requestId('alpha'), workspaceId,
      name: 'Alpha', description: 'First Project' })
    const beta = await ctx.agentTeam.createProject({ requestId: requestId('beta'), workspaceId,
      name: 'Beta', description: 'Second Project' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('reader'), workspaceId,
      handle: 'reader', description: 'Reads both streams', presetId: 'team-member',
      projectRefs: [alpha.project.projectRef, beta.project.projectRef] })
    const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
    await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('follow-alpha'), workspaceId,
      projectRef: alpha.project.projectRef, action: 'follow' })
    await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('follow-beta'), workspaceId,
      projectRef: beta.project.projectRef, action: 'follow' })

    adapter.enqueue(textResponse('Noted the Alpha update.'))
    await ctx.agentTeam.postMainMessage({ requestId: requestId('alpha-1'), workspaceId,
      projectRef: alpha.project.projectRef, body: 'Alpha ordinary update' })
    await runTurn(agent, adapter, 1)
    for (let index = 1; index <= 2; index += 1) {
      adapter.enqueue(textResponse(`Noted Beta update ${index}.`))
      await ctx.agentTeam.postMainMessage({ requestId: requestId(`beta-${index}`), workspaceId,
        projectRef: beta.project.projectRef, body: `Beta ordinary update ${index}` })
      await runTurn(agent, adapter, index + 1)
    }

    adapter.enqueue(textResponse('Noted the Alpha direct.'))
    await ctx.agentTeam.postMainMessage({ requestId: requestId('alpha-direct'), workspaceId,
      projectRef: alpha.project.projectRef, body: '@reader Check Alpha.' })
    await runTurn(agent, adapter, 4)
    adapter.enqueue(textResponse('Noted the Beta direct.'))
    await ctx.agentTeam.postMainMessage({ requestId: requestId('beta-direct'), workspaceId,
      projectRef: beta.project.projectRef, body: '@reader Check Beta.' })
    await runTurn(agent, adapter, 5)
    // The direct signals ride the timely lane alone: the notice names the new
    // Beta direct first and keeps the already-presented Alpha direct as an
    // identity, and no Project's ordinary backlog rides along.
    const notice = latestNotice(agent)
    expect(notice).toContain('Check Beta.')
    // The already-presented Alpha direct rides as an identity behind the new one.
    expect(notice.indexOf('Check Beta.')).toBeLessThan(notice.indexOf('Direct Main stream mention — already in current context'))
    expect(notice).not.toMatch(/\d unread update/)
    // The ordinary backlog of both Projects stays owed, attributed per Project.
    expect(ctx.agentTeam.mainStreamHistoryForAgent(agent, { workspaceId, projectRef: alpha.project.projectRef }).standing)
      .toMatchObject({ unreadCount: 2, directCount: 1 })
    expect(ctx.agentTeam.mainStreamHistoryForAgent(agent, { workspaceId, projectRef: beta.project.projectRef }).standing)
      .toMatchObject({ unreadCount: 3, directCount: 1 })

    // The next ordinary commit rederives each Project's own count on the
    // ordinary lane, never mixing the timely facts in.
    adapter.enqueue(textResponse('Noted the second Alpha update.'))
    await ctx.agentTeam.postMainMessage({ requestId: requestId('alpha-2'), workspaceId,
      projectRef: alpha.project.projectRef, body: 'Second Alpha ordinary update' })
    await runTurn(agent, adapter, 6)
    const ordinaryNotice = latestNotice(agent)
    expect(ordinaryNotice).toContain(`Main stream: 2 unread updates · Project ${alpha.project.projectRef}`)
    expect(ordinaryNotice).toContain(`Main stream: 2 unread updates · Project ${beta.project.projectRef}`)
    expect(ordinaryNotice).not.toContain('Check Beta.')
  })

  it('keeps Replies to when a Thread direct reply body is already on the surface', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarnessFastRelease(adapter)
    const project = await ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId,
      name: 'Packaging', description: 'Release verification' })
    const projectRef = project.project.projectRef
    const added = await ctx.agentTeam.addMember({ requestId: requestId('member'), workspaceId,
      handle: 'builder', description: 'Checks releases', presetId: 'team-member', projectRefs: [projectRef] })
    const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
    const anchor = await ctx.agentTeam.startThread({ requestId: requestId('anchor'), workspaceId,
      projectRef, kind: 'discussion', body: 'Anchor for the quoted reply' })
    if (anchor.kind !== 'committed') throw new Error('anchor failed')
    const threadRef = anchor.thread.threadRef
    await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('follow'), workspaceId, threadRef, action: 'follow' })

    adapter.enqueue(textResponse('Noted the quoted reply.'))
    const first = await ctx.agentTeam.reply({ requestId: requestId('first'), workspaceId, threadRef,
      body: '@builder first quoted reply', replyToMessageRef: anchor.message.messageRef, baseRevision: anchor.thread.revision })
    if (first.kind !== 'committed') throw new Error('first reply failed')
    await runTurn(agent, adapter, 1)

    const original = agent.session.surface.nodes.slice(1)
    agent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Previous notice removed.' }], source: { kind: 'user' } }), {
      surfaceOp: { op: 'replace', startSeq: SessionSeq(original[0]!), endSeq: SessionSeq(original.at(-1)!) }, sourceEventSeqs: [...original],
    })
    // The verbatim Message query supplies the body, but not its reply relation.
    adapter.enqueue(toolCallResponse('message-call', 'team_thread', { action: 'message', threadRef, messageRef: first.message.messageRef }))
    adapter.enqueue(textResponse('Read the earlier reply.'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Check the quoted reply.' }], source: { kind: 'user' } }))
    await runTurn(agent, adapter, 3)
    expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).items
      .find(item => item.thread.threadRef === threadRef)).toMatchObject({ unreadCount: 1, directCount: 1 })

    adapter.enqueue(textResponse('Noted the second direct.'))
    const second = await ctx.agentTeam.reply({ requestId: requestId('second'), workspaceId, threadRef,
      body: '@builder second direct body', baseRevision: first.thread.revision })
    if (second.kind !== 'committed') throw new Error('second reply failed')
    await runTurn(agent, adapter, 4)

    const notice = latestNotice(agent)
    expect(notice).toContain('second direct body')
    expect(notice).toContain('already in current context; still unread')
    expect(notice).toContain(first.message.messageRef)
    expect(notice).toContain(`Replies to: @human — "Anchor for the quoted reply" [${anchor.message.messageRef}]`)
    expect(notice).not.toContain('first quoted reply')
    expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).items
      .find(item => item.thread.threadRef === threadRef)).toMatchObject({ unreadCount: 2, directCount: 2 })
  })

  it('keeps Replies to when a Main direct reply body is already on the surface', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarnessFastRelease(adapter)
    const project = await ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId,
      name: 'Packaging', description: 'Release verification' })
    const projectRef = project.project.projectRef
    const added = await ctx.agentTeam.addMember({ requestId: requestId('member'), workspaceId,
      handle: 'builder', description: 'Checks releases', presetId: 'team-member', projectRefs: [projectRef] })
    const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
    const anchor = await ctx.agentTeam.postMainMessage({ requestId: requestId('anchor'), workspaceId,
      projectRef, body: 'Main anchor message' })
    if (anchor.kind !== 'committed') throw new Error('anchor failed')

    adapter.enqueue(textResponse('Noted the Main quoted reply.'))
    const first = await ctx.agentTeam.postMainMessage({ requestId: requestId('first'), workspaceId, projectRef,
      body: '@builder first Main quoted reply', replyToMessageRef: anchor.message.messageRef })
    if (first.kind !== 'committed') throw new Error('first Main reply failed')
    await runTurn(agent, adapter, 1)

    const original = agent.session.surface.nodes.slice(1)
    agent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Previous notice removed.' }], source: { kind: 'user' } }), {
      surfaceOp: { op: 'replace', startSeq: SessionSeq(original[0]!), endSeq: SessionSeq(original.at(-1)!) }, sourceEventSeqs: [...original],
    })
    adapter.enqueue(toolCallResponse('message-call', 'team_thread', { action: 'message', projectRef, messageRef: first.message.messageRef }))
    adapter.enqueue(textResponse('Read the earlier Main reply.'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Check the quoted Main reply.' }], source: { kind: 'user' } }))
    await runTurn(agent, adapter, 3)
    expect(ctx.agentTeam.mainStreamHistoryForAgent(agent, { workspaceId, projectRef }).standing)
      .toMatchObject({ unreadCount: 1, directCount: 1 })

    adapter.enqueue(textResponse('Noted the second Main direct.'))
    const second = await ctx.agentTeam.postMainMessage({ requestId: requestId('second'), workspaceId,
      projectRef, body: '@builder second Main direct body' })
    if (second.kind !== 'committed') throw new Error('second Main reply failed')
    await runTurn(agent, adapter, 4)

    const notice = latestNotice(agent)
    expect(notice).toContain('second Main direct body')
    expect(notice).toContain('already in current context; still unread')
    expect(notice).toContain(first.message.messageRef)
    expect(notice).toContain(`Replies to: @human — "Main anchor message" [${anchor.message.messageRef}]`)
    expect(notice).not.toContain('first Main quoted reply')
    expect(ctx.agentTeam.mainStreamHistoryForAgent(agent, { workspaceId, projectRef }).standing)
      .toMatchObject({ unreadCount: 2, directCount: 2 })
  })
  it('writes every ordinary count line through the one summary formatter', async () => {
    // The Thread/Task route line, the Main stream line, singular and plural, all
    // come from this one method — and the expectations are the exact strings the
    // product has always written, never produced by calling the formatter.
    const thread = 'thread:alpha' as AgentTeamThreadRef
    const task = 'task:alpha' as AgentTeamTaskRef
    const project = 'project:alpha' as AgentTeamProjectRef
    const at = '2026-11-10T08:00:00.000+08:00'
    expect(ordinaryNoticeSummary({ kind: 'thread' }, 1, at, { threadRef: thread }))
      .toBe(`Thread ${thread}: 1 unread update · newest at ${at}.`)
    expect(ordinaryNoticeSummary({ kind: 'thread' }, 3, at, { threadRef: thread }))
      .toBe(`Thread ${thread}: 3 unread updates · newest at ${at}.`)
    expect(ordinaryNoticeSummary({ kind: 'task' }, 1, at, { taskRef: task }))
      .toBe(`Task ${task}: 1 unread update · newest at ${at}.`)
    expect(ordinaryNoticeSummary({ kind: 'task' }, 2, at, { taskRef: task }))
      .toBe(`Task ${task}: 2 unread updates · newest at ${at}.`)
    expect(ordinaryNoticeSummary({ kind: 'main' }, 1, at, { projectRef: project }))
      .toBe(`Main stream: 1 unread update · Project ${project} · newest at ${at}.`)
    expect(ordinaryNoticeSummary({ kind: 'main' }, 2, at, { projectRef: project }))
      .toBe(`Main stream: 2 unread updates · Project ${project} · newest at ${at}.`)
  })

})

/** The exact count line the renderer has always written, spelled out here so no expectation is produced by calling the formatter. */
const threadCountLine = (threadRef: AgentTeamThreadRef, count: number, occurredAt: string): string =>
  `Thread ${threadRef}: ${count} unread update${count === 1 ? '' : 's'} · newest at ${formatTeamTimestamp(occurredAt)}.`
const taskCountLine = (taskRef: AgentTeamTaskRef, count: number, occurredAt: string): string =>
  `Task ${taskRef}: ${count} unread update${count === 1 ? '' : 's'} · newest at ${formatTeamTimestamp(occurredAt)}.`
const mainCountLine = (projectRef: AgentTeamProjectRef, count: number, occurredAt: string): string =>
  `Main stream: ${count} unread update${count === 1 ? '' : 's'} · Project ${projectRef} · newest at ${formatTeamTimestamp(occurredAt)}.`
/** The Main entries the renderer counts — Messages and observer Activities, in ledger order — with their real refs. */
const countedMainRefsOf = (entries: readonly AgentTeamMainTimelineEntry[]): string[] => {
  const refs: string[] = []
  for (const entry of entries) {
    if ((entry.kind === 'message' || entry.kind === 'activity') && !entry.direct) {
      refs.push(entry.kind === 'message' ? entry.message.messageRef : entry.activity.activityRef)
    }
  }
  return refs
}
/** The Thread facts the renderer counts — ordinary Messages, in ledger order — with their real refs. */
const countedThreadRefsOf = (facts: readonly AgentTeamThreadReadFact[]): string[] =>
  facts.flatMap(fact => fact.fact.kind === 'message' && !fact.direct ? [fact.fact.message.messageRef] : [])

describe('Ordinary summary ranges bind the counted set only when the line renders', () => {
  it('records ordinary summary ranges only after rendering', async () => {
    const { ctx, workspaceId } = await realHarnessFastRelease()
    const ledger = ctx.agentTeam['ledger']!
    const team = ctx.agentTeam
    const followThread = async (agent: Agent, threadRef: AgentTeamThreadRef, request: string): Promise<void> => {
      await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId(request), workspaceId, threadRef, action: 'follow' })
    }
    const render = (agent: Agent, memberId: AgentTeamMemberId, prefix = '') => {
      const snapshot = ledger.notificationSnapshot(memberId)
      const lanes = splitInboxLanes({ threads: snapshot.threads, main: snapshot.main })
      const plan = team['inboxDeliveryPlan'](lanes.ordinary.threads, lanes.ordinary.main)
      const notice = team['notificationText'](agent, lanes.ordinary.threads, memberId, lanes.ordinary.main, plan, prefix)
      return { notice, lanes }
    }

    const project = await ctx.agentTeam.createProject({ requestId: requestId('ranges-project'), workspaceId,
      name: 'Packaging', description: 'Release verification' })
    const projectRef = project.project.projectRef
    const added = await ctx.agentTeam.addMember({ requestId: requestId('ranges-reader'), workspaceId,
      handle: 'reader', description: 'Reads ordinary work', presetId: 'team-member', projectRefs: [projectRef] })
    const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
    const memberId = added.status.member.memberId
    await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('ranges-main-follow'), workspaceId, projectRef, action: 'follow' })
    const discussion = await ctx.agentTeam.startThread({ requestId: requestId('ranges-discussion'), workspaceId,
      projectRef, kind: 'discussion', body: 'Discussion anchor' })
    if (discussion.kind !== 'committed') throw new Error('discussion Thread did not commit')
    await followThread(agent, discussion.thread.threadRef, 'ranges-discussion-follow')
    const first = await ctx.agentTeam.reply({ requestId: requestId('ranges-discussion-one'), workspaceId,
      threadRef: discussion.thread.threadRef, body: 'First ordinary reply', baseRevision: discussion.thread.revision })
    if (first.kind !== 'committed') throw new Error('first ordinary reply did not commit')
    await agent.whenIdle()
    const secondReply = await ctx.agentTeam.reply({ requestId: requestId('ranges-discussion-two'), workspaceId,
      threadRef: discussion.thread.threadRef, body: 'Second ordinary reply', baseRevision: first.thread.revision })
    if (secondReply.kind !== 'committed') throw new Error('second ordinary reply did not commit')
    await agent.whenIdle()
    const task = await ctx.agentTeam.startThread({ requestId: requestId('ranges-task'), workspaceId,
      projectRef, kind: 'task', body: 'Task anchor' })
    if (task.kind !== 'committed') throw new Error('task Thread did not commit')
    await followThread(agent, task.thread.threadRef, 'ranges-task-follow')
    const taskReply = await ctx.agentTeam.reply({ requestId: requestId('ranges-task-one'), workspaceId,
      threadRef: task.thread.threadRef, body: 'First task ordinary reply', baseRevision: task.thread.revision })
    if (taskReply.kind !== 'committed') throw new Error('task ordinary reply did not commit')
    await agent.whenIdle()
    const target = await ctx.agentTeam.addMember({ requestId: requestId('ranges-target'), workspaceId,
      handle: 'target', description: 'Takes ownership', presetId: 'team-member', projectRefs: [projectRef] })
    await ctx.agentTeam.suspendMember({ requestId: requestId('ranges-suspend'), memberId: target.status.member.memberId })
    await ctx.agentTeam.postMainMessage({ requestId: requestId('ranges-main-one'), workspaceId, projectRef, body: 'First ordinary Main update' })
    await agent.whenIdle()
    await ctx.agentTeam.addProjectOwner({ requestId: requestId('ranges-owner'), workspaceId, projectRef,
      memberId: target.status.member.memberId })
    await agent.whenIdle()
    await ctx.agentTeam.postMainMessage({ requestId: requestId('ranges-main-two'), workspaceId, projectRef, body: 'Second ordinary Main update' })
    await agent.whenIdle()

    const positive = render(agent, memberId)
    const threadMaterial = positive.lanes.ordinary.threads.find(entry => entry.item.thread.threadRef === discussion.thread.threadRef)!
    const taskMaterial = positive.lanes.ordinary.threads.find(entry => entry.item.task !== undefined)!
    const mainMaterial = positive.lanes.ordinary.main.find(entry => entry.project.projectRef === projectRef)!
    const countedThreadRefs: string[] = countedThreadRefsOf(threadMaterial.facts)
    const countedTaskRefs: string[] = countedThreadRefsOf(taskMaterial.facts)
    const countedMain = mainMaterial.entries
      .filter(entry => (entry.kind === 'message' || entry.kind === 'activity') && !entry.direct)
    const countedMainRefs: string[] = countedMainRefsOf(mainMaterial.entries)
    // The counted sets are real and non-empty in ledger order: two Thread Messages, one Task Message, and Main Messages plus one non-target ownership Activity.
    expect(countedThreadRefs.length).toBe(2)
    expect(countedTaskRefs.length).toBe(1)
    expect(countedMainRefs.length).toBe(3)
    expect(countedMainRefs.some(ref => ref.startsWith('activity:'))).toBe(true)
    // The positive line is the exact string the renderer has always written, per route.
    expect(positive.notice.text).toContain(threadCountLine(discussion.thread.threadRef, 2,
      threadMaterial.facts.filter(fact => fact.fact.kind === 'message' && !fact.direct).at(-1)!.fact.occurredAt))
    expect(positive.notice.text).toContain(taskCountLine(task.task!.taskRef, 1,
      taskMaterial.facts.filter(fact => fact.fact.kind === 'message' && !fact.direct).at(-1)!.fact.occurredAt))
    expect(positive.notice.text).toContain(mainCountLine(projectRef, 3, countedMain.at(-1)!.occurredAt))
    // The whole counted set of each rendered line is bound, in ledger order, and nothing else is.
    expect(positive.notice.factRefs).toEqual([...countedTaskRefs, ...countedThreadRefs, ...countedMainRefs])
    expect(positive.notice.omissions).toEqual([])
    // No ordinary fact is expanded into a body or Activity binding, and delivery is never acknowledgment.
    expect(positive.notice.messages).toEqual([])
    expect(positive.notice.activities).toEqual([])
    expect(positive.notice.text).not.toContain('First ordinary reply')
    expect(positive.notice.text).not.toContain('First ordinary Main update')
    const newestSequence = Math.max(
      ...positive.lanes.ordinary.threads.flatMap(entry => entry.facts.map(fact => fact.fact.sequence)),
      ...positive.lanes.ordinary.main.flatMap(entry => entry.entries.map(entry => entry.sequence)), 0)
    expect(positive.notice.hintCutoff).toBe(newestSequence)
    const unreadBefore = ctx.agentTeam.inboxForAgent(agent, { workspaceId })
    const mainBefore = ctx.agentTeam.mainStreamHistoryForAgent(agent, { workspaceId, projectRef }).standing
    render(agent, memberId)
    expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(unreadBefore.totalUnreadCount)
    expect(ctx.agentTeam.mainStreamHistoryForAgent(agent, { workspaceId, projectRef }).standing).toEqual(mainBefore)
    expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).items
      .find(item => item.thread.threadRef === discussion.thread.threadRef)).toMatchObject({ unreadCount: 2 })
    // The Thread card the human's Thread left on Main renders as its own detail line and speaks for no fact.
    expect(positive.lanes.ordinary.main.flatMap(entry => entry.entries).some(entry => entry.kind === 'thread-card')).toBe(true)
    expect(positive.notice.text).toContain('Discussion anchor')

    // Two Main Projects keep separate ranges, each with its own count and its own refs, and a direct fact stays in its own detail candidate.
    const alpha = await ctx.agentTeam.createProject({ requestId: requestId('ranges-alpha'), workspaceId,
      name: 'Alpha', description: 'First Project' })
    const beta = await ctx.agentTeam.createProject({ requestId: requestId('ranges-beta'), workspaceId,
      name: 'Beta', description: 'Second Project' })
    const secondMember = await ctx.agentTeam.addMember({ requestId: requestId('ranges-reader-two'), workspaceId,
      handle: 'reader-two', description: 'Reads both Main streams', presetId: 'team-member',
      projectRefs: [alpha.project.projectRef, beta.project.projectRef] })
    const secondAgent = ctx.agents.get(originSessionFor(ctx.agentTeam, secondMember.status.member))!
    const secondMemberId = secondMember.status.member.memberId
    await ctx.agentTeam.changeAttentionForAgent(secondAgent, { requestId: requestId('ranges-alpha-follow'), workspaceId,
      projectRef: alpha.project.projectRef, action: 'follow' })
    await ctx.agentTeam.changeAttentionForAgent(secondAgent, { requestId: requestId('ranges-beta-follow'), workspaceId,
      projectRef: beta.project.projectRef, action: 'follow' })
    await ctx.agentTeam.postMainMessage({ requestId: requestId('ranges-alpha-one'), workspaceId,
      projectRef: alpha.project.projectRef, body: 'Alpha ordinary update one' })
    await secondAgent.whenIdle()
    await ctx.agentTeam.postMainMessage({ requestId: requestId('ranges-alpha-two'), workspaceId,
      projectRef: alpha.project.projectRef, body: 'Alpha ordinary update two' })
    await secondAgent.whenIdle()
    await ctx.agentTeam.postMainMessage({ requestId: requestId('ranges-alpha-direct'), workspaceId,
      projectRef: alpha.project.projectRef, body: '@reader-two Check Alpha.' })
    await secondAgent.whenIdle()
    for (let index = 1; index <= 3; index += 1) {
      await ctx.agentTeam.postMainMessage({ requestId: requestId(`ranges-beta-${index}`), workspaceId,
        projectRef: beta.project.projectRef, body: `Beta ordinary update ${index}` })
      await secondAgent.whenIdle()
    }
    const twoProjects = render(secondAgent, secondMemberId)
    const alphaMain = twoProjects.lanes.ordinary.main.find(entry => entry.project.projectRef === alpha.project.projectRef)!
    const betaMain = twoProjects.lanes.ordinary.main.find(entry => entry.project.projectRef === beta.project.projectRef)!
    const alphaCounted = alphaMain.entries.filter(entry => (entry.kind === 'message' || entry.kind === 'activity') && !entry.direct)
    const betaCounted = betaMain.entries.filter(entry => (entry.kind === 'message' || entry.kind === 'activity') && !entry.direct)
    const alphaRefs: string[] = countedMainRefsOf(alphaMain.entries)
    const betaRefs: string[] = countedMainRefsOf(betaMain.entries)
    expect(alphaCounted.length).toBe(2)
    expect(betaCounted.length).toBe(3)
    expect(twoProjects.notice.text).toContain(mainCountLine(alpha.project.projectRef, 2, alphaCounted.at(-1)!.occurredAt))
    expect(twoProjects.notice.text).toContain(mainCountLine(beta.project.projectRef, 3, betaCounted.at(-1)!.occurredAt))
    // Each line carries exactly its own Project's range, with no cross-Project ref and no direct body.
    expect(twoProjects.notice.factRefs).toEqual([...alphaRefs, ...betaRefs])
    expect(twoProjects.notice.factRefs).toHaveLength(alphaRefs.length + betaRefs.length)
    for (const ref of alphaRefs) expect(twoProjects.notice.factRefs.filter(entry => entry === ref)).toHaveLength(1)
    for (const ref of betaRefs) expect(twoProjects.notice.factRefs.filter(entry => entry === ref)).toHaveLength(1)
    expect(twoProjects.notice.text).not.toContain('Check Alpha.')
    expect(ctx.agentTeam.mainStreamHistoryForAgent(secondAgent, { workspaceId, projectRef: alpha.project.projectRef }).standing)
      .toMatchObject({ unreadCount: 3, directCount: 1 })

    // The same material, two real budget exits: the scope header cannot append, and the header appends while the count line cannot.
    const third = await ctx.agentTeam.addMember({ requestId: requestId('ranges-reader-three'), workspaceId,
      handle: 'reader-three', description: 'Reads budgeted ordinary work', presetId: 'team-member', projectRefs: [projectRef] })
    const thirdAgent = ctx.agents.get(originSessionFor(ctx.agentTeam, third.status.member))!
    const thirdMemberId = third.status.member.memberId
    const budgetThread = await ctx.agentTeam.startThread({ requestId: requestId('ranges-budget-thread'), workspaceId,
      projectRef, kind: 'discussion', body: 'Budget thread anchor' })
    if (budgetThread.kind !== 'committed') throw new Error('budget Thread did not commit')
    await followThread(thirdAgent, budgetThread.thread.threadRef, 'ranges-budget-follow')
    let revision = budgetThread.thread.revision
    for (let index = 1; index <= 3; index += 1) {
      const reply = await ctx.agentTeam.reply({ requestId: requestId(`ranges-budget-reply-${index}`), workspaceId,
        threadRef: budgetThread.thread.threadRef, body: `Budget ordinary reply ${index}`, baseRevision: revision })
      if (reply.kind !== 'committed') throw new Error(`budget ordinary reply ${index} did not commit`)
      revision = reply.thread.revision
      await thirdAgent.whenIdle()
    }
    const plain = render(thirdAgent, thirdMemberId)
    const budgetMaterial = plain.lanes.ordinary.threads.find(entry => entry.item.thread.threadRef === budgetThread.thread.threadRef)!
    const budgetRefs: string[] = countedThreadRefsOf(budgetMaterial.facts)
    expect(budgetRefs.length).toBe(3)
    expect(plain.notice.factRefs).toEqual(budgetRefs)
    const sections = plain.notice.text.split('\n\n')
    expect(sections[0]).toBe(TEAM_INBOX_NOTICE_SUMMARY)
    const header = sections[1]!
    const countLine = sections[2]!
    expect(header).toContain('Read: team_thread read with workspace')
    expect(countLine).toBe(threadCountLine(budgetThread.thread.threadRef, 3,
      budgetMaterial.facts.at(-1)!.fact.occurredAt))
    // The smallest prefix whose content budget cannot append the scope header, found by binary search over the real generator.
    const headerAppends = (prefixLength: number): boolean =>
      render(thirdAgent, thirdMemberId, 'p'.repeat(prefixLength)).notice.text.includes(header)
    let low = 0
    let high = 40_000
    expect(headerAppends(low)).toBe(true)
    expect(headerAppends(high)).toBe(false)
    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2)
      if (headerAppends(middle)) low = middle
      else high = middle
    }
    const headerBlocked = render(thirdAgent, thirdMemberId, 'p'.repeat(high))
    expect(headerBlocked.notice.text).not.toContain(header)
    expect(headerBlocked.notice.text).not.toContain(countLine)
    expect(headerBlocked.notice.factRefs).toEqual([])
    expect(headerBlocked.notice.omissions).toEqual(budgetRefs)
    expect(headerBlocked.notice.hintCutoff).toBe(0)
    const countBlocked = render(thirdAgent, thirdMemberId, 'p'.repeat(high - 1))
    expect(countBlocked.notice.text).toContain(header)
    expect(countBlocked.notice.text).not.toContain(countLine)
    expect(countBlocked.notice.factRefs).toEqual([])
    expect(countBlocked.notice.omissions).toEqual(budgetRefs)
    expect(countBlocked.notice.hintCutoff).toBe(0)

    // Nine real Threads with ordinary Messages: the scope cap renders eight counted sets whole and omits the ninth whole.
    for (let index = 1; index <= 8; index += 1) {
      const extra = await ctx.agentTeam.startThread({ requestId: requestId(`ranges-cap-${index}`), workspaceId,
        projectRef, kind: 'discussion', body: `Cap anchor ${index}` })
      if (extra.kind !== 'committed') throw new Error(`cap Thread ${index} did not commit`)
      await followThread(thirdAgent, extra.thread.threadRef, `ranges-cap-follow-${index}`)
      const reply = await ctx.agentTeam.reply({ requestId: requestId(`ranges-cap-reply-${index}`), workspaceId,
        threadRef: extra.thread.threadRef, body: `Cap ordinary reply ${index}`, baseRevision: extra.thread.revision })
      if (reply.kind !== 'committed') throw new Error(`cap ordinary reply ${index} did not commit`)
      await thirdAgent.whenIdle()
    }
    const capped = render(thirdAgent, thirdMemberId)
    expect(capped.lanes.ordinary.threads.length).toBe(9)
    const cappedRefs = capped.lanes.ordinary.threads.map(entry => countedThreadRefsOf(entry.facts))
    const droppedRefs = cappedRefs.slice(8).flat()
    expect(droppedRefs.length).toBeGreaterThan(0)
    expect(capped.notice.factRefs).toEqual(cappedRefs.slice(0, 8).flat())
    expect(droppedRefs.every(ref => capped.notice.omissions.includes(ref))).toBe(true)
    expect(droppedRefs.some(ref => capped.notice.factRefs.includes(ref))).toBe(false)
    expect(capped.notice.renderedThreads.size).toBe(8)
    expect(capped.notice.undelivered).toEqual(capped.lanes.ordinary.threads.slice(8).map(entry => entry.item.thread.threadRef))
    for (const entry of capped.lanes.ordinary.threads.slice(0, 8)) {
      const counted = countedThreadRefsOf(entry.facts)
      const newest = entry.facts.filter(fact => fact.fact.kind === 'message' && !fact.direct).at(-1)!
      expect(capped.notice.text).toContain(threadCountLine(entry.item.thread.threadRef, counted.length, newest.fact.occurredAt))
    }
    for (const entry of capped.lanes.ordinary.threads.slice(8)) {
      expect(capped.notice.text).not.toContain(entry.item.thread.threadRef)
    }
  })

})
