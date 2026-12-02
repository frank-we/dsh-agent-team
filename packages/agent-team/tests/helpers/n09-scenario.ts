import { originSessionFor } from '../helpers/member-session.ts'
/**
 * N09 recovery scenarios: drive a real admitted notice journey (mention →
 * delivery → admission → completed turn → real-writer flush) over the
 * runner-neutral boot, and read the resulting phase barrier back. Split from
 * the N02 helpers so the N02 files stay untouched.
 *
 * Runner-neutral (no Vitest import).
 */

import type { MemberBootResult, ScriptedAdapter } from './member-boot.ts'
import { requestId } from './member-boot.ts'
import { typesOf, hasUserMessage, noticeIdForRef, type RecordedEvent } from './durable-reader.ts'
import type { AgentTeamMemberActor, AgentTeamThreadRef } from '../../src/types.ts'

const tick = (): Promise<void> => new Promise<void>(resolve => { setTimeout(resolve, 0) })

export interface AdmittedBarrier {
  readonly projectRef: string
  readonly memberId: string
  readonly sessionId: string
  readonly workspaceId: string
  readonly handle: string
  readonly targetMessageRef: string
  readonly threadRef: string
  readonly noticeId: string | undefined
  readonly liveEventCount: number
  readonly liveAdmitted: boolean
  readonly livePending: boolean
  readonly targetAdapterRequests: number
  readonly completedTurnEnd: boolean
  readonly flushAllTrue: boolean
  readonly flushParticipants: number
}

/**
 * Deliver a real Team Thread mention to an IDLE Member and let its turn
 * complete, so the notice is admitted (a `user/message` reached request input)
 * and a completed `turn/end` settles the outcome — then flush with a real
 * writer. Does NOT dispose the boot.
 */
export async function driveAdmittedBarrier(boot: MemberBootResult, adapter: ScriptedAdapter, tag: string,
  targetBody = 'admitted target body', handle = 'recovery-worker'): Promise<AdmittedBarrier> {
  const { ctx, workspaceId } = boot
  const project = await ctx.agentTeam.createProject({
    requestId: requestId(`${tag}-project`), workspaceId, name: `N09 ${tag}`, description: 'cross-process trusted recovery',
  })
  const projectRef = project.project.projectRef
  const member = await ctx.agentTeam.addMember({
    requestId: requestId(`${tag}-member`), workspaceId, handle, description: `N09 ${tag} worker`,
    presetId: 'team-member', projectRefs: [projectRef],
  })
  const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, member.status.member))!
  const sessionId = String(agent.session.id)

  const thread = await ctx.agentTeam.startThread({
    requestId: requestId(`${tag}-thread`), workspaceId, projectRef, kind: 'discussion', body: `@${handle} ${targetBody}`,
  })
  const targetMessageRef = thread.message.messageRef
  await agent.whenIdle()
  await tick()

  const liveEvents = agent.session.ownEvents() as unknown as RecordedEvent[]
  const noticeId = noticeIdForRef(liveEvents, targetMessageRef)
  const liveAdmitted = noticeId !== undefined && hasUserMessage(liveEvents, noticeId)
  const livePending = noticeId !== undefined && agent.inbox.nextStep.some(message => message.id === noticeId)
  const turnEnd = liveEvents.find(event => event.type === 'turn/end')
  const completedTurnEnd = (turnEnd?.data as { reason?: { kind?: string } } | undefined)?.reason?.kind === 'completed'
  const targetAdapterRequests = adapter.requests.filter(request => JSON.stringify(request).includes(targetBody)).length

  let flushParticipants = 0
  const offFlush = ctx.on('session/flush', () => { flushParticipants += 1 })
  const flushAllTrue = await ctx.sessions.flush(agent.session)
  offFlush()

  return {
    projectRef, memberId: String(member.status.member.memberId), sessionId, workspaceId, handle,
    targetMessageRef, threadRef: thread.thread.threadRef, noticeId,
    liveEventCount: typesOf(liveEvents).length, liveAdmitted, livePending, targetAdapterRequests, completedTurnEnd,
    flushAllTrue, flushParticipants,
  }
}

export interface ClaimRejectBarrier {
  readonly projectRef: string
  readonly memberId: string
  readonly sessionId: string
  readonly workspaceId: string
  readonly handle: string
  readonly threadRef: string
  readonly threadRevision: number
  readonly mentionRef: string
  readonly noticeId: string | undefined
  readonly claimed: boolean
  readonly blockedTurnEnd: boolean
  readonly liveAdmitted: boolean
  readonly ordinaryThreadRef: string | undefined
  readonly flushAllTrue: boolean
  readonly flushParticipants: number
}

/**
 * Drive a real claimed-then-rejected notice (the F05/F06/F08 stage): a Thread
 * mention to an IDLE Member whose next `agent/pre-step` rejects, so the notice
 * is claimed from the durable queue, never admitted, and the turn ends
 * blocked. Optionally plants ordinary debt first (a Thread the Member
 * follows, then a new Message in it) so the recovery rederivation must keep
 * the two lanes' content apart. Flushes with a real writer. Does NOT dispose.
 */
export async function driveClaimRejectBarrier(boot: MemberBootResult, tag: string, options?: {
  readonly handle?: string
  readonly ordinaryDebt?: boolean
  readonly mentionBody?: string
}): Promise<ClaimRejectBarrier> {
  const { ctx, workspaceId } = boot
  const handle = options?.handle ?? 'stage-worker'
  const mentionBody = options?.mentionBody ?? 'staged reject body'
  const project = await ctx.agentTeam.createProject({
    requestId: requestId(`${tag}-project`), workspaceId, name: `N09 ${tag}`, description: 'claimed-never-admitted staging',
  })
  const projectRef = project.project.projectRef
  const member = await ctx.agentTeam.addMember({
    requestId: requestId(`${tag}-member`), workspaceId, handle, description: `N09 ${tag} worker`,
    presetId: 'team-member', projectRefs: [projectRef],
  })
  const actor: AgentTeamMemberActor = { kind: 'member', memberId: member.status.member.memberId, handle }
  const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, member.status.member))
  if (agent === undefined) {
    console.log('N09-SCENARIO member status', JSON.stringify(member.status), 'roster', JSON.stringify(ctx.agentTeam.members().map(s => ({ h: s.member.handle, a: s.availability, p: s.presence, d: s.diagnostic }))))
    throw new Error('no live agent after addMember')
  }
  const sessionId = String(agent.session.id)

  let ordinaryThreadRef: AgentTeamThreadRef | undefined
  if (options?.ordinaryDebt === true) {
    const followed = await ctx.agentTeam.startThread({
      requestId: requestId(`${tag}-followed`), workspaceId, projectRef, kind: 'discussion', body: 'The followed Thread opens.',
    })
    ordinaryThreadRef = followed.thread.threadRef
    const ledger = ctx.agentTeam['ledger']!
    await ledger.changeAttention({ requestId: requestId(`${tag}-follow`), actor, workspaceId, threadRef: ordinaryThreadRef, action: 'follow' })
    await ctx.agentTeam.reply({
      requestId: requestId(`${tag}-ordinary-reply`), workspaceId, threadRef: ordinaryThreadRef,
      body: 'An ordinary update the follower has not seen.', baseRevision: followed.thread.revision,
    })
  }

  const claimedIds: string[] = []
  const offClaim = ctx.on('agent/inbox/claimed', ({ agent: subject, message }) => { if (subject === agent) claimedIds.push(message.id) })
  let rejected = false
  const offReject = ctx.on('agent/pre-step', async ({ agent: subject }, next) => {
    if (subject !== agent || rejected) return next()
    rejected = true
    return { kind: 'reject' as const }
  })
  const thread = await ctx.agentTeam.startThread({
    requestId: requestId(`${tag}-mention`), workspaceId, projectRef, kind: 'discussion', body: `@${handle} ${mentionBody}`,
  })
  const mentionRef = thread.message.messageRef
  await agent.whenIdle()
  offReject()
  offClaim()

  const liveEvents = agent.session.ownEvents() as unknown as RecordedEvent[]
  const noticeId = noticeIdForRef(liveEvents, mentionRef)
  const turnEnd = liveEvents.find(event => event.type === 'turn/end')
  const blockedTurnEnd = (turnEnd?.data as { reason?: { kind?: string } } | undefined)?.reason?.kind === 'blocked'
  const liveAdmitted = noticeId !== undefined && hasUserMessage(liveEvents, noticeId)

  let flushParticipants = 0
  const offFlush = ctx.on('session/flush', () => { flushParticipants += 1 })
  const flushAllTrue = await ctx.sessions.flush(agent.session)
  offFlush()

  return {
    projectRef, memberId: String(member.status.member.memberId), sessionId, workspaceId, handle,
    threadRef: thread.thread.threadRef, threadRevision: thread.thread.revision, mentionRef, noticeId, claimed: noticeId !== undefined && claimedIds.includes(noticeId),
    blockedTurnEnd, liveAdmitted, ordinaryThreadRef, flushAllTrue, flushParticipants,
  }
}
