/**
 * N03 shared test support: PUBLIC-only observation and control for the
 * maintenance/cancel admission matrix (P01–P07).
 *
 * It uses only the public Agent Interface (`runMaintenance`, `cancel`, `inbox`,
 * `send`/`followup`/`steer`/`inject`, `whenIdle`, `status`) and the public
 * `agent/*` events plus the durable `turn/end` log. It never reaches into loop
 * internals, never hand-appends `turn/end`, and never mocks `idle`/`steer`.
 *
 * Runner-neutral (no Vitest import).
 */

import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'

export type Agent = NonNullable<ReturnType<Context['agents']['get']>>

/** Inbox boundary names exposed publicly. */
export type InboxTarget = 'next-turn' | 'next-step'

/** A finish-reason response that reaches the output-token ceiling (turn/end max-tokens). */
export function maxTokensResponse(text = 'partial'): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: text.length } },
    { type: 'finish', reason: { kind: 'max-tokens' } },
  ]
}

/** One ordered public admission-lifecycle fact. */
export interface AdmissionFact {
  readonly seq: number
  readonly type: 'inserted' | 'claimed' | 'discarded' | 'status' | 'turn-end'
  readonly id?: string | undefined
  readonly status?: string | undefined
  readonly turnEndKind?: string | undefined
  readonly turn?: number | undefined
}

/**
 * Ordered, public observation of one agent's admission lifecycle: inbox
 * insert/claim/discard events, status transitions, and the durable `turn/end`
 * reason kinds. Read `.facts` for order; `.adapterBodies` reflects real Adapter
 * inputs (proves a message reached the model request, not just the inbox).
 */
export class AdmissionObserver {
  readonly facts: AdmissionFact[] = []
  private disposers: Array<() => void> = []
  private counter = 0

  install(ctx: Context, agent: Agent, adapter: { requests: ReadonlyArray<unknown> }): this {
    this.disposers.push(ctx.on('agent/inbox/inserted', (payload) => {
      if (payload.agent === agent) this.push({ type: 'inserted', id: payload.message.id })
    }))
    this.disposers.push(ctx.on('agent/inbox/claimed', (payload) => {
      if (payload.agent === agent) this.push({ type: 'claimed', id: payload.message.id, turn: payload.turn })
    }))
    this.disposers.push(ctx.on('agent/inbox/discarded', (payload) => {
      if (payload.agent === agent) this.push({ type: 'discarded', id: payload.message.id })
    }))
    this.disposers.push(ctx.on('agent/status', (payload) => {
      if (payload.agent === agent) this.push({ type: 'status', status: payload.status })
    }))
    this.disposers.push(ctx.on('session/event', (session, event) => {
      if (session !== agent.session) return
      if (event.type === 'turn/end') {
        const data = event.data as { turn?: number; reason?: { kind?: string } }
        this.push({ type: 'turn-end', turn: data.turn, turnEndKind: data.reason?.kind, seq: event.seq })
      }
    }))
    this.adapter = adapter
    return this
  }

  private adapter: { requests: ReadonlyArray<unknown> } | undefined

  private push(fact: Omit<AdmissionFact, 'seq'> & { seq?: number | undefined }): void {
    // Event-carried seq wins (session/event), else a monotone local counter keeps global order.
    this.counter += 1
    this.facts.push({ ...fact, seq: fact.seq ?? this.counter })
  }

  dispose(): void {
    for (const off of this.disposers.splice(0)) off()
  }

  /** Ids inserted into the live inbox in order. */
  insertedIds(): string[] {
    return this.facts.filter(f => f.type === 'inserted').map(f => f.id!)
  }

  /** Ids claimed (admitted into an open turn) in order. */
  claimedIds(): string[] {
    return this.facts.filter(f => f.type === 'claimed').map(f => f.id!)
  }

  /** Ids discarded in order. */
  discardedIds(): string[] {
    return this.facts.filter(f => f.type === 'discarded').map(f => f.id!)
  }

  /** The turn/end reason kinds in order (completed / aborted / blocked / error / max-tokens / …). */
  turnEndKinds(): string[] {
    return this.facts.filter(f => f.type === 'turn-end').map(f => f.turnEndKind!)
  }

  /** Count of real `completed` turn ends. */
  completedCount(): number {
    return this.turnEndKinds().filter(kind => kind === 'completed').length
  }

  /** Whether a message id ever reached a real Adapter request (by body substring). */
  reachedAdapter(body: string): boolean {
    return (this.adapter?.requests ?? []).some(request => JSON.stringify(request).includes(body))
  }

  /** How many real Adapter requests carried a body substring. */
  adapterRequestCount(body: string): number {
    return (this.adapter?.requests ?? []).filter(request => JSON.stringify(request).includes(body)).length
  }
}

/** A test-owned ordinary candidate held by a revocable controller — never enqueued while waiting. */
export class CandidateController {
  readonly message: UserMessage
  private deliveries = 0
  revoked = false

  constructor(readonly text: string, tag = 'candidate') {
    // A plain ordinary user-sourced candidate — NOT a fabricated Team marker/notice source.
    this.message = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
  }

  get deliveryCount(): number { return this.deliveries }
  get id(): string { return this.message.id }

  /** Deliver once via a real public path (only after re-verification). */
  deliverFollowup(agent: Agent): void {
    if (this.revoked) throw new Error('candidate revoked')
    agent.followup(this.message)
    this.deliveries += 1
  }

  /** Deliver once via `send` with an explicit boundary/wakeup choice. */
  deliverSend(agent: Agent, target: InboxTarget, wakeup: boolean): void {
    if (this.revoked) throw new Error('candidate revoked')
    agent.send(this.message, target, wakeup)
    this.deliveries += 1
  }

  revoke(): void { this.revoked = true }
}

export interface HoldableMaintenance {
  /** Resolves once the maintenance job has actually started holding. */
  readonly started: Promise<void>
  /** Settles when the job finishes (fulfilled or rejected), preserving the outcome. */
  readonly settled: Promise<{ ok: boolean; error?: unknown }>
  /** The maintenance task's own signal (publicly aborted by `agent.cancel`). */
  readonly signal: AbortSignal | undefined
  /** Whether the maintenance signal has been publicly aborted. */
  wasAborted(): boolean
  /** Release the hold so the job can settle normally. */
  release(): void
}

/**
 * Start ONE real `agent.runMaintenance` that claims the true idle phase and
 * holds until `release()` (or the task signal aborts via `agent.cancel`).
 * Requires the agent to already be idle.
 */
export function startHoldableMaintenance(agent: Agent): HoldableMaintenance {
  const started = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  let signal: AbortSignal | undefined
  let aborted = false
  const settled = agent.runMaintenance(async (taskSignal) => {
    signal = taskSignal
    taskSignal.addEventListener('abort', () => { aborted = true; gate.resolve() }, { once: true })
    started.resolve()
    await gate.promise
    // Re-throw the abort so the driver records the cancellation cause if aborted.
    taskSignal.throwIfAborted()
  }).then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  return {
    started: started.promise,
    settled,
    get signal() { return signal },
    wasAborted: () => aborted,
    release: () => gate.resolve(),
  }
}

/** Poll a predicate until it returns non-undefined, bounded (no fixed guess-sleep). */
export async function until<T>(probe: () => T | undefined, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = probe()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error('until: condition not met before deadline')
    await new Promise(resolve => { setTimeout(resolve, 10) })
  }
}
