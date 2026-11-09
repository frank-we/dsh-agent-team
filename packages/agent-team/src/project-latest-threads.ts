/**
 * The Latest Threads navigation query: one Project's visible Threads ordered by each Thread's last committed Message.
 *
 * The module owns the query protocol alone — signed opaque tokens, the snapshot boundary, page positions and result
 * re-checks. Facts, visibility and cards stay ledger authority: every answer is re-derived from the ledger through the
 * narrow read surface below, the module stores nothing durable, and issuing a token is not a ledger operation.
 * @module @contexera/dsh-agent-team/project-latest-threads
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type {
  AgentTeamHumanActor,
  AgentTeamLatestCursor,
  AgentTeamLatestSnapshot,
  AgentTeamLatestThreadItem,
  AgentTeamLatestThreadMaterial,
  AgentTeamMainThreadCard,
  AgentTeamMemberId,
  AgentTeamOperationId,
  AgentTeamProjectLatestThreadsRequest,
  AgentTeamProjectLatestThreadsResult,
  AgentTeamProjectLatestThreadsStateRequest,
  AgentTeamProjectLatestThreadsStateResult,
  AgentTeamProjectRef,
  AgentTeamThreadRef,
} from './types.ts'

/** Token protocol version; a mismatch invalidates an old token instead of silently reinterpreting it. */
const TOKEN_PROTOCOL_VERSION = 1

/** Default and bounds for one page, matching the other Team read queries. */
const DEFAULT_PAGE_LIMIT = 20
const MAX_PAGE_LIMIT = 100
const MAX_KNOWN_THREAD_REFS = 100

/** The ledger reads the query protocol consumes; the ledger stays the only facts and visibility authority. */
export interface LatestThreadsLedger {
  /** Threads of one Project with their snapshot-boundary Message selection and current card. */
  latestThreadMaterial(actor: AgentTeamHumanActor, request: {
    readonly workspaceId: WorkspaceId
    readonly projectRef: AgentTeamProjectRef
    readonly throughSequence: number
    readonly threadRefs?: readonly AgentTeamThreadRef[]
  }): readonly AgentTeamLatestThreadMaterial[]
  /** Threads of one Project, visible now, that committed a Message after `afterSequence`; one ref per Thread. */
  latestThreadsWithNewMessages(actor: AgentTeamHumanActor, request: {
    readonly workspaceId: WorkspaceId
    readonly projectRef: AgentTeamProjectRef
    readonly afterSequence: number
  }): readonly AgentTeamThreadRef[]
  /** Stable identity of the durable ledger the snapshot was evaluated against. */
  instanceOperationId(): AgentTeamOperationId | null
  /** Sequence of the newest durable record; the boundary a new snapshot is evaluated through. */
  headSequence(): number
}

/** What a signed token carries. The encoding is Host-private; Clients only echo tokens back. */
interface SnapshotPayload {
  readonly v: number
  /** Durable ledger identity: a token issued against another ledger never validates. */
  readonly l: AgentTeamOperationId
  readonly w: WorkspaceId
  readonly p: AgentTeamProjectRef
  /** The caller the token was issued to; a token never authorizes another caller. */
  readonly m: AgentTeamMemberId
  /** Ledger sequence the snapshot was evaluated through. */
  readonly h: number
}

interface CursorPayload extends SnapshotPayload {
  /** Scan boundary: the number of snapshot positions already answered. */
  readonly i: number
}

/** One candidate row: a snapshot position with its fixed ordering key and current state. */
interface LatestCandidate {
  readonly threadRef: AgentTeamThreadRef
  readonly anchorSequence: number
  readonly latestMessage: NonNullable<AgentTeamLatestThreadMaterial['latestMessage']>
  /** Present exactly when `visible`: the ledger builds cards only for currently visible Threads. */
  readonly card?: AgentTeamMainThreadCard
  readonly visible: boolean
}

const isLatestCandidate = (material: AgentTeamLatestThreadMaterial): material is LatestCandidate =>
  material.latestMessage !== undefined

/** Fixed order: last Message time descending, then its commit sequence descending, then the Thread ref ascending. */
const compareCandidates = (left: LatestCandidate, right: LatestCandidate): number => {
  if (left.latestMessage.occurredAt !== right.latestMessage.occurredAt) {
    return left.latestMessage.occurredAt < right.latestMessage.occurredAt ? 1 : -1
  }
  if (left.latestMessage.sequence !== right.latestMessage.sequence) return right.latestMessage.sequence - left.latestMessage.sequence
  if (left.threadRef !== right.threadRef) return left.threadRef < right.threadRef ? -1 : 1
  return 0
}

const toItem = (candidate: LatestCandidate): AgentTeamLatestThreadItem => {
  const { card } = candidate
  if (card === undefined) throw new Error('a visible Latest Threads candidate is missing its card')
  return Object.freeze({
    threadRef: candidate.threadRef,
    latestMessage: Object.freeze({ ...candidate.latestMessage }),
    card,
  })
}

export class ProjectLatestThreads {
  /** Process-local signing key: a Host restart or ledger swap invalidates every token ever issued. */
  private readonly key = randomBytes(32)

  constructor(private readonly deps: { readonly ledger: () => LatestThreadsLedger }) {}

  /** One page of the Project's Latest Threads; without a cursor this opens a new snapshot and answers its first page. */
  page(actor: AgentTeamHumanActor, request: AgentTeamProjectLatestThreadsRequest): AgentTeamProjectLatestThreadsResult {
    const limit = request.limit ?? DEFAULT_PAGE_LIMIT
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
      throw new Error('latest threads limit must be an integer between 1 and 100')
    }
    const ledger = this.deps.ledger()
    let payload: SnapshotPayload
    let position = 0
    if (request.cursor === undefined) {
      payload = this.snapshotPayload(ledger, actor, request, ledger.headSequence())
    } else {
      const cursor = this.verify<CursorPayload>(request.cursor, 'cursor', actor, request.workspaceId, request.projectRef)
      if (!Number.isInteger(cursor.i) || cursor.i < 0) {
        this.invalid(request.projectRef, `the Latest Threads cursor of Project '${request.projectRef}' is not usable; reload the list`)
      }
      position = cursor.i
      payload = this.snapshotOf(cursor)
    }
    const candidates = this.candidates(ledger, actor, request.workspaceId, request.projectRef, payload.h)
    const page: AgentTeamLatestThreadItem[] = []
    while (position < candidates.length && page.length < limit) {
      const candidate = candidates[position]!
      position += 1
      if (candidate.visible) page.push(toItem(candidate))
    }
    return Object.freeze({
      projectRef: request.projectRef,
      snapshot: this.signSnapshot(payload),
      items: Object.freeze(page),
      nextCursor: position < candidates.length ? this.signCursor(payload, position) : null,
      hasMore: position < candidates.length,
      evaluatedThroughSequence: payload.h,
    })
  }

  /**
   * Re-check one snapshot against current facts: which known Threads remain visible at their snapshot position, which
   * dropped out, and how many distinct visible Threads gained a Message since the snapshot. Answers no new ordering.
   */
  recheck(actor: AgentTeamHumanActor, request: AgentTeamProjectLatestThreadsStateRequest): AgentTeamProjectLatestThreadsStateResult {
    if (request.knownThreadRefs.length > MAX_KNOWN_THREAD_REFS) {
      throw new Error(`latest threads state accepts at most ${MAX_KNOWN_THREAD_REFS} known Thread refs per call`)
    }
    const snapshot = this.verify(request.snapshot, 'snapshot', actor, request.workspaceId, request.projectRef)
    const ledger = this.deps.ledger()
    const knownRefs = [...new Set(request.knownThreadRefs)]
    const material = ledger.latestThreadMaterial(actor, { workspaceId: request.workspaceId, projectRef: request.projectRef,
      throughSequence: snapshot.h, threadRefs: knownRefs })
    const retainedRefs = new Set<AgentTeamThreadRef>()
    const retainedItems: AgentTeamLatestThreadItem[] = []
    for (const entry of material) {
      if (!isLatestCandidate(entry) || !entry.visible) continue
      retainedRefs.add(entry.threadRef)
      retainedItems.push(toItem(entry))
    }
    return Object.freeze({
      projectRef: request.projectRef,
      snapshot: request.snapshot,
      evaluatedThroughSequence: snapshot.h,
      newThreadCount: ledger.latestThreadsWithNewMessages(actor, { workspaceId: request.workspaceId,
        projectRef: request.projectRef, afterSequence: snapshot.h }).length,
      retainedItems: Object.freeze(retainedItems),
      removedThreadRefs: Object.freeze(knownRefs.filter(threadRef => !retainedRefs.has(threadRef))),
    })
  }

  private snapshotPayload(ledger: LatestThreadsLedger, actor: AgentTeamHumanActor,
    request: AgentTeamProjectLatestThreadsRequest, head: number): SnapshotPayload {
    return { v: TOKEN_PROTOCOL_VERSION, l: this.ledgerInstance(ledger), w: request.workspaceId,
      p: request.projectRef, m: actor.memberId, h: head }
  }

  /** The cursor's snapshot fields without its page position, so every page re-answers under the same snapshot token. */
  private snapshotOf(cursor: CursorPayload): SnapshotPayload {
    return { v: cursor.v, l: cursor.l, w: cursor.w, p: cursor.p, m: cursor.m, h: cursor.h }
  }

  /** The snapshot's fixed-order candidate rows, re-derived from the ledger at the snapshot boundary. */
  private candidates(ledger: LatestThreadsLedger, actor: AgentTeamHumanActor, workspaceId: WorkspaceId,
    projectRef: AgentTeamProjectRef, throughSequence: number): readonly LatestCandidate[] {
    const material = ledger.latestThreadMaterial(actor, { workspaceId, projectRef, throughSequence })
    return material.filter(isLatestCandidate).sort(compareCandidates)
  }

  private ledgerInstance(ledger: LatestThreadsLedger): AgentTeamOperationId {
    const instance = ledger.instanceOperationId()
    if (instance === null) throw new Error('the Team ledger is not initialized')
    return instance
  }

  private signSnapshot(payload: SnapshotPayload): AgentTeamLatestSnapshot {
    return this.sign(payload) as AgentTeamLatestSnapshot
  }

  private signCursor(payload: SnapshotPayload, position: number): AgentTeamLatestCursor {
    return this.sign({ ...payload, i: position }) as AgentTeamLatestCursor
  }

  private sign(payload: object): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
    return `${encoded}.${createHmac('sha256', this.key).update(encoded).digest('base64url')}`
  }

  /** Check a token's signature, protocol, ledger, scope, caller and shape before any fact is read for it. */
  private verify<T extends SnapshotPayload>(token: string, shape: 'snapshot' | 'cursor', actor: AgentTeamHumanActor,
    workspaceId: WorkspaceId, projectRef: AgentTeamProjectRef): T {
    const payload = this.decode<T>(token, projectRef)
    const refused = (reason: string): never =>
      this.invalid(projectRef, `the Latest Threads snapshot of Project '${projectRef}' is no longer valid (${reason}); reload the list`)
    if (payload.v !== TOKEN_PROTOCOL_VERSION) refused('protocol version')
    if (payload.l !== this.ledgerInstance(this.deps.ledger())) refused('ledger')
    if (payload.w !== workspaceId || payload.p !== projectRef) refused('scope')
    if (payload.m !== actor.memberId) refused('caller')
    if (shape === 'snapshot' && 'i' in payload) refused('shape')
    if (shape === 'cursor' && !('i' in payload)) refused('shape')
    return payload
  }

  private decode<T>(token: string, projectRef: AgentTeamProjectRef): T {
    const separator = token.lastIndexOf('.')
    if (separator <= 0) this.invalid(projectRef, 'the Latest Threads token is malformed; reload the list')
    const encoded = token.slice(0, separator)
    const expected = Buffer.from(token.slice(separator + 1), 'base64url')
    const actual = createHmac('sha256', this.key).update(encoded).digest()
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      this.invalid(projectRef, 'the Latest Threads token failed its signature check; reload the list')
    }
    let payload: unknown
    try {
      payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    } catch {
      this.invalid(projectRef, 'the Latest Threads token is malformed; reload the list')
    }
    if (typeof payload !== 'object' || payload === null) {
      this.invalid(projectRef, 'the Latest Threads token is malformed; reload the list')
    }
    return payload as T
  }

  private invalid(projectRef: AgentTeamProjectRef, message: string): never {
    throw new RemoteError('team/latest-snapshot-invalid', message, { projectRef })
  }
}
