/**
 * #257 / issue 86 — Team caller queued qualification.
 *
 * #59 qualified a Member call synchronously at its entrance and #61 re-qualified
 * it after attachment preparation. Neither covers the *queue*: the ledger owns
 * an `operationTail`, and a call that passed both gates still waits there behind
 * whatever was already enqueued. A Binding replaced inside that wait is not seen
 * by either gate, because both ran before the queue.
 *
 * This file is the target of #86. The window is the ledger's own queue, not a
 * mocked promise: a real Human Project update is held *inside* its own
 * `table.put` (the projection has not been applied yet), a real Binding replace
 * is enqueued behind it, and only then does the Agent call reach the ledger. The
 * call has already passed its entrance and its preparation, so the only thing
 * that can stop it is the queue-time fence this card adds.
 *
 * A synchronous-entry refusal is NOT evidence here: §5 "未取时" says a cell that
 * only shows the entrance refusing has not measured Q1. Every red cell below
 * asserts that the attempt really entered the ledger's queue first.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

// Each case boots the real Host over a SQLite ledger, runs a real Binding
// transition and holds a real writer, so the budget covers preset mount.
vi.setConfig({ testTimeout: 90_000 })

import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionId as SessionIdBrand } from '@deepseek-ai/dsh-session'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { currentWorkspaceBindingFor } from '../src/workspace-execution-qualification.ts'
import { bootMemberHarness, requestId, ScriptedAdapter } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import type {
  AgentTeamMemberId, AgentTeamOperationId, AgentTeamProjectRef, AgentTeamRequestId,
  AgentTeamWorkspaceExecutionBinding,
} from '../src/types.ts'

const boots: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
  vi.restoreAllMocks()
})

/** The body the queued attempt carries, so the Human read can name it. */
const QUEUE_TOKEN = 'QUEUE_TOKEN'
/** The body of the control call that runs outside the window. */
const FREE_TOKEN = 'FREE_TOKEN'

/** Every ledger writer one Agent message commit can reach. */
const MESSAGE_KINDS = new Set(['team/main-message-posted', 'team/thread-started', 'team/thread-replied'])
/** The one read writer a private Thread read can reach. */
const READ_KINDS = new Set(['team/thread-read'])

interface Outcome {
  readonly ok: boolean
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

/** A read answers with a picture, not a `kind`: only whether it settled is assertable here. */
const settles = async (writing: Promise<unknown>): Promise<Outcome> => {
  try {
    await writing
    return { ok: true, kind: 'settled', text: '' }
  } catch (error) {
    return { ok: false, kind: 'threw', text: error instanceof Error ? error.message : String(error) }
  }
}

const describeOutcome = (outcome: Outcome): string =>
  outcome.ok ? `returned:${outcome.kind}` : `threw:${outcome.text}`

interface LedgerTable {
  put: (id: AgentTeamOperationId, operation: { readonly kind: string; readonly requestId: string }) => Promise<void>
}

/**
 * One Member created through the public Host entries, with its origin execution
 * filed in the one live handle store. Same construction #59/#61 already verified;
 * nothing is mocked into success.
 */
async function queueWorld(tag: string) {
  const adapter = new ScriptedAdapter()
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const workspaceId = harness.workspaceId
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId,
    name: `caller queue ${tag}`, description: 'caller queue qualification',
  })
  const projectRef = project.project.projectRef as AgentTeamProjectRef
  const handle = `q-${tag}`.replace(/[^a-z0-9]+/gi, '-').slice(0, 24)
  const added = await team.addMember({
    requestId: requestId(`${tag}-add`), workspaceId,
    handle, description: '', presetId: 'team-member',
    projectRefs: [projectRef],
  })
  const memberId: AgentTeamMemberId = added.status.member.memberId
  const fixture = originExecutionFixture(team, memberId)
  const prior = fixture.read()
  if (prior === undefined) throw new Error('the added Member has no live origin handle')
  await prior.agent.whenIdle()
  const host = team as unknown as { drainRouteWriters: () => Promise<void> }
  await host.drainRouteWriters()
  const ledger = team['ledger'] as AgentTeamLedger
  const table = ledger['table'] as unknown as LedgerTable

  const id = (suffix: string) => requestId(`${tag}-${suffix}`) as AgentTeamRequestId

  /** A Thread the Member has an unread fact in, so a private read really has something to confirm. */
  const opener = await team.startThread({
    requestId: id('opener'), workspaceId, projectRef, kind: 'discussion', body: `@${handle} ${tag} human opener`,
  })
  const threadRef = opener.thread.threadRef

  /** The real public Member entry this world calls. */
  const post = (requestIdFor: AgentTeamRequestId, body: string): Promise<{ readonly kind: string }> =>
    team.postMainMessageForAgent(prior.agent, { requestId: requestIdFor, workspaceId, projectRef, body })

  const captureBindingBeforeCall = (): AgentTeamWorkspaceExecutionBinding => {
    const binding = ledger.executionBindingOf(memberId, workspaceId)
    if (binding === undefined) throw new Error('the added Member has no origin Binding')
    return binding
  }

  const p1 = (expected: AgentTeamWorkspaceExecutionBinding) => currentWorkspaceBindingFor({
    memberId: expected.memberId,
    workspaceId: expected.workspaceId,
    enabled: ledger.getMember(expected.memberId)?.state === 'enabled',
    actualSessionId: prior.agent.session.id,
    binding: ledger.executionBindingOf(expected.memberId, expected.workspaceId),
    expectedBinding: expected,
  })

  const mainBodies = (): readonly string[] =>
    team.mainStreamHistory({ workspaceId, projectRef, limit: 100 }).entries
      .filter(entry => entry.kind === 'message')
      .map(entry => entry.message.body)

  /**
   * Hold a real preceding Human Project update *inside* its own `table.put`: the
   * original put has already run, its return is held, and the projection has not
   * been applied. The ledger's queue tail is therefore blocked here, which is the
   * only way to have a call waiting in the real queue.
   */
  const holdProjectUpdatePut = () => {
    const original = table.put.bind(table)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let held = false
    let released = false
    table.put = async (operationId, operation) => {
      await original(operationId, operation)
      if (!held && operation.kind === 'team/project-updated') {
        held = true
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

  /**
   * Observe when this request's own writer ran, relative to the queue hold. An
   * observation, not a decision: it never holds anything and never changes a
   * result. Restored before the hold is released so the release path is unwrapped.
   */
  const watchWriters = (state: { released: boolean }) => {
    const original = table.put.bind(table)
    const seen: { readonly requestId: string; readonly kind: string; readonly when: string }[] = []
    table.put = async (operationId, operation) => {
      if (MESSAGE_KINDS.has(operation.kind) || READ_KINDS.has(operation.kind)) {
        seen.push({ requestId: operation.requestId, kind: operation.kind, when: state.released ? 'after-release' : 'during-hold' })
      }
      return original(operationId, operation)
    }
    return {
      seen,
      putsFor: (requestIdFor: AgentTeamRequestId) => seen.filter(entry => entry.requestId === requestIdFor),
      restore: () => { table.put = original },
    }
  }

  /**
   * A narrow wrapper on the ledger's own public method: it calls the original
   * (which really enqueues) and resolves `entered` afterwards. It changes no
   * result, so the cell measures the queue, not this instrument.
   */
  const observeActualLedgerPost = (watched: AgentTeamRequestId) => {
    const target = ledger as unknown as { postMainMessage: (request: unknown) => Promise<unknown> }
    const original = target.postMainMessage.bind(ledger)
    const entered = Promise.withResolvers<void>()
    let seen = false
    let restored = false
    target.postMainMessage = (request: unknown) => {
      const result = original(request) as Promise<unknown>
      if (!seen && (request as { requestId?: string }).requestId === watched) {
        seen = true
        entered.resolve()
      }
      return result
    }
    return {
      entered: entered.promise,
      restore: () => {
        if (restored) return
        restored = true
        target.postMainMessage = original
      },
    }
  }

  /** The read-side twin: it resolves `entered` only after the real `ledger.readThread` call enqueued. */
  const observeActualLedgerRead = (watched: AgentTeamRequestId) => {
    const target = ledger as unknown as { readThread: (request: unknown, select?: unknown) => Promise<unknown> }
    const original = target.readThread.bind(ledger)
    const entered = Promise.withResolvers<void>()
    let seen = false
    let restored = false
    target.readThread = (request: unknown, select?: unknown) => {
      const result = original(request, select) as Promise<unknown>
      if (!seen && (request as { requestId?: string }).requestId === watched) {
        seen = true
        entered.resolve()
      }
      return result
    }
    return {
      entered: entered.promise,
      restore: () => {
        if (restored) return
        restored = true
        target.readThread = original
      },
    }
  }

  const projectUpdate = (requestIdFor: AgentTeamRequestId, name: string) => ({
    requestId: requestIdFor, workspaceId, projectRef, name, description: 'held preceding update',
  })

  return {
    team, ledger, fixture, prior, memberId, projectRef, workspaceId,
    otherSessionId: SessionId(`session:${tag}-elsewhere`) as SessionIdBrand,
    id, post, mainBodies, captureBindingBeforeCall, p1, threadRef, observeActualLedgerRead,
    readThread: (requestIdFor: AgentTeamRequestId) => team.readThreadForAgent(prior.agent, {
      requestId: requestIdFor, workspaceId, threadRef,
    }),
    holdProjectUpdatePut, watchWriters, observeActualLedgerPost, projectUpdate,
  }
}

type World = Awaited<ReturnType<typeof queueWorld>>

/** The one real Binding transition every window cell uses, through the ledger's own Host entry. */
async function moveBinding(w: World, tag: string, expected: AgentTeamWorkspaceExecutionBinding, toOtherSession: boolean) {
  const moved = await w.ledger.replaceExecutionBinding({
    requestId: requestId(`${tag}-move`), actor: agentTeamHostActor(),
    memberId: expected.memberId, workspaceId: expected.workspaceId,
    expectedSessionId: expected.currentSessionId, expectedGeneration: expected.generation,
    sessionId: toOtherSession ? w.otherSessionId : expected.currentSessionId as SessionIdBrand,
  })
  expect(moved.committed, 'the window really carried a committed Binding transition').toBe(true)
  expect(w.p1(expected), 'the captured expected no longer qualifies').toBeUndefined()
  expect(w.fixture.read() === w.prior, 'the exact Agent is still the one the entry holds').toBe(true)
  expect(w.ledger.getMember(w.memberId)?.state, 'and the Member is still enabled').toBe('enabled')
  expect(() => w.prior.agent.ctx.fiber.assertActive(), 'and its scope is still live').not.toThrow()
}

describe('Team caller queued qualification', () => {
  it('Q1/other-session: a call already waiting in the real queue starts no writer once its execution is gone', async () => {
    const w = await queueWorld('q1-other')
    const expected = w.captureBindingBeforeCall()
    const state = { released: false }
    const hold = w.holdProjectUpdatePut()
    const writers = w.watchWriters(state)
    const post = w.observeActualLedgerPost(w.id('queue-post'))
    try {
      const ahead = w.team.updateProject(w.projectUpdate(w.id('ahead-project'), 'held preceding update'))
      await hold.entered
      const moved = w.ledger.replaceExecutionBinding({
        requestId: w.id('ahead-bind'), actor: agentTeamHostActor(),
        memberId: expected.memberId, workspaceId: expected.workspaceId,
        expectedSessionId: expected.currentSessionId, expectedGeneration: expected.generation,
        sessionId: w.otherSessionId,
      })
      const attempt = outcomeOf(w.post(w.id('queue-post'), QUEUE_TOKEN))
      await post.entered
      state.released = true
      hold.release()
      await ahead
      post.restore()
      writers.restore()
      expect((await moved).committed, 'the ahead Binding replace committed behind the held update').toBe(true)
      const outcome = await attempt
      expect(outcome.kind, `the queued call refused instead of writing (${describeOutcome(outcome)})`).toBe('threw')
      expect(writers.putsFor(w.id('queue-post')), 'and it started no writer at all').toEqual([])
      expect(w.mainBodies().some(body => body.includes(QUEUE_TOKEN)), 'and no Human fact carries its body').toBe(false)
    } finally {
      post.restore()
      writers.restore()
      hold.release()
      hold.restore()
    }
  })

  it('Q1/same-session-generation: the same Session advancing its generation also stops the queued call', async () => {
    const w = await queueWorld('q1-gen')
    const expected = w.captureBindingBeforeCall()
    const state = { released: false }
    const hold = w.holdProjectUpdatePut()
    const writers = w.watchWriters(state)
    const post = w.observeActualLedgerPost(w.id('queue-post'))
    try {
      const ahead = w.team.updateProject(w.projectUpdate(w.id('ahead-project'), 'held preceding update'))
      await hold.entered
      const moved = w.ledger.replaceExecutionBinding({
        requestId: w.id('ahead-bind'), actor: agentTeamHostActor(),
        memberId: expected.memberId, workspaceId: expected.workspaceId,
        expectedSessionId: expected.currentSessionId, expectedGeneration: expected.generation,
        sessionId: expected.currentSessionId as SessionIdBrand,
      })
      const attempt = outcomeOf(w.post(w.id('queue-post'), QUEUE_TOKEN))
      await post.entered
      state.released = true
      hold.release()
      await ahead
      post.restore()
      writers.restore()
      expect((await moved).committed, 'the ahead generation advance committed behind the held update').toBe(true)
      const outcome = await attempt
      expect(outcome.kind, `the queued call refused instead of writing (${describeOutcome(outcome)})`).toBe('threw')
      expect(writers.putsFor(w.id('queue-post')), 'and it started no writer at all').toEqual([])
      expect(w.mainBodies().some(body => body.includes(QUEUE_TOKEN)), 'and no Human fact carries its body').toBe(false)
    } finally {
      post.restore()
      writers.restore()
      hold.release()
      hold.restore()
    }
  })

  it('Q1/control: the same window with nothing changed commits the queued call and its Human fact', async () => {
    const w = await queueWorld('q1-none')
    const state = { released: false }
    const hold = w.holdProjectUpdatePut()
    const writers = w.watchWriters(state)
    const post = w.observeActualLedgerPost(w.id('queue-post'))
    try {
      const ahead = w.team.updateProject(w.projectUpdate(w.id('ahead-project'), 'held preceding update'))
      await hold.entered
      const attempt = outcomeOf(w.post(w.id('queue-post'), FREE_TOKEN))
      await post.entered
      state.released = true
      hold.release()
      await ahead
      post.restore()
      writers.restore()
      const outcome = await attempt
      expect(outcome.kind, `the queued call still commits when nothing moved (${describeOutcome(outcome)})`).toBe('committed')
      const written = writers.putsFor(w.id('queue-post'))
      expect(written.length, 'and it really wrote exactly once, after the queue opened').toBe(1)
      expect(written[0]?.when, 'the writer ran after the held queue was released').toBe('after-release')
      expect(w.mainBodies().some(body => body.includes(FREE_TOKEN)), 'and the Human Main stream really carries it').toBe(true)
    } finally {
      post.restore()
      writers.restore()
      hold.release()
      hold.restore()
    }
  })

  it('Q2: a private read already waiting in the real queue consumes no watermark once its execution is gone', async () => {
    const w = await queueWorld('q2')
    const expected = w.captureBindingBeforeCall()
    const state = { released: false }
    const hold = w.holdProjectUpdatePut()
    const writers = w.watchWriters(state)
    try {
      const ahead = w.team.updateProject(w.projectUpdate(w.id('ahead-project'), 'held preceding update'))
      await hold.entered
      const moved = w.ledger.replaceExecutionBinding({
        requestId: w.id('ahead-bind'), actor: agentTeamHostActor(),
        memberId: expected.memberId, workspaceId: expected.workspaceId,
        expectedSessionId: expected.currentSessionId, expectedGeneration: expected.generation,
        sessionId: w.otherSessionId,
      })
      const read = w.observeActualLedgerRead(w.id('queue-read'))
      const attempt = settles(w.readThread(w.id('queue-read')))
      const reached = await Promise.race([
        read.entered.then(() => 'entered'),
        attempt.then(outcome => `settled-before-the-queue:${describeOutcome(outcome)}`),
      ])
      read.restore()
      expect(reached, 'the read really entered the ledger queue before the window closed').toBe('entered')
      state.released = true
      hold.release()
      await ahead
      writers.restore()
      expect((await moved).committed, 'the ahead Binding replace committed behind the held update').toBe(true)
      const outcome = await attempt
      expect(outcome.kind, `the queued read refused instead of acknowledging (${describeOutcome(outcome)})`).toBe('threw')
      expect(writers.putsFor(w.id('queue-read')), 'and it wrote no watermark and consumed no marker').toEqual([])
    } finally {
      writers.restore()
      hold.release()
      hold.restore()
    }
  })

  it('Q2/generation: a private read waiting in the queue refuses when only the generation advanced', async () => {
    // The contract is "capture the full expected Binding", not "re-ask whether the
    // record is current": with the SAME Agent on the SAME Session and only the
    // generation bumped, a re-ask answers "still current" and would let the queued
    // read write a watermark the caller no longer holds the right to set.
    const w = await queueWorld('q2-gen')
    const expected = w.captureBindingBeforeCall()
    const state = { released: false }
    const hold = w.holdProjectUpdatePut()
    const writers = w.watchWriters(state)
    try {
      const ahead = w.team.updateProject(w.projectUpdate(w.id('ahead-project'), 'held preceding update'))
      await hold.entered
      // toOtherSession = false: same Session, only expectedGeneration moves on.
      // Enqueued, NOT awaited: it sits behind the held update, and awaiting it here
      // would deadlock on that hold before the read ever reaches the queue.
      const moved = w.ledger.replaceExecutionBinding({
        requestId: requestId('q2-gen-move'), actor: agentTeamHostActor(),
        memberId: expected.memberId, workspaceId: expected.workspaceId,
        expectedSessionId: expected.currentSessionId, expectedGeneration: expected.generation,
        sessionId: expected.currentSessionId as SessionIdBrand,
      })
      const read = w.observeActualLedgerRead(w.id('queue-read'))
      const attempt = settles(w.readThread(w.id('queue-read')))
      const reached = await Promise.race([
        read.entered.then(() => 'entered'),
        attempt.then(outcome => `settled-before-the-queue:${describeOutcome(outcome)}`),
      ])
      read.restore()
      expect(reached, 'the read really entered the ledger queue before the window closed').toBe('entered')
      state.released = true
      hold.release()
      await ahead
      writers.restore()
      expect((await moved).committed, 'the ahead generation bump committed behind the held update').toBe(true)
      const outcome = await attempt
      expect(outcome.kind, `the queued read refused instead of acknowledging (${describeOutcome(outcome)})`).toBe('threw')
      expect(writers.putsFor(w.id('queue-read')), 'and it wrote no watermark and consumed no marker').toEqual([])
    } finally {
      writers.restore()
      hold.release()
      hold.restore()
    }
  })

  it('Q2/control: the same window with nothing changed lets the private read acknowledge', async () => {
    const w = await queueWorld('q2-none')
    const state = { released: false }
    const hold = w.holdProjectUpdatePut()
    const writers = w.watchWriters(state)
    try {
      const ahead = w.team.updateProject(w.projectUpdate(w.id('ahead-project'), 'held preceding update'))
      await hold.entered
      const read = w.observeActualLedgerRead(w.id('queue-read'))
      const attempt = settles(w.readThread(w.id('queue-read')))
      const reached = await Promise.race([
        read.entered.then(() => 'entered'),
        attempt.then(outcome => `settled-before-the-queue:${describeOutcome(outcome)}`),
      ])
      read.restore()
      expect(reached, 'the read really entered the ledger queue before the window closed').toBe('entered')
      state.released = true
      hold.release()
      await ahead
      writers.restore()
      const outcome = await attempt
      expect(outcome.ok, `the queued read still confirms when nothing moved (${describeOutcome(outcome)})`).toBe(true)
      expect(writers.putsFor(w.id('queue-read')).length, 'and it wrote exactly one read operation').toBe(1)
    } finally {
      writers.restore()
      hold.release()
      hold.restore()
    }
  })

  it('Q5: a settled writer keeps its real result, and the Binding transition follows it in the same queue', async () => {
    const w = await queueWorld('q5')
    const expected = w.captureBindingBeforeCall()
    const state = { released: true }
    const writers = w.watchWriters(state)
    try {
      const outcome = await outcomeOf(w.post(w.id('settled-post'), QUEUE_TOKEN))
      expect(outcome.kind, `the writer settled by its own result (${describeOutcome(outcome)})`).toBe('committed')
      expect(writers.putsFor(w.id('settled-post')).length, 'exactly one writer ran').toBe(1)
      const moved = await w.ledger.replaceExecutionBinding({
        requestId: w.id('late-bind'), actor: agentTeamHostActor(),
        memberId: expected.memberId, workspaceId: expected.workspaceId,
        expectedSessionId: expected.currentSessionId, expectedGeneration: expected.generation,
        sessionId: w.otherSessionId,
      })
      expect(moved.committed, 'the transition commits after the writer it queued behind').toBe(true)
      expect(w.mainBodies().some(body => body.includes(QUEUE_TOKEN)), 'and the settled fact is durable, not turned into zero writes').toBe(true)
      expect(w.p1(expected), 'while the captured expected is gone for any later call').toBeUndefined()
    } finally {
      writers.restore()
    }
  })
})
