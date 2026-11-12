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
    const recoveryNotices = adapter.requests.slice(0, requestsBefore).flatMap(request => {
      const messages = (request as { messages?: ReadonlyArray<{ source?: { kind?: string; summary?: string }; content?: ReadonlyArray<{ type?: string; text?: string }> }> }).messages ?? []
      const texts: string[] = []
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        const source = messages[index]!.source
        if (source?.kind === memberTimeContextName || source?.kind === memberContextName) continue
        if (source?.summary !== 'Team Inbox has unread work.') break
        texts.unshift(messages[index]!.content?.map(part => part.text ?? '').join('\n') ?? '')
      }
      return texts
    })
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
    if (assertNewFact) {
      const started = await boot.ctx.agentTeam.startThread({
        requestId: requestId('n09-recovery-new-thread'), workspaceId: boot.workspaceId, projectRef: projectRef as never,
        kind: 'discussion', body: `@${handle} ${NEW_BODY}`,
      })
      if (started.kind !== 'committed') throw new Error(`new-fact Thread did not commit: ${JSON.stringify(started)}`)
      await agent.whenIdle()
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
      ...(assertNewFact ? { newBodyRequested, oldBodyStillQueued, newRequestCount: adapter.requests.length - requestsBefore, newRequestSummaries, omittedFooter } : {}),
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
