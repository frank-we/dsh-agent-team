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

const tick = (): Promise<void> => new Promise<void>(resolve => { setTimeout(resolve, 0) })

export interface AdmittedBarrier {
  readonly projectRef: string
  readonly memberId: string
  readonly sessionId: string
  readonly workspaceId: string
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
  targetBody = 'admitted target body'): Promise<AdmittedBarrier> {
  const { ctx, workspaceId } = boot
  const project = await ctx.agentTeam.createProject({
    requestId: requestId(`${tag}-project`), workspaceId, name: `N09 ${tag}`, description: 'cross-process trusted recovery',
  })
  const projectRef = project.project.projectRef
  const member = await ctx.agentTeam.addMember({
    requestId: requestId(`${tag}-member`), workspaceId, handle: 'recovery-worker', description: `N09 ${tag} worker`,
    presetId: 'team-member', projectRefs: [projectRef],
  })
  const agent = ctx.agents.get(member.status.member.sessionId)!
  const sessionId = String(agent.session.id)

  const thread = await ctx.agentTeam.startThread({
    requestId: requestId(`${tag}-thread`), workspaceId, projectRef, kind: 'discussion', body: `@recovery-worker ${targetBody}`,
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
    projectRef, memberId: String(member.status.member.memberId), sessionId, workspaceId,
    targetMessageRef, threadRef: thread.thread.threadRef, noticeId,
    liveEventCount: typesOf(liveEvents).length, liveAdmitted, livePending, targetAdapterRequests, completedTurnEnd,
    flushAllTrue, flushParticipants,
  }
}
