/**
 * The notification responsibility one live execution owns, by Member and
 * Workspace: each lane's coverage and delivery attempts, the trusted read a
 * startup staged, the read epoch a later result answers to, and every stage
 * failure that stops this address's automatic retry. Two Workspaces of one
 * Member are two executions, and the one with no Agent must not present, cover
 * or stop on the other's account. Nothing here reads the ledger, judges
 * eligibility, issues a queue write or persists a byte: the Host keeps the
 * qualification, the real IO and the lifecycle.
 * @module
 */
import { isDeepStrictEqual } from 'node:util'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { MessageSource } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { isAgentTeamSource } from './context-source.ts'
import { TEAM_INBOX_NOTICE_SUMMARY } from './context-projection.ts'
import { planInboxDelivery } from './inbox-delivery.ts'
import type { InboxDeliveryPlan } from './inbox-delivery.ts'
import { deliveryBatchId, planTwoLaneInboxDelivery } from './notification-lanes.ts'
import type { LaneMaterial, NotificationLane, TwoLaneInboxDeliveryPlan } from './notification-lanes.ts'
import { noticeBindingOf } from './notification-recovery.ts'
import type { PersistedNotice, RecoveryFold } from './notification-recovery.ts'
import { isFactOnSurface, isMainEntryOnSurface, noticeSourceOf, visibleTeamSurface } from './surface-visibility.ts'
import type { NoticeSourceBinding, TeamMessageSurface, VisibleTeamSurfaceEntry } from './surface-visibility.ts'
import { formatTeamTimestamp } from './time-format.ts'
import type { WorkspaceExecutionKey } from './workspace-execution-owners.ts'
import type {
  AgentTeamInboxReminder, AgentTeamMainTimelineEntry, AgentTeamMemberId, AgentTeamProjectRef,
  AgentTeamTaskRef, AgentTeamThreadRef, AgentTeamWorkspaceExecutionBinding,
} from './types.ts'

/**
 * One lane's delivery state. `covered` is the durable fact set the queued
 * notice answered; `attempt` counts that lane's delivery attempts. A failed
 * delivery keeps `attempt` and drops `covered`, so the facts stay owed — and
 * the Member's automatic retry stops until an explicit recovery re-arms it.
 */
export interface LaneDeliveryState {
  readonly covered: string
  readonly attempt: number
  /**
   * Threads whose facts the last notice could not render — the section cap or
   * the character budget dropped them. They keep their facts out of the next
   * signature, so an unchanged rederivation retries them rather than treating
   * them as delivered by a notice that never named them.
   */
  readonly undelivered: readonly AgentTeamThreadRef[]
  /**
   * Main stream entries the last notice could not render. They keep their facts
   * out of the next signature exactly like an unrendered Thread, so the notice
   * that never named them is never what `covered` records.
   */
  readonly undeliveredMain?: readonly { readonly projectRef: AgentTeamProjectRef; readonly sequences: readonly number[] }[]
}

/** One address's delivery state per lane: each lane keeps its own coverage, attempts and undelivered bookkeeping. */
export interface InboxNoticeDelivery {
  readonly timely?: LaneDeliveryState
  readonly ordinary?: LaneDeliveryState
}

/**
 * Why an address's automatic notification retry is stopped. Each failed stage
 * keeps its own reason: stages never wash one another out, and one stage
 * succeeding clears only its own entry. The ledger debt and the precise
 * diagnostics stand; only a re-verification that actually proves the failed
 * path works again re-arms it.
 */
export type NotificationStopStage = 'delivery' | 'flush' | 'recovery-read'

export interface NotificationStopStageDetail {
  readonly detail: string
  /** The lane whose delivery attempt failed; absent when no lane attempted. */
  readonly lane?: NotificationLane
  readonly occurredAt: string
}

/** What every recovery read carries, whichever half it proved. */
interface NotificationRecoveryReadBase {
  readonly epoch: number
  readonly sessionId: SessionId
  /** How many events this read saw on the Session prefix it read. */
  readonly prefixEventCount: number
  /** The inherited prefix length the read reported, so a later snapshot is recognizable as the same lineage. */
  readonly inheritedEventCount: number
  /** The stored header's Session identity and parent, as the reader itself read them — never the caller's assumption. */
  readonly storedSessionId: string
  readonly storedParentSession: string | undefined
  /** The persistence backend this read went through, resolved by the reader itself. */
  readonly persistedOn: symbol
  readonly batches: { readonly timely?: string; readonly ordinary?: string }
  readonly sources: { readonly timely?: NoticeSourceBinding; readonly ordinary?: NoticeSourceBinding }
}

/**
 * A read that qualified: it names a real backend and carries the whole two-lane
 * fold from this Session's durable prefix. A durable pending notice never proves
 * the same notice is still pending when applied, and `settled` may be a
 * legitimate pending notice or an admitted notice whose own turn completed; the
 * arrays keep those apart rather than re-guessing from a batch digest.
 */
export interface NotificationRecoveryReadConfirmed extends NotificationRecoveryReadBase {
  readonly kind: 'confirmed'
  readonly fold: RecoveryFold
}

/** A read that could not be completed: it never saw a successful fold, so it carries none — and none may be invented. */
export interface NotificationRecoveryReadBlocked extends NotificationRecoveryReadBase {
  readonly kind: 'blocked'
}

export type NotificationRecoveryRead = NotificationRecoveryReadConfirmed | NotificationRecoveryReadBlocked

/**
 * What one lane's read proved, per the fold's own evidence: a settled batch
 * whose digest matches the live material, a settled batch the material has
 * moved past, or nothing settled at all — a trusted empty or the unknown
 * window. The three are different answers, and only the recovery that made the
 * read may treat the third as a replacement of what stands.
 */
type RecoveredLaneVerdict =
  | { readonly kind: 'verified'; readonly state: LaneDeliveryState }
  | { readonly kind: 'stale' }
  | { readonly kind: 'unproved' }

export interface NotificationStop {
  readonly stages: Readonly<Record<NotificationStopStage, NotificationStopStageDetail | undefined>>
}

/**
 * The boundary a successful explicit whole-stage review covers: the failing
 * verifications it healed, kept by (Session, sequence). A covered verification
 * is spent — its late results write nothing — while a NEW verification in the
 * same domain is a fresh identity the boundary never named.
 */
interface NotificationCoverage {
  readonly sessionId: SessionId
  readonly sequences: ReadonlySet<number>
}

/**
 * One stage failure as an isolated unit: the stage it names, the lane whose
 * attempt produced it (absent for an explicit whole-stage re-verification),
 * the Session it was proven against, and the verification that recorded it.
 * A successful explicit whole-stage recovery freezes a covered unit, so neither
 * its own late success nor its late failure may change the stop state again.
 */
interface NotificationFailureUnit {
  readonly domain: string
  readonly stage: NotificationStopStage
  readonly detail: string
  readonly lane: NotificationLane | undefined
  readonly occurredAt: string
  readonly sessionId: SessionId
  /** The verification sequence that proved this failure, so a later one is a different fact. */
  readonly origin: number
  /** The successful whole-stage review that covered this failing verification, once one has. */
  coveredBy: NotificationCoverage | undefined
}

/** One in-flight stage verification: the domain it owns, the Session it reads, and the sequence it runs as. */
interface NotificationVerificationInFlight {
  readonly domain: string
  readonly sessionId: SessionId
  readonly sequence: number
}

/** Which verification writes a stop unit: a lane's own failure, or an explicit whole-stage one. */
interface NotificationStopWrite {
  /** The lane that attempted the stage; absent for an explicit whole-stage re-verification. */
  readonly lane: NotificationLane | undefined
  /** The verification token that must still be the current one for its domain to write. */
  readonly token?: number
  /** The Session this outcome was proven on; a review only covers failures proven on the same one. */
  readonly sessionId: SessionId
  /** The verification sequence that proved this outcome, so a heal covers exactly it. */
  readonly sequence?: number
}

/** One verification a whole-stage review's boundary names: its domain, the Session it read, and the sequence it ran as. */
interface NotificationBoundaryEntry {
  readonly domain: string
  readonly sequence: number
  readonly sessionId: SessionId
}

/** Which verification clears a stop unit: a lane's own success, or an explicit whole-stage review's captured boundary. */
interface NotificationStopClear {
  readonly lane: NotificationLane | undefined
  readonly token?: number
  readonly sessionId?: SessionId
  /** The captured boundary, by domain: only these units are covered and frozen. */
  readonly covered?: readonly NotificationBoundaryEntry[]
  /** The verification sequence this success ran as, so a unit it replaced keeps its own identity. */
  readonly sequence?: number
}

/** The execution one notification belongs to, as the Host qualified it: the record being present is never the authorization. */
export interface NotificationExecutionOwner {
  readonly key: WorkspaceExecutionKey
  readonly agent: Agent
  readonly binding: AgentTeamWorkspaceExecutionBinding
  /** The Host closure: full Binding and eligibility, re-asked after every await. */
  current(): boolean
}

/** Both lanes' material for one address, split by the lane classifier and carrying no coverage. */
export type TwoLaneMaterial = Readonly<{ timely: LaneMaterial; ordinary: LaneMaterial }>

/** What a caller may read about one address: never a writable map. */
export interface NotificationActual {
  readonly delivery: InboxNoticeDelivery | undefined
  readonly attempts: Readonly<{ timely?: number; ordinary?: number }>
  readonly stop: NotificationStop | undefined
}

/** One verification attempt as its caller holds it: its own sequence, and the writes it may still make. */
export interface NotificationVerification {
  readonly sequence: number
  current(): boolean
  confirm(): boolean
  fail(detail: NotificationStopStageDetail): boolean
  readResult(read: NotificationRecoveryReadConfirmed): OwnedNotificationRead | undefined
  end(): void
}

/** A trusted read bound to the record that produced it: only this lifetime may apply it. */
export interface OwnedNotificationRead extends NotificationRecoveryReadConfirmed {
  readonly key: WorkspaceExecutionKey
  readonly agent: Agent
}

/**
 * One address's whole transient state as a value: the same key-and-exact-Agent
 * read surface as `NotificationActual`, granting nothing — no writable map, no
 * ticket, no authorization to deliver.
 */
export interface NotificationStateView {
  readonly delivery: InboxNoticeDelivery | undefined
  readonly attempts: Readonly<{ timely?: number; ordinary?: number }>
  readonly stop: NotificationStop | undefined
  /** The read epoch this address answers to. */
  readonly epoch: number
  /** The trusted read a startup staged for the first later plan, until that plan consumes it. */
  readonly staged: Readonly<{ readonly batches: { readonly timely?: string; readonly ordinary?: string }; readonly sources: { readonly timely?: NoticeSourceBinding; readonly ordinary?: NoticeSourceBinding } }> | undefined
  /** Every standing stage failure, by domain. */
  readonly units: readonly NotificationFailureUnit[]
  /** Every stage verification still in flight, by domain. */
  readonly inFlight: readonly NotificationVerificationInFlight[]
  /** Every verification a whole-stage review already spent. */
  readonly spent: readonly { readonly domain: string; readonly sessionId: SessionId; readonly sequence: number }[]
}

/** One lane's delivery attempt, spent before the queue write and reportable if that write throws. */
export interface NotificationDeliveryAttempt {
  readonly attempt: number
  fail(detail: NotificationStopStageDetail): boolean
}

/** One address's whole transient notification state. */
interface NotificationRecord {
  readonly key: WorkspaceExecutionKey
  readonly agent: Agent
  delivery: InboxNoticeDelivery | undefined
  attempts: { timely?: number; ordinary?: number }
  readonly units: Map<string, NotificationFailureUnit>
  readonly inFlight: Map<string, NotificationVerificationInFlight>
  /** The running verification identity per lane domain: dropping coverage never resets it. */
  readonly tokens: Map<string, number>
  readonly spent: Map<string, { readonly sessionId: SessionId; readonly sequence: number }>
  stop: NotificationStop | undefined
  /** The read epoch this record answers to, and the read its current read ticket issued. */
  epoch: number
  issued: OwnedNotificationRead | undefined
  /** The trusted batches a startup staged for the first later plan to consume, once. */
  staged: { readonly batches: { readonly timely?: string; readonly ordinary?: string }; readonly sources: { readonly timely?: NoticeSourceBinding; readonly ordinary?: NoticeSourceBinding } } | undefined
}

function addressOf(key: WorkspaceExecutionKey): string {
  return `${key.memberId}\u0000${key.workspaceId}`
}

/** The domain key one stage failure lives under: the stage, then the lane that attempted it. */
function failureDomain(stage: NotificationStopStage, lane: NotificationLane | undefined): string {
  return `${stage}:${lane ?? 'explicit'}`
}

/** Whether two delivery contracts are the same one: every field equal, arrays equal in order. */
function sameNoticeBinding(left: NoticeSourceBinding, right: NoticeSourceBinding): boolean {
  return left.lane === right.lane
    && left.batch === right.batch
    && left.hintCutoff === right.hintCutoff
    && left.factRefs.length === right.factRefs.length
    && left.factRefs.every((ref, index) => ref === right.factRefs[index])
    && left.omissions.length === right.omissions.length
    && left.omissions.every((ref, index) => ref === right.omissions[index])
}

/** The fact identity one Main stream entry presents, or undefined for an entry that carries none (a card). */
const mainEntryRef = (entry: AgentTeamMainTimelineEntry): string | undefined =>
  entry.kind === 'message' ? entry.message.messageRef : entry.kind === 'activity' ? entry.activity.activityRef : undefined

export class ExecutionNotifications {
  private readonly byAddress = new Map<string, NotificationRecord>()

  /** Same key and Agent keep the record; another Agent is a new generation inheriting nothing. */
  install(key: WorkspaceExecutionKey, agent: Agent): void {
    const address = addressOf(key)
    const existing = this.byAddress.get(address)
    if (existing !== undefined && existing.agent === agent) return
    this.byAddress.set(address, {
      key: Object.freeze({ memberId: key.memberId, workspaceId: key.workspaceId }), agent,
      delivery: undefined, attempts: {}, units: new Map(), inFlight: new Map(), tokens: new Map(), spent: new Map(),
      stop: undefined, epoch: 0, issued: undefined, staged: undefined,
    })
  }

  /** The address names the execution and the Agent the generation; an absent or different Agent gets nothing. */
  read(key: WorkspaceExecutionKey, actualAgent: Agent | undefined): NotificationActual | undefined {
    if (actualAgent === undefined) return undefined
    const record = this.byAddress.get(addressOf(key))
    if (record === undefined || record.agent !== actualAgent) return undefined
    return Object.freeze({
      delivery: record.delivery === undefined ? undefined : freezeDelivery(record.delivery),
      attempts: Object.freeze({ ...record.attempts }),
      stop: record.stop === undefined ? undefined : freezeStop(record.stop),
    })
  }

  /**
   * The whole transient state of one address, read-only: the same gate as
   * `read`, every field its own value, and nothing here may be written back.
   */
  snapshot(key: WorkspaceExecutionKey, actualAgent: Agent | undefined): NotificationStateView | undefined {
    if (actualAgent === undefined) return undefined
    const record = this.byAddress.get(addressOf(key))
    if (record === undefined || record.agent !== actualAgent) return undefined
    return Object.freeze({
      delivery: record.delivery === undefined ? undefined : freezeDelivery(record.delivery),
      attempts: Object.freeze({ ...record.attempts }),
      stop: record.stop === undefined ? undefined : freezeStop(record.stop),
      epoch: record.epoch,
      staged: record.staged === undefined
        ? undefined
        : Object.freeze({ batches: Object.freeze({ ...record.staged.batches }), sources: Object.freeze({ ...record.staged.sources }) }),
      units: Object.freeze([...record.units.values()].map(unit => freezeUnit(unit))),
      inFlight: Object.freeze([...record.inFlight.values()].map(entry => Object.freeze({ ...entry }))),
      spent: Object.freeze([...record.spent].map(([domain, spent]) => Object.freeze({ domain, sessionId: spent.sessionId, sequence: spent.sequence }))),
    })
  }

  /**
   * Plan both lanes for this owner: the first plan after a startup consumes the
   * staged trusted batches once and merges them into the standing coverage;
   * every later plan reuses the original planner over the standing record.
   */
  plan(owner: NotificationExecutionOwner, lanes: TwoLaneMaterial): TwoLaneInboxDeliveryPlan | undefined {
    const record = this.held(owner)
    if (record === undefined) return undefined
    const standing = this.consumeStaged(record, lanes) ?? record.delivery
    return planTwoLaneInboxDelivery({
      timely: lanes.timely, ordinary: lanes.ordinary,
      covered: { timely: standing?.timely?.covered, ordinary: standing?.ordinary?.covered },
      undelivered: { timely: standing?.timely?.undelivered, ordinary: standing?.ordinary?.undelivered },
      undeliveredMain: { timely: standing?.timely?.undeliveredMain, ordinary: standing?.ordinary?.undeliveredMain },
    })
  }

  /**
   * Spend one lane's attempt and record the facts it answers, BEFORE the queue
   * write. A throw then drops exactly this lane's coverage through the ticket;
   * the attempt never rolls back.
   */
  beginDelivery(owner: NotificationExecutionOwner, lane: NotificationLane, plan: InboxDeliveryPlan,
    undelivered: readonly AgentTeamThreadRef[]): NotificationDeliveryAttempt | undefined {
    const record = this.held(owner)
    if (record === undefined) return undefined
    const attempt = attemptOf(record, lane) + 1
    record.attempts = { ...record.attempts, [lane]: attempt }
    record.delivery = freezeDelivery({ ...record.delivery, [lane]: { covered: plan.delivered, attempt, undelivered } })
    this.clearStage(record, 'delivery', { lane, sessionId: owner.agent.session.id, sequence: attempt })
    return Object.freeze({
      attempt,
      fail: (detail: NotificationStopStageDetail): boolean => {
        if (attemptOf(record, lane) !== attempt) return false
        this.dropCoverage(record, lane)
        this.setStage(record, 'delivery', detail, { lane, sessionId: owner.agent.session.id, sequence: attempt })
        return true
      },
    })
  }

  /** Drop one lane's coverage — or both — while keeping every attempt and every omission. */
  invalidate(owner: NotificationExecutionOwner, lane?: NotificationLane): boolean {
    const record = this.held(owner)
    if (record === undefined) return false
    if (lane !== undefined) {
      this.dropCoverage(record, lane)
      return true
    }
    for (const name of ['timely', 'ordinary'] as const) this.dropCoverage(record, name)
    return true
  }

  /**
   * Start one verification against this owner. An explicit whole-stage review
   * (`lane` absent) captures the boundary it will cover BEFORE anything is
   * awaited, so a failure raised after it stands on its own.
   */
  beginVerification(owner: NotificationExecutionOwner, stage: 'flush' | 'recovery-read',
    lane?: NotificationLane): NotificationVerification | undefined {
    const record = this.held(owner)
    if (record === undefined) return undefined
    const sessionId = owner.agent.session.id
    // A token belongs to one stage's domain, so a flush review can never retire
    // a standing read (nor the reverse): the read epoch stays the read's own,
    // and only a newer read supersedes an older one.
    const domain = failureDomain(stage, lane)
    const sequence = (record.tokens.get(domain) ?? 0) + 1
    record.tokens.set(domain, sequence)
    if (stage === 'recovery-read') record.epoch = sequence
    record.inFlight.set(domain, { domain, sessionId, sequence })
    const covered = lane === undefined ? this.captureBoundary(record, stage) : undefined
    const current = (): boolean => this.byAddress.get(addressOf(record.key)) === record
      && owner.current() && record.tokens.get(domain) === sequence
    return Object.freeze({
      sequence,
      current,
      confirm: (): boolean => {
        if (!current()) return false
        this.clearStage(record, stage, covered === undefined
          ? { lane, token: sequence, sessionId, sequence }
          : { lane, token: sequence, sessionId, sequence, covered })
        return true
      },
      fail: (detail: NotificationStopStageDetail): boolean => {
        if (!current()) return false
        this.setStage(record, stage, detail, { lane, token: sequence, sessionId, sequence })
        return true
      },
      readResult: (read: NotificationRecoveryReadConfirmed): OwnedNotificationRead | undefined => {
        if (stage !== 'recovery-read' || !current()) return undefined
        // The epoch is this ticket's own, the Session the captured Agent's, and
        // the medium identity the reader's: without all three the read is not
        // this record's fact, and none of them may be assumed.
        if (read.epoch !== sequence || read.sessionId !== sessionId) return undefined
        if (read.persistedOn === undefined) return undefined
        const owned: OwnedNotificationRead = Object.freeze({ ...read, key: record.key, agent: record.agent })
        record.issued = owned
        return owned
      },
      end: (): void => {
        if (record.inFlight.get(domain)?.sequence === sequence) record.inFlight.delete(domain)
      },
    })
  }

  /**
   * Apply one trusted read. `startup` only stages what the fold settled, for the
   * next plan to consume; `operator` replaces the standing coverage from the
   * current surface. Either way the read must be the one this record's own read
   * ticket issued, and the owner must still hold.
   */
  restore(owner: NotificationExecutionOwner, read: OwnedNotificationRead, mode: 'startup' | 'operator',
    lanes?: TwoLaneMaterial): boolean {
    const record = this.held(owner)
    if (record === undefined || record.issued !== read) return false
    if (read.key.memberId !== record.key.memberId || read.key.workspaceId !== record.key.workspaceId) return false
    if (read.agent !== record.agent || read.epoch !== record.epoch) return false
    if (mode === 'startup') {
      if (read.batches.timely === undefined && read.batches.ordinary === undefined) return false
      record.staged = { batches: read.batches, sources: read.sources }
      return true
    }
    if (lanes === undefined) return false
    this.replaceStanding(record, read, lanes)
    return true
  }

  /**
   * The two-lane verdicts a read's material earns. With a record present the
   * material must be that record's own issued digest, so anything else answers
   * `unproved`; with no record there is nothing to compare and the verdict
   * reflects only the caller's material — it proves nothing about any record.
   */
  verify(key: WorkspaceExecutionKey | undefined, agent: Agent | undefined, batches: { readonly timely?: string; readonly ordinary?: string },
    sources: { readonly timely?: NoticeSourceBinding; readonly ordinary?: NoticeSourceBinding } | undefined,
    lanes: TwoLaneMaterial): { readonly timely: RecoveredLaneVerdict; readonly ordinary: RecoveredLaneVerdict } {
    // No resolvable record means nothing to compare, and a verdict authorizes nothing.
    const record = key === undefined || agent === undefined ? undefined : this.byAddress.get(addressOf(key))
    if (record === undefined) return this.verdicts(undefined, batches, sources, lanes)
    if (record.agent !== agent) return { timely: { kind: 'unproved' }, ordinary: { kind: 'unproved' } }
    const issued = record.issued
    if (issued === undefined
      || issued.epoch !== record.epoch
      || issued.batches.timely !== batches.timely
      || issued.batches.ordinary !== batches.ordinary
      || !isDeepStrictEqual(issued.sources, sources ?? {})) {
      return { timely: { kind: 'unproved' }, ordinary: { kind: 'unproved' } }
    }
    return this.verdicts(record, batches, sources, lanes)
  }

  /** Drop the record only while it holds this exact Agent: a successor filed here keeps its own state. */
  releaseExact(key: WorkspaceExecutionKey, agent: Agent): boolean {
    const address = addressOf(key)
    const record = this.byAddress.get(address)
    if (record === undefined || record.agent !== agent) return false
    this.byAddress.delete(address)
    return true
  }

  /** Every address one Member owns, then every address: the Member exit and the Host exit. */
  releaseMember(memberId: AgentTeamMemberId): void {
    for (const [address, record] of this.byAddress) {
      if (record.key.memberId === memberId) this.byAddress.delete(address)
    }
  }

  disposeAll(): void {
    this.byAddress.clear()
  }

  /** The record this owner still holds: an entry present is not the authorization, the owner closure is. */
  private held(owner: NotificationExecutionOwner): NotificationRecord | undefined {
    const record = this.byAddress.get(addressOf(owner.key))
    if (record === undefined || record.agent !== owner.agent) return undefined
    return owner.current() ? record : undefined
  }

  /** Drop one lane's fact coverage but keep its attempt count: either the delivery failed, or its notice was withdrawn. */
  private dropCoverage(record: NotificationRecord, lane: NotificationLane): void {
    const current = record.delivery
    const previous = lane === 'timely' ? current?.timely : current?.ordinary
    if (previous === undefined) return
    record.delivery = freezeDelivery({ ...current, [lane]: { covered: '', attempt: attemptOf(record, lane), undelivered: previous.undelivered } })
  }

  /** Record one stage failure in its own domain: a spent or superseded verification writes nothing. */
  private setStage(record: NotificationRecord, stage: NotificationStopStage, detail: NotificationStopStageDetail,
    source: NotificationStopWrite): void {
    const domain = failureDomain(stage, source.lane)
    const existing = record.units.get(domain)
    // A verification a newer one superseded writes nothing: its result is no
    // longer this domain's current fact.
    if (source.token !== undefined
      && (record.tokens.get(failureDomain(stage, source.lane)) ?? 0) !== source.token) return
    // A healed verification is spent: a successful whole-stage review covered
    // the failure THIS verification proved, so its late result writes nothing.
    // A new verification is a new identity, so the same domain fails again.
    if (existing !== undefined && source.sequence !== undefined
      && existing.coveredBy?.sequences.has(source.sequence) === true) return
    if (this.spentVerification(record, domain, source.sessionId, source.sequence)) return
    record.units.set(domain, {
      domain, stage, detail: detail.detail, lane: source.lane, occurredAt: detail.occurredAt,
      sessionId: source.sessionId, origin: source.sequence ?? 0,
      coveredBy: existing?.coveredBy !== undefined && source.sequence !== undefined
        && existing.coveredBy.sequences.has(source.sequence) ? existing.coveredBy : undefined,
    })
    this.recomputeStop(record)
  }

  /** Clear one stage failure: a lane clears its own domain, a review clears exactly the units its boundary named. */
  private clearStage(record: NotificationRecord, stage: NotificationStopStage, source: NotificationStopClear): void {
    for (const covered of source.covered ?? []) {
      // A boundary captured for another stage never names this stage's
      // verifications, so the domain's own stage segment is the filter.
      if (covered.domain.split(':')[0] !== stage) continue
      if (source.sessionId !== undefined && covered.sessionId !== undefined && covered.sessionId !== source.sessionId) continue
      const unit = record.units.get(covered.domain)
      if (unit !== undefined && unit.origin === covered.sequence) {
        record.units.set(covered.domain, {
          ...unit,
          coveredBy: Object.freeze({ sessionId: source.sessionId ?? covered.sessionId ?? unit.sessionId, sequences: new Set([...(unit.coveredBy?.sequences ?? []), covered.sequence]) }),
        })
        continue
      }
      // The domain may already hold a unit from an OLDER verification of its
      // own: that unit is not the identity the boundary named here, so the
      // coverage is still recorded — otherwise its late failure would rebuild
      // the stop the review already cleared.
      record.spent.set(`${record.key.memberId}:${covered.domain}`, { sessionId: source.sessionId ?? covered.sessionId, sequence: covered.sequence })
    }
    // A lane's own success clears only the failure it superseded: a unit a heal
    // already spent stays spent, and its identity keeps the heal.
    const domain = failureDomain(stage, source.lane)
    const unit = record.units.get(domain)
    if (unit !== undefined
      && (source.token === undefined || (record.tokens.get(domain) ?? 0) === source.token)
      && !(source.sequence !== undefined && unit.origin !== source.sequence && unit.coveredBy?.sequences.has(source.sequence) === true)) {
      record.units.delete(domain)
    }
    this.recomputeStop(record)
  }

  /** Rederive the aggregate an address projects from its isolated units: one representative per stage. */
  private recomputeStop(record: NotificationRecord): void {
    const stages: Record<NotificationStopStage, NotificationStopStageDetail | undefined> = {
      delivery: undefined, flush: undefined, 'recovery-read': undefined,
    }
    for (const unit of record.units.values()) {
      if (unit.coveredBy?.sequences.has(unit.origin) === true) continue
      if (stages[unit.stage] !== undefined) continue
      stages[unit.stage] = Object.freeze({
        detail: unit.detail,
        ...(unit.lane === undefined ? {} : { lane: unit.lane }),
        occurredAt: unit.occurredAt,
      })
    }
    record.stop = stages.delivery === undefined && stages.flush === undefined && stages['recovery-read'] === undefined
      ? undefined
      : Object.freeze({ stages: Object.freeze(stages) })
  }

  /** The boundary an explicit whole-stage review covers: every standing unit of that stage and every in-flight verification. */
  private captureBoundary(record: NotificationRecord, stage: NotificationStopStage): readonly NotificationBoundaryEntry[] {
    const entries: NotificationBoundaryEntry[] = []
    for (const unit of record.units.values()) {
      // A healed verification is already spent: covering it again changes nothing.
      if (unit.stage !== stage) continue
      if (unit.coveredBy?.sequences.has(unit.origin) === true) continue
      entries.push({ domain: unit.domain, sequence: unit.origin, sessionId: unit.sessionId })
    }
    for (const verification of record.inFlight.values()) {
      if (verification.domain === '' || verification.domain.split(':')[0] !== stage) continue
      if (entries.some(entry => entry.domain === verification.domain && entry.sequence === verification.sequence)) continue
      // An in-flight verification with no unit yet: the boundary records its
      // identity, so its late failure cannot re-establish what the heal covered.
      entries.push({ domain: verification.domain, sequence: verification.sequence, sessionId: verification.sessionId })
    }
    return entries
  }

  /** Whether a successful whole-stage review already spent this verification's outcome. */
  private spentVerification(record: NotificationRecord, domain: string, sessionId: SessionId, sequence: number | undefined): boolean {
    if (sequence === undefined) return false
    // The whole identity, not the sequence alone: a spend names the Session it was made for as well.
    const spent = record.spent.get(`${record.key.memberId}:${domain}`)
    return spent !== undefined && spent.sequence === sequence && spent.sessionId === sessionId
  }

  /**
   * Match durable pending notices against the Agent's REAL queue as one
   * synchronous snapshot: a candidate matches only while an Inbox notice with
   * the same message id and immutable contract sits in this Agent's queue now.
   * That proves only the queued identity — never admission or a completed turn.
   */
  private matchDurablePending(read: NotificationRecoveryReadConfirmed, agent: Agent, lane: NotificationLane): readonly PersistedNotice[] {
    // The read and the queue must describe the SAME Session: two parameters'
    // types state no such equation, so a read of one Session can never attest a
    // notice queued on another.
    if (read.sessionId !== agent.session.id || read.storedSessionId !== agent.session.header.id) return []
    const recovered = read.fold[lane]
    // A fold that withdrew its batch and settled flags is not evidence of anything.
    if (recovered.batch === undefined || !recovered.settled) return []
    const queued: PersistedNotice[] = []
    for (const message of [...agent.inbox.nextStep, ...agent.inbox.nextTurn]) {
      const binding = noticeBindingOf(message)
      if (binding === undefined) continue
      for (const candidate of recovered.pending) {
        if (message.id !== candidate.messageId) continue
        if (!sameNoticeBinding(binding, candidate.binding)) continue
        queued.push(candidate)
        break
      }
    }
    return Object.freeze(queued)
  }

  /**
   * Turn trusted batch digests into covered records: each lane's live material
   * is planned fresh and stands down only when its own `delivered` hashes to the
   * trusted batch. A mismatch leaves the lane uncovered so the activation
   * re-presents the bounded batch. One authority, so a staged-record wake and a
   * recovery read answer identically.
   */
  private verdicts(record: NotificationRecord | undefined, batches: { readonly timely?: string; readonly ordinary?: string },
    sources: { readonly timely?: NoticeSourceBinding; readonly ordinary?: NoticeSourceBinding } | undefined,
    lanes: TwoLaneMaterial): { readonly timely: RecoveredLaneVerdict; readonly ordinary: RecoveredLaneVerdict } {
    // A fact the trusted source never rendered is debt, not coverage: the
    // thread holding it stays owed so the next signature re-attempts it. The
    // timely lane presents fact-level detail, so any ref the source did not
    // render is debt; the ordinary lane presents whole-thread route counts, so
    // its debt is what the source itself recorded as omitted.
    const unpaidThreads = (lane: 'timely' | 'ordinary', source: NoticeSourceBinding | undefined, material: LaneMaterial): readonly AgentTeamThreadRef[] => {
      if (source === undefined) return []
      const rendered = new Set(source.factRefs)
      const owed: AgentTeamThreadRef[] = []
      for (const { item, facts } of material.threads) {
        const threadRef = item.thread.threadRef
        const unpaid = facts.some(fact => {
          if (fact.fact.kind !== 'message' && fact.fact.kind !== 'activity') return lane === 'timely'
          const ref = fact.fact.kind === 'message' ? fact.fact.message.messageRef : fact.fact.activity.activityRef
          return lane === 'timely' ? !rendered.has(ref) : source.omissions.includes(ref)
        })
        if (unpaid) owed.push(threadRef)
      }
      return owed
    }
    // The same rule over Main stream entries: a Main entry the source never
    // rendered is debt, exactly like an unrendered Thread.
    const unpaidMain = (lane: 'timely' | 'ordinary', source: NoticeSourceBinding | undefined, material: LaneMaterial): readonly { readonly projectRef: AgentTeamProjectRef; readonly sequences: readonly number[] }[] => {
      if (source === undefined) return []
      const rendered = new Set(source.factRefs)
      const owed = new Map<string, { readonly projectRef: AgentTeamProjectRef; readonly sequences: number[] }>()
      for (const { project, entries } of material.main) {
        const unpaid: number[] = []
        for (const entry of entries) {
          const ref = mainEntryRef(entry)
          if (ref === undefined) continue
          const delivered = lane === 'timely' ? rendered.has(ref) : !source.omissions.includes(ref)
          if (!delivered) unpaid.push(entry.sequence)
        }
        if (unpaid.length > 0) owed.set(project.projectRef, { projectRef: project.projectRef, sequences: unpaid })
      }
      return [...owed.values()].map(entry => ({ ...entry, sequences: Object.freeze([...entry.sequences]) }))
    }
    const verify = (lane: 'timely' | 'ordinary', batch: string | undefined, material: LaneMaterial): RecoveredLaneVerdict => {
      // Nothing settled rode this lane in the prefix: the read's own complete
      // answer, which is what an unconfirmed wake must not be able to borrow.
      if (batch === undefined) return { kind: 'unproved' }
      const plan = planInboxDelivery({ threads: material.threads, main: material.main.map(({ project, entries }) => ({ projectRef: project.projectRef, entries })), covered: undefined })
      // The digest anchors the whole record the dead process planned, so a
      // changed material re-presents instead of trusting a stale record.
      if (plan.delivered === '' || deliveryBatchId(plan.delivered) !== batch) return { kind: 'stale' }
      return { kind: 'verified', state: {
        covered: plan.delivered, attempt: attemptOf(record, lane),
        undelivered: [...unpaidThreads(lane, sources?.[lane], material)],
        undeliveredMain: [...unpaidMain(lane, sources?.[lane], material)],
      } }
    }
    return {
      timely: verify('timely', batches.timely, lanes.timely),
      ordinary: verify('ordinary', batches.ordinary, lanes.ordinary),
    }
  }

  /**
   * Apply the staged startup read once, merging into the standing coverage:
   * neither lane verifying records nothing at all, because an empty record
   * would read as "this read answered nothing" and drop coverage that stands.
   */
  private consumeStaged(record: NotificationRecord, lanes: TwoLaneMaterial): InboxNoticeDelivery | undefined {
    const staged = record.staged
    if (staged === undefined) return undefined
    record.staged = undefined
    const verdicts = this.verdicts(record, staged.batches, staged.sources, lanes)
    const recovered: InboxNoticeDelivery = {
      ...(verdicts.timely.kind === 'verified' ? { timely: verdicts.timely.state } : {}),
      ...(verdicts.ordinary.kind === 'verified' ? { ordinary: verdicts.ordinary.state } : {}),
    }
    if (recovered.timely === undefined && recovered.ordinary === undefined) return undefined
    // The verified coverage becomes the address's standing bookkeeping: without
    // this write the next ordinary commit would plan against an empty `covered`
    // and re-present the very batch the trusted prefix already answered.
    record.delivery = freezeDelivery({ ...record.delivery, ...recovered })
    return recovered
  }

  /**
   * Apply the operator recovery's OWN read, once, replacing standing coverage
   * with what this round proved, judged against the CURRENT surface: a record
   * or digest is never evidence about the context. Only a recovery whose read
   * and flush both confirmed reaches here.
   */
  private replaceStanding(record: NotificationRecord, read: NotificationRecoveryRead, lanes: TwoLaneMaterial): void {
    const agent = record.agent
    const verdicts = this.verdicts(record, read.batches, read.sources, lanes)
    // Whether the standing record still answers this lane against the CURRENT
    // visible surface, not against the old signature: every fact the lane now
    // owes must still carry its body in the Member's context.
    const surface = visibleTeamSurface(agent)
    // Whether the CURRENT surface still carries what this lane's own contract
    // says a presented notice must carry: timely judges fact-level detail,
    // ordinary judges one counted line per route that ONE current notice
    // carries verbatim with its whole bound range. A reminder is attested only
    // by the notice that carried its renderer identity.
    const reminderOnSurface = (reminder: AgentTeamInboxReminder): boolean => surface.some(entry => {
      // Only a surface that carries a whole timely delivery record can attest a
      // reminder: a half-copied source binds none, so it proves nothing.
      const binding = noticeSourceOf(entry)
      if (binding === undefined || binding.lane !== 'timely') return false
      const ref = `reminder:${reminder.taskRef}:${reminder.kind}:${reminder.baselineSequence}`
      return binding.hintCutoff >= reminder.sequence && binding.factRefs.includes(ref) && !binding.omissions.includes(ref)
    })
    const timelyOnSurface = (material: LaneMaterial): boolean =>
      material.threads.every(({ item, facts, reminders }) => facts.every(fact => isFactOnSurface(surface, fact, item.thread.threadRef))
        && reminders.every(reminderOnSurface))
      && material.main.every(({ project, entries }) => entries.every(entry => isMainEntryOnSurface(surface, entry, project.projectRef)))
    /** One notice presents this line: its own text carries the section verbatim AND its own record binds the whole range. */
    const ordinaryCountPresent = (entry: VisibleTeamSurfaceEntry, line: string, counted: readonly { readonly ref: string; readonly sequence: number }[]): boolean => {
      const source = entry.source
      if (typeof source !== 'object' || source === null) return false
      const formed = source as MessageSource
      if (!isAgentTeamSource(formed)) return false
      if (formed.form !== 'notice' || formed.summary !== TEAM_INBOX_NOTICE_SUMMARY) return false
      if (!entry.text.split('\n\n').includes(line)) return false
      const binding = noticeSourceOf(entry)
      if (binding === undefined || binding.lane !== 'ordinary') return false
      if (!counted.every(item => !binding.omissions.includes(item.ref))) return false
      if (!Number.isSafeInteger(binding.hintCutoff) || binding.hintCutoff < 0) return false
      if (!counted.every(item => binding.hintCutoff >= item.sequence)) return false
      let position = 0
      return counted.every(item => {
        const found = binding.factRefs.indexOf(item.ref, position)
        if (found < 0) return false
        position = found + 1
        return true
      })
    }
    const ordinaryOnSurface = (material: LaneMaterial): boolean =>
      material.threads.every(({ item, facts }) => {
        const threadRef = item.thread.threadRef
        // A Thread Activity is its own detail line and keeps the fact-level contract.
        if (!facts.filter(fact => fact.fact.kind === 'activity' && !fact.direct)
          .every(fact => isFactOnSurface(surface, fact, threadRef))) return false
        const counted = facts.filter(fact => fact.fact.kind === 'message' && !fact.direct)
        if (counted.length === 0) return true
        const newest = counted.at(-1)!
        const address = item.task === undefined ? { threadRef } : { taskRef: item.task.taskRef }
        const line = ordinaryNoticeSummary(item.task === undefined ? { kind: 'thread' } : { kind: 'task' },
          counted.length, formatTeamTimestamp(newest.fact.occurredAt), address)
        return surface.some(entry => ordinaryCountPresent(entry, line, counted.map(fact => ({
          ref: fact.fact.kind === 'message' ? fact.fact.message.messageRef : '', sequence: fact.fact.sequence }))))
      })
      && material.main.every(({ project, entries }) => {
        // A Main entry outside the count — a Thread card — has no criterion here, so the route stays unproven.
        const counted = entries.filter(entry => !entry.direct && (entry.kind === 'message' || entry.kind === 'activity'))
        if (entries.length !== counted.length) return false
        if (counted.length === 0) return true
        const newest = counted.at(-1)!
        const line = ordinaryNoticeSummary({ kind: 'main' }, counted.length, formatTeamTimestamp(newest.occurredAt),
          { projectRef: project.projectRef })
        return surface.some(entry => ordinaryCountPresent(entry, line, counted.map(entry => ({
          ref: mainEntryRef(entry)!, sequence: entry.sequence }))))
      })
    const answeredOnSurface = (name: 'timely' | 'ordinary', material: LaneMaterial): boolean =>
      name === 'timely' ? timelyOnSurface(material) : ordinaryOnSurface(material)
    /**
     * The timely lane's own presented subset: the same surface this apply read,
     * through the same per-item criteria, selects the original facts, reminders
     * and Main entries it currently carries in full — order and identity kept.
     */
    const presentedTimely = (material: LaneMaterial): LaneMaterial => ({
      threads: material.threads.flatMap(({ item, facts, reminders }) => {
        const presentedFacts = facts.filter(fact => isFactOnSurface(surface, fact, item.thread.threadRef))
        const presentedReminders = reminders.filter(reminderOnSurface)
        return presentedFacts.length === 0 && presentedReminders.length === 0
          ? [] : [{ item, facts: presentedFacts, reminders: presentedReminders }]
      }),
      main: material.main.flatMap(({ project, entries }) => {
        const presented = entries.filter(entry => isMainEntryOnSurface(surface, entry, project.projectRef))
        return presented.length === 0 ? [] : [{ project, entries: presented }]
      }),
    })
    /**
     * The ordinary lane's own presented subset: one Thread/Task item or Project
     * Main item is one ROUTE, judged by the same per-route criteria over exactly
     * its own facts, so a route is selected whole or stays owed.
     */
    const presentedOrdinary = (material: LaneMaterial): LaneMaterial => ({
      threads: material.threads.filter(({ item, facts, reminders }) =>
        facts.length > 0 && ordinaryOnSurface({ threads: [{ item, facts, reminders }], main: [] })),
      main: material.main.filter(route =>
        route.entries.length > 0 && ordinaryOnSurface({ threads: [], main: [route] })),
    })
    // Every verdict is judged against the current surface, not only `stale`: a
    // digest that verifies can still name a body this generation cropped away,
    // so `verified` keeps its record only while the surface still answers it.
    const lane = (name: 'timely' | 'ordinary', verdict: RecoveredLaneVerdict): LaneDeliveryState | undefined => {
      const material = name === 'timely' ? lanes.timely : lanes.ordinary
      if (verdict.kind === 'verified') {
        // The digest verifies against the live material, so this read proved the
        // batch the notice answered. A notice queued and never admitted has
        // presented nothing yet, which is not a reason to drop the lane: the
        // notice is still legitimately queued and the read that proved this
        // batch is on record.
        if (answeredOnSurface(name, material)) return verdict.state
        const source = read.kind === 'confirmed' ? read.sources[name] : undefined
        if (source !== undefined && read.batches[name] !== undefined
          && read.kind === 'confirmed'
          && this.matchDurablePending(read, agent, name).some(notice => sameNoticeBinding(notice.binding, source))) {
          // The original notice is still queued with its whole contract: the
          // coverage this read proved keeps standing, together with the debt
          // that source recorded. Nothing here says the body was presented.
          return verdict.state
        }
        return undefined
      }
      if (verdict.kind === 'stale') {
        // The digest names material that moved, so the standing record says
        // nothing about what the context carries now. The CURRENT plan's own
        // delivered record over what the surface answers is this lane's coverage.
        const claimable = name === 'timely'
          ? presentedTimely(material)
          : answeredOnSurface(name, material)
            ? material
            : presentedOrdinary(material)
        const current = planInboxDelivery({ threads: claimable.threads, main: claimable.main.map(({ project, entries }) => ({ projectRef: project.projectRef, entries })) , covered: undefined })
        if (current.delivered === '') return undefined
        return { covered: current.delivered, attempt: attemptOf(record, name), undelivered: [], undeliveredMain: [] }
      }
      // This read proved no settled batch for this lane, so the standing record
      // is not evidence about the context: rebuild from the surface. Nothing
      // presented — or nothing the planner can deliver — leaves the lane
      // unkept, even when the old record was non-empty.
      const presented = name === 'timely' ? presentedTimely(material) : presentedOrdinary(material)
      const current = planInboxDelivery({ threads: presented.threads, main: presented.main.map(({ project, entries }) => ({ projectRef: project.projectRef, entries })) , covered: undefined })
      if (current.delivered === '') return undefined
      return { covered: current.delivered, attempt: attemptOf(record, name), undelivered: [], undeliveredMain: [] }
    }
    const timely = lane('timely', verdicts.timely)
    const ordinary = lane('ordinary', verdicts.ordinary)
    record.delivery = timely === undefined && ordinary === undefined
      ? undefined
      : freezeDelivery({ ...(timely === undefined ? {} : { timely }), ...(ordinary === undefined ? {} : { ordinary }) })
  }
}

/**
 * One lane state as its own value: the undelivered lists are copied, so a
 * reader that keeps this never sees a later attempt change it. Freezing alone
 * only forbids writes; it does not detach what the record still owns.
 */
function freezeLane(state: LaneDeliveryState): LaneDeliveryState {
  return Object.freeze({
    covered: state.covered,
    attempt: state.attempt,
    undelivered: Object.freeze([...state.undelivered]),
    ...(state.undeliveredMain === undefined
      ? {}
      : { undeliveredMain: Object.freeze(state.undeliveredMain.map(entry => Object.freeze({ projectRef: entry.projectRef, sequences: Object.freeze([...entry.sequences]) }))) }),
  })
}

/** One delivery record as a value: every lane state detached, so a later write cannot reach a reader's copy. */
function freezeDelivery(delivery: InboxNoticeDelivery): InboxNoticeDelivery {
  return Object.freeze({
    ...(delivery.timely === undefined ? {} : { timely: freezeLane(delivery.timely) }),
    ...(delivery.ordinary === undefined ? {} : { ordinary: freezeLane(delivery.ordinary) }),
  })
}

/** One stage failure as a value: the covered boundary keeps its own set, so no reader shares it. */
function freezeUnit(unit: NotificationFailureUnit): NotificationFailureUnit {
  return Object.freeze({
    domain: unit.domain, stage: unit.stage, detail: unit.detail, lane: unit.lane,
    occurredAt: unit.occurredAt, sessionId: unit.sessionId, origin: unit.origin,
    coveredBy: unit.coveredBy === undefined
      ? undefined
      : Object.freeze({ sessionId: unit.coveredBy.sessionId, sequences: new Set(unit.coveredBy.sequences) }),
  })
}

/** One stop as a value: every stage detail copied, for the same reason as a lane state. */
function freezeStop(stop: NotificationStop): NotificationStop {
  const detail = (stage: NotificationStopStage): NotificationStopStageDetail | undefined => {
    const found = stop.stages[stage]
    return found === undefined ? undefined : Object.freeze({ ...found })
  }
  return Object.freeze({
    stages: Object.freeze({ delivery: detail('delivery'), flush: detail('flush'), 'recovery-read': detail('recovery-read') }),
  })
}

function attemptOf(record: NotificationRecord | undefined, lane: NotificationLane): number {
  return (lane === 'timely' ? record?.attempts.timely : record?.attempts.ordinary) ?? 0
}

/**
 * The one place a普通 (non-direct) count line is written. Both the Thread/Task
 * route line and the Main stream line come from here, so a later recovery
 * comparison reuses this same rule instead of a second hand-written one. Pure:
 * it reads no ledger, checks no permission and produces no fact — the caller
 * has already decided the count, the address and which fact is newest.
 */
export function ordinaryNoticeSummary(route: { readonly kind: 'thread' } | { readonly kind: 'task' } | { readonly kind: 'main' },
  count: number, newestAt: string, address: { readonly threadRef?: AgentTeamThreadRef; readonly taskRef?: AgentTeamTaskRef; readonly projectRef?: AgentTeamProjectRef }): string {
  const label = route.kind === 'main'
    ? 'Main stream'
    : route.kind === 'task'
      ? `Task ${address.taskRef}`
      : `Thread ${address.threadRef}`
  const project = route.kind === 'main' ? ` · Project ${address.projectRef}` : ''
  return `${label}: ${count} unread update${count === 1 ? '' : 's'}${project} · newest at ${newestAt}.`
}
