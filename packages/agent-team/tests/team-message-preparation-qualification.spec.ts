/**
 * #237 / issue 61 — Team message preparation → commit qualification.
 *
 * #59 qualified a Member call synchronously at `memberCall`. After that gate the
 * commit still awaits production attachment preparation and only then hands the
 * actor to the ledger. #60 measured what that window does today: a Binding
 * replaced inside it does not stop the in-flight post, and neither does a
 * same-Session generation advance, because the actor carries no expected.
 *
 * This file is the target of #61, not a re-measurement of #60: every cell here
 * fails on the fixed point `c41156a6` where the commit is not qualified, and has
 * to pass once the shared envelope checks the call's own captured execution
 * after preparation. The instrument is the production method itself — the real
 * `resolveMessageAttachments` is awaited and its result held, so an empty
 * attachment list still travels the code the Host runs.
 *
 * Three Agent entries share one commit envelope, so the matrix runs all three:
 * `postMainMessageForAgent`, `startThreadForAgent(kind: 'discussion')` and
 * `replyForAgent`. Each of them asks the same three inputs (nothing changes, the
 * Binding moves to another Session, the same Session advances its generation),
 * and each has its own Human-side read: Main stream history, the Project view,
 * Thread history. No write DTO or writer count stands in for a committed fact.
 */

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Every case boots the real Host harness over a SQLite ledger and runs a real
// Binding transition, so the budget covers preset mount, attach and the window.
vi.setConfig({ testTimeout: 90_000 })

import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionId as SessionIdBrand } from '@deepseek-ai/dsh-session'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { attachmentsRoot, pathAttachmentId, readAttachment } from '../src/attachments.ts'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { currentWorkspaceBindingFor } from '../src/workspace-execution-qualification.ts'
import { bootMemberHarness, requestId, ScriptedAdapter } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import type {
  AgentTeamMemberId, AgentTeamOperationId, AgentTeamProjectRef, AgentTeamRequestId,
  AgentTeamThreadRef, AgentTeamWorkspaceExecutionBinding,
} from '../src/types.ts'

const boots: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
  vi.restoreAllMocks()
})

/** The one Host seam this file holds open: the production preparation await. */
interface HostInternals {
  resolveMessageAttachments: (request: {
    readonly requestId: AgentTeamRequestId
    readonly attachments?: readonly unknown[] | undefined
    readonly attachmentPaths?: readonly string[] | undefined
  }) => Promise<readonly unknown[]>
  drainRouteWriters: () => Promise<void>
}

type Entry = 'post' | 'start' | 'reply'
type Change = 'none' | 'other-session' | 'same-session-generation'

/** The body every in-flight attempt carries, so the Human read names it. */
const DELIVERED = 'held body'
/**
 * The body of the call made *after* the window. It shares no substring with
 * {@link DELIVERED}, so "the held attempt never landed" stays checkable by
 * reading the facts rather than by trusting the refusal.
 */
const FRESH = 'fresh attempt body'

/** The three ledger writers one Agent message commit can reach. */
const MESSAGE_KINDS = new Set(['team/main-message-posted', 'team/thread-started', 'team/thread-replied'])

/**
 * The refusal a lost qualification must produce. The wording is not the contract
 * — #61 keeps the error type as it is and refuses through the same
 * execution-qualification path — but a refusal that names none of these is some
 * *other* failure wearing a red cell, so it is reported with its own text
 * instead of passing as this one. The last alternative is the existing
 * "not an active Team Member" text, which is what an entry that has left the
 * index already produced before this card.
 */
const EXECUTION_REFUSAL = /execution|Binding|active Team Member/i

interface Outcome {
  readonly ok: boolean
  /** `threw` when the call refused; the result's own tag otherwise, so an `unread_required` outcome cannot pass as a refusal. */
  readonly kind: string
  readonly text: string
}

const outcomeOf = async (writing: Promise<{ readonly kind: string }>): Promise<Outcome> => {
  try {
    const value = await writing
    return { ok: true, kind: value.kind, text: '' }
  } catch (error) {
    return { ok: false, kind: 'threw', text: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Does this entry's Human fact carry the body? A committed Message may append its
 * attachment lines to the body, so the body is *carried* by the fact rather than
 * necessarily equal to it; only the stale cells, which expect no fact at all,
 * compare the whole reading.
 */
const carries = (facts: readonly string[], body: string): boolean => facts.some(fact => fact.includes(body))

const describeOutcome = (outcome: Outcome): string =>
  outcome.ok ? `returned:${outcome.kind}` : `threw:${outcome.text}`

/**
 * One Member created through the public Host entries, with its origin execution
 * filed in the one live handle store, plus whatever the chosen entry needs
 * before it can legally be called. Everything here is the same construction
 * #59/#60 already verified; nothing is mocked into success.
 */
async function messageWorld(tag: string, entry: Entry) {
  const adapter = new ScriptedAdapter()
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId,
    name: `message preparation ${tag}`, description: 'message preparation qualification',
  })
  const projectRef = project.project.projectRef as AgentTeamProjectRef
  const added = await team.addMember({
    requestId: requestId(`${tag}-add`), workspaceId: harness.workspaceId,
    handle: `m-${tag}`.replace(/[^a-z0-9]+/gi, '-').slice(0, 24), description: '', presetId: 'team-member',
    projectRefs: [projectRef],
  })
  const memberId: AgentTeamMemberId = added.status.member.memberId
  const fixture = originExecutionFixture(team, memberId)
  const prior = fixture.read()
  if (prior === undefined) throw new Error('the added Member has no live origin handle')
  await prior.agent.whenIdle()
  const host = team as unknown as HostInternals
  await host.drainRouteWriters()
  const ledger = team['ledger'] as AgentTeamLedger

  // Entry-specific legality, through the public entries the product offers: a
  // Thread start needs Project ownership, a reply needs an existing Thread and
  // the Member's own real read (revision plus read-through), never a guessed
  // revision or a hand-made unread state.
  let threadRef: AgentTeamThreadRef | undefined
  let baseRevision = 0
  if (entry === 'start') {
    const owner = await team.addProjectOwner({
      requestId: requestId(`${tag}-owner`), workspaceId: harness.workspaceId, projectRef, memberId,
    })
    if (!owner.ownerIds.includes(memberId)) throw new Error('the Member did not become a Project owner: a Thread start would refuse for another reason')
  }
  if (entry === 'reply') {
    const started = await team.startThread({
      requestId: requestId(`${tag}-thread`), workspaceId: harness.workspaceId, projectRef,
      kind: 'discussion', body: `${tag} human opener`,
    })
    threadRef = started.thread.threadRef
    const read = await team.readThreadForAgent(prior.agent, {
      requestId: requestId(`${tag}-read`), workspaceId: harness.workspaceId, threadRef,
    })
    baseRevision = read.thread.revision
  }

  const id = (suffix: string) => requestId(`${tag}-${entry}-${suffix}`) as AgentTeamRequestId

  /** The real public Member entry for this world's entry, with an optional real attachment path. */
  const invoke = (
    requestIdFor: AgentTeamRequestId, body: string, attachmentPaths?: readonly string[],
  ): Promise<{ readonly kind: string }> => {
    const extra = attachmentPaths === undefined ? {} : { attachmentPaths }
    if (entry === 'post') {
      return team.postMainMessageForAgent(prior.agent, {
        requestId: requestIdFor, workspaceId: harness.workspaceId, projectRef, body, ...extra,
      })
    }
    if (entry === 'start') {
      return team.startThreadForAgent(prior.agent, {
        requestId: requestIdFor, workspaceId: harness.workspaceId, projectRef, kind: 'discussion', body, ...extra,
      })
    }
    if (threadRef === undefined) throw new Error('the reply world has no Thread')
    return team.replyForAgent(prior.agent, {
      requestId: requestIdFor, workspaceId: harness.workspaceId, threadRef, body, baseRevision, ...extra,
    })
  }

  const mainBodies = (workspaceId: WorkspaceId, ref: AgentTeamProjectRef): string[] =>
    team.mainStreamHistory({ workspaceId, projectRef: ref, limit: 100 }).entries
      .filter(entry => entry.kind === 'message')
      .map(entry => entry.message.body)

  /**
   * This entry's Human-side fact, compressed to plain strings: no Agent, Context
   * or Host object is handed to a failure formatter.
   */
  const humanFacts = (): readonly string[] => {
    if (entry === 'post') return mainBodies(harness.workspaceId, projectRef)
    if (entry === 'start') {
      return team.view({ workspaceId: harness.workspaceId, projectRef, direction: 'before', limit: 100 }).items
        .map(item => `${String(item.thread.threadRef)}|${item.message.body}`)
        .sort()
    }
    if (threadRef === undefined) throw new Error('the reply world has no Thread')
    return team.threadHistory({ workspaceId: harness.workspaceId, threadRef, limit: 100 }).facts
      .filter(fact => fact.kind === 'message')
      .map(fact => fact.message.body)
  }

  /** The full Binding as it stood before the call: never a late read filled backwards. */
  const captureBindingBeforeCall = (): AgentTeamWorkspaceExecutionBinding => {
    const binding = ledger.executionBindingOf(memberId, harness.workspaceId)
    if (binding === undefined) throw new Error('the added Member has no origin Binding')
    return binding
  }

  /** The Host's own P1 read with the pre-call Binding as the expected value. */
  const p1 = (expected: AgentTeamWorkspaceExecutionBinding) => currentWorkspaceBindingFor({
    memberId: expected.memberId,
    workspaceId: expected.workspaceId,
    enabled: ledger.getMember(expected.memberId)?.state === 'enabled',
    actualSessionId: prior.agent.session.id,
    binding: ledger.executionBindingOf(expected.memberId, expected.workspaceId),
    expectedBinding: expected,
  })

  /** Hold the real preparation open *after* the production method returned. */
  const holdPreparation = () => {
    const original = host.resolveMessageAttachments.bind(team)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    /** Read by the writer observer: a writer that runs here cannot have run during the hold. */
    const state = { released: false }
    host.resolveMessageAttachments = async request => {
      const metadata = await original(request)
      entered.resolve()
      await release.promise
      return metadata
    }
    return {
      entered: entered.promise,
      state,
      release: () => {
        if (state.released) return
        state.released = true
        release.resolve()
      },
      restore: () => { host.resolveMessageAttachments = original },
    }
  }

  /**
   * Record when this request's own ledger writer ran, relative to the preparation
   * hold. An observation, not a decision: it says whether the new commit began
   * after the qualification was already gone, and it never holds anything.
   */
  const watchWriter = (watched: AgentTeamRequestId, state: { released: boolean }) => {
    const table = ledger['table'] as unknown as {
      put: (id: AgentTeamOperationId, operation: { readonly kind: string; readonly requestId: string }) => Promise<void>
    }
    const original = table.put.bind(table)
    let seen = 'never'
    let restored = false
    table.put = async (operationId, operation) => {
      if (operation.requestId === watched && MESSAGE_KINDS.has(operation.kind)) {
        seen = state.released ? 'after-release' : 'during-hold'
      }
      return original(operationId, operation)
    }
    return {
      read: () => seen,
      restore: () => {
        if (restored) return
        restored = true
        table.put = original
      },
    }
  }

  /**
   * Hold after this request's own ledger writer already ran, so the cell can ask
   * whether a settled write is turned into a late failure.
   */
  const holdWriter = (watched: AgentTeamRequestId) => {
    const table = ledger['table'] as unknown as {
      put: (id: AgentTeamOperationId, operation: { readonly kind: string; readonly requestId: string }) => Promise<void>
    }
    const original = table.put.bind(table)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let released = false
    table.put = async (operationId, operation) => {
      await original(operationId, operation)
      if (operation.requestId === watched && MESSAGE_KINDS.has(operation.kind)) {
        entered.resolve()
        await release.promise
      }
    }
    return {
      entered: entered.promise,
      release: () => {
        if (released) return
        released = true
        release.resolve()
      },
      restore: () => { table.put = original },
    }
  }

  return {
    adapter, harness, team, host, ledger, fixture, prior, memberId, projectRef,
    workspaceId: harness.workspaceId,
    otherSessionId: SessionId(`session:${tag}-elsewhere`) as SessionIdBrand,
    id, invoke, humanFacts, mainBodies, captureBindingBeforeCall, p1, holdPreparation, holdWriter, watchWriter,
    dispose: async () => { await harness.dispose() },
  }
}

type World = Awaited<ReturnType<typeof messageWorld>>

/** The window is real only once the call passed its entrance and is waiting on preparation. */
async function reachPreparation(hold: { readonly entered: Promise<void> }, settled: Promise<Outcome>): Promise<void> {
  const first = await Promise.race([
    hold.entered.then(() => 'entered'),
    settled.then(outcome => `settled-before-the-window:${describeOutcome(outcome)}`),
  ])
  expect(first, 'the public call passed its entrance and reached the real preparation await').toBe('entered')
}

/** The one real Binding transition every window cell uses, through the ledger's own Host entry. */
async function moveBinding(w: World, tag: string, expected: AgentTeamWorkspaceExecutionBinding, change: Exclude<Change, 'none'>) {
  const moved = await w.ledger.replaceExecutionBinding({
    requestId: requestId(`${tag}-move`), actor: agentTeamHostActor(),
    memberId: expected.memberId, workspaceId: expected.workspaceId,
    expectedSessionId: expected.currentSessionId, expectedGeneration: expected.generation,
    sessionId: change === 'other-session' ? w.otherSessionId : expected.currentSessionId as SessionIdBrand,
  })
  expect(moved.committed, 'the window really carried a committed Binding transition').toBe(true)
  expect(w.p1(expected), 'the captured expected no longer qualifies').toBeUndefined()
  // Only the Binding moved: the exact Agent, its live scope and the Member row stay as they were.
  expect(w.fixture.read() === w.prior, 'the exact Agent is still the one the entry holds').toBe(true)
  expect(w.ledger.getMember(w.memberId)?.state, 'and the Member is still enabled').toBe('enabled')
  expect(() => w.prior.agent.ctx.fiber.assertActive(), 'and its scope is still live').not.toThrow()
}

describe('Team message preparation → commit qualification', () => {
  for (const entry of ['post', 'start', 'reply'] as const) {
    for (const change of ['none', 'other-session', 'same-session-generation'] as const) {
      it(`${entry}/${change}: the new commit starts only while this call's captured execution still holds`, async () => {
        const w = await messageWorld(`${entry}-${change}`, entry)
        const expected = w.captureBindingBeforeCall()
        expect(w.p1(expected), 'the entrance is already qualified before the call starts').not.toBeUndefined()
        const before = [...w.humanFacts()]
        const hold = w.holdPreparation()
        const writer = w.watchWriter(w.id('held'), hold.state)
        const settled = outcomeOf(w.invoke(w.id('held'), DELIVERED))
        let outcome: Outcome
        let after: readonly string[]
        try {
          await reachPreparation(hold, settled)
          expect(w.p1(expected), 'at the hold the captured expected still qualifies the prior generation').not.toBeUndefined()
          if (change !== 'none') await moveBinding(w, `${entry}-${change}`, expected, change)
          hold.release()
          outcome = await settled
          after = [...w.humanFacts()]
        } finally {
          hold.release()
          try { await settled } finally {
            hold.restore()
            writer.restore()
          }
        }
        // The three columns every window cell owes: what the public call returned,
        // how the Human's own read moved, and when this request's writer ran.
        const reading = `${describeOutcome(outcome)} | human facts ${before.length}->${after.length} | writer ${writer.read()}`

        if (change === 'none') {
          expect(outcome.kind, `a legal ${entry} commits: ${reading}`).toBe('committed')
          expect(carries(after, DELIVERED), `and the Human read really carries the new body: ${reading} ${JSON.stringify(after)}`).toBe(true)
          return
        }
        expect(outcome.kind, `the in-flight ${entry} must not start a new commit: ${reading}`).toBe('threw')
        expect(EXECUTION_REFUSAL.test(outcome.text), `and the refusal names the execution it lost: ${reading}`).toBe(true)
        expect(after, `no new Message, Thread or reply reaches the Human read: ${reading}`).toEqual(before)

        // The same state asked once more, now outside the window. This is where the
        // two inputs part company, and the cell must not flatten them:
        //
        //   another Session     the entrance's own read refuses a *new* call too,
        //                       so the window is not the only thing guarding here;
        //   same Session +1     the entrance captures the successor generation
        //                       afresh, so a new call must still commit. Asserting
        //                       `threw` here would demand a permanently revoked
        //                       Agent and would contradict the fresh-generation
        //                       control at the end of this file.
        const fresh = await outcomeOf(w.invoke(w.id('fresh'), FRESH))
        if (change === 'other-session') {
          expect(`${fresh.kind}|${EXECUTION_REFUSAL.test(fresh.text)}`,
            `a fresh ${entry} on the same state is refused by the entrance: ${describeOutcome(fresh)}`).toBe('threw|true')
          expect(w.humanFacts(), 'and it writes nothing either').toEqual(before)
        } else {
          expect(fresh.kind, `a new generation of the same Session is captured afresh, not revoked: ${describeOutcome(fresh)}`).toBe('committed')
          const now = w.humanFacts()
          expect(carries(now, FRESH), `and the new call really writes: ${JSON.stringify(now)}`).toBe(true)
          expect(carries(now, DELIVERED), `while the held attempt still never landed: ${JSON.stringify(now)}`).toBe(false)
        }
      })
    }
  }

  it('the exact execution entry disappears inside the window: the in-flight post still writes nothing', async () => {
    const w = await messageWorld('lost-entry', 'post')
    const expected = w.captureBindingBeforeCall()
    const before = [...w.humanFacts()]
    const hold = w.holdPreparation()
    const writer = w.watchWriter(w.id('held'), hold.state)
    const settled = outcomeOf(w.invoke(w.id('held'), DELIVERED))
    let outcome: Outcome
    let after: readonly string[]
    try {
      await reachPreparation(hold, settled)
      w.fixture.remove()
      expect(w.fixture.read(), 'the index no longer holds this exact Agent').toBeUndefined()
      expect(w.p1(expected), 'while the Binding itself still qualifies: only the entry is gone').not.toBeUndefined()
      expect(w.ledger.executionBindingOf(w.memberId, w.workspaceId), 'and the durable Binding is untouched').not.toBeUndefined()
      hold.release()
      outcome = await settled
      after = [...w.humanFacts()]
    } finally {
      hold.release()
      try { await settled } finally {
        // Give the captured handle back: the cell removed this world's own entry,
        // and the world still owns it for teardown.
        w.fixture.inject(w.prior)
        hold.restore()
        writer.restore()
      }
    }
    const reading = `${describeOutcome(outcome)} | human facts ${before.length}->${after.length} | writer ${writer.read()}`
    expect(outcome.kind, `a caller whose exact entry left cannot commit: ${reading}`).toBe('threw')
    expect(EXECUTION_REFUSAL.test(outcome.text), `and it is an execution refusal, not another failure: ${reading}`).toBe(true)
    expect(after, `and no Main entry is written: ${reading}`).toEqual(before)
  })

  it('the scope exits inside the window: the in-flight post still writes nothing', async () => {
    const w = await messageWorld('lost-scope', 'post')
    const expected = w.captureBindingBeforeCall()
    const before = [...w.humanFacts()]
    const hold = w.holdPreparation()
    const writer = w.watchWriter(w.id('held'), hold.state)
    const settled = outcomeOf(w.invoke(w.id('held'), DELIVERED))
    let outcome: Outcome
    let after: readonly string[]
    try {
      await reachPreparation(hold, settled)
      await w.prior.dispose()
      expect(w.fixture.read() === w.prior, 'the exact Agent is still filed when its scope goes').toBe(true)
      expect(w.p1(expected), 'and the Binding still qualifies on paper').not.toBeUndefined()
      expect(() => w.prior.agent.ctx.fiber.assertActive(), 'while the real scope has exited').toThrow()
      hold.release()
      outcome = await settled
      after = [...w.humanFacts()]
    } finally {
      hold.release()
      try { await settled } finally {
        hold.restore()
        writer.restore()
      }
    }
    const reading = `${describeOutcome(outcome)} | human facts ${before.length}->${after.length} | writer ${writer.read()}`
    expect(outcome.kind, `a call whose scope exited cannot commit: ${reading}`).toBe('threw')
    expect(EXECUTION_REFUSAL.test(outcome.text), `and it is an execution refusal, not another failure: ${reading}`).toBe(true)
    expect(after, `and no Main entry is written: ${reading}`).toEqual(before)
  })

  it('a legal execution still writes into a joined Workspace inside the same window', async () => {
    const w = await messageWorld('collab', 'post')
    const beta = 'workspace:collab-beta' as WorkspaceId
    w.harness.workspaces.set(beta, { id: beta, path: join(w.harness.root, 'collab-beta-checkout'), attachSession: async () => {} })
    await w.team.joinWorkspace({ requestId: requestId('collab-join'), workspaceId: beta, memberId: w.memberId })
    const betaProject = await w.team.createProject({
      requestId: requestId('collab-beta-project'), workspaceId: beta, name: 'collab beta', description: '',
      memberIds: [w.memberId],
    })
    const betaRef = betaProject.project.projectRef as AgentTeamProjectRef
    const expected = w.captureBindingBeforeCall()
    const before = w.mainBodies(beta, betaRef).length

    const hold = w.holdPreparation()
    const settled = outcomeOf(w.team.postMainMessageForAgent(w.prior.agent, {
      requestId: requestId('collab-held') as AgentTeamRequestId, workspaceId: beta, projectRef: betaRef, body: DELIVERED,
    }))
    let outcome: Outcome
    try {
      await reachPreparation(hold, settled)
      hold.release()
      outcome = await settled
    } finally {
      hold.release()
      try { await settled } finally { hold.restore() }
    }
    expect(outcome.kind, `collaborating into a joined Workspace is not a lost qualification: ${describeOutcome(outcome)}`).toBe('committed')
    expect(w.mainBodies(beta, betaRef).length, 'and the joined Workspace really carries one more Message').toBe(before + 1)
    expect(carries(w.mainBodies(beta, betaRef), DELIVERED), 'with its own body').toBe(true)
    expect(w.ledger.executionBindingOf(w.memberId, beta), 'joining adds participation, never a second production Binding').toBeUndefined()
    expect(w.p1(expected), 'and the execution key is still the origin entry').not.toBeUndefined()
  })

  it('a Human post commits through the same window: the Human takes no Member qualification', async () => {
    const w = await messageWorld('human', 'post')
    const expected = w.captureBindingBeforeCall()
    const before = w.mainBodies(w.workspaceId, w.projectRef).length
    const hold = w.holdPreparation()
    const settled = outcomeOf(w.team.postMainMessage({
      requestId: requestId('human-held') as AgentTeamRequestId, workspaceId: w.workspaceId, projectRef: w.projectRef, body: DELIVERED,
    }))
    let outcome: Outcome
    try {
      await reachPreparation(hold, settled)
      await moveBinding(w, 'human', expected, 'other-session')
      hold.release()
      outcome = await settled
    } finally {
      hold.release()
      try { await settled } finally { hold.restore() }
    }
    expect(outcome.kind, `the Human's own Message never borrows a Member qualification: ${describeOutcome(outcome)}`).toBe('committed')
    expect(w.mainBodies(w.workspaceId, w.projectRef).length, 'and it really lands on Main').toBe(before + 1)
    expect(carries(w.mainBodies(w.workspaceId, w.projectRef), DELIVERED), 'with its own body').toBe(true)
  })

  it('a real non-empty attachment prepares, commits and stays readable', async () => {
    const w = await messageWorld('attach-legal', 'post')
    const source = join(w.harness.root, 'attach-legal-source.txt')
    await writeFile(source, 'attachment source bytes', 'utf8')
    const requestIdFor = w.id('held')
    const hold = w.holdPreparation()
    const settled = outcomeOf(w.invoke(requestIdFor, DELIVERED, [source]))
    const cacheId = pathAttachmentId(requestIdFor, 0)
    let outcome: Outcome
    let preparedAtHold: unknown
    try {
      await reachPreparation(hold, settled)
      preparedAtHold = await readAttachment(attachmentsRoot(), cacheId)
      hold.release()
      outcome = await settled
    } finally {
      hold.release()
      try { await settled } finally { hold.restore() }
    }
    expect(preparedAtHold, 'the real preparation copied the source into the request-scoped cache').not.toBeUndefined()
    expect(outcome.kind, `a legal attachment commit: ${describeOutcome(outcome)}`).toBe('committed')
    expect(carries(w.humanFacts(), DELIVERED), `and the Message reaches the Human read: ${JSON.stringify(w.humanFacts())}`).toBe(true)
    expect(await readAttachment(attachmentsRoot(), cacheId), 'a referenced copy survives the commit').not.toBeUndefined()
    expect(await readFile(source, 'utf8'), 'and the source is never touched').toBe('attachment source bytes')
  })

  it('a real non-empty attachment taken stale drops only this attempt copy and keeps the source', async () => {
    const w = await messageWorld('attach-stale', 'post')
    const source = join(w.harness.root, 'attach-stale-source.txt')
    await writeFile(source, 'attachment source bytes', 'utf8')
    const expected = w.captureBindingBeforeCall()
    const before = [...w.humanFacts()]
    const requestIdFor = w.id('held')
    const hold = w.holdPreparation()
    const writer = w.watchWriter(requestIdFor, hold.state)
    const settled = outcomeOf(w.invoke(requestIdFor, DELIVERED, [source]))
    const cacheId = pathAttachmentId(requestIdFor, 0)
    let outcome: Outcome
    let preparedAtHold: unknown
    let after: readonly string[]
    try {
      await reachPreparation(hold, settled)
      preparedAtHold = await readAttachment(attachmentsRoot(), cacheId)
      await moveBinding(w, 'attach-stale', expected, 'other-session')
      hold.release()
      outcome = await settled
      after = [...w.humanFacts()]
    } finally {
      hold.release()
      try { await settled } finally {
        hold.restore()
        writer.restore()
      }
    }
    const reading = `${describeOutcome(outcome)} | human facts ${before.length}->${after.length} | writer ${writer.read()}`
    expect(preparedAtHold, 'the refused attempt really had prepared a cache copy').not.toBeUndefined()
    expect(outcome.kind, `a stale attachment attempt must not commit: ${reading}`).toBe('threw')
    expect(after, `and no Message reaches the Human read: ${reading}`).toEqual(before)
    expect(await readAttachment(attachmentsRoot(), cacheId), 'the attempt-scoped copy is dropped').toBeUndefined()
    expect(await readFile(source, 'utf8'), 'and the source file is untouched').toBe('attachment source bytes')
  })

  it('a commit that already reached the ledger writer settles truthfully when the scope exits afterwards', async () => {
    const w = await messageWorld('writer', 'post')
    const requestIdFor = w.id('held')
    const writer = w.holdWriter(requestIdFor)
    const settled = outcomeOf(w.invoke(requestIdFor, DELIVERED))
    let outcome: Outcome
    try {
      const first = await Promise.race([
        writer.entered.then(() => 'entered'),
        settled.then(settledOutcome => `settled-before-the-writer:${describeOutcome(settledOutcome)}`),
      ])
      expect(first, 'this attempt really reached the ledger writer').toBe('entered')
      await w.prior.dispose()
      writer.release()
      outcome = await settled
    } finally {
      writer.release()
      try { await settled } finally { writer.restore() }
    }
    expect(outcome.kind, `a settled write is not turned into a late failure: ${describeOutcome(outcome)}`).toBe('committed')
    expect(carries(w.humanFacts(), DELIVERED), 'and the Message the writer committed is really there').toBe(true)
  })

  // The time-point control every window cell rests on: the *same* transition taken
  // one step earlier never reaches the commit. Without this pair, "the in-flight
  // call must be refused" could be satisfied by an entrance that refuses nothing
  // and a window that refuses everything.
  // Only the Session change has a before-call control: a same-Session generation
  // advance taken before the call is *legal* (the fresh call captures the
  // successor expected), so the same input is measured by the fresh-generation
  // control below instead. Asserting a refusal here would demand exactly the
  // permanent revocation #61 rules out.
  for (const entry of ['post', 'start', 'reply'] as const) {
    {
      const change = 'other-session' as const
      it(`${entry}/${change}: the same transition taken before the call is refused by the entrance`, async () => {
        const w = await messageWorld(`before-${entry}-${change}`, entry)
        const expected = w.captureBindingBeforeCall()
        await moveBinding(w, `before-${entry}-${change}`, expected, change)
        const before = [...w.humanFacts()]
        const outcome = await outcomeOf(w.invoke(w.id('held'), DELIVERED))
        expect(outcome.kind, `the entrance refuses this state before the call: ${describeOutcome(outcome)}`).toBe('threw')
        expect(EXECUTION_REFUSAL.test(outcome.text), `and it is an execution refusal: ${describeOutcome(outcome)}`).toBe(true)
        expect(w.humanFacts(), 'and nothing is written').toEqual(before)
      })
    }
  }

  // One control per entry, because the same-Session branch of every window cell
  // above depends on this being true for that entry: a generation advance that has
  // already settled must leave a *new* call able to capture the successor
  // expected. Without it, "the fresh call commits" would be an assertion nobody
  // ever measured on start and reply.
  for (const entry of ['post', 'start', 'reply'] as const) {
    it(`${entry}: a generation advance settled before the call leaves a fresh call able to capture the new expected`, async () => {
      const w = await messageWorld(`fresh-${entry}`, entry)
      const expected = w.captureBindingBeforeCall()
      const moved = await w.ledger.replaceExecutionBinding({
        requestId: requestId(`fresh-${entry}-move`), actor: agentTeamHostActor(),
        memberId: expected.memberId, workspaceId: expected.workspaceId,
        expectedSessionId: expected.currentSessionId, expectedGeneration: expected.generation,
        sessionId: expected.currentSessionId as SessionIdBrand,
      })
      expect(moved.committed, 'the same Session really advanced its generation').toBe(true)
      const current = w.captureBindingBeforeCall()
      expect(current.generation, 'and the current Binding is the successor generation').not.toBe(expected.generation)
      expect(w.p1(current), 'a fresh call captures the new current expected').not.toBeUndefined()

      const outcome = await outcomeOf(w.invoke(w.id('fresh'), FRESH))
      expect(outcome.kind, `a new generation of the same Session is not a revoked Agent: ${describeOutcome(outcome)}`).toBe('committed')
      expect(carries(w.humanFacts(), FRESH), 'and it really writes').toBe(true)
    })
  }
})
