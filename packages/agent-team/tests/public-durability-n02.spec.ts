/**
 * N02 — 进程故障后的可信持久证据边界（M01–M09 完整矩阵）。
 *
 * This spec exercises the runner-neutral boot directly (NOT the vitest
 * `realHarness` thin wrapper): `bootMemberHarness` + the shared scenario readers
 * are the same Module an ordinary ESM producer uses. Coverage:
 *   - M01  a real Team mention parks at next-step pending; a real writer flushes;
 *          a fresh backend cold-reads both originals (in-process + ordinary ESM).
 *   - M02  real SIGKILL after the barrier: pending is durably recoverable.
 *   - M03  real SIGKILL after a claimed pre-step rejection: durable dequeue+reject.
 *   - M04  real request checkpoint + controlled delayed flush listener: the
 *          Adapter is blocked until release, then starts; prefix durable before kill.
 *   - M05  a public test-owned SessionPersistence ADAPTER over a real JSONL
 *          backend in an INDEPENDENT Context holds a deterministic unsaved tail
 *          (the shipped backend's private 200ms router never sees main live
 *          events). A real SIGKILL leaves the ledger anchor durable while the
 *          Session source for it is absent — a durable anchor is not a durable
 *          source. Proves only this controlled public adapter's fault window.
 *   - M06  ctx.sessions.flush contract (false / delayed / first-failure by
 *          registration / non-Error value preserved / writer+fail+delay in one
 *          flush) AND a real partial write: the adapter durably accepts a
 *          contiguous sub-batch, then a SIGKILL leaves exactly that partial
 *          logical prefix, never a fabricated tail.
 *   - M07  real request checkpoint flush FAILURE blocks the Adapter; actual prefix.
 *   - M08  a live observer process reads the originals while the producer holds.
 *   - M09  real SQLite missing-medium / corrupt-file bounded failures, plus a
 *          source-mismatch negative (a wrong target ref must not fabricate a match).
 *
 * Every hard-exit journey uses a fresh isolated root, a real SIGKILL confirmed
 * via `exit.signal === 'SIGKILL'`, and a fresh recovery process that reads only
 * the public durable mediums (never a producer snapshot or oracle).
 */

import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import SessionStore from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { bootMemberHarness, GatedAdapter, ScriptedAdapter, textResponse, requestId } from './helpers/member-boot.ts'
import { drivePendingSave } from './helpers/n02-scenario.ts'
import { FlushGate } from './helpers/n02-policy.ts'
import { runProducerReport, spawnHoldProducer, spawnSigkillProducer, spawnPolicyProducer, spawnSeamProducer, killWithSigkill, runObserver, releaseAndAwait, boundedWait } from './helpers/n02-spawn.ts'
import { readLedger, readSession } from './helpers/durable-reader.ts'

afterEach(() => { /* boot dispose is awaited inside each test */ })

describe('N02 M01 — current-process pending save + public dual-store cold read', () => {
  it('parks a real Team notice at next-step pending, flushes with a real writer, and cold-reads it via the standard inbox projection', async () => {
    const adapter = new GatedAdapter(1)
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    try {
      const obs = await drivePendingSave(boot, adapter, 'm01')

      // Same-fact identity: ledger anchor and Session notice agree on messageRef.
      expect(obs.noticeId).toBeDefined()
      expect(obs.ledgerAnchorRefs).toContain(obs.targetMessageRef)
      expect(obs.coldNoticeId).toBe(obs.noticeId)

      // Target is genuinely pending: queued, not admitted, no target Adapter request.
      expect(obs.livePending).toBe(true)
      expect(obs.liveUserMessage).toBe(false)
      expect(obs.targetAdapterRequests).toBe(0)
      expect(obs.setupAdapterRequests).toBeGreaterThanOrEqual(1)

      // Real writer participated and the public flush barrier succeeded.
      expect(obs.flushAllTrue).toBe(true)
      expect(obs.flushParticipants).toBeGreaterThanOrEqual(1)

      // Ledger replays and validates; the anchor survives.
      expect(obs.ledgerValid).toBe(true)
      expect(obs.ledgerAnchorRefs).toContain(obs.targetMessageRef)

      // Cold read: the shipped standard projection positively contains the same pending notice.
      expect(obs.committedSplicePending).toBe(true)
      expect(obs.coldInboxPending).toBe(true)
      expect(obs.coldUserMessage).toBe(false)
    } finally {
      await boot.dispose()
    }
  })

  it('repeats M01 in an ordinary Node ESM process (separate boot + public cold read) and reports the same identities', async () => {
    const report = await runProducerReport('m01-esm')
    expect(report.ok).toBe(true)
    expect(typeof report.noticeId).toBe('string')
    expect(report.anchorHasTarget).toBe(true)
    expect(report.livePending).toBe(true)
    expect(report.liveUserMessage).toBe(false)
    expect(report.targetAdapterRequests).toBe(0)
    expect(report.flushAllTrue).toBe(true)
    expect(Number(report.flushParticipants)).toBeGreaterThanOrEqual(1)
    expect(report.ledgerValid).toBe(true)
    expect(report.coldInboxPending).toBe(true)
    expect(report.coldUserMessage).toBe(false)
    expect(report.coldNoticeId).toBe(report.noticeId)
    expect(report.committedSplicePending).toBe(true)
  }, 180_000)

  it('M02 — a real SIGKILL after the save barrier leaves a durably recoverable pending notice', async () => {
    const held = spawnSigkillProducer('m02', 'pending')
    const barrier = await boundedWait(held.report, 120_000, 'm02 barrier')
    try {
      // Pre-kill: a genuine next-step pending, real writer flushed, never admitted.
      expect(barrier.livePending).toBe(true)
      expect(barrier.liveUserMessage).toBe(false)
      expect(barrier.targetAdapterRequests).toBe(0)
      expect(barrier.flushAllTrue).toBe(true)
      // The producer cannot dispose/close/flush; only a real SIGKILL ends it.
      await killWithSigkill(held)
      // A fresh recovery process cold-reads both originals through the public readers.
      const recovery = await runObserver({
        N02_ROOT: String(barrier.root),
        N02_LEDGER: String(barrier.ledgerSqlitePath),
        N02_SESSION: String(barrier.sessionId),
        N02_REF: String(barrier.targetMessageRef),
        N02_NOTICE: String(barrier.noticeId),
      })
      expect(recovery.coldInboxPending).toBe(true) // pending survives a hard kill
      expect(recovery.coldUserMessage).toBe(false) // still never admitted
      expect(recovery.coldNoticeId).toBe(barrier.noticeId)
      expect(recovery.messageRefMatches).toBe(true)
      expect(recovery.everSpliced).toBe(true)
      // No writes leaked in after the barrier: cutoff equals the pre-kill high-water.
      expect(recovery.operationCount).toBe(barrier.liveOperationCount)
      expect(recovery.eventCount).toBe(barrier.liveEventCount)
    } finally {
      if (held.child.exitCode === null && held.child.signalCode === null) held.child.kill('SIGKILL')
      await rm(String(barrier.root), { recursive: true, force: true })
    }
  }, 180_000)

  it('M03 — a real SIGKILL after a claimed pre-step rejection leaves a durably spliced-out, unadmitted notice', async () => {
    const held = spawnSigkillProducer('m03', 'reject')
    const barrier = await boundedWait(held.report, 120_000, 'm03 barrier')
    try {
      // Pre-kill: the notice was really claimed then rejected; turn ended blocked.
      expect(barrier.claimedObserved).toBe(true)
      expect(barrier.liveUserMessage).toBe(false)
      expect(barrier.liveBlockedTurnEnd).toBe(true)
      expect(barrier.flushAllTrue).toBe(true)
      await killWithSigkill(held)
      const recovery = await runObserver({
        N02_ROOT: String(barrier.root),
        N02_LEDGER: String(barrier.ledgerSqlitePath),
        N02_SESSION: String(barrier.sessionId),
        N02_REF: String(barrier.targetMessageRef),
        N02_NOTICE: String(barrier.noticeId),
      })
      expect(recovery.everSpliced).toBe(true) // it was inserted into the queue
      expect(recovery.coldInboxPending).toBe(false) // and durably removed (dequeued)
      expect(recovery.coldUserMessage).toBe(false) // never admitted
      expect(recovery.blockedTurnEnd).toBe(true) // the rejection turn survives
      expect(recovery.coldNoticeId).toBe(barrier.noticeId)
      expect(recovery.operationCount).toBe(barrier.liveOperationCount)
      expect(recovery.eventCount).toBe(barrier.liveEventCount)
    } finally {
      if (held.child.exitCode === null && held.child.signalCode === null) held.child.kill('SIGKILL')
      await rm(String(barrier.root), { recursive: true, force: true })
    }
  }, 180_000)

  it('M04 — the real request checkpoint holds the Adapter behind a delayed flush, then starts it; the prefix is durable before SIGKILL', async () => {
    const held = spawnPolicyProducer('m04', 'm04 admitted target body')
    const report = await boundedWait(held.report, 120_000, 'm04 report')
    try {
      expect(report.mode).toBe('m04')
      // While the controlled flush listener is delayed, the policy has not
      // constructed the downstream Adapter — zero target requests.
      expect(report.adapterDuringStall).toBe(0)
      // After release the Adapter ran and carried the target body.
      expect(Number(report.adapterAfterRelease)).toBeGreaterThanOrEqual(1)
      await killWithSigkill(held)
      const recovery = await runObserver({
        N02_ROOT: String(report.root), N02_LEDGER: String(report.ledgerSqlitePath),
        N02_SESSION: String(report.sessionId), N02_REF: String(report.targetMessageRef), N02_NOTICE: String(report.noticeId),
      })
      // The request prefix (incl. the admitted target body) survived the hard kill.
      expect(recovery.coldUserMessage).toBe(true)
      expect(recovery.coldNoticeId).toBe(report.noticeId)
      expect(recovery.messageRefMatches).toBe(true)
      expect(recovery.operationCount).toBe(report.liveOperationCount)
    } finally {
      if (held.child.exitCode === null && held.child.signalCode === null) held.child.kill('SIGKILL')
      await rm(String(report.root), { recursive: true, force: true })
    }
  }, 180_000)

  it('M07 — a failing request-checkpoint flush blocks the target Adapter before SIGKILL; recovery reports the real prefix', async () => {
    const held = spawnPolicyProducer('m07', 'm07 rejected target body')
    const report = await boundedWait(held.report, 120_000, 'm07 report')
    try {
      expect(report.mode).toBe('m07')
      // The flush rejected, so the downstream Adapter was never constructed.
      expect(report.adapterCalls).toBe(0)
      await killWithSigkill(held)
      const recovery = await runObserver({
        N02_ROOT: String(report.root), N02_LEDGER: String(report.ledgerSqlitePath),
        N02_SESSION: String(report.sessionId), N02_REF: String(report.targetMessageRef), N02_NOTICE: String(report.noticeId),
      })
      // Report the ACTUAL durable prefix (a failed flush is not "zero writes").
      // It is a real non-empty prefix of the live log — never fabricated, never
      // assumed equal to the in-memory tail (the kill may precede the tail's drain).
      expect(typeof recovery.coldUserMessage).toBe('boolean')
      expect(recovery.coldNoticeId).toBe(report.noticeId)
      expect(recovery.operationCount).toBe(report.liveOperationCount)
      expect(Number(recovery.eventCount)).toBeGreaterThan(0)
      expect(Number(recovery.eventCount)).toBeLessThanOrEqual(Number(report.liveEventCount))
    } finally {
      if (held.child.exitCode === null && held.child.signalCode === null) held.child.kill('SIGKILL')
      await rm(String(report.root), { recursive: true, force: true })
    }
  }, 180_000)

  it('M06 — ctx.sessions.flush contract: false without a listener, a delayed listener blocks resolution, and a failure rejects with the exact first-registered value', async () => {
    // (a) A bare store has no durability listener: flush reports false, no coverage.
    const bare = new Context()
    await bare.plugin(SessionStore)
    try {
      expect(await bare.sessions.flush(bare.sessions.create())).toBe(false)
    } finally {
      await bare.fiber.dispose()
    }

    // (b) The real JSONL writer participates: true. A controlled delayed listener
    // keeps the whole flush pending until released; a failure rejects with the
    // first-registered value while the delayed listener still settles (allSettled).
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    try {
      const project = await boot.ctx.agentTeam.createProject({ requestId: requestId('m06-project'), workspaceId: boot.workspaceId, name: 'N02 m06', description: 'flush contract' })
      const member = await boot.ctx.agentTeam.addMember({ requestId: requestId('m06-member'), workspaceId: boot.workspaceId, handle: 'flush-worker', description: 'm06 worker', presetId: 'team-member', projectRefs: [project.project.projectRef] })
      const agent = boot.ctx.agents.get(member.status.member.sessionId)!
      adapter.enqueue(textResponse('done'))
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'm06 body' }], source: { kind: 'user' } }))
      await agent.whenIdle()

      expect(await boot.ctx.sessions.flush(agent.session)).toBe(true)

      const gate = new FlushGate()
      gate.mode = 'stall'
      gate.install(boot.ctx)
      let settled = false
      const delayed = boot.ctx.sessions.flush(agent.session).then(value => { settled = true; return value })
      await new Promise(resolve => { setTimeout(resolve, 30) })
      expect(settled).toBe(false)
      expect(gate.stalledCount).toBeGreaterThanOrEqual(1)
      gate.release()
      expect(await delayed).toBe(true)

      const boomA = new Error('m06 first-registered listener failed')
      const boomB = new Error('m06 second listener failed')
      const offA = boot.ctx.on('session/flush', () => { throw boomA })
      const offB = boot.ctx.on('session/flush', () => { throw boomB })
      await expect(boot.ctx.sessions.flush(agent.session)).rejects.toBe(boomA)
      offA()
      offB()
      expect(await boot.ctx.sessions.flush(agent.session)).toBe(true)

      // (c) A non-Error original value is preserved EXACTLY (never wrapped in an Error).
      const nonError = 'm06 exact non-Error rejection value'
      const offNon = boot.ctx.on('session/flush', () => { throw nonError })
      await expect(boot.ctx.sessions.flush(agent.session)).rejects.toBe(nonError)
      offNon()

      // (d) A failing listener + a still-delayed listener + the REAL writer all
      // participate in ONE flush: while the delay is unresolved the flush does NOT
      // settle even though a rejection already exists; after all settle it rejects
      // the first-registered failure's original value.
      const stallGate = new FlushGate()
      stallGate.mode = 'stall'
      stallGate.install(boot.ctx)
      const firstFail = new Error('m06 first-registered among simultaneous failures')
      const offFirst = boot.ctx.on('session/flush', () => { throw firstFail })
      let settledSimultaneous = false
      const simultaneous = boot.ctx.sessions.flush(agent.session).then(value => { settledSimultaneous = true; return value })
      await new Promise(resolve => { setTimeout(resolve, 30) })
      expect(settledSimultaneous).toBe(false)
      expect(stallGate.stalledCount).toBeGreaterThanOrEqual(1)
      stallGate.release()
      await expect(simultaneous).rejects.toBe(firstFail)
      offFirst()
    } finally {
      await boot.dispose()
    }
  }, 120_000)

  it('M06 — a real partial write: the adapter durably accepts a contiguous sub-batch, then a SIGKILL leaves exactly that partial logical prefix (never a fabricated tail)', async () => {
    const held = spawnSeamProducer('m06', { body: 'm06 partial target body', forward: 3 })
    const barrier = await boundedWait(held.report, 120_000, 'm06 partial report')
    try {
      expect(barrier.mode).toBe('m06')
      expect(barrier.prefixDisk).toBe(barrier.cutoff)
      expect(barrier.forwardTailCount).toBe(3)
      // A real accepted sub-batch: the durable prefix is cutoff + the forwarded
      // sub-batch, strictly less than the live tail.
      expect(barrier.acceptedDisk).toBe(Number(barrier.cutoff) + Number(barrier.forwardTailCount))
      expect(Number(barrier.acceptedDisk)).toBeLessThan(Number(barrier.liveEventCount))
      expect(barrier.gateHolding).toBe(true)
      await killWithSigkill(held)
      const recovery = await runObserver({
        N02_ROOT: String(barrier.root), N02_LEDGER: String(barrier.ledgerSqlitePath),
        N02_SESSION: String(barrier.sessionId), N02_REF: '', N02_NOTICE: '',
      })
      // The durable Session is exactly the accepted partial prefix: a real
      // contiguous prefix, not the full live tail and never a fabricated/repaired
      // record. The ledger still replays every committed operation.
      expect(recovery.eventCount).toBe(barrier.acceptedDisk)
      expect(Number(recovery.eventCount)).toBeGreaterThan(Number(barrier.cutoff))
      expect(recovery.operationCount).toBe(barrier.liveOperationCount)
    } finally {
      if (held.child.exitCode === null && held.child.signalCode === null) held.child.kill('SIGKILL')
      await rm(String(barrier.root), { recursive: true, force: true })
    }
  }, 180_000)

  it('M06 — a real writer that fully writes while another listener fails: the flush rejects, yet a cold read of both original stores shows the full durable data', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    try {
      const project = await boot.ctx.agentTeam.createProject({ requestId: requestId('m06full-project'), workspaceId: boot.workspaceId, name: 'N02 m06full', description: 'full write + listener failure' })
      const member = await boot.ctx.agentTeam.addMember({ requestId: requestId('m06full-member'), workspaceId: boot.workspaceId, handle: 'full-worker', description: 'm06full worker', presetId: 'team-member', projectRefs: [project.project.projectRef] })
      const agent = boot.ctx.agents.get(member.status.member.sessionId)!
      const sessionId = String(agent.session.id)

      adapter.enqueue(textResponse('full done'))
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'm06 full body' }], source: { kind: 'user' } }))
      await agent.whenIdle()
      const liveEventCount = agent.session.ownEvents().length
      const liveOperationCount = [...boot.storageDomain.get('agent_team')!.table('operations').entries()].length

      // The real writer participates in the SAME flush as a different failing
      // listener; the whole flush rejects with that listener's value...
      const listenerFailure = new Error('m06 other listener failed after the real writer wrote')
      const off = boot.ctx.on('session/flush', () => { throw listenerFailure })
      await expect(boot.ctx.sessions.flush(agent.session)).rejects.toBe(listenerFailure)
      off()

      // ...yet a cold read of BOTH original stores proves the real writer fully
      // wrote: the rejection of a sibling listener is NOT a data loss.
      const session = await readSession(join(boot.root, 'sessions'), sessionId as never)
      const sessionCount = session.events.length
      await session.dispose()
      const ledger = await readLedger(boot.ledgerSqlitePath!)
      const operationCount = ledger.operations.length
      ledger.ledger.validate()
      await ledger.dispose()
      expect(sessionCount).toBe(liveEventCount)
      expect(operationCount).toBe(liveOperationCount)
      // A subsequent clean flush still reports true (the real writer participated).
      expect(await boot.ctx.sessions.flush(agent.session)).toBe(true)
    } finally {
      await boot.dispose()
    }
  }, 120_000)

  it('M05 — a public test-owned SessionPersistence adapter over a real JSONL backend holds a deterministic unsaved tail; a real SIGKILL leaves the ledger anchor durable but its Session source absent', async () => {
    const held = spawnSeamProducer('m05', { body: 'm05 real target body' })
    const barrier = await boundedWait(held.report, 120_000, 'm05 report')
    try {
      expect(barrier.mode).toBe('m05')
      // The committed prefix really landed on the original medium.
      expect(barrier.prefixDisk).toBe(barrier.cutoff)
      // The target genuinely ran in the LIVE session: notice admitted + Adapter
      // input + a completed turn, all beyond the prefix.
      expect(barrier.liveUserMessage).toBe(true)
      expect(barrier.liveTurnEnd).toBe(true)
      expect(Number(barrier.targetAdapterRequests)).toBeGreaterThanOrEqual(1)
      expect(Number(barrier.liveEventCount)).toBeGreaterThan(Number(barrier.cutoff))
      // ...yet the underlying medium still holds ONLY the prefix: a deterministic
      // unsaved tail the shipped 200ms router can never see (it is not wired to
      // main events) and the producer cannot flush.
      expect(barrier.underlyingEventCount).toBe(barrier.cutoff)
      expect(barrier.gateHolding).toBe(true)
      // Only a real SIGKILL ends the producer (no dispose/close/final flush).
      await killWithSigkill(held)
      const recovery = await runObserver({
        N02_ROOT: String(barrier.root), N02_LEDGER: String(barrier.ledgerSqlitePath),
        N02_SESSION: String(barrier.sessionId), N02_REF: String(barrier.targetMessageRef), N02_NOTICE: String(barrier.noticeId),
      })
      // The ledger anchor is durable and the anchor count matches the live one...
      expect(recovery.ledgerAnchorRefs).toContain(barrier.targetMessageRef)
      expect(recovery.operationCount).toBe(barrier.liveOperationCount)
      // ...but the Session source for that anchor was in the unsaved tail: it is
      // GONE. A durable ledger anchor does not imply a durable Session source.
      expect(recovery.ledgerAnchorInSession).toBe(false)
      expect(recovery.coldNoticeId).toBeUndefined()
      expect(recovery.coldInboxPending).toBe(false)
      expect(recovery.coldUserMessage).toBe(false)
      // The durable Session is exactly the prefix — never the in-memory tail.
      expect(recovery.eventCount).toBe(barrier.cutoff)
    } finally {
      if (held.child.exitCode === null && held.child.signalCode === null) held.child.kill('SIGKILL')
      await rm(String(barrier.root), { recursive: true, force: true })
    }
  }, 180_000)

  it('M08 — a live observer process reads the originals while the producer holds the gate', async () => {
    const held = spawnHoldProducer('m08')
    const barrier = await boundedWait(held.report, 120_000, 'm08 barrier')
    try {
      const observer = await runObserver({
        N02_ROOT: String(barrier.root),
        N02_LEDGER: String(barrier.ledgerSqlitePath),
        N02_SESSION: String(barrier.sessionId),
        N02_REF: String(barrier.targetMessageRef),
        N02_NOTICE: String(barrier.noticeId),
      })
      // Same original medium, same facts: pending positively projected, not admitted.
      expect(observer.coldInboxPending).toBe(true)
      expect(observer.coldUserMessage).toBe(false)
      expect(observer.coldNoticeId).toBe(barrier.noticeId)
      expect(observer.messageRefMatches).toBe(true)
      // Read cutoff equals the producer's pre-read high-water mark (no new writes leaked in).
      expect(observer.operationCount).toBe(barrier.liveOperationCount)
      expect(observer.eventCount).toBe(barrier.liveEventCount)

      // Source-mismatch negative: a wrong target ref must not fabricate a match —
      // the observer reports the medium's actual identity, never the caller's claim.
      const mismatched = await runObserver({
        N02_ROOT: String(barrier.root),
        N02_LEDGER: String(barrier.ledgerSqlitePath),
        N02_SESSION: String(barrier.sessionId),
        N02_REF: 'message:00000000-0000-0000-0000-000000000000',
        N02_NOTICE: String(barrier.noticeId),
      })
      expect(mismatched.messageRefMatches).toBe(false)
      expect(mismatched.coldNoticeId).toBeUndefined()
    } finally {
      await releaseAndAwait(held)
    }
  }, 180_000)

  it('M09a — a missing original medium is a bounded fail, never a silent empty create', async () => {
    const root = await mkdtemp(join(tmpdir(), 'n02-m09a-'))
    try {
      const missing = join(root, 'dsh-home', 'storages', 'agent_team.sqlite')
      // Covers both "medium absent" and "empty history": a reader must fail loudly
      // instead of silently creating an empty ledger and fabricating a recovery.
      await expect(readLedger(missing)).rejects.toThrow(/does not exist/)
      await expect(access(missing)).rejects.toBeDefined() // must not have been created
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('M09b — a corrupt SQLite file fails with the backend diagnostic, bounded', async () => {
    const root = await mkdtemp(join(tmpdir(), 'n02-m09b-'))
    try {
      const corrupt = join(root, 'dsh-home', 'storages', 'agent_team.sqlite')
      await mkdir(dirname(corrupt), { recursive: true })
      await writeFile(corrupt, Buffer.from('this is definitely not a sqlite database file'))
      await expect(readLedger(corrupt)).rejects.toThrow(/not a database|SQLITE|database/i)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
