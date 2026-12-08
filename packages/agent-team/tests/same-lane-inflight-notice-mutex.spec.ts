import { originSessionFor } from './helpers/member-session.ts'
/**
 * #40 面 A —— 同 lane 在途通知互斥（单测层红用例）。
 *
 * 构造沿用 `tests/helpers/n02-scenario.ts` `driveClaimedRejectBarrier` 的
 * `agent/pre-step` seam，把「reject」换成「hold→放行」：claim 与 admission 之间
 * 被真实地拉开一个时间窗，第二个同 lane fact 在窗内 commit。这正是卡面
 * 「同 lane 两条 notice，前者已 claim（离开 nextStep/nextTurn）但未落到
 * user/message」的输入形态。
 *
 * 判据（卡面 §4 面 A 骨架，断言语义不删、名称随实现调整）：
 * - B1  任一 (messageRef, bodyDigest) pair 最多由一条 notice 的
 *       `teamFacts.messages[]` 携带（读取法沿
 *       `tests/public-durability-persistent-reload.spec.ts:61-66`，加取 bodyDigest）；
 * - B2  债务 pair 至少呈现一次（不许吞）；
 * - fresh pair 恰好一次（新事实不得丢失）；
 * - B5  账目不分流：ledger 校验通过，两个 fact 保持 unread，不 ack。
 * 红（现实现，对象 4f482d81）：债务 pair 由两条 notice 各带一次。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { AGENT_TEAM_PLUGIN_ID } from '../src/context-source.ts'
import { TEAM_INBOX_NOTICE_SUMMARY } from '../src/context-projection.ts'
import { cleanups, realHarness, ScriptedAdapter, textResponse, requestId, waitFor, waitForIdle } from './helpers/member-harness.ts'
import { snapshotOf } from './helpers/notification-actual.ts'

vi.setConfig({ testTimeout: 60_000 })

afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

interface NoticeBinding { readonly messageRef: string; readonly bodyDigest: string }
interface NoticeSourceShape { readonly form?: string; readonly teamFacts?: { readonly messages?: readonly NoticeBinding[] } }
interface SpliceShape { readonly removedCount?: number; readonly inserted?: ReadonlyArray<{ id?: string; source?: NoticeSourceShape }> }

/** The Member's surface notices (user/message, form=notice) with their body bindings, oldest first. */
function surfaceNotices(agent: Agent): ReadonlyArray<readonly NoticeBinding[]> {
  return agent.session.deriveMessages()
    .filter(message => message.role === 'user'
      && message.source.kind === AGENT_TEAM_PLUGIN_ID && message.source.form === 'notice'
      && message.source.summary === TEAM_INBOX_NOTICE_SUMMARY)
    .map(message => (message.source as NoticeSourceShape).teamFacts?.messages ?? [])
}

function carriersOf(notices: readonly (readonly NoticeBinding[])[], messageRef: string, bodyDigest: string): number {
  return notices.filter(messages => messages.some(entry => entry.messageRef === messageRef && entry.bodyDigest === bodyDigest)).length
}

describe('same-lane in-flight notice mutex (#40 face A)', () => {
  it('carries the debt body through one notice while the earlier same-lane notice is claimed but unadmitted', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter, 'jsonl', undefined, false, 'memory')
    const project = await ctx.agentTeam.createProject({ requestId: requestId('mutex-project'), workspaceId,
      name: 'Mutex', description: '#40 same-lane in-flight notice mutex' })
    const projectRef = project.project.projectRef
    const member = await ctx.agentTeam.addMember({ requestId: requestId('mutex-member'), workspaceId,
      handle: 'mutex-worker', description: 'The mutex worker', presetId: 'team-member', projectRefs: [projectRef] })
    const memberId = member.status.member.memberId
    const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, member.status.member))!

    // One timeline over the session event log: notice inserts (with their
    // bindings), queue removals (claim/clear splice), notice admissions — all
    // with the product's own seq, so the claimed-window shape is pinned by the
    // object under test, not by the test's scheduling.
    const timeline: Array<{ kind: 'insert' | 'removed' | 'admit'; noticeId?: string | undefined; refs?: readonly string[] | undefined; seq: number }> = []
    const offTimeline = ctx.on('session/event', (session, event) => {
      if (session !== agent.session) return
      if (event.type === 'agent/inbox/spliced') {
        const data = event.data as SpliceShape
        for (const message of data.inserted ?? []) {
          if (message.source?.form !== 'notice') continue
          timeline.push({ kind: 'insert', noticeId: message.id,
            refs: (message.source.teamFacts?.messages ?? []).map(entry => entry.messageRef), seq: event.seq })
        }
        if ((data.removedCount ?? 0) > 0 && (data.inserted ?? []).length === 0) timeline.push({ kind: 'removed', seq: event.seq })
      }
      if (event.type === 'user/message') {
        const data = event.data as { id?: string; source?: NoticeSourceShape }
        if (data.source?.form === 'notice') timeline.push({ kind: 'admit', noticeId: data.id, seq: event.seq })
      }
    })
    // Claimed notice ids from the public inbox event, which carries the id.
    const claimedIds: string[] = []
    const offClaimed = ctx.on('agent/inbox/claimed', ({ agent: subject, message }) => {
      if (subject === agent) claimedIds.push(message.id)
    })

    // Hold the first pre-step: the debt notice is claimed (out of the inbox
    // queue) but not yet admitted — the claimed-in-flight state this card targets.
    let released = false
    let held = false
    const holdStarted = Promise.withResolvers<void>()
    const offPreStep = ctx.on('agent/pre-step', async ({ agent: subject }, next) => {
      if (subject !== agent || held) return next()
      held = true
      holdStarted.resolve()
      while (!released) await new Promise(resolve => setTimeout(resolve, 5))
      return next()
    })

    // fact 1 (debt body): the anchor mention wakes the Member; notice 1 is
    // generated, spliced, then claimed at the turn boundary — the hold parks it.
    const started = await ctx.agentTeam.startThread({ requestId: requestId('anchor'), workspaceId,
      projectRef, kind: 'discussion', body: `@mutex-worker DEBT-BODY-ONE` })
    if (started.kind !== 'committed') throw new Error('anchor failed')
    const debtRef = started.message.messageRef
    await holdStarted.promise
    const debtInsert = timeline.find(entry => entry.kind === 'insert' && (entry.refs ?? []).includes(debtRef))
    expect(debtInsert).toBeDefined()
    const debtNoticeId = debtInsert!.noticeId!

    // The hold really parked the claimed state: the debt notice left the queue
    // before the window opened (knife-on-target-line proof for the red below).
    expect(claimedIds).toContain(debtNoticeId)

    // fact 2 (fresh body) commits while notice 1 is claimed in flight.
    adapter.enqueue(textResponse('Reading the debt mention.'))
    adapter.enqueue(textResponse('Reading the fresh mention.'))
    const fresh = await ctx.agentTeam.reply({ requestId: requestId('fresh'), workspaceId,
      threadRef: started.thread.threadRef, body: `@mutex-worker FRESH-BODY-TWO`, baseRevision: started.thread.revision })
    if (fresh.kind !== 'committed') throw new Error('fresh reply failed')
    const freshRef = fresh.message.messageRef

    // Shape pin (fix-path invariant): at the fresh fact's freeze moment the debt
    // notice is still claimed in flight — no admission, so nothing on the
    // surface could have marked its body presented.
    expect(surfaceNotices(agent).some(messages => messages.some(entry => entry.messageRef === debtRef))).toBe(false)

    released = true
    offPreStep()
    await waitFor(() => surfaceNotices(agent).some(messages => messages.some(entry => entry.messageRef === freshRef)) ? true : undefined)
    await waitForIdle(ctx, agent)
    offTimeline()
    offClaimed()

    const notices = surfaceNotices(agent)
    const debtDigests = new Set(notices.flatMap(messages => messages
      .filter(entry => entry.messageRef === debtRef).map(entry => entry.bodyDigest)))
    // The pair's identity is well-defined: same body, one digest.
    expect(debtDigests.size).toBe(1)
    const debtDigest = [...debtDigests][0]!
    const freshDigest = notices.flatMap(messages => messages
      .filter(entry => entry.messageRef === freshRef).map(entry => entry.bodyDigest))[0]!

    // B1 — the debt pair must be carried by exactly one notice.
    // RED on 4f482d81: the claimed-in-flight notice and the later notice each
    // freeze the same body, so the pair rides both.
    expect(carriersOf(notices, debtRef, debtDigest)).toBe(1)
    // B2 — the debt body is still presented (never swallowed).
    expect(notices.some(messages => messages.some(entry => entry.messageRef === debtRef && entry.bodyDigest === debtDigest))).toBe(true)
    // The fresh fact is delivered exactly once.
    expect(carriersOf(notices, freshRef, freshDigest)).toBe(1)
    // B5 — account not split: ledger valid, both facts stay unread, nothing acked.
    expect(ctx.agentTeam.validateLedger()).toBeUndefined()
    expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).items
      .find(item => item.thread.threadRef === started.thread.threadRef))
      .toMatchObject({ unreadCount: 2, directCount: 2 })
    // Observation face exists for this address; `undefined` means unmeasured,
    // never a criterion red (card §4 correction).
    expect(snapshotOf(ctx.agentTeam, memberId)).toBeDefined()
  })
})
