import { originSessionFor } from './helpers/member-session.ts'
/**
 * #40 B7 —— 两个必需释放点的**正向独立格**。
 *
 * 卡面 §3「延后状态与释放点」要求：`session/event` 的 `user/message` 与 `turn/end`
 * **各自单独运作**都能让被延后的 lane 恰好再投一次。本文件给这两条各一格，
 * 与 ② 的红用例（`same-lane-inflight-notice-mutex.spec.ts`）分开，避免「一格绿
 * 当两格用」。
 *
 * 两格共用的形状：同 lane 的两条 fact 在 claim 窗口内先后 commit ⇒ 后一条被延后；
 * 释放后必须恰好投递一次新事实，且债务正文不因此被吞。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { AGENT_TEAM_PLUGIN_ID } from '../src/context-source.ts'
import { TEAM_INBOX_NOTICE_SUMMARY } from '../src/context-projection.ts'
import { cleanups, realHarness, ScriptedAdapter, textResponse, requestId, waitFor } from './helpers/member-harness.ts'

vi.setConfig({ testTimeout: 60_000 })

afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

interface NoticeBinding { readonly messageRef: string; readonly bodyDigest: string }
interface NoticeSourceShape { readonly form?: string; readonly teamFacts?: { readonly messages?: readonly NoticeBinding[] } }

/** The Member's surface notices (user/message, form=notice) with their body bindings, oldest first. */
function surfaceNotices(agent: Agent): ReadonlyArray<readonly NoticeBinding[]> {
  return agent.session.deriveMessages()
    .filter(message => message.role === 'user'
      && message.source.kind === AGENT_TEAM_PLUGIN_ID && message.source.form === 'notice'
      && message.source.summary === TEAM_INBOX_NOTICE_SUMMARY)
    .map(message => (message.source as NoticeSourceShape).teamFacts?.messages ?? [])
}

/** Notices still queued in the Agent's inbox (claimed-or-not), with their body bindings. */
function queuedNotices(agent: Agent): ReadonlyArray<readonly NoticeBinding[]> {
  const queued = [...agent.inbox.nextStep, ...agent.inbox.nextTurn]
  return queued
    .filter(message => message.source.kind === AGENT_TEAM_PLUGIN_ID && message.source.form === 'notice'
      && message.source.summary === TEAM_INBOX_NOTICE_SUMMARY)
    .map(message => (message.source as NoticeSourceShape).teamFacts?.messages ?? [])
}

/** The deferral slot for one exact (member, workspace, lane) — the same key the product uses. */
function isDeferred(team: unknown, memberId: string, workspaceId: string, lane: string): boolean {
  const slots = (team as { deferredLaneDeliveries?: Map<string, unknown> }).deferredLaneDeliveries
  return slots?.has(`${memberId}\u0000${workspaceId}\u0000${lane}`) ?? false
}

function carriersOf(notices: ReadonlyArray<readonly NoticeBinding[]>, messageRef: string, bodyDigest: string): number {
  return notices.filter(messages => messages.some(entry => entry.messageRef === messageRef && entry.bodyDigest === bodyDigest)).length
}

/** Park the debt notice between claim and admission so the second fact lands inside that window. */
async function openClaimWindow() {
  const adapter = new ScriptedAdapter()
  const { ctx, workspaceId } = await realHarness(adapter, 'jsonl', undefined, false, 'memory')
  const project = await ctx.agentTeam.createProject({ requestId: requestId('b7-project'), workspaceId,
    name: 'B7 releases', description: '#40 B7 release points' })
  const projectRef = project.project.projectRef
  const member = await ctx.agentTeam.addMember({ requestId: requestId('b7-member'), workspaceId,
    handle: 'release-worker', description: 'The release worker', presetId: 'team-member', projectRefs: [projectRef] })
  const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, member.status.member))!

  let released = false
  let failTurn = false
  let held = false
  const holdStarted = Promise.withResolvers<void>()
  const offPreStep = ctx.on('agent/pre-step', async ({ agent: subject }, next) => {
    if (subject !== agent || held) return next()
    held = true
    holdStarted.resolve()
    while (!released) await new Promise(resolve => setTimeout(resolve, 5))
    // The claim's turn can end without admitting the notice: the step fails and
    // Harness appends `turn/end` (reason error) in the turn's own finally.
    if (failTurn) throw new Error('fixture: the claimed turn ends without an admission')
    return next()
  })

  const started = await ctx.agentTeam.startThread({ requestId: requestId('b7-debt'), workspaceId,
    projectRef, kind: 'discussion', body: '@release-worker DEBT-BODY-ONE' })
  if (started.kind !== 'committed') throw new Error('debt fact failed')
  const debtRef = started.message.messageRef
  await holdStarted.promise

  adapter.enqueue(textResponse('Reading the debt mention.'))
  adapter.enqueue(textResponse('Reading the fresh mention.'))
  const fresh = await ctx.agentTeam.reply({ requestId: requestId('b7-fresh'), workspaceId,
    threadRef: started.thread.threadRef, body: '@release-worker FRESH-BODY-TWO', baseRevision: started.thread.revision })
  if (fresh.kind !== 'committed') throw new Error('fresh fact failed')
  const freshRef = fresh.message.messageRef

  // Shape pin: inside the claim window the fresh notice has not been delivered.
  expect(surfaceNotices(agent).some(messages => messages.some(entry => entry.messageRef === freshRef))).toBe(false)
  return { ctx, agent, adapter, debtRef, freshRef, memberId: member.status.member.memberId, workspaceId,
    release: () => { released = true; offPreStep() },
    endTurn: () => { failTurn = true; released = true; offPreStep() } }
}

/** The pair must ride exactly one notice, and the fresh fact must be delivered exactly once. */
function expectSingleCarrier(agent: Agent, debtRef: string, freshRef: string): void {
  const notices = surfaceNotices(agent)
  const debtDigests = new Set(notices.flatMap(messages =>
    messages.filter(entry => entry.messageRef === debtRef).map(entry => entry.bodyDigest)))
  const freshDigests = new Set(notices.flatMap(messages =>
    messages.filter(entry => entry.messageRef === freshRef).map(entry => entry.bodyDigest)))
  expect(debtDigests.size, 'the debt pair has one body digest').toBe(1)
  expect(freshDigests.size, 'the fresh pair has one body digest').toBe(1)
  const debtDigest = [...debtDigests][0]!
  const freshDigest = [...freshDigests][0]!
  expect(carriersOf(notices, debtRef, debtDigest), 'the debt body rides exactly one notice').toBe(1)
  expect(carriersOf(notices, freshRef, freshDigest), 'the fresh fact is delivered exactly once').toBe(1)
}

describe('#40 B7 release points', () => {
  it('releases the deferred lane on the claimed notice admission (user/message)', async () => {
    const { ctx, agent, release, debtRef, freshRef } = await openClaimWindow()
    release()
    await waitFor(() => surfaceNotices(agent).some(messages => messages.some(entry => entry.messageRef === freshRef)) ? true : undefined)
    expectSingleCarrier(agent, debtRef, freshRef)
    expect(ctx.agentTeam.validateLedger()).toBeUndefined()
  })

  // ⑥ 裁定（2026-12-09 02:22）：本格的期望面是「释放＋入队」，不是「自动唤醒」。
  // 回合以错误结束时 Agent 不是 idle，通知进 inbox 但不产生新边沿——那是既有语义，
  // 不是延后机制失效。故只断言：延后槽位已清除、该 lane 的通知已在队列里。
  it('releases the deferred lane when the claimed turn ends without an admission', async () => {
    const { ctx, agent, debtRef, freshRef, endTurn, memberId, workspaceId } = await openClaimWindow()
    expect(isDeferred(ctx.agentTeam, memberId, workspaceId, 'timely'),
      'the lane is deferred inside the claim window').toBe(true)
    // The product's own turn end (its step fails, Harness appends `turn/end` in the finally).
    endTurn()
    await waitFor(() => queuedNotices(agent).some(messages => messages.some(entry => entry.messageRef === freshRef)) ? true : undefined)
    expect(isDeferred(ctx.agentTeam, memberId, workspaceId, 'timely'),
      'the deferred slot is released at turn/end').toBe(false)
    // B2 on the queued notice: the debt body is still carried (not swallowed) and the
    // fresh fact rides once — the same mutex reading as the admitted-release case.
    const queued = queuedNotices(agent)
    expect(queued.some(messages => messages.some(entry => entry.messageRef === debtRef)),
      'the debt body is still presented after the release').toBe(true)
    expect(queued.filter(messages => messages.some(entry => entry.messageRef === freshRef)).length,
      'the fresh fact rides exactly one queued notice').toBe(1)
    expect(ctx.agentTeam.validateLedger()).toBeUndefined()
  })
})
