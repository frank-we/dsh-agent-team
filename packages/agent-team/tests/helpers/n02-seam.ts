/**
 * A PUBLIC test seam for the N02 unsaved-tail window (architect ruling, M05/M06).
 *
 * It is NOT a decoration of a returned handle and NOT a private-listener swap.
 * Instead it mounts a test-owned `SessionPersistence` ADAPTER as the main
 * Context's only persistence service, delegating to a REAL JSONL backend that
 * lives in an INDEPENDENT `new Context()` (built through the public JSONL plugin
 * applied to its own context — not a fork/child of the main Context, no main
 * Sessions mounted, no main Context events forwarded to it).
 *
 * Wire separation, per the ruling:
 *   - The underlying JSONL service never subscribes to the main Context's live
 *     `session/event`, so its private 200ms `enqueueLive` router can never
 *     bypass this gate. Its private listener/writer/tracker are left untouched.
 *   - The adapter is the main Context's write path: it takes the unique
 *     underlying write handle via the public `create`/`open`, delegates
 *     metadata/read/ownership, forwards the pre-publication suffix through that
 *     handle, and forwards post-publication live events by continuous `seq`.
 *   - A gate can hold events at a recorded cutoff entirely in JS memory (never
 *     appended to the real medium), so a real SIGKILL loses exactly the held
 *     tail while the flushed prefix survives on the real medium.
 *
 * Runner-neutral (no Vitest import); only public `SessionPersistence` /
 * `SessionHandle` / `session/event` / `session/flush` surfaces.
 */

import type { Context } from '@deepseek-ai/cordis'
import {
  SessionPersistence,
  type SessionAccess,
  type SessionHandle,
  type SessionHandleAppendOptions,
  type SessionHandleFlushOptions,
  type SessionHandleReadOptions,
  type SessionHandleReadResult,
  type SessionPersistenceCreateOptions,
  type SessionPersistenceListOptions,
  type SessionPersistenceOpenOptions,
  type SessionPersistenceSnapshot,
  type SessionPersistenceStatOptions,
} from '@deepseek-ai/dsh-session-persistence'
import type { Session, SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'

/** One held/forwarded stream of events for a single session id. */
class Route {
  /** Events received but not yet forwarded to the underlying medium (JS memory only). */
  readonly buffered: SessionEvent[] = []
  /** Next contiguous seq to forward into the underlying handle. */
  nextSeq: number
  private pumping: Promise<void> | undefined

  constructor(
    readonly id: SessionId,
    readonly handle: SessionHandle,
    initialSeq: number,
    private readonly seam: SeamPersistence,
  ) {
    this.nextSeq = initialSeq
  }

  /** Whether the gate currently blocks the event at the head of the buffer. */
  private allowed(event: SessionEvent): boolean {
    const gate = this.seam.gateView
    if (!gate.armed) return true
    if (event.seq < gate.cutoff) return true
    // Post-cutoff events are forwarded only within the configured small tail
    // allowance (0 for a pure unsaved tail; N for an accepted sub-batch).
    return event.seq - gate.cutoff < gate.forwardTailCount
  }

  /** Single-flight drain of every currently-allowed buffered event, in seq order. */
  pump(): Promise<void> {
    this.pumping ??= (async () => {
      while (this.buffered.length > 0) {
        const event = this.buffered[0]!
        if (!this.allowed(event)) return
        if (event.seq !== this.nextSeq) return // wait for an earlier contiguous event
        this.buffered.shift()
        await this.handle.append([event])
        this.nextSeq = event.seq + 1
      }
    })().finally(() => { this.pumping = undefined })
    return this.pumping
  }

  /** True when buffered events are held back solely by an armed gate. */
  get heldByGate(): boolean {
    const head = this.buffered[0]
    return head !== undefined && !this.allowed(head)
  }
}

/** The controllable gate window over the adapter. */
interface GateState {
  armed: boolean
  cutoff: number
  /** How many post-cutoff events may still forward before holding (0 = hold all). */
  forwardTailCount: number
}

/** Public test adapter: real JSONL backend in an independent Context, gated live forwarding. */
export class SeamPersistence extends SessionPersistence {
  private readonly routes = new Map<SessionId, Route>()
  private readonly gate: GateState = { armed: false, cutoff: 0, forwardTailCount: 0 }
  private readonly releaseWaiters: Array<() => void> = []

  constructor(ctx: Context, private readonly backend: SessionPersistence) {
    super(ctx)
    ctx.on('session/event', (session: Session, event: SessionEvent) => {
      const route = this.routes.get(session.id)
      if (route === undefined) return
      // Capture our own frozen copy of the original event; it stays in memory
      // until the gate lets it reach the real medium.
      route.buffered.push(structuredClone(event))
      void route.pump()
    })
    ctx.on('session/flush', (session: Session) => {
      const route = this.routes.get(session.id)
      if (route === undefined) return undefined
      return this.flushRoute(route)
    })
    ctx.on('session/disposed', (session: Session) => {
      if (!this.routes.has(session.id)) return
      // Normal cleanup: release the gate FIRST, then drain and close — a held
      // tail is never silently dropped on teardown.
      this.openGate()
      void this.closeRoutes().catch(() => {})
    })
  }

  /** The current gate window, for the producer to read without touching internals. */
  get gateView(): Readonly<GateState> { return this.gate }

  // --- SessionPersistence service API ---

  override async create(header: SessionHeader, options?: SessionPersistenceCreateOptions): Promise<SessionHandle> {
    const handle = await this.backend.create(header, options)
    const route = new Route(handle.id, handle, 0, this)
    this.routes.set(handle.id, route)
    return new SeamHandle(route, handle)
  }

  override async open(id: SessionId, access: SessionAccess, options?: SessionPersistenceOpenOptions): Promise<SessionHandle> {
    const handle = await this.backend.open(id, access, options)
    if (access !== 'write') return handle
    // The cursor of an existing write handle is the current stored length.
    const existing = await handle.read(0)
    const route = new Route(handle.id, handle, existing.events.length, this)
    this.routes.set(handle.id, route)
    return new SeamHandle(route, handle)
  }

  override stat(id: SessionId, options?: SessionPersistenceStatOptions): Promise<SessionPersistenceSnapshot | undefined> {
    return this.backend.stat(id, options)
  }

  override list(options?: SessionPersistenceListOptions): Promise<readonly SessionPersistenceSnapshot[]> {
    return this.backend.list(options)
  }

  override async flush(): Promise<void> {
    for (const route of [...this.routes.values()]) await this.flushRoute(route)
  }

  // --- seam controls (test-owned) ---

  /** Arm the gate: forward everything below `cutoff`, then hold post-cutoff events (all but the first `forwardTailCount`). */
  armGate(cutoff: number, forwardTailCount = 0): void {
    this.gate.armed = true
    this.gate.cutoff = cutoff
    this.gate.forwardTailCount = forwardTailCount
  }

  /** True while any route has buffered events the armed gate is blocking. */
  get gateHolding(): boolean {
    for (const route of this.routes.values()) if (route.heldByGate) return true
    return false
  }

  /**
   * Flush the underlying handles directly, persisting only what was already
   * ACCEPTED into them (the prefix / an accepted sub-batch). This uses the
   * public `SessionHandle.flush` contract; it never forwards the gated tail, so
   * it is how a producer makes an accepted sub-batch durable while a tail stays
   * held in memory. It is NOT the public `session/flush` success path.
   */
  async persistAccepted(): Promise<void> {
    for (const route of this.routes.values()) {
      await route.pump() // forward any allowed events (gate may allow a configured tail)
      await route.handle.flush()
    }
  }

  /**
   * Release the gate and let normal lifecycle drain: forward every held event,
   * then flush. The public `flush`/`close` paths use this so they never report
   * success while a tail is still held.
   */
  async releaseGate(): Promise<void> {
    this.openGate()
    for (const route of [...this.routes.values()]) {
      await route.pump()
      await route.handle.flush()
    }
  }

  /** Open the gate (forward-all) and wake any flush waiting on a held tail. */
  private openGate(): void {
    this.gate.armed = false
    for (const resolve of this.releaseWaiters.splice(0)) resolve()
  }

  /** Close every underlying write handle (normal teardown); caller opens the gate first. */
  async closeRoutes(): Promise<void> {
    const routes = [...this.routes.values()]
    this.routes.clear()
    for (const route of routes) {
      await route.pump()
      await route.handle.close()
    }
  }

  /** The public flush contract: drain, or WAIT (never succeed) while a gate still holds a tail. */
  private async flushRoute(route: Route): Promise<void> {
    await route.pump()
    if (route.heldByGate) {
      await new Promise<void>(resolve => { this.releaseWaiters.push(resolve) })
      await route.pump()
    }
    await route.handle.flush()
  }
}

/** A SessionHandle wrapper whose `append` feeds the seam's pre-publication forwarding. */
class SeamHandle implements SessionHandle {
  constructor(private readonly route: Route, private readonly inner: SessionHandle) {}

  get id(): SessionId { return this.inner.id }
  get header(): SessionHeader { return this.inner.header }
  get inheritedEventCount() { return this.inner.inheritedEventCount }
  get access(): SessionAccess { return this.inner.access }

  read(offset?: number, length?: number, options?: SessionHandleReadOptions): Promise<SessionHandleReadResult> {
    return this.inner.read(offset, length, options)
  }

  /** Pre-publication suffix (and any direct append) forwards into the real medium and advances the contiguous cursor. */
  async append(events: readonly SessionEvent[], options?: SessionHandleAppendOptions): Promise<void> {
    if (events.length === 0) return
    await this.inner.append(events, options)
    this.route.nextSeq = events[events.length - 1]!.seq + 1
  }

  flush(options?: SessionHandleFlushOptions): Promise<void> {
    return this.inner.flush(options)
  }

  close(): Promise<void> {
    return this.inner.close()
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.close()
  }
}
