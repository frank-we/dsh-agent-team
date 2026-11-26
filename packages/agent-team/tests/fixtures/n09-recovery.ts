/**
 * N09 recovery process: boots a FRESH Member composition over the killed
 * producer's durable mediums (ledger SQLite + Session JSONL under the same
 * root), lets the boot activation run the N09 trusted rederivation, and
 * reports what the fresh process did — what is queued for the Member, whether
 * any model request was spent, and whether a NEW external fact arms a fresh
 * batch. It reads only the public durable mediums; nothing is seeded from the
 * producer.
 *
 * N09_ASSERT=new-fact additionally delivers a brand-new Thread mention after
 * activation, so the report distinguishes "the trusted cutoff stood down" from
 * "nothing was eligible": the new fact must produce exactly one fresh Adapter
 * request, and the pre-kill body must never appear in it nor stay queued.
 */

import { bootMemberHarness, ScriptedAdapter, requestId, textResponse } from '../helpers/member-boot.ts'
import { StoredSessionReader } from '../../src/stored-session-reader.ts'
import { name as memberContextName } from '../../src/member-context.ts'
import { name as memberTimeContextName } from '../../src/member-time-context.ts'
/** The loop-owned source kind of the Host's own runtime-context snapshot message. */
const hostRuntimeContextKind = 'runtime-context'

/** The summary a delivered Team Inbox notice carries; every other message ends the trailing scan. */
const teamInboxSummary = 'Team Inbox has unread work.'

/** One message of a model request, as far as the trailing notice scan reads it. */
interface RequestMessage {
  readonly source?: { readonly kind?: string; readonly summary?: string; readonly form?: string }
  readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>
}

/**
 * The Team Inbox notice texts a request carried, read off its trailing end.
 *
 * A Host that composes its own dynamic context appends that snapshot as a loop-owned user message between the Team
 * notices and the Member's context blocks, so the scan steps over that one source kind — and over the Member's own
 * context blocks — instead of stopping on them. Every other message still ends the scan, which is what keeps an older
 * notice from being read as one this process delivered.
 */
const trailingTeamInboxNotices = (messages: readonly RequestMessage[]): readonly string[] => {
  const texts: string[] = []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const source = messages[index]!.source
    if (source?.kind === memberTimeContextName || source?.kind === memberContextName) continue
    if (source?.kind === hostRuntimeContextKind) continue
    if (source?.summary !== teamInboxSummary) break
    texts.unshift(messages[index]!.content?.map(part => part.text ?? '').join('\n') ?? '')
  }
  return texts
}

/**
 * The step-over predicate, stated as a rule rather than as one sample: step over the Host's own runtime-context
 * message **by its `source.kind`**, never by `form`. The loop emits two shapes of that one source — a snapshot
 * carrying `form: 'snapshot'` with `sections`, and a cleared marker with **no `form`** whose body is
 * `Current runtime context: none. …` — so a `form` test steps over one shape and stops on the other.
 */
const hostRuntimeContextCleared = 'Current runtime context: none. Earlier runtime-context snapshots no longer apply.'

/**
 * The scan's own control, in the shape a real request has: the notice this activation delivered sits behind an older
 * notice and an ordinary message, and the Host's runtime-context snapshot plus the Member's clock block trail it. It
 * fails both ways — if that one Host source is not stepped over, the trailing block ends the scan and this report
 * carries no notice at all; if the step-over is broad enough to walk past the ordinary message too, the report gains a
 * notice this activation never delivered.
 */
const scanControl = trailingTeamInboxNotices([
  { source: { summary: teamInboxSummary }, content: [{ type: 'text', text: 'an older notice this activation does not carry' }] },
  { source: { kind: 'user' }, content: [{ type: 'text', text: 'an ordinary message from the Human' }] },
  { source: { summary: teamInboxSummary }, content: [{ type: 'text', text: 'the notice this activation delivered' }] },
  // Spelled out rather than read from the constant above: this sample is what fails when that constant stops naming
  // the loop's own runtime-context source, and one reusing the constant would agree with any rename instead.
  { source: { kind: 'runtime-context', form: 'snapshot' }, content: [{ type: 'text', text: 'Current runtime context.' }] },
  { source: { kind: memberTimeContextName }, content: [{ type: 'text', text: 'Team clock sampled while preparing turn 1, step 1.' }] },
])
if (scanControl.length !== 1 || scanControl[0] !== 'the notice this activation delivered') {
  throw new Error(`the notice scan does not read exactly this activation's own notice: it read ${JSON.stringify(scanControl)}`)
}

/**
 * The second shape of that same source: a cleared marker with no `form`. A step-over keyed on `form: 'snapshot'` passes
 * the control above and fails here, which is the whole reason the rule above names `kind`.
 */
const scanControlCleared = trailingTeamInboxNotices([
  { source: { summary: teamInboxSummary }, content: [{ type: 'text', text: 'the notice this activation delivered' }] },
  { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: hostRuntimeContextCleared }] },
  { source: { kind: memberTimeContextName }, content: [{ type: 'text', text: 'Team clock sampled while preparing turn 1, step 1.' }] },
])
if (scanControlCleared.length !== 1 || scanControlCleared[0] !== 'the notice this activation delivered') {
  throw new Error(`the notice scan stops on the cleared runtime-context shape: it read ${JSON.stringify(scanControlCleared)}`)
}

const env = (key: string): string => {
  const value = process.env[key]
  if (value === undefined || value === '') throw new Error(`missing ${key}`)
  return value
}

const NEW_BODY = 'a brand-new fact after the trusted cutoff'

async function main(): Promise<void> {
  const root = env('N09_ROOT')
  const sessionId = env('N09_SESSION')
  const projectRef = env('N09_PROJECT')
  const oldBody = process.env.N09_OLD_BODY ?? ''
  const assertNewFact = process.env.N09_ASSERT === 'new-fact'
  const compactFence = process.env.N09_ASSERT === 'compact-fence'
  const handle = env('N09_HANDLE')
  // A deterministic corrupt-read window inside the fresh recovery process:
  // the stored-prefix fold's evidence read fails for one Session, so the
  // recovery must block its rederivation instead of presenting anything.
  const corruptReadFor = process.env.N09_CORRUPT_READ
  let restoreRead: (() => void) | undefined
  if (corruptReadFor !== undefined) {
    const prototype = StoredSessionReader.prototype as unknown as {
      read: (id: string) => Promise<{ ok: boolean; failure?: { kind: string; sessionId: string; detail: string } }>
    }
    const originalRead = prototype.read
    prototype.read = async function (id: string) {
      // The real read first: the corrupt answer carries the backend identity
      // this read actually captured, so the failure is on the live capability.
      const result = await originalRead.call(this, id)
      if (id === corruptReadFor) {
        return { ok: false, persistedOn: (result as { persistedOn?: symbol }).persistedOn,
          failure: { kind: 'corrupt', sessionId: id, detail: 'recovery-process corrupt read (test seam)' } }
      }
      return result
    }
    restoreRead = () => { prototype.read = originalRead }
  }

  const adapter = new ScriptedAdapter()
  // A window whose recovery activation legitimately spends a request must have
  // its answer ready before that request starts: the empty script throws inside
  // the stream, the settlement fails, and M05 latches the unclosed attempt that
  // blocks every later normal. The count is explicit per window, so an
  // unexpected extra request still fails on the empty queue.
  const answerCount = Number(process.env.N09_RECOVERY_ANSWERS ?? 0)
  for (let index = 0; index < answerCount; index += 1) adapter.enqueue(textResponse('Acknowledged.'))
  const boot = await bootMemberHarness(adapter, 'jsonl', { root }, false, 'sqlite')
  try {
    const agent = await (async () => {
      for (let index = 0; index < 400; index += 1) {
        const found = boot.ctx.agents.get(sessionId as never)
        if (found !== undefined) return found
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      throw new Error('the Member was not activated by the recovery boot')
    })()
    await agent.whenIdle()

    const status = boot.ctx.agentTeam.members().find(entry => entry.member.memberId === (process.env.N09_MEMBER ?? ''))!
    // Read-only witness of the durable route ledger: the rows exactly as the
    // operations table holds them, ordered by sequence. Nothing here derives a
    // second admission truth; the assertions decide what the rows mean.
    const readRouteRows = (): Array<Record<string, unknown>> => [...boot.storageDomain.get('agent_team')!.table('operations').entries()]
      .map(([, value]) => value as unknown as { sequence: number; kind: string; data: Record<string, unknown> })
      .filter(operation => operation.kind.startsWith('team/route-'))
      .sort((left, right) => left.sequence - right.sequence)
      .map(operation => {
        const attempt = operation.data.attempt as { attemptId?: string; sessionId?: string; memberId?: string; route?: unknown } | undefined
        return {
          sequence: operation.sequence, kind: operation.kind,
          ...(attempt === undefined ? {} : { attempt }),
          ...(attempt?.attemptId === undefined ? {} : { attemptId: attempt.attemptId }),
          ...(attempt?.sessionId === undefined ? {} : { sessionId: attempt.sessionId }),
          ...(attempt?.memberId === undefined ? {} : { memberId: attempt.memberId }),
          ...(attempt?.route === undefined ? {} : { route: attempt.route }),
          ...(operation.data.phase === undefined ? {} : { phase: operation.data.phase }),
          ...(operation.data.turn === undefined ? {} : { turn: operation.data.turn }),
          ...(operation.data.step === undefined ? {} : { step: operation.data.step }),
          ...(operation.data.sessionCutoffSeq === undefined ? {} : { sessionCutoffSeq: operation.data.sessionCutoffSeq }),
          ...(operation.data.pendingMessageIds === undefined ? {} : { pendingMessageIds: operation.data.pendingMessageIds }),
          ...(operation.data.stage === undefined ? {} : { stage: operation.data.stage }),
          ...(operation.data.detail === undefined ? {} : { detail: operation.data.detail }),
          ...(operation.data.settlementType === undefined ? {} : { settlementType: operation.data.settlementType }),
          ...(operation.data.settlementSeq === undefined ? {} : { settlementSeq: operation.data.settlementSeq }),
          ...(operation.data.headerSeq === undefined ? {} : { headerSeq: operation.data.headerSeq }),
        }
      })
    const sessionCounts = (): { headers: number; userMessages: number; assistantMessages: number; turnEnds: number } => {
      const events = agent.session.ownEvents() as unknown as ReadonlyArray<{ type?: string }>
      const count = (type: string): number => events.filter(event => event.type === type).length
      return { headers: count('request/header'), userMessages: count('user/message'), assistantMessages: count('assistant/message'), turnEnds: count('turn/end') }
    }
    const sessionAtActivation = sessionCounts()
    const routeRowsAtActivation = readRouteRows()
    const eventSeqs = (type: string): number[] => (agent.session.ownEvents() as unknown as ReadonlyArray<{ type?: string; seq?: number }>)
      .filter(event => event.type === type).map(event => Number(event.seq))
    const settlementsAtActivation = eventSeqs('assistant/message')
    const headersAtActivation = eventSeqs('request/header')
    // F15: the write fence across the recovery window. The stored notice's
    // bodies were cropped before the kill, so an active Member write is
    // refused until an explicit read lands — the fence holds through the
    // trusted rederivation.
    let fence: { readonly refused: string; readonly accepted: boolean; readonly afterDetail?: string } | undefined
    if (compactFence) {
      const memberActor = { kind: 'member' as const, memberId: env('N09_MEMBER') as never, handle }
      const write = { requestId: requestId('n09-fence-write'), workspaceId: boot.workspaceId, threadRef: env('N09_THREAD') as never, body: 'a write the cropped notice does not authorize', baseRevision: Number(env('N09_THREAD_REVISION')) }
      const refused = await boot.ctx.agentTeam['replyAs'](memberActor, write).then(result => result.kind, (error: unknown) => String(error))
      const refusedAfterRead = await (async () => {
        const read = await boot.ctx.agentTeam.readThreadForAgent(agent, { requestId: requestId('n09-fence-read'), workspaceId: boot.workspaceId, threadRef: env('N09_THREAD') as never })
        const revision = (read as unknown as { value?: { thread?: { revision?: number } }; thread?: { revision?: number } }).value?.thread?.revision ?? (read as unknown as { thread?: { revision?: number } }).thread?.revision ?? 0
        const after = await boot.ctx.agentTeam['replyAs'](memberActor, { ...write, requestId: requestId('n09-fence-write-after-read'), baseRevision: revision }).then(result => ({ kind: result.kind }), (error: unknown) => ({ thrown: String(error) }))
        return after as { readonly kind?: string; readonly thrown?: string }
      })()
      fence = { refused, accepted: refusedAfterRead.kind === 'committed', afterDetail: JSON.stringify(refusedAfterRead) }
    }
    const queuedBefore = [...agent.inbox.nextStep, ...agent.inbox.nextTurn].map(message => message.id)
    const requestsBefore = adapter.requests.length
    const oldBodyRequestedBefore = adapter.requests.some(request => JSON.stringify(request).includes(oldBody))
    const queuedTextsBefore = [...agent.inbox.nextStep, ...agent.inbox.nextTurn].map(message => JSON.stringify(message.content))
    // What the recovery activation's own request presented: every Team Inbox
    // notice it carried, split into the refs rendered with a full body and
    // the refs folded to an identity line. F14 asserts this re-attempt
    // against the producer's own trusted record (folded before its kill),
    // so nothing here reads the recovery's own appended notice back.
    // The notices this process's own activation delivered, read off the
    // trailing end of the request it spent: the harness appends the claimed
    // inbox messages, then the Member's own context blocks (identity,
    // ownership, participation, memory) and the turn's clock snapshot, so the
    // fresh notices are the notice-form messages the trailing Host context
    // blocks sit behind, and the rebuilt historical ones never pose as the
    // re-attempt. Each is split into the refs rendered with a full body and
    // the refs folded to an identity line; F14 asserts this re-attempt against
    // the producer's own trusted record (folded before its kill), so nothing
    // here reads the recovery's log back as its own source.
    const recoveryNotices = adapter.requests.slice(0, requestsBefore).flatMap(request =>
      trailingTeamInboxNotices((request as { messages?: readonly RequestMessage[] }).messages ?? []))
    const noticeRefs = (text: string): { detail: string[]; identity: string[] } => {
      const detail: string[] = []
      const identity: string[] = []
      for (const block of text.split(/\n(?=Direct Team mention)/)) {
        const ref = /Message ref: (message:[0-9a-f-]+)/.exec(block)?.[1]
        if (ref === undefined) continue
        if (/^Direct Team mention — already in current context/.test(block)) identity.push(ref)
        else if (/\nMessage: /.test(block)) detail.push(ref)
      }
      return { detail, identity }
    }
    const recoveryNotice = recoveryNotices.map(text => ({ ...noticeRefs(text), text }))
    // The recovery window's own evidence, read from the live process and the
    // ledger. With N09_ORDINARY_THREAD the ledger's own unread on the Thread
    // the capped activation deferred stays owed; with N09_RECEIPT_ACTIVITY the
    // Member's own control listing still names the receipt and the Member's
    // own narrow control read confirms it.
    let control: { receiptListed?: boolean; controlReadCommitted?: boolean; ordinaryUnreadAfter: number } | undefined
    if (process.env.N09_ORDINARY_THREAD !== undefined || process.env.N09_RECEIPT_ACTIVITY !== undefined) {
      const ordinaryThreadRef = process.env.N09_ORDINARY_THREAD
      const ordinaryUnreadAfter = ordinaryThreadRef === undefined ? 0
        : boot.ctx.agentTeam.inboxForAgent(agent, { workspaceId: boot.workspaceId }).items
          .find(item => item.thread.threadRef === ordinaryThreadRef)?.unreadCount ?? 0
      const receiptActivity = process.env.N09_RECEIPT_ACTIVITY
      if (receiptActivity === undefined) {
        control = { ordinaryUnreadAfter }
      } else {
        const receiptListed = boot.ctx.agentTeam.controlInboxForAgent(agent).items
          .some(item => item.activityRef === receiptActivity && item.kind === 'close')
        const read = await boot.ctx.agentTeam.readControlFactForAgent(agent, {
          requestId: requestId('n09-control-read'), activityRef: receiptActivity as never,
        })
        control = { ordinaryUnreadAfter, receiptListed, controlReadCommitted: read.committed }
      }
    }
    let newBodyRequested = false
    let oldBodyStillQueued = false
    let newRequestSummaries: Array<{ hasOldBody: boolean; hasNewBody: boolean; noticeHead?: string }> = []
    let repairedState: { stopClassBeforeRepair: string | null; stopCleared: boolean; repairedRequests: number; repairedBodyPresented: boolean } | undefined
    let omittedFooter: string | null = null
    let stoppedWindow: Record<string, unknown> | undefined
    if (assertNewFact) {
      // Observe the typed stops this new fact's own automatic path throws; the
      // listener never constructs one. It is registered before the fact so a
      // refusal during that delivery is the window's evidence, not a replay.
      const routeStops: Array<{ kind: string; detail?: string }> = []
      const offStop = boot.ctx.on('agent/error', payload => {
        if (payload.agent !== agent) return
        const stop = (payload.error as { stop?: { kind?: unknown; detail?: unknown } }).stop
        if (stop === undefined) return
        routeStops.push({ kind: String(stop.kind), ...(typeof stop.detail === 'string' ? { detail: stop.detail } : {}) })
      })
      const started = await boot.ctx.agentTeam.startThread({
        requestId: requestId('n09-recovery-new-thread'), workspaceId: boot.workspaceId, projectRef: projectRef as never,
        kind: 'discussion', body: `@${handle} ${NEW_BODY}`,
      })
      if (started.kind !== 'committed') throw new Error(`new-fact Thread did not commit: ${JSON.stringify(started)}`)
      await agent.whenIdle()
      offStop()
      newBodyRequested = adapter.requests.slice(requestsBefore).some(request => JSON.stringify(request).includes(NEW_BODY))
      oldBodyStillQueued = [...agent.inbox.nextStep, ...agent.inbox.nextTurn]
        .some(message => JSON.stringify(message).includes(oldBody))
      newRequestSummaries = adapter.requests.slice(requestsBefore).map(request => {
        const text = JSON.stringify(request)
        const index = text.indexOf('Team Inbox has unread work')
        return { hasOldBody: text.includes(oldBody), hasNewBody: text.includes(NEW_BODY),
          ...(index >= 0 ? { noticeHead: text.slice(index, index + 400) } : {}) }
      })
      // The omission footer is the discoverability evidence: the new notice
      // names the unread debt it could not expand, with the Inbox route.
      const freshNotices = adapter.requests.slice(requestsBefore).flatMap(request =>
        (request as { messages?: ReadonlyArray<{ source?: { summary?: string }; content?: ReadonlyArray<{ type?: string; text?: string }> }> }).messages ?? [])
        .filter(message => message.source?.summary === 'Team Inbox has unread work.')
        .map(message => message.content?.map(part => part.text ?? '').join('\n') ?? '')
      const footer = freshNotices.map(text => /Direct Team signals? not expanded: (\d+)/.exec(text)?.[1]).find(match => match !== undefined)
      omittedFooter = footer ?? null
      // The stopped window's own evidence: its public projection, its typed
      // stops, its read-only ledger rows, its original Session and the fresh
      // fact's own durable row. Nothing below derives a second admission truth.
      const memberId = process.env.N09_MEMBER
      const application = memberId === undefined || memberId === '' ? undefined
        : boot.ctx.agentTeam.memberModelTarget({ memberId: memberId as never, workspaceId: boot.workspaceId }).application
      const queuedAfter = [...agent.inbox.nextStep, ...agent.inbox.nextTurn].map(message => message.id)
      const queuedTextsAfter = [...agent.inbox.nextStep, ...agent.inbox.nextTurn].map(message => JSON.stringify(message.content))
      const events = agent.session.ownEvents() as unknown as ReadonlyArray<{ type?: string; seq?: number; data?: unknown }>
      const freshFactRow = [...boot.storageDomain.get('agent_team')!.table('operations').entries()]
        .map(([, value]) => value as unknown as { sequence: number; kind: string; data: { thread?: { threadRef?: string } } })
        .find(operation => operation.kind === 'team/thread-started'
          && operation.data.thread?.threadRef === started.thread.threadRef)
      const routeRows = readRouteRows()
      const newest = (kind: string): Record<string, unknown> | undefined => routeRows.filter(row => row.kind === kind).at(-1)
      const preparedRow = newest('team/route-admission-prepared')
      const pauseRow = newest('team/route-admission-paused')
      const associationRow = newest('team/route-request-associated')
      const committedRow = newest('team/route-migration-committed')
      const pauseSequence = Number(pauseRow?.sequence ?? Number.POSITIVE_INFINITY)
      const sessionAfterFact = sessionCounts()
      const freshFactUnread = boot.ctx.agentTeam.inboxForAgent(agent, { workspaceId: boot.workspaceId }).items
        .find(item => item.thread.threadRef === started.thread.threadRef)?.unreadCount ?? 0
      // The original debt's own discoverability, bound to the identity the
      // parent froze for this window: its exact unread count comes from the
      // same public inbox projection the window's recovery rederives.
      const debtThreadRef = process.env.N09_DEBT_THREAD ?? null
      const debtMessageRef = process.env.N09_DEBT_MESSAGE ?? null
      const debtUnread = debtThreadRef === null ? undefined
        : boot.ctx.agentTeam.inboxForAgent(agent, { workspaceId: boot.workspaceId }).items
          .find(item => item.thread.threadRef === debtThreadRef)?.unreadCount ?? 0
      stoppedWindow = {
        actor: { memberId: process.env.N09_MEMBER ?? null, sessionId },
        prepared: preparedRow === undefined ? undefined : {
          sequence: preparedRow.sequence, attemptId: preparedRow.attemptId, sessionId: preparedRow.sessionId,
          memberId: preparedRow.memberId, phase: preparedRow.phase, turn: preparedRow.turn, step: preparedRow.step,
          attempt: preparedRow.attempt as Record<string, unknown> | undefined,
          ...(preparedRow.sessionCutoffSeq === undefined ? {} : { sessionCutoffSeq: Number(preparedRow.sessionCutoffSeq) }),
          ...(preparedRow.pendingMessageIds === undefined ? {} : { pendingMessageIds: preparedRow.pendingMessageIds as readonly string[] }),
        },
        pause: pauseRow === undefined ? undefined : {
          sequence: pauseRow.sequence, attemptId: pauseRow.attemptId, sessionId: pauseRow.sessionId,
          memberId: pauseRow.memberId, stage: pauseRow.stage, detail: pauseRow.detail,
          attempt: pauseRow.attempt as Record<string, unknown> | undefined,
        },
        association: associationRow === undefined ? undefined : { sequence: associationRow.sequence, attemptId: associationRow.attemptId },
        committed: committedRow === undefined ? undefined : { sequence: committedRow.sequence },
        ledgerAtActivation: routeRowsAtActivation,
        ledgerAfterFact: routeRows,
        ...(debtThreadRef === null || debtMessageRef === null || debtUnread === undefined ? {} : {
          originalDebt: { threadRef: debtThreadRef, messageRef: debtMessageRef, unreadCount: debtUnread },
        }),
        application,
        stops: routeStops,
        diagnosticClass: status?.diagnostic?.class ?? null,
        requests: { before: requestsBefore, after: adapter.requests.length },
        admission: {
          preparedRowsAfter: routeRows.filter(row => row.kind === 'team/route-admission-prepared' && Number(row.sequence) > pauseSequence).length,
          userMessagesBefore: sessionAtActivation.userMessages,
          userMessagesAfter: sessionAfterFact.userMessages,
        },
        input: {
          noticeId: process.env.N09_OLD_NOTICE ?? null,
          noticeQueuedBefore: process.env.N09_OLD_NOTICE === undefined ? -1 : queuedBefore.filter(id => id === process.env.N09_OLD_NOTICE).length,
          noticeQueuedAfter: process.env.N09_OLD_NOTICE === undefined ? -1 : queuedAfter.filter(id => id === process.env.N09_OLD_NOTICE).length,
          queuedBefore, queuedAfter,
          oldBodyRequested: oldBodyRequestedBefore,
          oldBodyStillQueued,
        },
        freshFact: {
          threadRef: started.thread.threadRef,
          ledgerThreadRef: (freshFactRow?.data.thread as { threadRef?: string } | undefined)?.threadRef,
          sequence: freshFactRow?.sequence, commitKind: started.kind, unread: freshFactUnread,
        },
        session: {
          settlementsBefore: settlementsAtActivation,
          settlementsAfter: events.filter(event => event.type === 'assistant/message').map(event => event.seq),
          headersBefore: headersAtActivation,
          headersAfter: events.filter(event => event.type === 'request/header').map(event => event.seq),
          turnEndsAfter: events.filter(event => event.type === 'turn/end').map(event => ({ seq: event.seq, reason: (event.data as { reason?: unknown } | undefined)?.reason })),
        },
        store: { ledger: boot.ledgerSqlitePath, sessions: `${boot.root}/sessions`, witness: boot.ledgerSqlitePath !== undefined },
      }
    }

    // The fault-keeping window: a brand-new external fact arrives while the
    // stored read is still failing — the automatic path must present nothing.
    let faultedCommitRequests: number | undefined
    if (corruptReadFor !== undefined) {
      const beforeFaultedCommit = adapter.requests.length
      const faulted = await boot.ctx.agentTeam.startThread({
        requestId: requestId('n09-faulted-commit'), workspaceId: boot.workspaceId, projectRef: projectRef as never,
        kind: 'discussion', body: `@${handle} a fact that lands while the rederivation is blocked`,
      })
      if (faulted.kind !== 'committed') throw new Error(`faulted commit did not land: ${JSON.stringify(faulted)}`)
      await agent.whenIdle()
      await new Promise(resolve => setTimeout(resolve, 25))
      faultedCommitRequests = adapter.requests.length - beforeFaultedCommit
      // Repair inside the same recovery process: the stored read succeeds
      // again, the explicit recovery re-verifies, and the durable debt is
      // presented by the recovery continuation.
      if (restoreRead !== undefined) restoreRead()
      adapter.enqueue(textResponse('Acknowledged.'))
      const stopBeforeRepair = boot.ctx.agentTeam.members()
        .find(entry => entry.member.memberId === (process.env.N09_MEMBER ?? ''))!.diagnostic
      await boot.ctx.agentTeam.recoverMember({ requestId: requestId('n09-repair'), workspaceId: boot.workspaceId, memberId: process.env.N09_MEMBER as never })
      const repairedAgent = boot.ctx.agents.get(sessionId as never)!
      await repairedAgent.whenIdle()
      await new Promise(resolve => setTimeout(resolve, 25))
      repairedState = {
        stopClassBeforeRepair: stopBeforeRepair?.class ?? null,
        stopCleared: boot.ctx.agentTeam.members()
          .find(entry => entry.member.memberId === (process.env.N09_MEMBER ?? ''))!.diagnostic === undefined,
        repairedRequests: adapter.requests.length - faultedCommitRequests - beforeFaultedCommit,
        repairedBodyPresented: JSON.stringify(adapter.requests).includes('claimed window body') || JSON.stringify(adapter.requests).includes('admitted target body'),
      }
    }

    const report = {
      ok: true,
      activated: true,
      diagnosticClass: status?.diagnostic?.class ?? null,
      faultedCommitRequests,
      repairedState: typeof repairedState !== 'undefined' ? repairedState : undefined,
      queuedBefore: queuedBefore.length,
      queuedTextsBefore,
      adapterRequestsBefore: requestsBefore,
      oldBodyRequested: oldBodyRequestedBefore,
      recoveryNotices: recoveryNotice,
      control,
      ...(assertNewFact ? { newBodyRequested, oldBodyStillQueued, newRequestCount: adapter.requests.length - requestsBefore, newRequestSummaries, omittedFooter, stoppedWindow } : {}),
      ...(fence === undefined ? {} : { fence }),
    }
    process.stdout.write(JSON.stringify(report) + '\n')
  } finally {
    await boot.dispose()
  }
  process.exit(0)
}

main().catch((error: unknown) => {
  const stack = error instanceof Error ? (error.stack ?? error.message) : String(error)
  process.stdout.write(JSON.stringify({ ok: false, error: stack }) + '\n')
  process.exit(1)
})
