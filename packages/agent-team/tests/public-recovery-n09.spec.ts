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
import { ScriptedAdapter, requestId, textResponse } from './helpers/member-boot.ts'
import { realHarness } from './helpers/member-harness.ts'
import { driveAdmittedBarrier } from './helpers/n09-scenario.ts'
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
