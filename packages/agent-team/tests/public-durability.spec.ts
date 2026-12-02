import { originSessionFor } from './helpers/member-session.ts'
/**
 * 02 公开组装：持久证据区分排队、claim 与输入接纳的隔离可行性验证。
 *
 * Every assertion here is a consequence of the real public composition — the
 * Cordis Loader booting the shipped Agent registry, AgentLoop, a real JSONL
 * Session persistence backend and the team-member preset with a deterministic
 * provider adapter — never of a mocked steer or a static read. Together they
 * prove that the public Session durability surface can express the failure
 * windows a future notification scheduler must reason about:
 *
 *   - an `agent/inbox/spliced` record is a durable *queue*, not a model admission;
 *   - a message claimed from that queue but rejected at `agent/pre-step` leaves no
 *     `user/message` and no model request — claimed is not admitted;
 *   - only a `user/message` (plus the request input record) is admission to model
 *     input, and admission still proves nothing about remote processing, execution
 *     or Team read;
 *   - `ctx.sessions.flush` returns a boolean that is true only after at least one
 *     durability listener participated and every listener settled; `false` (no
 *     listener) and a rejection are not trusted durable coverage;
 *   - a buffered append / `turn/end` is NOT durable until a successful flush — an
 *     in-process cold read of the stored prefix from a second backend instance sees
 *     exactly what the last successful flush committed. This is a narrow in-process
 *     slice; a genuine process-level hard restart against a durable ledger is not
 *     proven here (the 02 sub-tickets deliver that journey).
 *
 * Evidence ceiling: this is feasibility only. The harness stores the Team ledger
 * in memory, so cross-store ledger durability is exercised by the later
 * claim/commit crash tickets, not here. There is no provider credential, so the
 * deterministic adapter's request log proves in-process request input, never
 * remote model processing. Success here does NOT open the control domain: the full
 * first gate (01–04) must pass independently before any production scheduling work.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import {
  cleanups, realHarness, ScriptedAdapter, textResponse, requestId,
} from './helpers/member-harness.ts'

vi.setConfig({ testTimeout: 60_000 })

afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

interface RecordedEvent { readonly type: string; readonly data: Record<string, unknown> }
interface SpliceData {
  readonly target: 'next-step' | 'next-turn'
  readonly start: number
  readonly removedCount?: number
  readonly inserted: ReadonlyArray<{ readonly id: string }>
}

/** A user message the test drives a Member turn with. */
function userMessage(text: string): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

/** Route admission attempts the Team ledger holds as closed by a real settlement. */
function associationCount(test: { readonly ctx: { agentTeam: unknown } }): number {
  const owner = test.ctx.agentTeam as unknown as { requireLedger(): { routeAttemptStates(): ReadonlyMap<string, { readonly status: string }> } }
  return [...owner.requireLedger().routeAttemptStates().values()].filter(view => view.status === 'associated').length
}

/** Boot the shipped public stack over a throwaway tree; return one live Member agent. */
async function bootMember(adapter: ScriptedAdapter): Promise<{
  readonly test: Awaited<ReturnType<typeof realHarness>>
  readonly agent: NonNullable<ReturnType<Context['agents']['get']>>
}> {
  const test = await realHarness(adapter)
  const project = await test.ctx.agentTeam.createProject({
    requestId: requestId('durability-project'), workspaceId: test.workspaceId,
    name: 'Durability', description: 'public durability feasibility',
  })
  const member = await test.ctx.agentTeam.addMember({
    requestId: requestId('durability-member'), workspaceId: test.workspaceId,
    handle: 'worker', description: 'Durability worker', presetId: 'team-member',
    projectRefs: [project.project.projectRef],
  })
  const agent = test.ctx.agents.get(originSessionFor(test.ctx.agentTeam, member.status.member))
  if (agent === undefined) throw new Error('setup failed: member agent did not register')
  return { test, agent }
}

/**
 * Read one Session from a second, in-process JSONL backend instance over the same
 * store root — the artifact the last successful flush committed. This is an
 * in-process cold read of durable storage, not of the live in-memory session
 * object; it is not a process-level hard restart (the 02 sub-tickets deliver that).
 */
async function coldRead(root: string, sessionId: SessionId): Promise<RecordedEvent[]> {
  const ctx = new Context()
  try {
    await ctx.plugin(JsonlSessionPersistence, { root: `${root}/sessions` })
    const persistence = ctx.get('sessionPersistence') as { open: (id: SessionId, access: 'read') => Promise<{ read: () => Promise<{ events: readonly unknown[] }>; close: () => Promise<void> }> }
    const handle = await persistence.open(sessionId, 'read')
    try {
      const result = await handle.read()
      return result.events.map(event => event as RecordedEvent)
    } finally {
      await handle.close()
    }
  } finally {
    await ctx.fiber.dispose()
  }
}

/**
 * Fold the durable `agent/inbox/spliced` records the way the shipped inbox
 * projection does, so a cold read tells us what was *still queued* at that point.
 * Returns the ids left pending and every id that was ever spliced in.
 */
function foldInbox(events: readonly RecordedEvent[]): { readonly pending: Set<string>; readonly everSpliced: Set<string> } {
  const lists: Record<'next-step' | 'next-turn', string[]> = { 'next-step': [], 'next-turn': [] }
  const everSpliced = new Set<string>()
  for (const event of events) {
    if (event.type !== 'agent/inbox/spliced') continue
    const splice = event.data as unknown as SpliceData
    const current = lists[splice.target]
    const next = current.toSpliced(splice.start, splice.removedCount ?? 0, ...splice.inserted.map(message => message.id))
    lists[splice.target] = next
    for (const message of splice.inserted) everSpliced.add(message.id)
  }
  return { pending: new Set([...lists['next-step'], ...lists['next-turn']]), everSpliced }
}

/** Whether a durable `user/message` (admission to model input) carries this message id. */
function admitted(events: readonly RecordedEvent[], messageId: string): boolean {
  return events.some(event => event.type === 'user/message' && (event.data as { id?: string }).id === messageId)
}

describe('02 public durability — queue, claim and admission are three distinct durable stages', () => {
  it('an injected message is a durable queue splice, never a model admission', async () => {
    const adapter = new ScriptedAdapter()
    const { test, agent } = await bootMember(adapter)
    const message = userMessage('pending body marker')

    agent.inject(message)
    expect(agent.status).toBe('idle')
    expect(agent.inbox.nextStep.map(item => item.id)).toContain(message.id)

    // No turn ran, so nothing reached the model and no user/message was appended.
    expect(adapter.requests).toHaveLength(0)
    expect(agent.session.ownEvents().some(event => event.type === 'user/message' && (event.data as { id?: string }).id === message.id)).toBe(false)

    // A successful flush commits the queue splice; a cold read sees the pending
    // body in an `agent/inbox/spliced` insert and still no `user/message`.
    expect(await test.ctx.sessions.flush(agent.session)).toBe(true)
    const stored = await coldRead(test.root, agent.session.id)
    const folded = foldInbox(stored)
    expect(folded.pending.has(message.id)).toBe(true)
    expect(admitted(stored, message.id)).toBe(false)
    expect(JSON.stringify(stored)).toContain('pending body marker')
  })

  it('a claimed message rejected at pre-step leaves the queue and is never admitted', async () => {
    const adapter = new ScriptedAdapter()
    const { test, agent } = await bootMember(adapter)
    const message = userMessage('rejected body marker')

    const claimed: string[] = []
    test.ctx.on('agent/inbox/claimed', ({ agent: subject, message: claimedMessage }) => {
      if (subject === agent) claimed.push(claimedMessage.id)
    })
    const events: string[] = []
    test.ctx.on('session/event', (subject, event) => { if (subject === agent.session) events.push(event.type) })

    // One-shot pre-step reject: the claimed batch is discarded before entering a step.
    let rejected = false
    const off = test.ctx.on('agent/pre-step', async ({ agent: subject }, next) => {
      if (subject !== agent || rejected) return next()
      rejected = true
      return { kind: 'reject' as const }
    })
    agent.followup(message)
    await agent.whenIdle()
    off()

    // Claimed from the queue, but the turn ends `blocked` with no step and no model request.
    expect(claimed).toContain(message.id)
    expect(adapter.requests).toHaveLength(0)
    expect(events).toContain('turn/start')
    expect(events).not.toContain('step/start')
    const own = agent.session.ownEvents()
    expect(admitted(own as unknown as RecordedEvent[], message.id)).toBe(false)
    const turnEnd = own.find(event => event.type === 'turn/end')
    expect((turnEnd!.data as { reason?: { kind?: string } }).reason?.kind).toBe('blocked')

    // Cold read: the message was spliced in then dropped; it is neither queued nor admitted.
    expect(await test.ctx.sessions.flush(agent.session)).toBe(true)
    const stored = await coldRead(test.root, agent.session.id)
    const folded = foldInbox(stored)
    expect(folded.everSpliced.has(message.id)).toBe(true)
    expect(folded.pending.has(message.id)).toBe(false)
    expect(admitted(stored, message.id)).toBe(false)
  })

  it('an admitted message is user/message plus request input — never remote processing, execution or read', async () => {
    const adapter = new ScriptedAdapter()
    const { test, agent } = await bootMember(adapter)
    const message = userMessage('admitted body marker')

    adapter.enqueue(textResponse('Acknowledged.'))
    agent.followup(message)
    await agent.whenIdle()

    // Admission: a durable user/message carrying the exact id, and the request the
    // deterministic adapter actually received contains the body.
    const own = agent.session.ownEvents()
    expect(admitted(own as unknown as RecordedEvent[], message.id)).toBe(true)
    expect(adapter.requests).toHaveLength(1)
    expect(JSON.stringify(adapter.requests[0]!.messages)).toContain('admitted body marker')

    // The request metadata events (request/header + request/context) are separate
    // evidence from the user/message admission — request metadata, not the public
    // checkpoint policy's save barrier; the flush below is the durability gate.
    const ownTypes = own.map(event => event.type)
    expect(ownTypes).toContain('request/header')
    expect(ownTypes).toContain('request/context')

    // Evidence ceiling: admission does not report remote processing, execution or a
    // Team read. The only model evidence is the in-process adapter request log; there
    // is no provider-identity event and no read/acknowledgement marker in the Session.
    expect(await test.ctx.sessions.flush(agent.session)).toBe(true)
    const stored = await coldRead(test.root, agent.session.id)
    const storedTypes = stored.map(event => event.type)
    expect(storedTypes).toContain('user/message')
    expect(storedTypes.some(type => type.includes('read') || type.includes('ack'))).toBe(false)
  })
})

describe('02 public durability — ctx.sessions.flush is the trusted coverage boundary', () => {
  it('returns false when no durability listener participates and true when the backend does, and a rejection is not trusted', async () => {
    // A bare SessionStore has no persistence plugin: flush has no participant, so it
    // reports false and there is no durable coverage to trust.
    const bareCtx = new Context()
    cleanups.push(async () => { await bareCtx.fiber.dispose() })
    await bareCtx.plugin(SessionStore)
    const bareSession = bareCtx.sessions.create()
    expect(await bareCtx.sessions.flush(bareSession)).toBe(false)

    // The real backend registers a durability listener: flush returns true and the
    // stored prefix materializes exactly.
    const adapter = new ScriptedAdapter()
    const { test, agent } = await bootMember(adapter)
    adapter.enqueue(textResponse('done'))
    agent.followup(userMessage('flush coverage body'))
    await agent.whenIdle()
    const liveCount = agent.session.ownEvents().length
    let participants = 0
    const offProbe = test.ctx.on('session/flush', () => { participants += 1 })
    expect(await test.ctx.sessions.flush(agent.session)).toBe(true)
    expect(participants).toBe(1)
    offProbe()
    expect((await coldRead(test.root, agent.session.id)).length).toBe(liveCount)

    // A rejecting listener makes flush reject with that exact value: a rejection is
    // not trusted coverage, and removing it restores a clean, trusted flush.
    const boom = new Error('flush listener rejected (test seam)')
    const offThrow = test.ctx.on('session/flush', () => { throw boom })
    await expect(test.ctx.sessions.flush(agent.session)).rejects.toBe(boom)
    offThrow()
    expect(await test.ctx.sessions.flush(agent.session)).toBe(true)
  })

  it('a buffered append and turn/end stay in memory until a successful flush commits them', async () => {
    const adapter = new ScriptedAdapter()
    const { test, agent } = await bootMember(adapter)

    // Turn 1, then flush: the stored prefix equals the committed log.
    adapter.enqueue(textResponse('turn one'))
    agent.followup(userMessage('first turn'))
    await agent.whenIdle()
    expect(await test.ctx.sessions.flush(agent.session)).toBe(true)
    const afterFirst = await coldRead(test.root, agent.session.id)
    expect(afterFirst.length).toBe(agent.session.ownEvents().length)
    expect(afterFirst.filter(event => event.type === 'turn/end')).toHaveLength(1)

    // --- Segment A: a real normal's input IS durable, through its own association
    // chain (settlement verified → real Session flush → ledger association). The
    // old premise "no flush happens before the test asks" no longer holds, so this
    // segment proves the executed normal is committed rather than buffered.
    const second = userMessage('second turn body')
    adapter.enqueue(textResponse('turn two'))
    agent.followup(second)
    await agent.whenIdle()
    await (test.ctx.agentTeam as unknown as { drainRouteWriters(): Promise<void> }).drainRouteWriters()
    const afterSecond = await coldRead(test.root, agent.session.id)
    expect(afterSecond.length).toBe(agent.session.ownEvents().length)
    expect(afterSecond.filter(event => event.type === 'turn/end')).toHaveLength(2)
    expect(admitted(afterSecond, second.id)).toBe(true)
    const associated = associationCount(test)
    expect(associated, 'the executed normal closed its attempt by its own settlement').toBeGreaterThanOrEqual(1)

    // --- Segment B: a controlled uncommitted suffix keeps the exact prefix. The
    // append is real but no gate observes it, so nothing flushes it early; the
    // stored prefix must stay exactly where the last success left it.
    const prefixLength = agent.session.ownEvents().length
    const held = userMessage('held suffix')
    agent.session.append('user/message', held, { surfaceOp: 'append' })
    expect(agent.session.ownEvents().length).toBeGreaterThan(prefixLength)
    const beforeFlush = await coldRead(test.root, agent.session.id)
    expect(beforeFlush.length).toBe(prefixLength)
    expect(beforeFlush.filter(event => event.type === 'turn/end')).toHaveLength(2)
    expect(admitted(beforeFlush, held.id)).toBe(false)

    // A successful flush commits the buffered suffix; the cold read now matches.
    expect(await test.ctx.sessions.flush(agent.session)).toBe(true)
    const afterHeld = await coldRead(test.root, agent.session.id)
    expect(afterHeld.length).toBe(agent.session.ownEvents().length)
    expect(admitted(afterHeld, held.id)).toBe(true)
  })
})
