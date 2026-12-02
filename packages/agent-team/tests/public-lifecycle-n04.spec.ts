import { originSessionFor } from './helpers/member-session.ts'
/**
 * N04 — public lifecycle risk verification (real Loader generation / reload / unload).
 *
 * Test-only over the real public composition (Loader, AgentLoop, Session, Team
 * preset, deterministic Adapter). It reuses N01's real turn boundary, N02's real
 * SQLite / JSONL medium and runner-neutral boot/reader, and N03's revocable wait.
 * It proves only what the PUBLIC lifecycle Interface can express; it does NOT
 * implement production suppression / recovery strategy and never fakes a
 * generation with a counter, a controller dispose, or a "composition lost" flag.
 *
 * Matrix (ticket §2): L01 exact same-id generation, L02 Host/composition reload
 * (three late windows), L03 full unload, L04 ordinary Session retention, L05
 * trusted recovery, L06 single-Member failure isolation, L07 full re-check.
 *
 * Honest limits. L02's armed timer and barrier-held re-verification are
 * controllable public probes that stand in for a future notification scheduler;
 * they prove the exact old Agent/Session cannot deliver across a real reload,
 * not that production scheduling exists. L05 uses a clean unload only (default
 * cancel is NOT exercised): the queued Session projection is cleared, the
 * ORIGINAL pending is gone, and resume re-derives a NEW notice (new id, same
 * ledger fact) from the still-unread ledger, appended after the pre-unload
 * prefix — expected recovery of unread Team evidence, not a replay of cancelled
 * user input, and not a production covered/read suppression (that is N09's
 * scope). A hard-crash pending that survives is N02's save-barrier evidence
 * (reused, not re-proven here). L07 is the ticket's independent two-non-executor
 * re-check of N01–N04 on the same final version, run by QA and the reviewer at
 * handoff — it is deliberately not an executor test in this file.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import {
  bootMemberHarness,
  ScriptedAdapter,
  GatedAdapter,
  textResponse,
  toolCallResponse,
  requestId,
  waitFor,
} from './helpers/member-boot.ts'
import { startHoldableMaintenance, until, type Agent } from './helpers/n03-admission.ts'
import { drivePendingBarrier, coldObserve } from './helpers/n02-scenario.ts'
import { readSession, noticeIdForRef, hasUserMessage, readLedger, threadAnchorRefs, threadRefForAnchor, unreadThreadFacts } from './helpers/durable-reader.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

function userMessage(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

/** The seven model-facing Team tool names and the member-context source kind. */
const TEAM_TOOL_NAMES = ['team_attention', 'team_dm', 'team_inbox', 'team_message', 'team_task', 'team_thread', 'team_view'] as const
const MEMBER_CONTEXT_KIND = 'contexera-agent-team-member-context'

type Boot = Awaited<ReturnType<typeof bootMemberHarness>>

/** Create one Project + enabled team-member and return its idle agent + session id. */
async function addIdleMember(boot: Boot, handle: string) {
  const project = await boot.ctx.agentTeam.createProject({
    requestId: requestId(`${handle}-project`), workspaceId: boot.workspaceId, name: `N04 ${handle}`, description: 'lifecycle',
  })
  const member = await boot.ctx.agentTeam.addMember({
    requestId: requestId(`${handle}-member`), workspaceId: boot.workspaceId, handle, description: 'n04',
    presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const sessionId = originSessionFor(boot.ctx.agentTeam, member.status.member)
  const agent = await waitFor(() => boot.ctx.agents.get(sessionId))
  await agent.whenIdle()
  return { agent, sessionId, memberId: member.status.member.memberId, projectRef: project.project.projectRef }
}

/**
 * Install a real content tool on one plain public Agent's own scope (the same
 * `defineContentToolFixture` carrier N03 reuses). A plain non-preset Agent is
 * the only place a real tool can be driven, since the team-member preset surfaces
 * only non-blocking Team tools.
 */
function installEchoTool(agent: Agent) {
  let calls = 0
  const dispose = agent.ctx.tools.register(defineContentToolFixture({
    name: 'echo_tool', description: 'echoes its input', parameters: {},
    execute: async () => { calls += 1; return [{ type: 'text', text: 'echo_tool done' }] },
  }))
  return { dispose, calls: () => calls }
}

describe('N04 L01 — exact same-id generation across a real unload + reopen', () => {
  it('replaces the exact Agent/Session objects, re-establishes the preset, rejects the stale reference, and the new instance completes its own work on the same durable id', async () => {
    const adapter1 = new ScriptedAdapter()
    const boot1 = await bootMemberHarness(adapter1, 'jsonl', undefined, false, 'sqlite')
    // The durable medium lives under `root`; a fiber-only dispose keeps it on disk.
    const root = boot1.root

    const { agent: oldAgent, sessionId } = await addIdleMember(boot1, 'gen-worker')
    const oldSession = oldAgent.session

    // Real completed work on the old generation: the durable Session gains a real
    // user/message and assistant turn that a later resume must carry forward.
    adapter1.enqueue(textResponse('old generation done'))
    oldAgent.followup(userMessage('L01 old generation work'))
    await oldAgent.whenIdle()
    expect(JSON.stringify(adapter1.requests)).toContain('L01 old generation work')

    // The old agent is the exact live object registered on this owner.
    expect(boot1.ctx.agents.get(sessionId)).toBe(oldAgent)

    // REAL unload: dispose the whole owning fiber (the real Loader root). The
    // durable medium stays on disk; only the live objects are torn down, so the
    // owner's `agents` service (and the exact object it held) is unregistered.
    await boot1.ctx.fiber.dispose()
    let agentsGone = false
    try { agentsGone = boot1.ctx.get('agents') === undefined } catch { agentsGone = true }
    expect(agentsGone).toBe(true)

    // REAL reload from the same durable root. The Team composition re-activates
    // the enabled member, resuming its persisted Session into a NEW exact agent.
    const adapter2 = new ScriptedAdapter()
    const boot2 = await bootMemberHarness(adapter2, 'jsonl', { root }, false, 'sqlite')
    cleanups.push(() => boot2.dispose())
    const newAgent = await waitFor(() => boot2.ctx.agents.get(sessionId))

    // Exact objects replaced; the id is preserved as a value only.
    expect(newAgent).not.toBe(oldAgent)
    expect(newAgent.session).not.toBe(oldSession)
    expect(newAgent.session.id).toBe(oldSession.id)
    // The preset is re-established on the fresh agent scope.
    expect(boot2.presets.composedPreset(newAgent.ctx)).toBe('team-member')

    // The resumed Session still carries the old generation's real work.
    expect(JSON.stringify(newAgent.session.ownEvents())).toContain('L01 old generation work')

    // The new instance runs its OWN legitimate work for real on the same id.
    await newAgent.whenIdle()
    adapter2.enqueue(textResponse('new generation done'))
    newAgent.followup(userMessage('L01 new generation work'))
    await newAgent.whenIdle()
    expect(JSON.stringify(adapter2.requests)).toContain('L01 new generation work')

    // The stale old reference is rejected: driving it never reaches the new
    // adapter or the new Session.
    try { oldAgent.followup(userMessage('L01 stale old ref')) } catch { /* disposed handle: rejecting is the contract */ }
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(JSON.stringify(adapter2.requests)).not.toContain('L01 stale old ref')
    expect(JSON.stringify(newAgent.session.ownEvents())).not.toContain('L01 stale old ref')
  })
})

describe('N04 L03 — full unload releases unsettled waits and settles an admitted effect', () => {
  it('aborts a held maintenance wait on a real unload, releases it, and delivers nothing after the old barrier is removed', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
    cleanups.push(() => boot.dispose())
    const { agent } = await addIdleMember(boot, 'l03-wait')

    const wait = startHoldableMaintenance(agent)
    await wait.started
    expect(wait.signal?.aborted).toBe(false)
    // Maintenance holds the TRUE idle phase (status stays idle), so new work waits.
    expect(agent.status).toBe('idle')

    // Real unload begins: NO new admission is accepted, and the unsettled
    // maintenance wait is released by the abort rather than pinning dispose.
    await boot.ctx.fiber.dispose()
    const settled = await wait.settled
    expect(wait.wasAborted()).toBe(true)
    expect(settled.ok).toBe(false)

    // A post-unload candidate is rejected (inert handle), and releasing the old
    // barrier afterwards produces zero new Adapter input.
    try { agent.followup(userMessage('l03 post-unload candidate')) } catch { /* disposed: rejection is the contract */ }
    wait.release()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(adapter.requests.length).toBe(0)
  })

  it('settles an admitted in-flight model request on a real unload, and a later gate release delivers nothing', async () => {
    const adapter = new GatedAdapter(1)
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
    cleanups.push(() => boot.dispose())
    const { agent } = await addIdleMember(boot, 'l03-effect')

    // A real turn whose model request the gate holds: this effect is ADMITTED
    // (the Adapter was entered), not merely queued.
    adapter.enqueue(textResponse('late effect done'))
    agent.followup(userMessage('l03 admitted effect'))
    await adapter.started.promise
    expect(agent.status).toBe('running')
    expect(adapter.requests.length).toBe(1)

    // Real unload while the effect is held: dispose must complete, so the held
    // request settles (the adapter honours the abort) instead of hanging.
    await boot.ctx.fiber.dispose()
    // The old barrier releases afterwards; the already-settled request produces
    // no additional Adapter input.
    adapter.release.resolve()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(adapter.requests.length).toBe(1)
  })

  it('releases a cancel-requested but still-unsettled lifecycle wait on unload, bounded and delivering nothing', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
    cleanups.push(() => boot.dispose())
    const { agent } = await addIdleMember(boot, 'l03-cancel')

    const wait = startHoldableMaintenance(agent)
    await wait.started
    // Register the completion observer BEFORE the cancel so an already-resolved
    // promise cannot hide behind an unrun microtask.
    let settledNow = false
    void wait.settled.then(() => { settledNow = true })
    // Request a real cancel; the wait's task signal aborts. No await here, so at
    // the instant the unload begins the wait is genuinely still unsettled.
    agent.cancel({ kind: 'user' })
    expect(settledNow).toBe(false)
    // Real unload must settle that still-unsettled wait to completion (bounded
    // disposer), not leave it pinning dispose — and it delivers nothing.
    await boot.ctx.fiber.dispose()
    const settled = await wait.settled
    expect(settledNow).toBe(true)
    expect(wait.wasAborted()).toBe(true)
    expect(settled.ok).toBe(false)
    expect(adapter.requests.length).toBe(0)
  })
})

describe('N04 L02 — a real reload carries three late windows without touching the wrong generation', () => {
  it('a parked completed turn/end callback, an armed owned timer, and a barrier-held async re-verification all go inert after a real unload + reopen, while the new generation works', async () => {
    const adapter1 = new ScriptedAdapter()
    const boot1 = await bootMemberHarness(adapter1, 'jsonl', undefined, false, 'sqlite')
    const root = boot1.root
    const { agent: oldAgent, sessionId } = await addIdleMember(boot1, 'l02-worker')

    // (a) OBSERVED-BUT-UNPROCESSED completed turn/end callback: an async listener
    // sees the old generation's completed turn/end, then parks on a gate before
    // doing anything with it — the observed-but-unprocessed window.
    const gateA = Promise.withResolvers<void>()
    let observedCompletedTurnEnd = false
    const offA = boot1.ctx.on('session/event', (session, event) => {
      if (session !== oldAgent.session || event.type !== 'turn/end') return
      if ((event.data as { reason?: { kind?: string } }).reason?.kind !== 'completed') return
      observedCompletedTurnEnd = true
      void gateA.promise.then(() => { try { oldAgent.followup(userMessage('L02 late turn-end delivery')) } catch { /* disposed: rejection is the contract */ } })
    })
    adapter1.enqueue(textResponse('l02 completed turn'))
    oldAgent.followup(userMessage('L02 completed work'))
    await oldAgent.whenIdle()
    expect(observedCompletedTurnEnd).toBe(true)
    offA()

    // (c) STARTED-BUT-BARRIER-NOT-RELEASED async re-verification: a real
    // maintenance job that has started holding the idle phase but whose own
    // re-verification barrier is not released. On release it would try to
    // deliver a late batch; after the swap that must not reach anything.
    const reverifyGate = Promise.withResolvers<void>()
    let reverifyStarted = false
    const reverifyDone = oldAgent.runMaintenance(async (signal) => {
      reverifyStarted = true
      await Promise.race([
        reverifyGate.promise,
        new Promise<void>(resolve => { if (signal.aborted) { resolve(); return } signal.addEventListener('abort', () => resolve(), { once: true }) }),
      ])
      if (signal.aborted) throw new Error('aborted')
      try { oldAgent.followup(userMessage('L02 late reverify delivery')) } catch { /* disposed */ }
    }).catch(() => { /* aborted on unload */ })
    await until(() => (reverifyStarted ? true : undefined))
    expect(oldAgent.status).toBe('idle')

    // (b) ARMED OWNED TIMER: a timer effect owned by the old context that would
    // fire a late delivery unless disposal clears it first.
    let timerFired = false
    boot1.ctx.effect(() => {
      const timer = setTimeout(() => { timerFired = true; try { oldAgent.followup(userMessage('L02 late timer delivery')) } catch { /* disposed */ } }, 40)
      return () => clearTimeout(timer)
    })

    const adapter1Before = adapter1.requests.length

    // REAL unload: fiber-only dispose keeps the durable medium on disk.
    await boot1.ctx.fiber.dispose()

    // REAL reload from the same durable root: the Team composition re-activates
    // the member into a NEW exact Agent/Session for the same durable id.
    const adapter2 = new ScriptedAdapter()
    const boot2 = await bootMemberHarness(adapter2, 'jsonl', { root }, false, 'sqlite')
    cleanups.push(() => boot2.dispose())
    const newAgent = await waitFor(() => boot2.ctx.agents.get(sessionId))
    expect(newAgent).not.toBe(oldAgent)

    // Fire every late window AFTER the generation has swapped.
    gateA.resolve()
    reverifyGate.resolve()
    await new Promise(resolve => setTimeout(resolve, 120))

    // No old-generation late effect reached the new generation, and the old
    // adapter took no extra work after the swap.
    expect(timerFired).toBe(false)
    await reverifyDone
    expect(adapter1.requests.length).toBe(adapter1Before)
    const lateBodies = ['L02 late turn-end delivery', 'L02 late reverify delivery', 'L02 late timer delivery']
    for (const body of lateBodies) {
      expect(JSON.stringify(adapter2.requests)).not.toContain(body)
      expect(JSON.stringify(newAgent.session.ownEvents())).not.toContain(body)
    }

    // The new generation still carries the OLD generation's legitimate work
    // (same durable Session), and completes its own fresh work for real.
    expect(JSON.stringify(newAgent.session.ownEvents())).toContain('L02 completed work')
    await newAgent.whenIdle()
    adapter2.enqueue(textResponse('l02 new generation done'))
    newAgent.followup(userMessage('L02 new generation work'))
    await newAgent.whenIdle()
    expect(JSON.stringify(adapter2.requests)).toContain('L02 new generation work')
  })
})

describe('N04 L04 — unloading the Team composition keeps the base AgentLoop and leaves an ordinary Session Team-free', () => {
  it('an ordinary Session on the surviving base AgentLoop does real request and tool work both before and after the Team unload, with no Team tool or prompt residue', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
    cleanups.push(() => boot.dispose())
    // A plain ordinary Agent on the base loop, no Team preset, with a real tool
    // registered on its own scope (the same `defineContentToolFixture` carrier N03 uses).
    const plain = await boot.ctx.agents.create({ sessionId: SessionId('n04-ordinary'), agentOptions: { provider: 'mock', model: 'mock' } })
    const agent = plain.agent
    const tool = installEchoTool(agent)

    // BEFORE the Team unload: a real tool turn on the same Context / ordinary Session.
    adapter.enqueue(toolCallResponse('before-call', 'echo_tool', {}))
    adapter.enqueue(textResponse('before tool turn done'))
    agent.followup(userMessage('before tool work'))
    await agent.whenIdle()
    expect(tool.calls()).toBe(1)
    const beforeRequest = JSON.stringify(adapter.requests.at(-1))
    // The ACTUAL request carries the real tool and user body, and NONE of the
    // Team tools or Member context.
    expect(beforeRequest).toContain('echo_tool')
    expect(beforeRequest).toContain('before tool work')
    for (const name of TEAM_TOOL_NAMES) expect(beforeRequest).not.toContain(name)
    expect(beforeRequest).not.toContain(MEMBER_CONTEXT_KIND)

    // Unload ONLY the Team composition: the base AgentLoop keeps running.
    await boot.teamFiber.dispose()
    expect(boot.ctx.get('agentTeam')).toBeUndefined()
    expect(boot.ctx.get('agents')).toBeDefined()
    expect(boot.ctx.get('sessions')).toBeDefined()

    // The SAME ordinary Session still does real tool work AFTER the unload.
    adapter.enqueue(toolCallResponse('after-call', 'echo_tool', {}))
    adapter.enqueue(textResponse('after tool turn done'))
    agent.followup(userMessage('after tool work'))
    await agent.whenIdle()
    expect(tool.calls()).toBe(2)
    const afterRequest = JSON.stringify(adapter.requests.at(-1))
    expect(afterRequest).toContain('echo_tool')
    expect(afterRequest).toContain('after tool work')
    for (const name of TEAM_TOOL_NAMES) expect(afterRequest).not.toContain(name)
    expect(afterRequest).not.toContain(MEMBER_CONTEXT_KIND)
    // No Team preset is composed onto the ordinary Session in either phase.
    expect(boot.presets.composedPreset(agent.ctx)).toBeUndefined()
  })
})

describe('N04 L05 — recovery consumes only trusted durable evidence, then continues from it', () => {
  it('reads a queued notice as trusted durable pending before unload, and resume re-derives it from the ledger, not from the discarded projection or old in-memory state', async () => {
    const adapter = new GatedAdapter(1)
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const root = boot.root
    const barrier = await drivePendingBarrier(boot, adapter, 'l05a', 'l05a target body')
    // The LIVE old process held the notice as pending next-step input.
    expect(barrier.livePending).toBe(true)
    expect(barrier.liveUserMessage).toBe(false)

    // 1) Recovery read of the ORIGINAL medium + public projection BEFORE unload:
    // the durable `agent/inbox/spliced` insert really is pending and not admitted.
    const coldBefore = await coldObserve(boot, barrier.sessionId, barrier.targetMessageRef, barrier.noticeId)
    expect(coldBefore.ledgerValid).toBe(true)
    expect(coldBefore.ledgerAnchorRefs).toContain(barrier.targetMessageRef)
    expect(coldBefore.coldInboxPending).toBe(true)
    expect(coldBefore.coldUserMessage).toBe(false)
    expect(coldBefore.coldNoticeId).toBe(barrier.noticeId)

    // 2) Clean unload aborts the in-flight turn; the queued next-step splice is
    // dropped from the projection, so a projection-only cold read now shows no pending.
    await boot.ctx.fiber.dispose()
    const coldAfter = await coldObserve(boot, barrier.sessionId, barrier.targetMessageRef, barrier.noticeId)
    expect(coldAfter.coldInboxPending).toBe(false)
    expect(coldAfter.coldUserMessage).toBe(false)
    // The durable log exactly as the OLD process left it: the cut recovery appends after.
    const preResume = await readSession(join(root, 'sessions'), barrier.sessionId as never)
    const preResumeEvents = preResume.events.length
    await preResume.dispose()

    // 3) Trusted CONTINUATION: resume from the same medium. Recovery re-derives
    // the durable ledger unread from the original ledger — NOT the discarded
    // projection or any old in-memory copy. §18: the unload aborted an in-flight
    // request that had already reached the adapter, so its outcome is unprovable
    // and the Member's new normal stops instead of resuming over it. The
    // pre-M05 expectation here was "re-delivery reaches the model"; that
    // resume-and-send layer is what §18.3 voids, while the ledger unread, the new
    // notice identity and the debt re-derivation below are the layers that stand.
    const adapter2 = new ScriptedAdapter()
    adapter2.enqueue(textResponse('l05a recovered turn'))
    adapter2.enqueue(textResponse('l05a recovered turn 2'))
    const boot2 = await bootMemberHarness(adapter2, 'jsonl', { root }, false, 'sqlite')
    cleanups.push(() => boot2.dispose())
    const resumed = await waitFor(() => boot2.ctx.agents.get(barrier.sessionId as never))
    await resumed.whenIdle()
    // The route admission is still stopped: no model call carries the target body.
    expect(JSON.stringify(adapter2.requests)).not.toContain('l05a target body')
    expect(adapter2.requests).toHaveLength(0)
    const l05aMember = boot2.ctx.agentTeam.members().find(status => originSessionFor(boot2.ctx.agentTeam, status.member) === (barrier.sessionId as never))
    expect(l05aMember).toBeDefined()
    expect(boot2.ctx.agentTeam.memberModelTarget({ memberId: l05aMember!.member.memberId, workspaceId: boot2.workspaceId }).application.kind).toBe('paused')
    // Recovery really appended: the resumed log is longer than the old prefix.
    const resumedEvents = resumed.session.ownEvents() as unknown as Array<{ type: string; data: Record<string, unknown> }>
    expect(resumedEvents.length).toBeGreaterThan(preResumeEvents)

    // Distinguish a genuinely NEW recovered notice from a replay of the old
    // insertion. Classify every notice bound to this ledger fact by how it exists:
    // queued input (`agent/inbox/spliced`) versus admitted model input (`user/message`).
    const factRef = barrier.targetMessageRef
    const refsOf = (source: { teamFacts?: { messages?: ReadonlyArray<{ messageRef: string }> } } | undefined): string[] =>
      (source?.teamFacts?.messages ?? []).map(message => message.messageRef)
    const oldId = String(barrier.noticeId)
    const classify = (events: ReadonlyArray<{ type: string; data: Record<string, unknown> }>): { admitted: string[]; spliced: string[] } => {
      const admitted: string[] = []
      const spliced: string[] = []
      for (const event of events) {
        if (event.type === 'user/message') {
          const data = event.data as { id?: string; source?: { form?: string; teamFacts?: { messages?: ReadonlyArray<{ messageRef: string }> } } }
          if (data.source?.form === 'notice' && refsOf(data.source).includes(factRef)) admitted.push(String(data.id))
        } else if (event.type === 'agent/inbox/spliced') {
          for (const message of (event.data as { inserted?: ReadonlyArray<{ id?: string; source?: { form?: string; teamFacts?: { messages?: ReadonlyArray<{ messageRef: string }> } } }> }).inserted ?? []) {
            if (message.source?.form === 'notice' && refsOf(message.source).includes(factRef)) spliced.push(String(message.id))
          }
        }
      }
      return { admitted, spliced }
    }
    // Whole history: the old queued insertion is still there as history only, and
    // never became model input.
    const wholeHistory = classify(resumedEvents)
    expect(wholeHistory.spliced).toContain(oldId)
    expect(wholeHistory.admitted.includes(oldId)).toBe(false)
    // The old splice really is inherited (before the cut), so a re-insertion would
    // land in the suffix below rather than hide inside the inherited history.
    expect(classify(resumedEvents.slice(0, preResumeEvents)).spliced).toContain(oldId)
    // The RECOVERY-NEW suffix — what this generation itself appended — must not
    // re-insert the old id, and must not admit it either. A re-insertion would land
    // here even though the inherited history also carries the old id, so this is
    // the bounded claim, not a whole-history scan.
    const recovery = classify(resumedEvents.slice(preResumeEvents))
    expect(recovery.spliced).not.toContain(oldId)
    expect(recovery.admitted.includes(oldId)).toBe(false)
    // What recovery DOES add is a genuinely NEW notice bound to the same ledger
    // fact: the debt is re-derived as queued input under a new identity, and it
    // stays queued — the route admission stops before any model call, so nothing
    // is admitted on the strength of an unprovable cancelled request.
    const newSpliced = recovery.spliced.filter(id => id !== oldId)
    expect(newSpliced.length).toBeGreaterThanOrEqual(1)
    expect(recovery.admitted).toHaveLength(0)
  })

  it('a notice the old process actually admitted is recovered as an admitted user message (not re-listed pending) and carried forward on resume', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const root = boot.root
    const { agent, sessionId, projectRef } = await addIdleMember(boot, 'l05-admit')
    // An idle Member really processes the mention: the notice is admitted into a
    // real turn (user/message) before the turn completes.
    adapter.enqueue(textResponse('l05 admitted turn done'))
    const thread = await boot.ctx.agentTeam.startThread({ requestId: requestId('l05-admit-thread'), workspaceId: boot.workspaceId, projectRef, kind: 'discussion', body: '@l05-admit l05 admitted target body' })
    await agent.whenIdle()
    const liveEvents = agent.session.ownEvents() as unknown as Array<{ type: string; data: Record<string, unknown> }>
    const noticeId = noticeIdForRef(liveEvents, thread.message.messageRef)
    expect(noticeId).toBeDefined()
    expect(hasUserMessage(liveEvents, noticeId!)).toBe(true)

    // Clean unload then a fresh durable recovery read using the REAL notice id:
    // the original projection recognises admission and does not re-list pending.
    await boot.ctx.fiber.dispose()
    const cold = await coldObserve(boot, String(sessionId), thread.message.messageRef, noticeId)
    expect(cold.coldNoticeId).toBe(noticeId)
    expect(cold.coldUserMessage).toBe(true)
    expect(cold.coldInboxPending).toBe(false)

    // Trusted continuation: resuming carries the admitted notice forward, and the
    // Member keeps working from that trusted history.
    const adapter2 = new ScriptedAdapter()
    const boot2 = await bootMemberHarness(adapter2, 'jsonl', { root }, false, 'sqlite')
    cleanups.push(() => boot2.dispose())
    const resumed = await waitFor(() => boot2.ctx.agents.get(sessionId))
    expect(JSON.stringify(resumed.session.ownEvents())).toContain('l05 admitted target body')
    // The SAME admitted notice id is carried forward as a user/message (not re-listed pending).
    expect(hasUserMessage(resumed.session.ownEvents() as unknown as Array<{ type: string; data: Record<string, unknown> }>, noticeId!)).toBe(true)
    adapter2.enqueue(textResponse('l05 continuation done'))
    resumed.followup(userMessage('L05 admitted continuation work'))
    await resumed.whenIdle()
    expect(JSON.stringify(adapter2.requests)).toContain('L05 admitted continuation work')
  })
})

describe('N04 L06 — a single Member fault is isolated to that Member', () => {
  it('a corrupt Session for one Member fails only that Member, whose real Team unread fact stays unread while its activation diagnostic is current runtime state, and the other Member keeps working', async () => {
    const adapter1 = new GatedAdapter(1)
    const boot1 = await bootMemberHarness(adapter1, 'jsonl', undefined, false, 'sqlite')
    const root = boot1.root
    // Broken Member A: a real Team mention parked as an UNREAD pending notice (busy
    // Member), so it owns a genuine unread fact before the fault.
    const broken = await drivePendingBarrier(boot1, adapter1, 'l06debt', 'l06 debt target body')
    expect(broken.livePending).toBe(true)
    const healthy = await addIdleMember(boot1, 'l06-healthy')
    // The healthy Member has real durable work before the fault (flushed to disk).
    adapter1.enqueue(textResponse('healthy prior work'))
    healthy.agent.followup(userMessage('L06 healthy prior work'))
    await healthy.agent.whenIdle()
    await boot1.ctx.sessions.flush(healthy.agent.session)

    // Before the fault: the notice is a real queued Session input AND A really owes
    // an unread Team fact in the original ledger. Two mechanisms, kept separate:
    // the Session projection's pending input is not the Team unread. Record the Team
    // unread set the ORIGINAL ledger itself re-derives for A — the direct measure of
    // the debt.
    const coldBefore = await coldObserve(boot1, broken.sessionId, broken.targetMessageRef, broken.noticeId)
    expect(coldBefore.committedSplicePending).toBe(true)
    expect(coldBefore.coldInboxPending).toBe(true)
    expect(coldBefore.ledgerAnchorRefs).toContain(broken.targetMessageRef)
    const ledgerBefore = await readLedger(boot1.ledgerSqlitePath!)
    const brokenUnreadBefore = unreadThreadFacts(ledgerBefore.ledger, broken.memberId)
    const brokenFactThreadRef = threadRefForAnchor(ledgerBefore.operations, broken.targetMessageRef)
    await ledgerBefore.dispose()
    expect(brokenFactThreadRef).toBeDefined()
    expect(brokenUnreadBefore.some(entry => entry.threadRef === brokenFactThreadRef)).toBe(true)

    await boot1.ctx.fiber.dispose()

    // Corrupt ONLY A's Session artifact on the durable medium.
    async function walk(dir: string): Promise<string[]> {
      const out: string[] = []
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) out.push(...await walk(path))
        else out.push(path)
      }
      return out
    }
    const sessionFiles = await walk(join(root, 'sessions'))
    const brokenFile = sessionFiles.find(path => path.includes(String(broken.sessionId)) && path.endsWith('.zstd'))
    expect(brokenFile).toBeDefined()
    await writeFile(brokenFile!, Buffer.from('L06 deliberately corrupt, unreadable session artifact'))

    // REAL reload over the same root: boot must survive one Member's fault.
    const adapter2 = new ScriptedAdapter()
    const boot2 = await bootMemberHarness(adapter2, 'jsonl', { root }, false, 'sqlite')
    cleanups.push(() => boot2.dispose())
    expect(boot2.ctx.get('agentTeam')).toBeDefined()

    // The HEALTHY Member re-activates normally and completes real work.
    const healthyAgent = await waitFor(() => boot2.ctx.agents.get(healthy.sessionId))
    await healthyAgent.whenIdle()
    adapter2.enqueue(textResponse('healthy resumed work'))
    healthyAgent.followup(userMessage('L06 healthy resumed work'))
    await healthyAgent.whenIdle()
    expect(JSON.stringify(adapter2.requests)).toContain('L06 healthy resumed work')

    // The BROKEN Member is not activated; its fault is bounded (did not throw out
    // of boot) and surfaces as a public activation diagnostic — current Host
    // runtime state re-derived from the failure, not a persisted ledger operation.
    expect(boot2.ctx.agents.get(broken.sessionId as never)).toBeUndefined()
    const brokenStatus = boot2.ctx.agentTeam.members().find(status => String(status.member.memberId) === String(broken.memberId))
    expect(brokenStatus).toBeDefined()
    expect(brokenStatus!.availability).toBe('unavailable')
    expect(['activation', 'session-unreadable', 'session-refused']).toContain(brokenStatus!.diagnostic?.class)

    // DEBT retained, measured directly: the SAME Member's Team unread set, as the
    // ORIGINAL ledger re-derives it through the shipped notification snapshot, is
    // unchanged by the fault — the failed activation consumed no unread fact. (The
    // Session's projected pending input is a different mechanism and is NOT called
    // Team Inbox unread.)
    const ledgerAfter = await readLedger(boot2.ledgerSqlitePath!)
    try {
      expect(threadAnchorRefs(ledgerAfter.operations)).toContain(broken.targetMessageRef)
      expect(unreadThreadFacts(ledgerAfter.ledger, broken.memberId)).toEqual(brokenUnreadBefore)
    } finally { await ledgerAfter.dispose() }

    // The healthy Member's durable Session is intact and readable; the broken
    // Member's read fails bounded (a real failure, not a silent empty).
    const healthyRead = await readSession(join(boot2.root, 'sessions'), healthy.sessionId as never)
    expect(JSON.stringify(healthyRead.events)).toContain('L06 healthy prior work')
    await healthyRead.dispose()
    await expect(readSession(join(boot2.root, 'sessions'), broken.sessionId as never)).rejects.toBeDefined()
  })

  it('one Member holding an unsettled lifecycle wait does not block another Member from completing real work, and that wait debt is released as cancelled, not fulfilled', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
    cleanups.push(() => boot.dispose())
    const a = await addIdleMember(boot, 'l06wait-a')
    const b = await addIdleMember(boot, 'l06wait-b')

    // A holds an unsettled lifecycle wait (the true idle phase).
    const wait = startHoldableMaintenance(a.agent)
    await wait.started
    expect(a.agent.status).toBe('idle')
    // Register the completion observer at wait start, so it would record a
    // settlement that happens at any point during B's work.
    let aSettled = false
    void wait.settled.then(() => { aSettled = true })

    // While A still holds it, B completes real work for real.
    adapter.enqueue(textResponse('l06 b live done'))
    b.agent.followup(userMessage('L06 b live work'))
    await b.agent.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 0)) // let any microtask settle
    expect(JSON.stringify(adapter.requests)).toContain('L06 b live work')
    // A's wait is still unsettled AFTER B finished — the two Members are independent.
    expect(aSettled).toBe(false)
    expect(a.agent.status).toBe('idle')
    expect(JSON.stringify(b.agent.session.ownEvents())).toContain('L06 b live work')

    // Unload releases A's still-unsettled wait as cancelled (its debt is not
    // covered/fulfilled), while B's completed work stays durable in its Session.
    await boot.ctx.fiber.dispose()
    const settled = await wait.settled
    expect(aSettled).toBe(true)
    expect(wait.wasAborted()).toBe(true)
    expect(settled.ok).toBe(false)
  })
})
