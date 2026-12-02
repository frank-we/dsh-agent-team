import { originSessionFor } from './helpers/member-session.ts'
/**
 * 01 公开组装：实际工作收尾与混合队列的隔离可行性验证。
 *
 * These assertions are a consequence of the real public composition — the
 * Cordis Loader booting the shipped Agent registry, AgentLoop, Session store
 * and the team-member preset with a deterministic provider adapter — never of a
 * mocked steer. They prove the public turn boundary a future notification
 * scheduler can rely on: an ordinary "candidate" exists only after a real
 * `session/event: turn/end` with `reason.kind === 'completed'`, the mixed Inbox
 * claim a next-step batch plus one next-turn item, and that the three
 * "self-buffering" delivery verbs drain rather than hold.
 *
 * Success here does NOT open the control domain: the full first gate (01–04)
 * must pass independently before any production scheduling work.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { cleanups, realHarness, ScriptedAdapter, textResponse, toolCallResponse, requestId } from './helpers/member-harness.ts'

vi.setConfig({ testTimeout: 60_000 })

afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

interface RecordedEvent { readonly type: string; readonly data: Record<string, unknown> }

/** Collect this Session's durable events through a real public observer. */
function recordSession(ctx: Context, session: unknown): RecordedEvent[] {
  const events: RecordedEvent[] = []
  ctx.on('session/event', (subject, event) => {
    if (subject !== session) return
    events.push({ type: event.type, data: event.data as Record<string, unknown> })
  })
  return events
}

function reasonKind(event: RecordedEvent): string | undefined {
  return (event.data.reason as { kind?: string } | undefined)?.kind
}

function textOf(message: UserMessage): string {
  return message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
}

/** A user message the test drives a Member turn with. */
function userMessage(text: string): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

/**
 * Boot the shipped public stack (Loader + AgentLoop + Session + team-member
 * preset) over a throwaway tree and return one live Member agent plus the
 * Project it belongs to.
 */
async function bootMember(adapter: ScriptedAdapter): Promise<{ readonly test: Awaited<ReturnType<typeof realHarness>>; readonly agent: NonNullable<ReturnType<Context['agents']['get']>> }> {
  const test = await realHarness(adapter)
  const project = await test.ctx.agentTeam.createProject({
    requestId: requestId('turn-boundary-project'), workspaceId: test.workspaceId,
    name: 'Turn boundary', description: 'public assembly feasibility',
  })
  const member = await test.ctx.agentTeam.addMember({
    requestId: requestId('turn-boundary-member'), workspaceId: test.workspaceId,
    handle: 'worker', description: 'Turn boundary worker', presetId: 'team-member',
    projectRefs: [project.project.projectRef],
  })
  const agent = test.ctx.agents.get(originSessionFor(test.ctx.agentTeam, member.status.member))
  if (agent === undefined) throw new Error('setup failed: member agent did not register')
  return { test, agent }
}

describe('01 public assembly — a real turn completes only at reason.kind=completed turn/end', () => {
  it('records a multi-step tool turn: 2 steps, 1 completed turn/end, one ordinary candidate at the very end', async () => {
    const adapter = new ScriptedAdapter()
    const { test, agent } = await bootMember(adapter)
    const events = recordSession(test.ctx, agent.session)

    // A candidate is exactly a real completed turn/end — nothing else.
    const candidatePositions: number[] = []
    test.ctx.on('session/event', (subject, event) => {
      if (subject !== agent.session) return
      if (event.type === 'turn/end' && (event.data as { reason?: { kind?: string } }).reason?.kind === 'completed') {
        candidatePositions.push(events.length - 1)
      }
    })
    // The serial turn-stopping boundary must never carry a candidate of its own.
    const candidatesAtStopping: number[] = []
    test.ctx.on('agent/turn-stopping', ({ agent: subject }) => {
      if (subject === agent) candidatesAtStopping.push(candidatePositions.length)
    })

    // Two real model steps: a tool call (a harmless team_inbox read), then the closing text.
    adapter.enqueue(toolCallResponse('call-inbox', 'team_inbox', {}))
    adapter.enqueue(textResponse('Finished the multi-step work.'))

    agent.followup(userMessage('Do the multi-step work'))
    await agent.whenIdle()

    const stepEnds = events.filter(event => event.type === 'step/end')
    const turnStarts = events.filter(event => event.type === 'turn/start')
    const turnEnds = events.filter(event => event.type === 'turn/end')

    // Recorded shape: one real turn, two steps, a recorded tool return, two requests.
    expect(turnStarts).toHaveLength(1)
    expect(stepEnds).toHaveLength(2)
    expect(turnEnds).toHaveLength(1)
    expect(turnEnds[0]!.data.reason).toMatchObject({ kind: 'completed' })
    expect(events.some(event => event.type === 'tool/result')).toBe(true)
    expect(adapter.requests).toHaveLength(2)

    // The tool return and every step/end produced no candidate; the turn-stopping
    // boundary produced none either. Exactly one candidate, at the final event.
    expect(candidatesAtStopping.length).toBeGreaterThan(0)
    expect(candidatesAtStopping.every(count => count === 0)).toBe(true)
    expect(candidatePositions).toHaveLength(1)
    expect(candidatePositions[0]).toBe(events.length - 1)
    expect(events.at(-1)!.type).toBe('turn/end')
    expect(reasonKind(events.at(-1)!)).toBe('completed')
  })

  it('a serial turn-stopping hook that steers an extra step yields no candidate until the real completed turn/end', async () => {
    const adapter = new ScriptedAdapter()
    const { test, agent } = await bootMember(adapter)
    const events = recordSession(test.ctx, agent.session)

    const candidatePositions: number[] = []
    test.ctx.on('session/event', (subject, event) => {
      if (subject !== agent.session) return
      if (event.type === 'turn/end' && (event.data as { reason?: { kind?: string } }).reason?.kind === 'completed') {
        candidatePositions.push(events.length - 1)
      }
    })

    // A serial turn-stopping listener injects one more step the first time the
    // turn is about to close — the "/loop pattern" the contract allows.
    const candidatesAtStopping: number[] = []
    let extended = false
    test.ctx.on('agent/turn-stopping', ({ agent: subject }) => {
      if (subject !== agent) return
      candidatesAtStopping.push(candidatePositions.length)
      if (!extended) {
        extended = true
        subject.steer(userMessage('one more thing'))
      }
    })

    adapter.enqueue(textResponse('step one'))
    adapter.enqueue(textResponse('step two'))

    agent.followup(userMessage('go'))
    await agent.whenIdle()

    // Two steps ran inside one turn because of the extension; still one real end.
    expect(adapter.requests).toHaveLength(2)
    expect(events.filter(event => event.type === 'step/end')).toHaveLength(2)
    expect(events.filter(event => event.type === 'turn/start')).toHaveLength(1)
    expect(events.filter(event => event.type === 'turn/end')).toHaveLength(1)
    expect(reasonKind(events.at(-1)!)).toBe('completed')

    // The extension boundary fired twice; neither stopping produced a candidate.
    expect(candidatesAtStopping).toHaveLength(2)
    expect(candidatesAtStopping.every(count => count === 0)).toBe(true)
    expect(candidatePositions).toHaveLength(1)
    expect(candidatePositions[0]).toBe(events.length - 1)
  })
})

describe('01 public assembly — real Inbox mixed claim and non-buffering delivery verbs', () => {
  it('claims a next-step batch plus one next-turn item in a single step, and the three "buffer" verbs drain instead of hold', async () => {
    const adapter = new ScriptedAdapter()
    const { test, agent } = await bootMember(adapter)

    const claimed: Array<{ readonly id: string; readonly turn: number; readonly text: string }> = []
    test.ctx.on('agent/inbox/claimed', ({ agent: subject, message, turn }) => {
      if (subject === agent) claimed.push({ id: message.id, turn, text: textOf(message) })
    })

    // --- 1. mixed claim: an injected next-step item and a queued next-turn item
    //        are taken together by the one step that opens the next turn. ---
    const stepItem = userMessage('injected next-step')
    const turnItem = userMessage('queued next-turn')
    adapter.enqueue(textResponse('mixed done'))
    agent.inject(stepItem)
    agent.followup(turnItem)
    await agent.whenIdle()

    const mixedIds = claimed.map(item => item.id)
    expect(mixedIds).toContain(stepItem.id)
    expect(mixedIds).toContain(turnItem.id)
    // Both landed in one claimed turn and therefore one model request.
    expect(new Set(claimed.map(item => item.turn)).size).toBe(1)
    expect(adapter.requests).toHaveLength(1)
    expect(JSON.stringify(adapter.requests[0]!.messages)).toContain('injected next-step')
    expect(JSON.stringify(adapter.requests[0]!.messages)).toContain('queued next-turn')

    // --- 2. followup cannot serve as a runtime buffer: it wakes a turn at once. ---
    claimed.length = 0
    adapter.enqueue(textResponse('followup drained'))
    const followupItem = userMessage('followup item')
    agent.followup(followupItem)
    expect(agent.status).toBe('running')
    await agent.whenIdle()
    expect(claimed.map(item => item.id)).toContain(followupItem.id)

    // --- 3. inject does not hold privately: parked next-step is claimed by the
    //        next waking turn's mixed batch. ---
    claimed.length = 0
    const injectedItem = userMessage('inject item')
    agent.inject(injectedItem)
    expect(agent.status).toBe('idle')
    expect((agent.inbox.nextStep ?? []).map(message => message.id)).toContain(injectedItem.id)
    adapter.enqueue(textResponse('consumed inject'))
    const trigger = userMessage('trigger')
    agent.followup(trigger)
    await agent.whenIdle()
    expect(claimed.map(item => item.id)).toEqual(expect.arrayContaining([injectedItem.id, trigger.id]))
    expect(JSON.stringify(adapter.requests.at(-1)!.messages)).toContain('inject item')

    // --- 4. send(next-turn, false) does not hold privately: the running driver
    //        drains the parked next-turn item on its next turn. ---
    claimed.length = 0
    const parkedItem = userMessage('send next-turn parked')
    agent.send(parkedItem, 'next-turn', false)
    expect(agent.status).toBe('idle')
    expect((agent.inbox.nextTurn ?? []).map(message => message.id)).toContain(parkedItem.id)
    adapter.enqueue(textResponse('drain parked'))
    adapter.enqueue(textResponse('drain trigger'))
    const trigger2 = userMessage('trigger2')
    agent.followup(trigger2)
    await agent.whenIdle()
    expect(claimed.map(item => item.id)).toContain(parkedItem.id)
    expect(claimed.map(item => item.id)).toContain(trigger2.id)
  })
})

describe('01 public assembly — candidate production separated from async re-verification', () => {
  it('records the candidate inside the observer but releases only on re-verification, and defers when new work preempts', async () => {
    const adapter = new ScriptedAdapter()
    const { test, agent } = await bootMember(adapter)

    // The scheduler shape under test: the turn/end observer only *produces* a
    // candidate synchronously; an independent re-verification decides release.
    // The observer never awaits `whenIdle` (that would block on the very driver
    // still running at this point) — it defers instead.
    let pending = 0
    let released = 0
    let deferred = 0
    let statusAtTurnEnd: string | undefined
    test.ctx.on('session/event', (subject, event) => {
      if (subject !== agent.session) return
      if (event.type !== 'turn/end') return
      if ((event.data as { reason?: { kind?: string } }).reason?.kind !== 'completed') return
      // At this instant the driver is still `running`; the loop returns to idle
      // only after the append unwinds. Awaiting whenIdle here would be required
      // to observe idle from inside the observer — instead we defer.
      statusAtTurnEnd = agent.status
      pending += 1
    })
    const reverify = (): void => {
      if (agent.status !== 'idle' || agent.inbox.nextStep.length > 0 || agent.inbox.nextTurn.length > 0) { deferred += 1; return }
      released += pending
      pending = 0
    }

    // (a) Production and release are separate decisions.
    adapter.enqueue(textResponse('work A'))
    agent.followup(userMessage('work A'))
    await agent.whenIdle()
    expect(pending).toBe(1)
    expect(released).toBe(0)                 // the observer produced, it did not release
    expect(statusAtTurnEnd).toBe('running')  // deferred, never awaited inside the observer
    reverify()
    expect(released).toBe(1)
    expect(pending).toBe(0)

    // (b) New user work started before re-verification defers the candidate.
    adapter.enqueue(textResponse('work B'))
    agent.followup(userMessage('work B'))
    await agent.whenIdle()
    expect(pending).toBe(1)
    adapter.enqueue(textResponse('work C'))
    agent.followup(userMessage('work C'))    // new work starts synchronously
    reverify()                                // sees running/pending → defer
    expect(deferred).toBe(1)
    expect(released).toBe(1)                  // unchanged
    await agent.whenIdle()                    // C drains; both B and C ended while busy
    reverify()
    expect(pending).toBe(0)
    expect(released).toBe(3)                  // released only once the Agent was truly idle
  })
})
