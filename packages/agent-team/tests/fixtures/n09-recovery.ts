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

import { bootMemberHarness, ScriptedAdapter, requestId } from '../helpers/member-boot.ts'
import { StoredSessionReader } from '../../src/stored-session-reader.ts'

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
  const oldBody = env('N09_OLD_BODY')
  const assertNewFact = process.env.N09_ASSERT === 'new-fact'
  const handle = env('N09_HANDLE')
  // A deterministic corrupt-read window inside the fresh recovery process:
  // the stored-prefix fold's evidence read fails for one Session, so the
  // recovery must block its rederivation instead of presenting anything.
  const corruptReadFor = process.env.N09_CORRUPT_READ
  if (corruptReadFor !== undefined) {
    const prototype = StoredSessionReader.prototype as unknown as {
      read: (id: string) => Promise<{ ok: boolean; failure?: { kind: string; sessionId: string; detail: string } }>
    }
    const originalRead = prototype.read
    prototype.read = async function (id: string) {
      if (id === corruptReadFor) return { ok: false, failure: { kind: 'corrupt', sessionId: id, detail: 'recovery-process corrupt read (test seam)' } }
      return originalRead.call(this, id)
    }
  }

  const adapter = new ScriptedAdapter()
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
    const queuedBefore = [...agent.inbox.nextStep, ...agent.inbox.nextTurn].map(message => message.id)
    const requestsBefore = adapter.requests.length
    const oldBodyRequestedBefore = adapter.requests.some(request => JSON.stringify(request).includes(oldBody))
    const queuedTextsBefore = [...agent.inbox.nextStep, ...agent.inbox.nextTurn].map(message => JSON.stringify(message.content))
    let newBodyRequested = false
    let oldBodyStillQueued = false
    let newRequestSummaries: Array<{ hasOldBody: boolean; hasNewBody: boolean; noticeHead?: string }> = []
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
    }

    const report = {
      ok: true,
      activated: true,
      diagnosticClass: status?.diagnostic?.class ?? null,
      queuedBefore: queuedBefore.length,
      queuedTextsBefore,
      adapterRequestsBefore: requestsBefore,
      oldBodyRequested: oldBodyRequestedBefore,
      ...(assertNewFact ? { newBodyRequested, oldBodyStillQueued, newRequestCount: adapter.requests.length - requestsBefore, newRequestSummaries } : {}),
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
