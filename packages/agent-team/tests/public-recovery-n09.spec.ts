/**
 * N09 — 跨进程可信恢复：可信 cutoff 内不盲重发，unknown／pending 不假覆盖。
 *
 * Journeys (issue 25 §8, entry `25-admitted-hint-recovery.md`):
 *   - F01  a real ADMITTED notice (mention → delivery → `user/message` →
 *          completed turn → real-writer flush) survives a real SIGKILL; a
 *          fresh recovery process rederives the lane from the trusted Session
 *          prefix, presents nothing for the settled batch, and answers a NEW
 *          external fact with exactly one fresh batch. Covered in-process
 *          (restart + logger evidence) and cross-process (SIGKILL producer →
 *          fresh recovery boot).
 *   - F02  a real PENDING splice survives a real SIGKILL; the fresh process
 *          rederives the same lane without stacking a second notice — the
 *          queued one still rides, no Adapter request is spent on it, and a
 *          new fact replaces it with exactly one fresh notice.
 *
 * Every hard exit is a real SIGKILL confirmed via `exit.signal === 'SIGKILL'`
 * (N02's method); the recovery reads only the public durable mediums.
 */

import { describe, expect, it, vi } from 'vitest'
import AgentTeam from '../src/index.ts'
import { GatedAdapter, ScriptedAdapter, requestId, textResponse } from './helpers/member-boot.ts'
import { realHarness } from './helpers/member-harness.ts'
import { driveAdmittedBarrier, driveClaimRejectBarrier } from './helpers/n09-scenario.ts'
import { spawnScript, killWithSigkill, boundedWait, type SpawnedScript } from './helpers/n02-spawn.ts'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

vi.setConfig({ testTimeout: 180_000 })

const here = dirname(fileURLToPath(import.meta.url))
const producerPath = resolve(here, 'fixtures/n09-producer.ts')
const recoveryPath = resolve(here, 'fixtures/n09-recovery.ts')

interface N09Barrier {
  ok: boolean
  root: string
  ledgerSqlitePath: string | undefined
  projectRef: string
  memberId: string
  sessionId: string
  workspaceId: string
  threadRef: string
  targetMessageRef: string
  noticeId: string | undefined
  liveAdmitted: boolean
  livePending: boolean
  targetAdapterRequests: number
  completedTurnEnd: boolean
  flushAllTrue: boolean
  flushParticipants: number
}

interface N09RecoveryReport {
  ok: boolean
  activated: boolean
  queuedBefore: number
  adapterRequestsBefore: number
  oldBodyRequested: boolean
  newBodyRequested?: boolean
  oldBodyStillQueued?: boolean
  newRequestCount?: number
}

async function runRecovery(env: Record<string, string>): Promise<N09RecoveryReport> {
  const spawned: SpawnedScript = spawnScript(recoveryPath, env)
  const report = await boundedWait(spawned.report, 120_000, 'n09 recovery report')
  const exit = await boundedWait(spawned.exit, 30_000, 'n09 recovery exit')
  if (exit.code !== 0) throw new Error(`recovery exited code=${String(exit.code)} signal=${String(exit.signal)}\nreport: ${JSON.stringify(report)}\nstderr:\n${spawned.stderr()}`)
  return report as unknown as N09RecoveryReport
}

describe('N09 F01 — trusted admitted cutoff stands a restart down', () => {
  it('in-process: the restart rederives the admitted batch from the stored prefix, presents nothing, and a new fact re-arms', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveAdmittedBarrier(test, adapter, 'f01-inproc')
    expect(barrier.liveAdmitted).toBe(true)
    expect(barrier.livePending).toBe(false)
    expect(barrier.completedTurnEnd).toBe(true)
    expect(barrier.flushAllTrue).toBe(true)
    expect(barrier.flushParticipants).toBeGreaterThanOrEqual(1)
    expect(barrier.targetAdapterRequests).toBe(1)

    await test.teamFiber.dispose()
    const info = vi.spyOn(test.ctx.logger, 'info')
    await test.ctx.plugin(AgentTeam)

    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    const lines = info.mock.calls.map(args => String(args[0])).join('\n')
    expect(lines).toContain('notification recovery rederived')
    expect(lines).toContain('timely 1')

    // The settled batch stood the lane down: no notice queued, no model request spent.
    expect(agent.inbox.nextStep).toHaveLength(0)
    expect(agent.inbox.nextTurn).toHaveLength(0)
    expect(adapter.requests).toHaveLength(barrier.targetAdapterRequests)

    // A new external fact re-arms: exactly one fresh request whose fresh
    // notice carries the new fact and folds the admitted mention to an
    // identity line — the trusted cutoff's facts are never re-sent as bodies.
    const before = adapter.requests.length
    const second = await test.ctx.agentTeam.startThread({
      requestId: requestId('f01-new-fact'), workspaceId: test.workspaceId, projectRef: barrier.projectRef as never,
      kind: 'discussion', body: '@recovery-worker a brand-new fact after the trusted cutoff',
    })
    expect(second.kind).toBe('committed')
    await agent.whenIdle()
    const added = adapter.requests.slice(before)
    expect(added).toHaveLength(1)
    const addedJson = JSON.stringify(added)
    expect(addedJson).toContain('a brand-new fact after the trusted cutoff')
    // The resumed history legitimately carries the original notice, so count
    // renderings: the full body line stays exactly once (history), and the
    // newly queued notice folds the admitted mention to an identity line.
    const count = (needle: string): number => addedJson.split(needle).length - 1
    expect(count('Message: @recovery-worker admitted target body')).toBe(1)
    expect(count('already in current context; still unread')).toBe(1)
    info.mockRestore()
  })

  it('cross-process: a real SIGKILL after the settled journey, then a fresh recovery boot re-presents nothing and answers one new fact', async () => {
    const spawned: SpawnedScript = spawnScript(producerPath, { N09_TAG: 'f01-kill' })
    const barrier = await boundedWait(spawned.report, 120_000, 'f01 barrier') as unknown as N09Barrier
    try {
      expect(barrier.ok).toBe(true)
      expect(barrier.liveAdmitted).toBe(true)
      expect(barrier.livePending).toBe(false)
      expect(barrier.completedTurnEnd).toBe(true)
      expect(barrier.flushAllTrue).toBe(true)
      expect(barrier.targetAdapterRequests).toBe(1)
      await killWithSigkill(spawned)

      const recovery = await runRecovery({
        N09_ROOT: barrier.root,
        N09_SESSION: barrier.sessionId,
        N09_PROJECT: barrier.projectRef,
        N09_HANDLE: 'recovery-worker',
        N09_OLD_BODY: 'admitted target body',
        N09_ASSERT: 'new-fact',
      })
      expect(recovery.ok).toBe(true)
      expect(recovery.activated).toBe(true)
      // The settled batch stood down: nothing queued, no model request spent on it.
      expect(recovery.queuedBefore).toBe(0)
      expect(recovery.adapterRequestsBefore).toBe(0)
      expect(recovery.oldBodyRequested).toBe(false)
      // The new fact earned exactly one fresh batch; the old body never returned.
      expect(recovery.newBodyRequested).toBe(true)
      expect(recovery.newRequestCount).toBe(1)
      expect(recovery.oldBodyStillQueued).toBe(false)
    } finally {
      if (spawned.child.exitCode === null && spawned.child.signalCode === null) spawned.child.kill('SIGKILL')
    }
  })
})

describe('N09 F02 — a pending splice rederives without stacking', () => {
  it('cross-process: the queued notice still rides exactly once, no request is spent on it, and a new fact replaces it', async () => {
    const held = spawnScript(resolve(here, 'fixtures/n02-producer-sigkill.ts'), { N02_TAG: 'f02', N02_MODE: 'pending' })
    const barrier = await boundedWait(held.report, 120_000, 'f02 barrier') as unknown as {
      ok: boolean
      root: string
      ledgerSqlitePath: string
      sessionId: string
      projectRef: string
      livePending: boolean
      liveUserMessage: boolean
      targetAdapterRequests: number
      flushAllTrue: boolean
    }
    try {
      expect(barrier.ok).toBe(true)
      expect(barrier.livePending).toBe(true)
      expect(barrier.liveUserMessage).toBe(false)
      expect(barrier.flushAllTrue).toBe(true)
      await killWithSigkill(held)

      const recovery = await runRecovery({
        N09_ROOT: barrier.root,
        N09_SESSION: barrier.sessionId,
        N09_PROJECT: barrier.projectRef,
        N09_HANDLE: 'pending-worker',
        N09_OLD_BODY: 'pending target body',
        N09_ASSERT: 'new-fact',
      })
      expect(recovery.ok).toBe(true)
      // The pending notice survived the kill and still rides: queued exactly
      // once, never presented by the fresh process.
      expect(recovery.queuedBefore).toBe(1)
      expect(recovery.adapterRequestsBefore).toBe(0)
      expect(recovery.oldBodyRequested).toBe(false)
      // The new fact replaced it with exactly one fresh batch; the stale body
      // is neither requested again nor left queued.
      expect(recovery.newBodyRequested).toBe(true)
      expect(recovery.newRequestCount).toBe(1)
      expect(recovery.oldBodyStillQueued).toBe(false)
    } finally {
      if (held.child.exitCode === null && held.child.signalCode === null) held.child.kill('SIGKILL')
    }
  })
})

describe('N09 F05–F08 — three-stage layering, one bounded hint per activation, lane-scoped prompts', () => {
  it('F05: a claimed-never-admitted notice restarts as unadmitted — precise stage diagnostics on both the live turn and the restart', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const warn = vi.spyOn(test.ctx.logger, 'warn')
    const barrier = await driveClaimRejectBarrier(test, 'f05')
    expect(barrier.claimed).toBe(true)
    expect(barrier.liveAdmitted).toBe(false)
    expect(barrier.blockedTurnEnd).toBe(true)
    expect(barrier.flushAllTrue).toBe(true)

    // Live stage: the blocked turn names the claimed-never-admitted window once.
    const liveWarns = warn.mock.calls.map(args => String(args[0])).filter(line => line.includes('never reached request input'))
    expect(liveWarns).toHaveLength(1)
    expect(liveWarns[0]).toContain("ended 'blocked'")
    expect(liveWarns[0]).toContain('the durable facts stay owed and unread')
    warn.mockRestore()

    // Restart stage: the trusted prefix holds the claim without admission, so
    // no coverage is restored — the activation re-presents the facts once.
    await test.teamFiber.dispose()
    const info = vi.spyOn(test.ctx.logger, 'info')
    const restartWarn = vi.spyOn(test.ctx.logger, 'warn')
    let liveFiber = await test.ctx.plugin(AgentTeam)
    const restarted = test.ctx.agents.get(barrier.sessionId as never)!
    await restarted.whenIdle()
    expect(restartWarn.mock.calls.map(String).join('\n')).toContain('claimed-never-admitted Team notice(s)')
    const restartLines = info.mock.calls.map(args => String(args[0])).join('\n')
    expect(restartLines).toContain('Team Inbox notice queued')
    expect(adapter.requests.length).toBe(1) // one bounded re-presentation, one request
    info.mockRestore()
    restartWarn.mockRestore()
    // The turn completed, so the re-presented notice is now admitted: a second
    // restart stands the lane down instead of re-presenting again.
    await liveFiber.dispose()
    const secondInfo = vi.spyOn(test.ctx.logger, 'info')
    liveFiber = await test.ctx.plugin(AgentTeam)
    const third = test.ctx.agents.get(barrier.sessionId as never)!
    await third.whenIdle()
    expect(secondInfo.mock.calls.map(String).join('\n')).toContain('notification recovery rederived')
    expect(adapter.requests.length).toBe(1) // the settled batch does not re-present
    secondInfo.mockRestore()
    await liveFiber.dispose()
  })

  it('F06: one bounded hint per activation — a notification ending never chains into another recovery', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'f06')
    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    expect(adapter.requests.length).toBe(1) // the activation's single bounded hint
    // The turn that consumed the hint ended cleanly: no notification ending
    // may arm or deliver anything further on its own.
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(adapter.requests.length).toBe(1)
    expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn]).toHaveLength(0)
  })

  it('F08: the unknown window\u2019s recovery prompt carries its own lane alone — no ordinary backlog rides the timely hint', async () => {
    const gated = new GatedAdapter(1)
    const test = await realHarness(gated, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'f08', { ordinaryDebt: true })
    expect(barrier.ordinaryThreadRef).toBeDefined()
    await test.teamFiber.dispose()
    const restartInfo = vi.spyOn(test.ctx.logger, 'info')
    await test.ctx.plugin(AgentTeam)
    const queuedLanes = restartInfo.mock.calls.map(args => String(args[0]))
      .filter(line => line.includes('Team Inbox notice queued') && line.includes('cause Member activation'))
      .map(line => /lane '(timely|ordinary)'/.exec(line)?.[1])
    restartInfo.mockRestore()
    // The activation gives each lane its own notice; the timely hint wakes the
    // Member first and the ordinary notice joins the next step boundary.
    expect(queuedLanes).toEqual(['timely', 'ordinary'])
    await gated.started.promise // the restart wake gates at the adapter
    const requestNotices = (gated.requests[0]!.messages as ReadonlyArray<{
      readonly source?: { readonly form?: string; readonly teamFacts?: { readonly lane?: string } }
      readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>
    }>).filter(message => message.source?.form === 'notice' && message.source.teamFacts?.lane !== undefined)
      .map(message => ({ lane: message.source!.teamFacts!.lane!, text: message.content?.map(part => part.text ?? '').join('\n') ?? '' }))
    const timely = requestNotices.find(notice => notice.lane === 'timely')
    expect(timely).toBeDefined()
    expect(timely!.text).toContain('staged reject body')
    // The unknown window's recovery prompt carries its own lane alone: no
    // ordinary route line rides the timely hint. (The route-line marker, not
    // the shared footer wording.)
    expect(timely!.text).not.toContain('· newest at')
    gated.release.resolve()
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    // The ordinary lane arrived as its own notice in the follow-up step.
    const followUp = (gated.requests[1]!.messages as ReadonlyArray<{
      readonly source?: { readonly form?: string; readonly teamFacts?: { readonly lane?: string } }
      readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>
    }>).filter(message => message.source?.form === 'notice' && message.source.teamFacts?.lane === 'ordinary')
      .map(message => message.content?.map(part => part.text ?? '').join('\n') ?? '')
      .join('\n')
    expect(followUp).toContain('· newest at')
    expect(followUp).not.toContain('staged reject body')
  })
})
