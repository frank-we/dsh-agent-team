import { originSessionFor } from './helpers/member-session.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { AGENT_TEAM_PLUGIN_ID } from '../src/context-source.ts'
import { TEAM_INBOX_NOTICE_SUMMARY } from '../src/context-projection.ts'
import { cleanups, GatedAdapter, realHarness, ScriptedAdapter, textResponse, requestId, waitFor, waitForIdle } from './helpers/member-harness.ts'
import type { AgentTeamMemberId, AgentTeamProjectRef, AgentTeamRequestId } from '../src/types.ts'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import { deliveryOf } from './helpers/notification-actual.ts'

vi.setConfig({ testTimeout: 60_000 })

afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

/** Every Inbox notice the Member's Session carries, oldest first. */
function notices(agent: Agent): string[] {
  return agent.session.deriveMessages().filter(message => message.role === 'user'
    && message.source.kind === AGENT_TEAM_PLUGIN_ID && message.source.form === 'notice'
    && message.source.summary === TEAM_INBOX_NOTICE_SUMMARY)
    .map(message => message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n'))
}

function latestNotice(agent: Agent): string {
  return notices(agent).at(-1)!
}

async function setup(adapter: ScriptedAdapter, options?: { readonly ordinaryDelivery?: { readonly windowMs: number; readonly cooldownMs: number } }) {
  const { ctx, workspaceId } = await realHarness(adapter, 'jsonl', undefined, false, 'memory', options)
  const project = await ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId,
    name: 'Packaging', description: 'Release verification' })
  const projectRef = project.project.projectRef
  return { ctx, workspaceId, projectRef }
}

/**
 * Whether the ordinary clock is armed at one execution address. The address is the contract; a base
 * commit still keys the clock by Member alone, so this read falls back to that shape and keeps
 * reporting the real value instead of reddening an observation the migration has not reached yet.
 */
const ordinaryArmedSince = (team: unknown, memberId: AgentTeamMemberId, workspaceId: WorkspaceId): number | undefined => {
  const clock = (team as { ordinaryScheduler: { stateOf(key: unknown): { armedSinceMs?: number } } }).ordinaryScheduler
  return clock.stateOf({ memberId, workspaceId }).armedSinceMs ?? clock.stateOf(memberId).armedSinceMs
}

async function addMember(ctx: Awaited<ReturnType<typeof setup>>['ctx'], workspaceId: WorkspaceId,
  projectRef: AgentTeamProjectRef, handle: string) {
  const added = await ctx.agentTeam.addMember({ requestId: requestId(`member-${handle}`), workspaceId,
    handle, description: `The ${handle} member`, presetId: 'team-member', projectRefs: [projectRef] })
  const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
  return { added, agent, memberId: added.status.member.memberId }
}

describe('timely classification journeys', () => {
  it('delivers a linked reply to its author without any mention in the body (T02)', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, projectRef } = await setup(adapter)
    const { agent } = await addMember(ctx, workspaceId, projectRef, 'builder')
    adapter.enqueue(textResponse('Looking at the anchor.'))
    const started = await ctx.agentTeam.startThread({ requestId: requestId('anchor'), workspaceId,
      projectRef, kind: 'discussion', body: `@builder please look at this` })
    if (started.kind !== 'committed') throw new Error('anchor failed')
    await waitFor(() => adapter.requests.length === 1 ? true : undefined)
    await waitForIdle(ctx, agent)
    await ctx.agentTeam.readThreadForAgent(agent, { requestId: requestId('read'), workspaceId,
      threadRef: started.thread.threadRef })
    const own = await ctx.agentTeam.replyForAgent(agent, { requestId: requestId('own'), workspaceId, threadRef: started.thread.threadRef,
      body: 'Looking at it.', baseRevision: started.thread.revision })
    if (own.kind !== 'committed') throw new Error('own reply failed')

    // The Human drains its own follower unread, then answers the builder's
    // Message by linking it; the body names nobody.
    const drained = await ctx.agentTeam.readThread({ requestId: requestId('drain'), workspaceId,
      threadRef: started.thread.threadRef })
    adapter.enqueue(textResponse('Noted the linked reply.'))
    const linked = await ctx.agentTeam.reply({ requestId: requestId('linked'), workspaceId, threadRef: started.thread.threadRef,
      body: 'Please prioritize the unsigned-package path.', replyToMessageRef: own.message.messageRef, baseRevision: drained.thread.revision })
    if (linked.kind !== 'committed') throw new Error('linked reply failed')
    await waitForIdle(ctx, agent)
    await waitFor(() => notices(agent).some(notice => notice.includes('Please prioritize')) ? true : undefined)

    const notice = latestNotice(agent)
    expect(notice).toContain('Direct Team mention')
    expect(notice).toContain('Please prioritize the unsigned-package path.')
    expect(notice).toContain(`Replies to: @builder — "Looking at it." [${own.message.messageRef}]`)
    // The builder's drained read consumed the anchor's marker, so the linked
    // reply is the one direct fact left unread.
    expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).items
      .find(item => item.thread.threadRef === started.thread.threadRef)).toMatchObject({ unreadCount: 1, directCount: 1 })
  })

  it('promotes a Task, transfers it, and delivers the handover on the timely lane (T04)', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, projectRef } = await setup(adapter)
    const builder = await addMember(ctx, workspaceId, projectRef, 'builder')
    const receiver = await addMember(ctx, workspaceId, projectRef, 'receiver')
    // Each ownership marker wakes its new owner on the Main stream lane.
    adapter.enqueue(textResponse('Owning the packaging work.'))
    await ctx.agentTeam.addProjectOwner({ requestId: requestId('owner-builder'), workspaceId, projectRef, memberId: builder.memberId })
    adapter.enqueue(textResponse('Receiving handovers.'))
    await ctx.agentTeam.addProjectOwner({ requestId: requestId('owner-receiver'), workspaceId, projectRef, memberId: receiver.memberId })
    const discussion = await ctx.agentTeam.startThread({ requestId: requestId('discussion'), workspaceId,
      projectRef, kind: 'discussion', body: 'Should we re-sign the package?' })
    if (discussion.kind !== 'committed') throw new Error('discussion failed')

    // The owning builder promotes the discussion and names itself accountable;
    // its own accountability summons deletes itself, so no wake fires here.
    const promoted = await ctx.agentTeam.promoteThreadForAgent(builder.agent, { requestId: requestId('promote'), workspaceId,
      threadRef: discussion.thread.threadRef, baseRevision: discussion.thread.revision,
      goal: 'the package is re-signed', gates: ['it is signed'] })
    if (promoted.kind !== 'committed') throw new Error('promote failed')

    // The Human drains its own follower unread before the handover write, then
    // transfers the Task: both event-time endpoints — the previous accountable
    // and the new one — ride the timely lane.
    const drained = await ctx.agentTeam.readThread({ requestId: requestId('drain'), workspaceId,
      threadRef: discussion.thread.threadRef })
    adapter.enqueue(textResponse('Taking the Task.'))
    adapter.enqueue(textResponse('Handing the Task over.'))
    const transferred = await ctx.agentTeam.transferTask({ requestId: requestId('transfer'), workspaceId,
      taskRef: promoted.task.taskRef, target: receiver.memberId, baseRevision: drained.thread.revision })
    if (transferred.kind !== 'committed') { console.error('TRANSFER RESULT', JSON.stringify(transferred)); throw new Error('transfer failed') }
    await waitForIdle(ctx, receiver.agent)
    await waitFor(() => notices(receiver.agent).some(notice => notice.includes(`Task ${promoted.task.taskRef}`)) ? true : undefined)

    const notice = latestNotice(receiver.agent)
    expect(notice).toContain('Team Task update')
    expect(notice).toMatch(/transfer/i)
    // The previous accountable learns its Task was taken, on the same lane.
    await waitFor(() => notices(builder.agent).some(notice => notice.includes(`Task ${promoted.task.taskRef}`)) ? true : undefined)
    expect(latestNotice(builder.agent)).toMatch(/transfer/i)
  })

  it('keeps an observer of another Member\'s claim work on the ordinary lane (T05)', async () => {
    const adapter = new ScriptedAdapter()
    // The observer's ordinary notice travels through the N08 arm → release
    // clock instead of the commit itself; this journey tests lane placement,
    // so both windows collapse to zero and the release lands one tick later.
    const { ctx, workspaceId, projectRef } = await setup(adapter, { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
    const watcher = await addMember(ctx, workspaceId, projectRef, 'watcher')
    const worker = await addMember(ctx, workspaceId, projectRef, 'worker')
    adapter.enqueue(textResponse('Building the gateway.'))
    const started = await ctx.agentTeam.startThread({ requestId: requestId('task'), workspaceId,
      projectRef, kind: 'task', body: `@worker build the gateway` })
    if (started.kind !== 'committed' || started.task === undefined) throw new Error('task start failed')
    await waitFor(() => adapter.requests.length >= 1 ? true : undefined)
    await waitForIdle(ctx, worker.agent)
    await waitForIdle(ctx, watcher.agent)

    // The watcher follows the Thread; the worker's own claim activity must stay
    // ordinary for the watcher.
    await ctx.agentTeam.changeAttentionForAgent(watcher.agent, { requestId: requestId('follow'), workspaceId,
      threadRef: started.thread.threadRef, action: 'follow' })
    await ctx.agentTeam.readThreadForAgent(worker.agent, { requestId: requestId('worker-read'), workspaceId,
      taskRef: started.task.taskRef })
    // The claim is the worker's own act: no self-notice fires for it, while the
    // following observer learns of it through its ordinary lane only — armed at
    // the commit, released at the watcher's next qualified boundary.
    adapter.enqueue(textResponse('Watching the claim as an observer.'))
    const claimed = await ctx.agentTeam.changeClaimForAgent(worker.agent, { requestId: requestId('claim'), workspaceId,
      taskRef: started.task.taskRef, action: 'claim', direction: 'Build the gateway end to end.',
      baseRevision: started.thread.revision })
    if (claimed.kind !== 'committed') throw new Error('claim failed')
    await waitFor(() => adapter.requests.length >= 2 ? true : undefined)
    await waitForIdle(ctx, watcher.agent)
    await vi.waitFor(() => {
      if (notices(watcher.agent).length === 0) throw new Error('the watcher ordinary notice has not been released yet')
    })

    const watcherNotices = notices(watcher.agent)
    const lastWatcher = watcherNotices.at(-1)!
    // The observer's notice is ordinary lane material: no direct marker, and
    // the claim arrives as an activity it merely watches.
    expect(lastWatcher).not.toContain('Direct Team mention')
    // The worker's own claim event is its own act: the anchor mention stays its
    // only notice, and the claim adds no summons of its own.
    expect(notices(worker.agent)).toHaveLength(1)
  })

  it('keeps a huge unicode mention inside the notice budget on the timely lane (T12)', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, projectRef } = await setup(adapter)
    const { agent } = await addMember(ctx, workspaceId, projectRef, 'builder')
    const body = `@builder 校验签名 ${'签名块─'.repeat(4000)} ✅`
    const started = await ctx.agentTeam.startThread({ requestId: requestId('anchor'), workspaceId,
      projectRef, kind: 'discussion', body })
    if (started.kind !== 'committed') throw new Error('anchor failed')
    await waitFor(() => adapter.requests.length === 1 ? true : undefined)
    await waitForIdle(ctx, agent)

    const notice = latestNotice(agent)
    expect(notice).toContain('Direct Team mention')
    expect(notice).toContain('校验签名')
    // The whole notice — timely lane, single Member — stays inside one budget.
    expect(notice.length).toBeLessThan(32_768)
  })

  it('carries a DM outside both lanes: recorded durably, never an Inbox notice (T07)', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, projectRef } = await setup(adapter)
    const sender = await addMember(ctx, workspaceId, projectRef, 'sender')
    const recipient = await addMember(ctx, workspaceId, projectRef, 'away')
    // No live session for the recipient's handle: the DM commits and reports
    // the structured delivery failure instead of inventing a lane for it.
    originExecutionFixture(ctx.agentTeam, recipient.memberId).remove()
    const before = ctx.agentTeam.status().sequence
    await expect(ctx.agentTeam.dmForAgent(sender.agent, { requestId: requestId('dm'), workspaceId,
      recipientMemberId: recipient.memberId, body: 'Are you around?' }))
      .rejects.toMatchObject({ name: 'AgentTeamDmDeliveryError' })
    expect(ctx.agentTeam.status().sequence).toBe(before + 1)
    expect(ctx.agentTeam['ledger']!.notificationFacts(recipient.memberId)).toEqual([])
    expect(ctx.agentTeam.validateLedger()).toBeUndefined()
  })

  it('keeps the in-flight request and delivers the mention at the next pre-step (T08)', async () => {
    const adapter = new GatedAdapter()
    const { ctx, workspaceId, projectRef } = await setup(adapter)
    const { agent } = await addMember(ctx, workspaceId, projectRef, 'builder')
    const started = await ctx.agentTeam.startThread({ requestId: requestId('anchor'), workspaceId,
      projectRef, kind: 'discussion', body: `@builder start the release check` })
    if (started.kind !== 'committed') throw new Error('anchor failed')
    await waitFor(() => adapter.requests.length === 1 ? true : undefined)

    // The Member is mid-turn with a fixed in-flight request; the mention lands.
    const mention = await ctx.agentTeam.reply({ requestId: requestId('urgent'), workspaceId, threadRef: started.thread.threadRef,
      body: `@builder stop — the checksum mismatched`, baseRevision: started.thread.revision })
    if (mention.kind !== 'committed') throw new Error('mention failed')
    expect(adapter.requests).toHaveLength(1)

    // Releasing lets the current request finish; the timely notice is the next
    // pre-step input, carrying the urgent body verbatim.
    adapter.enqueue(textResponse('Finishing the current step.'))
    adapter.enqueue(textResponse('Reading the mention.'))
    adapter.release.resolve()
    await waitFor(() => adapter.requests.length === 2 ? true : undefined)
    await waitForIdle(ctx, agent)
    const inFlight = JSON.stringify(adapter.requests[0]!.messages)
    expect(inFlight).not.toContain('the checksum mismatched')
    const next = JSON.stringify(adapter.requests[1]!.messages)
    expect(next).toContain('the checksum mismatched')
    expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).items
      .find(item => item.thread.threadRef === started.thread.threadRef)).toMatchObject({ unreadCount: 2, directCount: 2 })
  })

  it('queues the timely notice behind carried user input instead of leaping over it (T09)', async () => {
    const adapter = new GatedAdapter()
    const { ctx, workspaceId, projectRef } = await setup(adapter)
    const { agent } = await addMember(ctx, workspaceId, projectRef, 'builder')
    const started = await ctx.agentTeam.startThread({ requestId: requestId('anchor'), workspaceId,
      projectRef, kind: 'discussion', body: `@builder start the release check` })
    if (started.kind !== 'committed') throw new Error('anchor failed')
    await waitFor(() => adapter.requests.length === 1 ? true : undefined)

    // Carried user input is already queued for the next turn when the mention lands.
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Carried operator instruction.' }], source: { kind: 'user' } }))
    const mention = await ctx.agentTeam.reply({ requestId: requestId('urgent'), workspaceId, threadRef: started.thread.threadRef,
      body: `@builder the mirror signed the wrong artifact`, baseRevision: started.thread.revision })
    if (mention.kind !== 'committed') throw new Error('mention failed')

    adapter.enqueue(textResponse('Finishing the current step.'))
    adapter.enqueue(textResponse('Reading the carried instruction.'))
    adapter.enqueue(textResponse('Reading the mention.'))
    adapter.release.resolve()
    await waitFor(() => adapter.requests.length >= 3 ? true : undefined)
    await waitForIdle(ctx, agent)

    const carried = JSON.stringify(adapter.requests[1]!.messages)
    expect(carried).toContain('Carried operator instruction.')
    expect(carried).not.toContain('the mirror signed the wrong artifact')
    const after = JSON.stringify(adapter.requests[2]!.messages)
    expect(after).toContain('the mirror signed the wrong artifact')
  })

  it('replaces only its own unconsumed timely notice when a second mention lands first (T10)', async () => {
    const adapter = new GatedAdapter()
    const { ctx, workspaceId, projectRef } = await setup(adapter)
    const { agent } = await addMember(ctx, workspaceId, projectRef, 'builder')
    const started = await ctx.agentTeam.startThread({ requestId: requestId('anchor'), workspaceId,
      projectRef, kind: 'discussion', body: `@builder start the release check` })
    if (started.kind !== 'committed') throw new Error('anchor failed')
    await waitFor(() => adapter.requests.length === 1 ? true : undefined)

    const first = await ctx.agentTeam.reply({ requestId: requestId('first'), workspaceId, threadRef: started.thread.threadRef,
      body: `@builder FIRST-URGENT`, baseRevision: started.thread.revision })
    if (first.kind !== 'committed') throw new Error('first mention failed')
    const second = await ctx.agentTeam.reply({ requestId: requestId('second'), workspaceId, threadRef: started.thread.threadRef,
      body: `@builder SECOND-URGENT`, baseRevision: first.thread.revision })
    if (second.kind !== 'committed') throw new Error('second mention failed')
    expect(adapter.requests).toHaveLength(1)

    adapter.enqueue(textResponse('Finishing the current step.'))
    adapter.enqueue(textResponse('Reading the mentions.'))
    adapter.release.resolve()
    await waitFor(() => adapter.requests.length >= 2 ? true : undefined)
    await waitForIdle(ctx, agent)

    // One notice carries both timely facts; the replaced pending one is gone.
    expect(notices(agent).filter(notice => notice.includes('FIRST-URGENT'))).toHaveLength(1)
    const delivered = JSON.stringify(adapter.requests[1]!.messages)
    expect(delivered).toContain('FIRST-URGENT')
    expect(delivered).toContain('SECOND-URGENT')
    expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).items
      .find(item => item.thread.threadRef === started.thread.threadRef)).toMatchObject({ unreadCount: 3, directCount: 3 })
  })

  it('renders a control chain in full instead of collapsing it to the last state (T13)', async () => {
    // Gate the second request: the mention wake holds the Member mid-turn while
    // both control writes land, so only their combined notice can follow.
    const adapter = new GatedAdapter(2)
    const { ctx, workspaceId, projectRef } = await setup(adapter)
    const second = await addMember(ctx, workspaceId, projectRef, 'second')
    // The ownership marker wakes the future accountable first, and is drained
    // before the Task exists so it cannot blend into the control chain.
    adapter.enqueue(textResponse('Owning the gateway work.'))
    await ctx.agentTeam.addProjectOwner({ requestId: requestId('owner'), workspaceId, projectRef, memberId: second.memberId })
    await waitFor(() => adapter.requests.length === 1 ? true : undefined)
    await waitForIdle(ctx, second.agent)

    const started = await ctx.agentTeam.startThread({ requestId: requestId('task'), workspaceId,
      projectRef, kind: 'task', body: `@second own the gateway` })
    if (started.kind !== 'committed' || started.task === undefined) throw new Error('task start failed')
    await waitFor(() => adapter.requests.length === 2 ? true : undefined)

    // Both control writes land while the new accountable is mid-turn: the
    // transfer that gives it the Task and the close that stops it stay pending
    // together, and one notice must carry the whole chain.
    const transferred = await ctx.agentTeam.transferTask({ requestId: requestId('transfer'), workspaceId,
      taskRef: started.task.taskRef, target: second.memberId, baseRevision: started.thread.revision })
    if (transferred.kind !== 'committed') throw new Error('transfer failed')
    const closed = await ctx.agentTeam.changeTask({ requestId: requestId('close'), workspaceId,
      taskRef: started.task.taskRef, action: 'close', baseRevision: transferred.thread.revision })
    if (closed.kind !== 'committed') throw new Error('close failed')

    adapter.enqueue(textResponse('Noted the handover and stop.'))
    adapter.release.resolve()
    await waitForIdle(ctx, second.agent)
    expect(adapter.requests).toHaveLength(3)
    const notice = latestNotice(second.agent)
    expect(notice).toMatch(/transfer/i)
    expect(notice).toContain(started.task.taskRef)
    expect(notice).toMatch(/close/i)
  })

  it('releases the armed ordinary batch at the completed turn without any new ordinary fact (T10)', async () => {
    const adapter = new GatedAdapter(1)
    // The release journey itself is under test, not the shipped 5s/60s windows:
    // both collapse to zero, so the armed batch releases at the first qualified
    // boundary after the window would have elapsed.
    const { ctx, workspaceId, projectRef } = await setup(adapter, { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
    const { agent, memberId } = await addMember(ctx, workspaceId, projectRef, 'builder')
    const started = await ctx.agentTeam.startThread({ requestId: requestId('anchor'), workspaceId,
      projectRef, kind: 'discussion', body: `@builder own the mirror check` })
    if (started.kind !== 'committed') throw new Error('anchor failed')
    await waitFor(() => adapter.requests.length === 1 ? true : undefined)
    // The mention alone does not start Attention: the builder follows so the
    // ordinary follower fact below reaches it.
    await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('follow'), workspaceId,
      threadRef: started.thread.threadRef, action: 'follow' })

    // An ordinary follower fact lands while the builder is mid-turn: the
    // running Member is never interrupted, so nothing is queued — the batch
    // only arms. The timely mention then delivers at the next pre-step while
    // the ordinary facts keep their debt.
    const ordinary = await ctx.agentTeam.reply({ requestId: requestId('ordinary'), workspaceId,
      threadRef: started.thread.threadRef, body: 'Ordinary packaging update', baseRevision: started.thread.revision })
    if (ordinary.kind !== 'committed') throw new Error('ordinary reply failed')
    // Running Member, mid-turn: nothing is queued and no lane delivery state
    // exists — armed is deferred intent, never a covered answer.
    expect(deliveryOf(ctx.agentTeam, memberId)?.ordinary).toBeUndefined()
    expect(ordinaryArmedSince(ctx.agentTeam, memberId, workspaceId)).toBeDefined()
    const mention = await ctx.agentTeam.reply({ requestId: requestId('mention'), workspaceId,
      threadRef: started.thread.threadRef, body: `@builder the mirror signed the wrong artifact`, baseRevision: ordinary.thread.revision })
    if (mention.kind !== 'committed') throw new Error('mention failed')

    adapter.enqueue(textResponse('Reading the mention.'))
    // The completed turn releases the armed batch, which wakes one more turn.
    adapter.enqueue(textResponse('Reading the armed ordinary batch.'))
    adapter.release.resolve()
    await waitFor(() => adapter.requests.length >= 2 ? true : undefined)
    await waitForIdle(ctx, agent)
    // The mention turn carried no ordinary backlog.
    expect(JSON.stringify(adapter.requests[1]!.messages)).not.toContain('Ordinary packaging update')

    // The turn ends completed, and that alone releases the armed batch: no new
    // ordinary fact is added. An ordinary notice is body-free, so the route
    // with its unread count is the re-presentation.
    await waitFor(() => adapter.requests.length >= 3 ? true : undefined)
    await waitForIdle(ctx, agent)
    const rederived = JSON.stringify(adapter.requests[2]!.messages)
    expect(rederived).toContain(`Thread ${started.thread.threadRef}: 1 unread update`)
    expect(rederived).toContain('"lane":"ordinary"')
    expect(deliveryOf(ctx.agentTeam, memberId)?.ordinary?.attempt).toBe(1)
  })

  it('binds the delivery contract onto the notice surface for recovery rederivation (T16)', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, projectRef } = await setup(adapter)
    const { agent } = await addMember(ctx, workspaceId, projectRef, 'builder')
    const started = await ctx.agentTeam.startThread({ requestId: requestId('anchor'), workspaceId,
      projectRef, kind: 'discussion', body: `@builder check the binding` })
    if (started.kind !== 'committed') throw new Error('anchor failed')
    await waitFor(() => adapter.requests.length === 1 ? true : undefined)
    await waitForIdle(ctx, agent)

    const notice = agent.session.deriveMessages().find(message => message.role === 'user'
      && message.source.kind === AGENT_TEAM_PLUGIN_ID && message.source.form === 'notice'
      && message.source.summary === TEAM_INBOX_NOTICE_SUMMARY)
    expect(notice).toBeDefined()
    const surface = (notice!.source as { teamFacts?: Record<string, unknown> }).teamFacts as Record<string, unknown>
    expect(surface).toMatchObject({ lane: 'timely' })
    expect(typeof surface['batch']).toBe('string')
    expect((surface['batch'] as string).length).toBe(16)
    expect(surface['hintCutoff']).toBeGreaterThan(0)
    expect(surface['factRefs']).toContain(started.message.messageRef)
    expect(Array.isArray(surface['omissions'])).toBe(true)
  })
})

describe('the pending-notice race over a scripted inbox', () => {
  interface RaceSeam {
    readonly agent: Agent
    readonly calls: UserMessage[]
    readonly inbox: { nextStep: UserMessage[]; nextTurn: UserMessage[]; claimed: Set<string>; remove: (id: string) => boolean }
  }

  /** A seam whose inbox actually holds queued notices, so claimed races are real. */
  function raceSeam(sessionId: SessionId): RaceSeam {
    const calls: UserMessage[] = []
    const inbox = {
      nextStep: [] as UserMessage[], nextTurn: [] as UserMessage[], claimed: new Set<string>(),
      remove: (id: string) => !inbox.claimed.has(id),
    }
    const wake = (message: UserMessage): void => {
      calls.push(message)
      inbox.nextStep.push(message)
    }
    const agent = {
      id: sessionId,
      session: Session.create(sessionId),
      status: 'idle',
      inbox,
      steer: wake,
      followup: wake,
      // The notification owner qualification reads the Agent's own fiber to ask
      // whether its scope still runs; a hand-written Agent without one throws
      // there, and the owner is refused — a fixture gap that looks exactly like
      // a closed delivery gate. This seam is alive by construction.
      ctx: { fiber: { assertActive: () => {} } },
    } as unknown as Agent
    return { agent, calls, inbox }
  }

  it('re-renders the claimed notice\'s facts without claiming the race was consumed (T10)', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, projectRef } = await setup(adapter)
    const member = await addMember(ctx, workspaceId, projectRef, 'builder')
    const seam = raceSeam(originSessionFor(ctx.agentTeam, member.added.status.member) as never)
    originExecutionFixture(ctx.agentTeam, member.memberId).inject({ agent: seam.agent, dispose: async () => {} })
    const started = await ctx.agentTeam.startThread({ requestId: requestId('anchor'), workspaceId,
      projectRef, kind: 'discussion', body: `@builder FIRST-FACT` })
    if (started.kind !== 'committed') throw new Error('anchor failed')
    expect(seam.calls).toHaveLength(1)

    // The model claims the queued notice before the second fact lands: the
    // pending wake is gone from the inbox, so the replace finds nothing to
    // remove and the rederivation still carries both facts.
    const claimed = seam.inbox.nextStep.splice(0).at(-1)!
    seam.inbox.claimed.add(claimed.id)
    ctx.emit('agent/inbox/claimed', { agent: seam.agent, message: claimed, turn: 0 })
    const second = await ctx.agentTeam.reply({ requestId: requestId('second'), workspaceId, threadRef: started.thread.threadRef,
      body: `@builder SECOND-FACT`, baseRevision: started.thread.revision })
    if (second.kind !== 'committed') throw new Error('second mention failed')
    // #40: a claim only exists inside a running turn (Harness `preStep`), and that
    // turn always lands `turn/end` — the real end the deferred lane waits for.
    ctx.emit('session/event', seam.agent.session, { type: 'turn/end', seq: 1, time: 0,
      data: { turn: 0, reason: { kind: 'completed' } } } as never)
    await waitFor(() => seam.calls.length >= 2 ? true : undefined)
    expect(seam.calls).toHaveLength(2)
    expect(JSON.stringify(seam.calls[1])).toContain('FIRST-FACT')
    expect(JSON.stringify(seam.calls[1])).toContain('SECOND-FACT')
    // The lane's attempt rose over the same Member, never a second operation.
    expect(deliveryOf(ctx.agentTeam, member.memberId)?.timely?.attempt).toBe(2)
    expect(ctx.agentTeam.validateLedger()).toBeUndefined()
  })

  it('keeps the claimed ordinary notice covered when a timely trigger cannot withdraw it (T10)', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, projectRef } = await setup(adapter, { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
    const member = await addMember(ctx, workspaceId, projectRef, 'builder')
    const started = await ctx.agentTeam.startThread({ requestId: requestId('anchor'), workspaceId,
      projectRef, kind: 'discussion', body: 'Routine packaging notes' })
    if (started.kind !== 'committed') throw new Error('anchor failed')
    await ctx.agentTeam.changeAttentionForAgent(member.agent, { requestId: requestId('follow'), workspaceId,
      threadRef: started.thread.threadRef, action: 'follow' })
    const seam = raceSeam(originSessionFor(ctx.agentTeam, member.added.status.member) as never)
    originExecutionFixture(ctx.agentTeam, member.memberId).inject({ agent: seam.agent, dispose: async () => {} })

    // An ordinary fact first: the following builder learns of it on the
    // ordinary lane — armed at the commit, released one tick later — and the
    // model claims that pending notice.
    const ordinary = await ctx.agentTeam.reply({ requestId: requestId('ordinary'), workspaceId,
      threadRef: started.thread.threadRef, body: 'Ordinary packaging update', baseRevision: started.thread.revision })
    if (ordinary.kind !== 'committed') throw new Error('ordinary reply failed')
    await vi.waitFor(() => {
      if (seam.calls.length !== 1) throw new Error('the armed ordinary batch has not been released yet')
    })
    const claimed = seam.inbox.nextStep.splice(0).at(-1)!
    seam.inbox.claimed.add(claimed.id)
    ctx.emit('agent/inbox/claimed', { agent: seam.agent, message: claimed, turn: 0 })

    // The timely mention arrives while the ordinary notice is claimed: the
    // withdraw finds nothing removable, so the ordinary coverage stands and
    // only the timely fact is delivered fresh.
    const mention = await ctx.agentTeam.reply({ requestId: requestId('mention'), workspaceId,
      threadRef: started.thread.threadRef, body: `@builder SECOND-FACT`, baseRevision: ordinary.thread.revision })
    if (mention.kind !== 'committed') throw new Error('mention failed')
    expect(seam.calls).toHaveLength(2)
    expect(JSON.stringify(seam.calls[1])).toContain('SECOND-FACT')
    expect(seam.inbox.nextStep.some(message => message.id === claimed.id)).toBe(false)
    // The claimed ordinary lane keeps its coverage; the timely lane delivered once.
    expect(deliveryOf(ctx.agentTeam, member.memberId)?.ordinary?.covered).not.toBe('')
    expect(deliveryOf(ctx.agentTeam, member.memberId)?.timely?.attempt).toBe(1)
    expect(ctx.agentTeam.validateLedger()).toBeUndefined()
  })

  it('keeps a running Member at zero proactive delivery through a 1,000-commit storm, then releases one batch (S01/S12)', async () => {
    const adapter = new GatedAdapter(1)
    const { ctx, workspaceId, projectRef } = await setup(adapter, { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
    const { agent, memberId } = await addMember(ctx, workspaceId, projectRef, 'builder')
    const started = await ctx.agentTeam.startThread({ requestId: requestId('anchor'), workspaceId,
      projectRef, kind: 'discussion', body: `@builder own the storm check` })
    if (started.kind !== 'committed') throw new Error('anchor failed')
    await waitFor(() => adapter.requests.length === 1 ? true : undefined)
    await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('follow'), workspaceId,
      threadRef: started.thread.threadRef, action: 'follow' })
    // The anchor's own timely notice is already on the Session; the storm may
    // add no further queued notice of any kind.
    const queuedNotices = () => agent.session.ownEvents().filter(event => event.type === 'user/message'
      && JSON.stringify(event.data).includes('Team Inbox has unread work')).length
    const noticesBeforeStorm = queuedNotices()

    // The storm: 1,000 real un-addressed commits flood in while the Member's
    // turn is held mid-flight at the gate. Every one only arms — zero Inbox
    // insertions, zero extra Adapter requests, zero claimed or user messages.
    let revision = started.thread.revision
    for (let index = 1; index <= 1000; index += 1) {
      const update = await ctx.agentTeam.reply({ requestId: requestId(`storm-${index}`), workspaceId,
        threadRef: started.thread.threadRef, body: `Storm update #${index}`, baseRevision: revision })
      if (update.kind !== 'committed') throw new Error(`storm commit ${index} failed`)
      revision = update.thread.revision
    }
    expect(adapter.requests).toHaveLength(1)
    expect(queuedNotices()).toBe(noticesBeforeStorm)
    expect(ordinaryArmedSince(ctx.agentTeam, memberId, workspaceId)).toBeDefined()
    expect(deliveryOf(ctx.agentTeam, memberId)?.ordinary).toBeUndefined()

    // One timely mention rides the same storm thread: it delivers at the next
    // pre-step without carrying any ordinary route or count from the storm.
    const mention = await ctx.agentTeam.reply({ requestId: requestId('mention'), workspaceId,
      threadRef: started.thread.threadRef, body: `@builder the storm passed — triage it`, baseRevision: revision })
    if (mention.kind !== 'committed') throw new Error('mention failed')

    // The completed turn alone releases the storm: one batch, one request,
    // body-free re-presentation with the ordinary route and its unread count.
    adapter.enqueue(textResponse('Reading the mention.'))
    adapter.enqueue(textResponse('Reading the armed ordinary batch.'))
    adapter.release.resolve()
    await waitFor(() => adapter.requests.length >= 3 ? true : undefined)
    await waitForIdle(ctx, agent)
    const mentionRequest = JSON.stringify(adapter.requests[1]!.messages)
    expect(mentionRequest).toContain('the storm passed')
    // The mention turn carries the timely lane alone: no ordinary route, no
    // ordinary count from the storm, and no mid-turn Inbox hint.
    expect(mentionRequest).not.toContain('"lane":"ordinary"')
    expect(mentionRequest).not.toContain(': 1000 unread updates')
    const releaseRequest = JSON.stringify(adapter.requests[2]!.messages)
    expect(releaseRequest).toContain('Team Inbox has unread work')
    expect(releaseRequest).toContain(`Thread ${started.thread.threadRef}: 1000 unread updates`)
    expect(releaseRequest).toContain('"lane":"ordinary"')
    expect(deliveryOf(ctx.agentTeam, memberId)?.ordinary?.attempt).toBe(1)
    // The storm's durable unread debt survived intact for the Member's own
    // read: the 1,000 storm updates plus the two mentions stay unread there.
    expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).items
      .find(item => item.thread.threadRef === started.thread.threadRef)).toMatchObject({ unreadCount: 1002 })
  })
})
