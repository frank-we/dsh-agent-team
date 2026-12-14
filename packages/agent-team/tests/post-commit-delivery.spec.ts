import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeFile } from 'node:fs/promises'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { changeBaseline, nextChange } from './helpers/change-stream.ts'
import { provideAgentPresetStub, provideLoaderStub, provideQuietTokenMeter } from './helpers/team-host-fixture.ts'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import AgentTeam from '../src/index.ts'
import { agentTeamHostActor, agentTeamHumanActor } from '../src/ledger.ts'
import * as agentTeamInvariant from '../src/invariant.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import { actualOf, deliveryOf, snapshotOf, stopOf } from './helpers/notification-actual.ts'
import { splitInboxLanes } from '../src/notification-lanes.ts'
import { NOTIFICATION_BODY_MAX_CHARACTERS } from '../src/surface-visibility.ts'
import { planInboxDelivery } from '../src/inbox-delivery.ts'
import { deliveryBatchId } from '../src/notification-lanes.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { AgentTeamProjectRef, AgentTeamMemberActor, AgentTeamRequestId } from '../src/types.ts'

const cleanups: Array<() => Promise<void>> = []
const alpha = WorkspaceId('workspace:alpha')
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

async function harness(ordinaryDelivery?: { readonly windowMs: number; readonly cooldownMs: number }): Promise<{ readonly ctx: Context }> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  ctx.provide('workspaceRegistry', {
    get: (id: WorkspaceId) => id === alpha ? { id, path: process.cwd(), attachSession: async () => {}, archiveSession: async () => {} } : undefined,
    list: () => [{ id: alpha, path: process.cwd() }],
    archiveSession: async () => {},
  })
  ctx.provide('agents', { create: async () => { throw new Error('unused') }, resume: async () => { throw new Error('unused') } })
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'mock', model: 'mock' }) })
  provideAgentPresetStub(ctx)
  ctx.provide('tools', { schemas: () => [] })
  ctx.provide('sessionPersistence', { list: async () => [] })
  // A deterministic durable medium for the N09 recovery flush verification:
  // the recovery deliveries confirm durability, and this minimal composition
  // proves it with an always-participating stub instead of the real store.
  ctx.provide('sessions', { flush: async () => true })
  provideQuietTokenMeter(ctx)
  await ctx.plugin(agentTeamInvariant)
  await ctx.plugin(SessionProjectionRegistry)
  provideLoaderStub(ctx)
  const fiber = await ctx.plugin(AgentTeam,
    ordinaryDelivery === undefined ? undefined : { ordinaryDelivery } as never)
  cleanups.push(async () => { await fiber.dispose(); await facility.closeAll() })
  return { ctx }
}

/**
 * The ordinary lane no longer delivers inside the commit: a commit arms the
 * batch and the release runs one tick later. A spec that tests delivery
 * mechanics, not the shipped 5s/60s windows, boots with both windows at zero
 * and flushes that tick before it counts notices.
 */
async function flushOrdinaryRelease(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setTimeout(resolve, 0))
}

/** One durable, enabled Member in the project, added through the live ledger so the Host's own state carries it. */
async function addLiveMember(ctx: Context, projectRef: AgentTeamProjectRef, handle = 'reader'): Promise<AgentTeamMemberActor> {
  const memberId = `member:agent-${crypto.randomUUID()}` as AgentTeamMemberActor['memberId']
  await ctx.agentTeam['ledger']!.addMember({
    requestId: requestId(`ledger-member-${memberId}`), workspaceId: alpha, handle, description: 'Reads work', presetId: 'team-member',
    projectRefs: [projectRef], actor: agentTeamHumanActor(),
    member: {
      memberId, workspaceId: alpha, handle, description: 'Reads work',
      presetId: 'team-member', privateMemoryPath: '/tmp/reader', state: 'enabled' as const,
    }, sessionId: SessionId('session:post-commit-delivery'),
  })
  // A real activation adopts this Member's origin Binding before the handle
  // exists, and the execution qualification reads that record alone: a fixture
  // that installs a fake Agent must carry the same durable fact.
  await ctx.agentTeam['ledger']!.createExecutionBinding({
    requestId: requestId(`ledger-binding-${memberId}`), workspaceId: alpha, memberId, sessionId: SessionId('session:post-commit-delivery'), actor: agentTeamHostActor(),
  })
  return { kind: 'member', memberId, handle }
}

/**
 * One fake live Agent whose wake can be made to fail on demand. Only the
 * surface `notifyMember` touches is implemented; successful deliveries are
 * recorded so a test can prove the wake is re-derived later.
 */
function wakeSeam(): { readonly agent: Agent; readonly state: { fail: boolean; readonly calls: UserMessage[] } } {
  const state = { fail: true, calls: [] as UserMessage[] }
  const wake = (message: UserMessage): void => {
    if (state.fail) throw new Error('wake failed (test seam)')
    state.calls.push(message)
  }
  const agent = {
    id: SessionId('session:post-commit-delivery'),
    session: Session.create(SessionId('session:post-commit-delivery')),
    status: 'idle',
    inbox: { nextTurn: [], nextStep: [], remove: () => {} },
    steer: wake,
    followup: wake,
    ctx: { fiber: { assertActive: () => {} } },
  } as unknown as Agent
  return { agent, state }
}

describe('post-commit delivery', () => {
  it('answers with the committed reply when the recipient wake fails, and re-derives the wake later', async () => {
    const { ctx } = await harness()
    const warn = vi.spyOn(ctx.logger, 'warn')
    const info = vi.spyOn(ctx.logger, 'info')
    const debug = vi.spyOn(ctx.logger, 'debug')
    const project = await ctx.agentTeam.createProject({ requestId: requestId('wake-project'), workspaceId: alpha, name: 'engineering', description: 'Engineering' })
    const member = await addLiveMember(ctx, project.project.projectRef)
    const { agent, state } = wakeSeam()
    originExecutionFixture(ctx.agentTeam, member.memberId).inject({ agent, dispose: async () => {} })
    const lines = (spy: typeof info): string[] => spy.mock.calls.map(args => String(args[0]))

    const waiter = nextChange(ctx.agentTeam)
    const before = ctx.agentTeam.status().sequence
    // The message commits durably; only the recipient's wake fails afterwards.
    const sent = await ctx.agentTeam.startThread({ kind: 'discussion', requestId: requestId('wake-fail'), workspaceId: alpha,
      projectRef: project.project.projectRef, body: `@${member.handle} needs a look` })
    expect(sent.kind).toBe('committed')
    if (sent.kind !== 'committed') return
    // Exactly one operation landed: the failure is not a second write or a rollback.
    expect(ctx.agentTeam.status().sequence).toBe(before + 1)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
    expect(state.calls).toHaveLength(0)
    // Client invalidation still reached the parked waiter for that same commit.
    expect(await waiter).toMatchObject({ version: sent.receipt.sequence })
    expect(await changeBaseline(ctx.agentTeam)).toMatchObject({ version: sent.receipt.sequence })

    // The failure names the business commit, the Member, the Session, and the
    // attempt it spent — and it never reads as a failed write.
    const failed = lines(warn).find(line => line.includes('Team Inbox notice delivery failed'))
    expect(failed).toBeDefined()
    expect(failed).toContain(`memberId '${member.memberId}'`)
    expect(failed).toContain("session 'session:post-commit-delivery'")
    expect(failed).toContain(`requestId '${sent.receipt.requestId}'`)
    expect(failed).toContain(`operationId '${sent.receipt.operationId}'`)
    expect(failed).toContain("operation 'team/thread-started'")
    expect(failed).toContain(`sequence ${sent.receipt.sequence}`)
    expect(failed).toContain('attempt 1')
    expect(failed).toContain('Error: wake failed (test seam)')
    expect(failed).toContain('committed and stands')
    // The precise line replaces the generic post-commit notice for this path,
    // and a failed delivery never reports a queued notice.
    expect(lines(warn).some(line => line.includes('post-commit notification'))).toBe(false)
    expect(lines(info).some(line => line.includes('Team Inbox notice queued'))).toBe(false)

    // A failed delivery stops this Member's automatic notification retry: the
    // next commit touches the Member but must not spin on the Session that
    // could not take the last notice. The debt stands, named at diagnostic level.
    state.fail = false
    const second = await ctx.agentTeam.reply({ requestId: requestId('wake-recover'), workspaceId: alpha,
      threadRef: sent.thread.threadRef, body: `@${member.handle} following up`, baseRevision: sent.thread.revision })
    expect(second.kind).toBe('committed')
    if (second.kind !== 'committed') return
    expect(state.calls).toHaveLength(0)
    const stopped = lines(debug).find(line => line.includes('automatic notification retry is stopped'))
    expect(stopped).toBeDefined()
    expect(stopped).toContain(`memberId '${member.memberId}'`)
    expect(stopped).toContain('stay owed for explicit recovery')

    // Explicit recovery — here the Member's activation — re-arms the notice
    // path: the same durable facts rederive as the next attempt over the same
    // Member and Session. The attempt is not a second request.
    ctx.agentTeam['notifyMember'](agent, { kind: 'activation', previousSessionId: agent.id })
    expect(state.calls).toHaveLength(1)
    expect(state.calls[0]?.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('Team Inbox has unread work') })

    const queued = lines(info).find(line => line.includes('Team Inbox notice queued'))
    expect(queued).toBeDefined()
    expect(queued).toContain('attempt 2')
    expect(queued).toContain(`memberId '${member.memberId}'`)
    expect(queued).toContain('Member activation')
    expect(queued).toContain('not yet read by the model')
    info.mockRestore()
    warn.mockRestore()
    debug.mockRestore()
  })

  it('a flush failure on one lane is never retired by another lane success, and only that lane own re-verification clears it', async () => {
    const { ctx } = await harness()
    const project = await ctx.agentTeam.createProject({ requestId: requestId('lane-project'), workspaceId: alpha, name: 'engineering', description: 'Engineering' })
    const member = await addLiveMember(ctx, project.project.projectRef)
    // A seam whose Session id IS the ledger member's durable binding: the
    // recovery verification's binding guard must pass it.
    const agent = {
      id: SessionId('session:post-commit-delivery'),
      session: Session.create(SessionId('session:post-commit-delivery')),
      status: 'idle',
      // The fixture's own real active scope: the eligibility guard reads its
      // liveness, exactly as it reads a live Agent's.
      ctx,
      inbox: { nextTurn: [], nextStep: [], remove: () => {} },
      steer: () => { throw new Error('no wake in this test') },
      followup: () => { throw new Error('no wake in this test') },
    } as unknown as Agent
    // The persistence capability's own stable identity: the flush review only
    // runs against a composed capability, never a missing one.
    const persistence = ctx.get('sessionPersistence') as { list: () => Promise<unknown>; identity?: symbol }
    persistence.identity = Symbol('test persistence capability')
    originExecutionFixture(ctx.agentTeam, member.memberId).inject({ agent, dispose: async () => {} })
    const team = ctx.agentTeam as unknown as {
      verifyRecoveryDurability: (member: unknown, agent: unknown, context: { readonly scope: string; readonly causeText: string; readonly lane?: 'timely' | 'ordinary' }) => Promise<'confirmed' | 'stopped' | 'superseded'>
      notificationStops: Map<string, unknown>
    }
    const gates: Array<{ resolve: (value: boolean) => void }> = []
    const store = ctx.get('sessions') as { flush: (session: unknown) => Promise<boolean> }
    store.flush = async () => new Promise<boolean>(resolve => { gates.push({ resolve }) })
    const context = (lane: 'timely' | 'ordinary') => ({ scope: 'test', causeText: 'test', lane })

    // timely fails while another lane succeeds: the failure stands.
    const timely = team.verifyRecoveryDurability(member, agent, context('timely'))
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(gates.length).toBe(1)
    const ordinary = team.verifyRecoveryDurability(member, agent, context('ordinary'))
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(gates.length).toBe(2)
    gates[1]!.resolve(true)
    expect(await ordinary).toBe('confirmed')
    gates[0]!.resolve(false)
    expect(await timely).toBe('stopped')
    expect((stopOf(team as never, member.memberId as never as never) !== undefined)).toBe(true)
    const detail = JSON.stringify(snapshotOf(team as never, member.memberId as never as never)?.stop)
    expect(detail).toContain('no durability listener')

    // The timely lane's own re-verification clears it.
    const retry = team.verifyRecoveryDurability(member, agent, context('timely'))
    await new Promise(resolve => setTimeout(resolve, 5))
    gates[2]!.resolve(true)
    expect(await retry).toBe('confirmed')
    expect((stopOf(team as never, member.memberId as never as never) !== undefined)).toBe(false)
  })

  it('a late stored-read failure never rebuilds a stop a newer read already cleared', async () => {
    const { ctx } = await harness()
    const project = await ctx.agentTeam.createProject({ requestId: requestId('epoch-project'), workspaceId: alpha, name: 'engineering', description: 'Engineering' })
    const member = await addLiveMember(ctx, project.project.projectRef)
    const agent = {
      id: SessionId('session:post-commit-delivery'),
      session: Session.create(SessionId('session:post-commit-delivery')),
      status: 'idle',
      ctx,
      inbox: { nextTurn: [], nextStep: [], remove: () => {} },
      steer: () => { throw new Error('no wake in this test') },
      followup: () => { throw new Error('no wake in this test') },
    } as unknown as Agent
    // The persistence capability's own stable identity: every read this test
    // answers goes through that same backend, and says so.
    const persistence = ctx.get('sessionPersistence') as { list: () => Promise<unknown>; identity?: symbol }
    const persistenceIdentity = Symbol('test persistence capability')
    persistence.identity = persistenceIdentity
    originExecutionFixture(ctx.agentTeam, member.memberId).inject({ agent, dispose: async () => {} })
    const team = ctx.agentTeam as unknown as {
      recoverNotificationBookkeeping: (member: unknown, agent: unknown) => Promise<{ readonly kind: 'confirmed' | 'blocked' } | 'superseded'>
      notificationStops: Map<string, unknown>
      sessionReader: { read: (id: unknown) => Promise<unknown> }
    }
    // A controllable stored read: the first attempt fails (establishing the
    // stop), the second hangs, the third succeeds, and the hung one answers
    // late.
    const answers: Array<(value: unknown) => void> = []
    const outcomes: Array<{ ok: boolean }> = [{ ok: false }, { ok: true }, { ok: true }]
    let call = 0
    team.sessionReader.read = async () => {
      const index = call
      call += 1
      const outcome = outcomes[index] ?? { ok: false }
      if (index === 1) return new Promise<unknown>(resolve => { answers.push(resolve) })
      return outcome.ok
        ? { ok: true, persistedOn: persistenceIdentity,
            inspection: { header: agent.session.header, inheritedEventCount: agent.session.inheritedEventCount, events: [] } }
        : { ok: false, persistedOn: persistenceIdentity,
            failure: { kind: 'corrupt', sessionId: agent.id, detail: 'late failure' } }
    }
    const first = await team.recoverNotificationBookkeeping(member, agent)
    expect(typeof first === 'object' && first.kind).toBe('blocked')
    expect((stopOf(team as never, member.memberId as never as never) !== undefined)).toBe(true)
    const older = team.recoverNotificationBookkeeping(member, agent) // hangs on the second read
    await new Promise(resolve => setTimeout(resolve, 5))
    const newer = team.recoverNotificationBookkeeping(member, agent)
    expect((await newer as { kind: string }).kind).toBe('confirmed')
    expect((stopOf(team as never, member.memberId as never as never) !== undefined)).toBe(false)
    answers[0]!({ ok: false, failure: { kind: 'corrupt', sessionId: agent.id, detail: 'late failure' } })
    expect(await older).toBe('superseded')
    expect((stopOf(team as never, member.memberId as never as never) !== undefined)).toBe(false)
  })

  it('re-seeds the trusted source omission debt as undelivered, so a restart re-presents the debt instead of covering it', async () => {
    const { ctx } = await harness()
    const project = await ctx.agentTeam.createProject({ requestId: requestId('debt-project'), workspaceId: alpha, name: 'engineering', description: 'Engineering' })
    const member = await addLiveMember(ctx, project.project.projectRef)
    const seamAgent = {
      id: SessionId('session:post-commit-delivery'),
      session: Session.create(SessionId('session:post-commit-delivery')),
      status: 'idle',
      inbox: { nextTurn: [], nextStep: [], remove: () => {} },
      steer: (message: UserMessage) => { seamCalls.push(message) },
      followup: (message: UserMessage) => { seamCalls.push(message) },
      // The notification owner qualification reads the Agent's own fiber to ask
      // whether its scope still runs; a hand-written Agent without one throws
      // there and the owner is refused, so nothing is delivered. This seam is
      // alive by construction.
      ctx: { fiber: { assertActive: () => {} } },
    } as unknown as Agent
    const seamCalls: UserMessage[] = []
    originExecutionFixture(ctx.agentTeam, member.memberId).inject({ agent: seamAgent, dispose: async () => {} })
    const started = await ctx.agentTeam.startThread({ kind: 'discussion', requestId: requestId('debt-start'), workspaceId: alpha,
      projectRef: project.project.projectRef, body: `@${member.handle} first mention` })
    if (started.kind !== 'committed') throw new Error('the anchor mention did not commit')
    const threadRef = started.thread.threadRef
    // The notice renders at most eight Thread scopes; a ninth owes its fact and is
    // recorded as an omission. That is the product's own way of producing "the batch
    // answers everything, the source names only what it could render" — the shape
    // this cell needs, reached by rendering rather than by writing storage.
    for (let index = 0; index < 8; index += 1) {
      const extra = await ctx.agentTeam.startThread({ requestId: requestId(`debt-extra-${index}`), workspaceId: alpha,
        projectRef: project.project.projectRef, kind: 'discussion', body: `@${member.handle} extra mention ${index}` })
      if (extra.kind !== 'committed') throw new Error('an extra mention did not commit')
    }
    // A restart begins with an EMPTY record, so the notice the trusted prefix
    // holds was planned against empty bookkeeping. This process has been
    // delivering since the first mention, and `invalidate` is not enough: it
    // clears `covered` but keeps `undelivered`, and that leftover alone makes
    // the recorded batch digest unrecomputable. Dropping the record and
    // re-installing this exact Agent is the Module's own way to that state —
    // the premise, never the outcome this cell measures.
    const address = ctx.agentTeam['executionOwners'].forAgent(seamAgent)!.key
    if (!ctx.agentTeam['notifications'].releaseExact(address, seamAgent)) throw new Error('this exact Agent holds the address')
    ctx.agentTeam['notifications'].install(address, seamAgent)
    const replied = await ctx.agentTeam.reply({ requestId: requestId('debt-second'), workspaceId: alpha,
      threadRef, body: `@${member.handle} second mention`, baseRevision: started.thread.revision })
    if (replied.kind !== 'committed') throw new Error('the second mention did not commit')
    const ledger = ctx.agentTeam['ledger']!
    const material = ledger.notificationSnapshot(member.memberId as never)
    const bodies = new Map<string, string>()
    for (const item of material.threads as never as { facts: { fact: { message?: { messageRef: string; body: string } } }[] }[]) {
      for (const entry of item.facts) {
        const message = entry.fact.message
        if (message !== undefined) bodies.set(message.messageRef, message.body)
      }
    }
    // What the product itself recorded as the debt: the notice it queued names the
    // facts it could render and leaves exactly one out. That ref — not a body this
    // cell picked — is what a restart owes.
    const queuedNotice = seamCalls[seamCalls.length - 1]!
    const queuedFacts = (queuedNotice.source as unknown as { teamFacts?: { factRefs?: readonly string[]; omissions?: readonly string[] } }).teamFacts
    const renderedBySource = queuedFacts?.factRefs ?? []
    const omittedBySource = queuedFacts?.omissions ?? []
    if (omittedBySource.length !== 1) throw new Error(`the trusted notice leaves exactly one fact out, not ${omittedBySource.length}`)
    const omittedRef = omittedBySource[0]!
    const omittedBody = bodies.get(omittedRef)
    if (omittedBody === undefined) throw new Error('the omitted ref names a fact in the material')
    // The prefix the durable log would hold for this notice: one splice that
    // inserted it, the notice admitted as the Session's own user message, the
    // request evidence proving a request was assembled after that admission, and
    // the completed end of that same turn. `spliceShape` requires a string id and
    // a `source` `noticeBindingOf` can read; admission needs the `user/message`
    // the loop appended; settlement needs that turn's own completed end. A
    // queued-but-never-admitted notice is the pending shape instead, and this
    // cell must not dress that shape up as presented.
    const settleEvents = (() => {
      let seq = 0
      const at = (type: string, data: unknown): unknown => ({ type, seq: seq++, time: 0, data })
      return [
        at('turn/start', { turn: 1 }),
        at('agent/inbox/spliced', {
          target: 'next-turn', start: 0, removedCount: 0,
          inserted: [{ id: queuedNotice.id, source: queuedNotice.source }],
        }),
        at('user/message', { content: queuedNotice.content, source: queuedNotice.source, role: 'user', id: queuedNotice.id }),
        at('assistant/message', { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'notice acknowledged' }] } }),
        at('turn/end', { turn: 1, reason: { kind: 'completed' } }),
      ]
    })()
    // The same notice on the Agent's own surface. The premise this cell asks about
    // — "that body is already in the context" — is true only if the body was ever
    // put there. A replayed log alone leaves the surface empty, and the product
    // would then be answering a question about input it never received.
    seamAgent.session.append('user/message', createUserMessage({
      content: queuedNotice.content,
      source: queuedNotice.source,
    }), { surfaceOp: 'append' })
    // The read runs only against a composed capability with a stable identity;
    // without it the read answers `superseded` before ever opening the prefix.
    const persistenceWithOpen = ctx.get('sessionPersistence') as {
      list: () => Promise<unknown>
      identity?: symbol
      open?: (sessionId: unknown, mode: string) => Promise<unknown>
    }
    persistenceWithOpen.identity = Symbol('test persistence capability')
    persistenceWithOpen.open = async () => ({
      header: { sessionId: seamAgent.session.id, parentSession: undefined },
      inheritedEventCount: 0,
      read: async () => ({ events: settleEvents }),
      close: async () => {},
    })
    // The restart is two product calls, exactly as the activation makes it: the
    // recovery stages the trusted read, and the activation that follows plans and
    // queues the notice. Staging alone delivers nothing.
    // The durable row, not `members()`: the row projection asks the preset stub
    // for `composedPreset`, which this light fixture does not provide.
    const durableRow = ledger.getMember(member.memberId)
    if (durableRow === undefined) throw new Error('the Member row is durable')
    seamCalls.length = 0
    const staged = await ctx.agentTeam['recoverNotificationBookkeeping'](durableRow, seamAgent, 'startup')
    expect(typeof staged === 'string' ? staged : staged.kind).toBe('confirmed')
    ctx.agentTeam['notifyMember'](seamAgent, { kind: 'activation' })
    // Evidence level: Module (the test reader Adapter over a replayed log), not a
    // real hard restart.
    expect(seamCalls).toHaveLength(1)
    // The debt the source left out is presented again: the restart re-presents it
    // instead of treating it as answered. This is the contract's whole point, and
    // it is where the cell is red today: the trusted read verifies, its coverage
    // is recovered, and the notice still renders the same window and drops the
    // same fact — coverage reaches the batch bookkeeping but never the render.
    expect(JSON.stringify(seamCalls[0])).toContain(omittedBody)
    // A presented fact stands down as a body, not as an identity: F14's own
    // contract lets an identity line repeat, so the observable this cell may
    // assert is the text — no body the trusted source already presented comes
    // back in full. Asserting "the two ref sets may not intersect" made a
    // legitimate identity line a failure, which is why it is replaced here.
    const rederived = JSON.stringify(seamCalls[0])
    const presentedBodies = renderedBySource
      .map(ref => bodies.get(ref))
      .filter((body): body is string => body !== undefined)
    if (presentedBodies.length === 0) throw new Error('the trusted notice rendered at least one body')
    for (const body of presentedBodies) expect(rederived).not.toContain(body)
    // Unread is untouched: a queued notice is delivery intent, not a read, so the
    // fact stays owed in the ledger.
    expect(JSON.stringify(ledger.notificationSnapshot(member.memberId as never))).toContain(omittedRef)
  })

  it('retries a failed wake over ordinary Thread unread alone, which no marker explains', async () => {
    const { ctx } = await harness({ windowMs: 0, cooldownMs: 0 })
    const info = vi.spyOn(ctx.logger, 'info')
    const project = await ctx.agentTeam.createProject({ requestId: requestId('ordinary-project'), workspaceId: alpha, name: 'engineering', description: 'Engineering' })
    const projectRef = project.project.projectRef
    const owner = await addLiveMember(ctx, projectRef, 'owner')
    await ctx.agentTeam.addProjectOwner({ requestId: requestId('ordinary-owner'), workspaceId: alpha, projectRef, memberId: owner.memberId })
    const reader = await addLiveMember(ctx, projectRef, 'writer')
    const ledger = ctx.agentTeam['ledger']!
    const { agent, state } = wakeSeam()
    state.fail = false
    originExecutionFixture(ctx.agentTeam, owner.memberId).inject({ agent, dispose: async () => {} })
    const lines = (spy: typeof info): string[] => spy.mock.calls.map(args => String(args[0]))

    // The Human starts the Thread, so it belongs to nobody's Attention yet; the
    // owner's grant left it Main stream unread, which this read drains so the
    // Thread notice is the only thing the next wake has to carry.
    const drained = await ctx.agentTeam.readMainStream({ requestId: requestId('ordinary-drain'), workspaceId: alpha, projectRef })
    expect(drained.standing.unreadCount).toBe(0)
    const started = await ctx.agentTeam.startThread({ requestId: requestId('ordinary-start'), workspaceId: alpha, projectRef, kind: 'discussion', body: 'Plan the release' })
    if (started.kind !== 'committed') throw new Error('expected a started Thread')
    const followed = await ledger.changeAttention({ requestId: requestId('ordinary-follow'), actor: owner, workspaceId: alpha,
      threadRef: started.thread.threadRef, action: 'follow' })
    expect(followed.committed).toBe(true)
    state.calls.length = 0
    // Everything so far — the grant, the Thread start, the follow — is setup;
    // the notices this test counts start after it. The owner drains its own
    // Main stream standing (the grant's ownership marker) so the next wake
    // carries ordinary Thread unread alone, which no marker explains.
    await ledger.readMainStream({ requestId: requestId('ordinary-drain-owner'), actor: owner, workspaceId: alpha, projectRef })
    const baseline = info.mock.calls.length

    // The reader's reply carries no mention, so the owner's unread is ordinary
    // work and nothing else.
    const replied = await ctx.agentTeam.reply({ requestId: requestId('ordinary-reply'), workspaceId: alpha,
      threadRef: started.thread.threadRef, baseRevision: started.thread.revision, body: 'First ordinary update' })
    if (replied.kind !== 'committed') throw new Error('expected a committed reply')
    await flushOrdinaryRelease()
    expect(state.calls).toHaveLength(1)
    const notice = state.calls[0]!.content[0]
    expect(notice).toMatchObject({ type: 'text', text: expect.stringContaining('1 unread update') })
    // No direct marker is involved, so nothing in the notice quotes a body.
    expect(notice).not.toMatchObject({ text: expect.stringContaining('Direct Team mention') })

    // A second ordinary update on an unread Thread spends its own attempt: the
    // queued notice is replaced rather than stacked, so the count rises with
    // the commits that touched the Member and never with the facts themselves.
    const again = await ctx.agentTeam.reply({ requestId: requestId('ordinary-reply-2'), workspaceId: alpha,
      threadRef: started.thread.threadRef, baseRevision: replied.thread.revision, body: 'Second ordinary update' })
    if (again.kind !== 'committed') throw new Error('expected a committed reply')
    await flushOrdinaryRelease()
    expect(state.calls).toHaveLength(2)
    const queued = lines(info).slice(baseline).filter(line => line.includes('Team Inbox notice queued'))
    expect(queued).toHaveLength(2)
    // The attempt count is the lane's own, carried across every commit that
    // touched it, so it keeps rising where the notice count starts fresh.
    expect(queued.map(line => /attempt (\d+)/.exec(line)?.[1])).toEqual(['1', '2'])
    // The reader is a Member who never followed the Thread, so nothing woke it.
    expect(originExecutionFixture(ctx.agentTeam, reader.memberId).read()).toBeUndefined()
    expect(ledger.notificationFacts(reader.memberId)).toEqual([])
    info.mockRestore()
  })

  it('returns the durable result before a large notification fan-out drains', async () => {
    const { ctx } = await harness()
    const project = await ctx.agentTeam.createProject({ requestId: requestId('fanout-queue-project'), workspaceId: alpha, name: 'engineering', description: 'Engineering' })
    const members: Array<{ member: AgentTeamMemberActor; calls: UserMessage[] }> = []
    for (let index = 0; index < 8; index += 1) {
      const member = await addLiveMember(ctx, project.project.projectRef, `reader-${index}`)
      const seam = wakeSeam()
      seam.state.fail = false
      originExecutionFixture(ctx.agentTeam, member.memberId).inject({ agent: seam.agent, dispose: async () => {} })
      members.push({ member, calls: seam.state.calls })
    }
    const waiter = nextChange(ctx.agentTeam)
    const body = members.map(({ member }) => `@${member.handle}`).join(' ')
    const sent = await ctx.agentTeam.startThread({ kind: 'discussion', requestId: requestId('fanout-queued'), workspaceId: alpha,
      projectRef: project.project.projectRef, body: `${body} review this` })
    expect(sent.kind).toBe('committed')
    const followUp = await ctx.agentTeam.startThread({ kind: 'discussion', requestId: requestId('fanout-queued-follow-up'), workspaceId: alpha,
      projectRef: project.project.projectRef, body: `@${members[0]!.member.handle} follow-up` })
    expect(followUp.kind).toBe('committed')
    expect(members.flatMap(({ calls: memberCalls }) => memberCalls)).toEqual([])
    expect(await waiter).toMatchObject({ version: sent.kind === 'committed' ? sent.receipt.sequence : expect.any(Number) })
    await vi.waitFor(() => {
      const delivered = members.flatMap(({ calls: memberCalls }) => memberCalls)
      expect(delivered).toHaveLength(8)
    })
  })

  it('isolates failed and replaced Members while a deferred batch drains', async () => {
    const { ctx } = await harness()
    const team = ctx.agentTeam
    const project = await team.createProject({ requestId: requestId('queued-generation-project'), workspaceId: alpha, name: 'engineering', description: 'Engineering' })
    const members = []
    for (let index = 0; index < 8; index += 1) {
      const member = await addLiveMember(ctx, project.project.projectRef, `generation-${index}`)
      const seam = wakeSeam()
      seam.state.fail = index === 1
      originExecutionFixture(team, member.memberId).inject({ agent: seam.agent, dispose: async () => {} })
      members.push({ member, ...seam })
    }
    const sent = await team.startThread({ kind: 'discussion', requestId: requestId('queued-generation'), workspaceId: alpha,
      projectRef: project.project.projectRef, body: members.map(({ member }) => `@${member.handle}`).join(' ') })
    expect(sent.kind).toBe('committed')
    const retired = members[0]!
    const replacement = wakeSeam()
    replacement.state.fail = false
    // The Host's own order: the outgoing session's release happens with its
    // disposal, and the successor's record is published with its activation. This
    // cell has to mirror that order — releasing AFTER installing would wipe the
    // record it just created, and the successor would read "no record for this
    // address" for a reason the product never produces.
    team['notifications'].releaseMember(retired.member.memberId)
    originExecutionFixture(team, retired.member.memberId).inject({ agent: replacement.agent, dispose: async () => {} })
    team['notifyMember'](replacement.agent, { kind: 'activation', previousSessionId: retired.agent.id })
    await vi.waitFor(() => expect(team['notificationEffectTails'].size).toBe(0))
    expect(retired.state.calls).toHaveLength(0)
    expect(replacement.state.calls).toHaveLength(1)
    expect(members[1]!.state.calls).toHaveLength(0)
    expect(members.slice(2).every(member => member.state.calls.length === 1)).toBe(true)
    members[1]!.state.fail = false
    // The failed Member's automatic retry is stopped; an explicit activation
    // re-arms it and delivers the same durable facts as its next attempt.
    team['notifyMember'](members[1]!.agent, { kind: 'activation', previousSessionId: members[1]!.agent.id })
    expect(members[1]!.state.calls).toHaveLength(1)
    team.validateLedger()
  })

  it('re-attempts the Threads an earlier notice could not render when the Member starts its own turn', async () => {
    const { ctx } = await harness()
    const debug = vi.spyOn(ctx.logger, 'debug')
    const project = await ctx.agentTeam.createProject({ requestId: requestId('undelivered-project'), workspaceId: alpha, name: 'engineering', description: 'Engineering' })
    const member = await addLiveMember(ctx, project.project.projectRef)
    const { agent, state } = wakeSeam()
    state.fail = false
    originExecutionFixture(ctx.agentTeam, member.memberId).inject({ agent, dispose: async () => {} })

    // One notice names at most eight Thread scopes, so a ninth unread Thread is
    // durably owed but was never rendered by the last attempt.
    for (let index = 0; index < 9; index += 1) {
      const sent = await ctx.agentTeam.startThread({ kind: 'discussion', requestId: requestId(`undelivered-${index}`), workspaceId: alpha,
        projectRef: project.project.projectRef, body: `@${member.handle} item ${index}` })
      expect(sent.kind).toBe('committed')
    }
    const delivered = state.calls.length
    expect(delivered).toBe(9)
    const delivery = deliveryOf(ctx.agentTeam, member.memberId)
    expect(delivery?.timely?.covered).not.toBe('')
    expect(delivery?.timely?.undelivered.length).toBeGreaterThan(0)

    // The Member's own turn start is not a stand-down here: facts the last
    // notice never named are still owed, so the running edge re-attempts them.
    ctx.emit('agent/status', { agent, status: 'running' })
    expect(state.calls.length).toBe(delivered + 1)
    debug.mockRestore()
  })

  it('keeps snapshot facts and planned notice text equal to independent reads without retaining stale material', async () => {
    const { ctx } = await harness()
    const team = ctx.agentTeam
    const ledger = team['ledger']!
    const project = await team.createProject({ requestId: requestId('snapshot-project'), workspaceId: alpha, name: 'engineering', description: 'Engineering' })
    const member = await addLiveMember(ctx, project.project.projectRef)
    const { agent, state } = wakeSeam()
    state.fail = false
    originExecutionFixture(team, member.memberId).inject({ agent, dispose: async () => {} })
    for (let index = 0; index < 9; index += 1) {
      await team.startThread({ kind: 'discussion', requestId: requestId(`snapshot-thread-${index}`), workspaceId: alpha,
        projectRef: project.project.projectRef, body: `@${member.handle} item ${index}` })
    }
    await team.postMainMessage({ requestId: requestId('snapshot-main'), workspaceId: alpha,
      projectRef: project.project.projectRef, body: `@${member.handle} main update` })
    const snapshot = ledger.notificationSnapshot(member.memberId)
    expect(snapshot).toEqual({ threads: ledger.notificationFacts(member.memberId), main: ledger.mainNotificationFacts(member.memberId) })
    expect(ledger['notificationReadSet']).toBeUndefined()
    const plan = team['inboxDeliveryPlan'](snapshot.threads, snapshot.main)
    const delivery = structuredClone(deliveryOf(team, member.memberId))
    const planned = team['notificationText'](agent, snapshot.threads, member.memberId, snapshot.main, plan)
    expect(planned).toEqual(team['notificationText'](agent, snapshot.threads, member.memberId, snapshot.main))
    expect(planned.undelivered.length).toBeGreaterThan(0)
    expect(deliveryOf(team, member.memberId)).toEqual(delivery)

    const facts = vi.spyOn(ledger, 'notificationFacts').mockImplementationOnce(() => { throw new Error('snapshot failure') })
    expect(() => ledger.notificationSnapshot(member.memberId)).toThrow('snapshot failure')
    expect(ledger['notificationReadSet']).toBeUndefined()
    facts.mockRestore()
    await team.postMainMessage({ requestId: requestId('snapshot-next-main'), workspaceId: alpha,
      projectRef: project.project.projectRef, body: `@${member.handle} next update` })
    const next = ledger.notificationSnapshot(member.memberId)
    expect(next.main).not.toEqual(snapshot.main)
    expect(next).toEqual({ threads: ledger.notificationFacts(member.memberId), main: ledger.mainNotificationFacts(member.memberId) })
  })

  it('preserves notice text, coverage, attempts and wake routing through failures and generation replacement', async () => {
    const { ctx } = await harness()
    const team = ctx.agentTeam
    const project = await team.createProject({ requestId: requestId('equivalence-project'), workspaceId: alpha, name: 'engineering', description: 'Engineering' })
    const member = await addLiveMember(ctx, project.project.projectRef)
    const seam = wakeSeam()
    seam.state.fail = false
    let agent = seam.agent
    originExecutionFixture(team, member.memberId).inject({ agent, dispose: async () => {} })
    const events: Array<{ method: string; text: string }> = []
    const capture = (current: Agent): void => {
      current.steer = message => { if (seam.state.fail) throw new Error('equivalence steer failed'); events.push({ method: 'steer', text: JSON.stringify(message.content) }) }
      current.followup = message => { if (seam.state.fail) throw new Error('equivalence followup failed'); events.push({ method: 'followup', text: JSON.stringify(message.content) }) }
    }
    capture(agent)
    const checkpoints: unknown[] = []
    const checkpoint = (label: string): void => {
      const delivery = deliveryOf(team, member.memberId)
      checkpoints.push({ label, events: structuredClone(events), delivery: structuredClone(delivery) })
    }
    for (let index = 0; index < 9; index += 1) await team.startThread({ kind: 'discussion', requestId: requestId(`equivalence-thread-${index}`), workspaceId: alpha,
      projectRef: project.project.projectRef, body: `@${member.handle} item ${index}` })
    checkpoint('truncated')
    expect(deliveryOf(team, member.memberId)?.timely?.undelivered.length).toBeGreaterThan(0)
    seam.state.fail = true
    await team.postMainMessage({ requestId: requestId('equivalence-failure'), workspaceId: alpha,
      projectRef: project.project.projectRef, body: `@${member.handle} main update` })
    expect(deliveryOf(team, member.memberId)?.timely?.covered).toBe('')
    checkpoint('steer-failure')
    seam.state.fail = false
    // A stopped Member's automatic retry is off: a running edge stands down,
    // and explicit recovery — the activation — re-arms the notice path.
    const eventsBeforeRetry = events.length
    team['notifyMember'](agent, { kind: 'running' })
    expect(events).toHaveLength(eventsBeforeRetry)
    team['notifyMember'](agent, { kind: 'activation', previousSessionId: agent.id })
    checkpoint('retry')
    const facts = vi.spyOn(team['ledger']!, 'notificationFacts').mockImplementationOnce(() => { throw new Error('equivalence derivation failed') })
    await team.postMainMessage({ requestId: requestId('equivalence-derive-failure'), workspaceId: alpha,
      projectRef: project.project.projectRef, body: `@${member.handle} derive failure` })
    facts.mockRestore()
    checkpoint('derivation-failure')
    const retired = agent
    agent = wakeSeam().agent
    capture(agent)
    originExecutionFixture(team, member.memberId).inject({ agent, dispose: async () => {} })
    const before = events.length
    team['notifyMember'](retired, { kind: 'running' })
    expect(events).toHaveLength(before)
    team['notifyMember'](agent, { kind: 'activation', previousSessionId: retired.id })
    checkpoint('replacement-activation')
    const first = team['ledger']!.notificationFacts(member.memberId)[0]!.item.thread
    await team.readThreadForAgent(agent, { requestId: requestId('equivalence-read'), workspaceId: alpha, threadRef: first.threadRef })
    const attemptsBeforeRunning = deliveryOf(team, member.memberId)!.timely!.attempt
    const eventsBeforeRunning = events.length
    team['notifyMember'](agent, { kind: 'running' })
    checkpoint('read-then-running')
    expect(deliveryOf(team, member.memberId)!.timely!.attempt).toBe(attemptsBeforeRunning + 1)
    expect(events).toHaveLength(eventsBeforeRunning + 1)
    expect(events.length).toBeGreaterThan(before)
    const carried = createUserMessage({ content: [{ type: 'text', text: 'Carried user input' }], source: { kind: 'user' } })
    Object.defineProperty(agent.inbox, 'nextTurn', { value: [carried], configurable: true })
    await team.postMainMessage({ requestId: requestId('equivalence-sequenced'), workspaceId: alpha,
      projectRef: project.project.projectRef, body: `@${member.handle} followup lane` })
    expect(events.at(-1)?.method).toBe('followup')
    checkpoint('carried-input-followup')
    Object.defineProperty(agent.inbox, 'nextTurn', { value: [], configurable: true })
    team['steerResume']({ agent, binding: team['ledger']!.executionBindingOf(member.memberId, alpha)! }, 'Resume the interrupted work.', 'operator recovery')
    checkpoint('recovery-prefix')
    expect(events.at(-1)?.text).toContain('Resume the interrupted work.')
    team.validateLedger()
    if (process.env.DSH_BENCH_NOTICE_OUTPUT !== undefined) {
      const identities = new Map<string, string>()
      const normalized = JSON.stringify(checkpoints).replace(/(?:thread|project|message|activity|member):[A-Za-z0-9-]+/g, value => {
        if (!identities.has(value)) identities.set(value, `${value.split(':')[0]}:${identities.size}`)
        return identities.get(value)!
      }).replace(/\d{4}-\d{2}-\d{2}T[0-9:.]+(?:Z|[+-]\d{2}:\d{2})/g, '<timestamp>')
        .replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?/g, '<clock>')
      await writeFile(process.env.DSH_BENCH_NOTICE_OUTPUT, normalized + '\n')
    }
  })

  it('wakes a non-owner Main stream follower for ordinary updates', async () => {
    const { ctx } = await harness({ windowMs: 0, cooldownMs: 0 })
    const project = await ctx.agentTeam.createProject({ requestId: requestId('main-wake-project'), workspaceId: alpha, name: 'engineering', description: 'Engineering' })
    const follower = await addLiveMember(ctx, project.project.projectRef, 'follower')
    const ledger = ctx.agentTeam['ledger']!
    await ledger.changeAttention({ requestId: requestId('main-wake-follow'), workspaceId: alpha, projectRef: project.project.projectRef,
      action: 'follow', actor: follower })
    const { agent, state } = wakeSeam()
    state.fail = false
    originExecutionFixture(ctx.agentTeam, follower.memberId).inject({ agent, dispose: async () => {} })
    state.calls.length = 0

    const posted = await ctx.agentTeam.postMainMessage({ requestId: requestId('main-wake-post'), workspaceId: alpha,
      projectRef: project.project.projectRef, body: 'Ordinary Main update' })
    if (posted.kind !== 'committed') throw new Error('expected a committed Main stream post')
    await flushOrdinaryRelease()
    expect(state.calls).toHaveLength(1)
    expect(state.calls[0]!.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('Main stream: 1 unread update') })
  })

  it('spends no second attempt or log line on unread facts a later wake leaves unchanged', async () => {
    const { ctx } = await harness()
    const info = vi.spyOn(ctx.logger, 'info')
    const debug = vi.spyOn(ctx.logger, 'debug')
    const project = await ctx.agentTeam.createProject({ requestId: requestId('duplicate-project'), workspaceId: alpha, name: 'engineering', description: 'Engineering' })
    const member = await addLiveMember(ctx, project.project.projectRef)
    const { agent, state } = wakeSeam()
    state.fail = false
    originExecutionFixture(ctx.agentTeam, member.memberId).inject({ agent, dispose: async () => {} })
    const lines = (spy: typeof info): string[] => spy.mock.calls.map(args => String(args[0]))

    const sent = await ctx.agentTeam.startThread({ kind: 'discussion', requestId: requestId('duplicate-send'), workspaceId: alpha,
      projectRef: project.project.projectRef, body: `@${member.handle} needs a look` })
    expect(sent.kind).toBe('committed')
    expect(state.calls).toHaveLength(1)
    expect(lines(info).filter(line => line.includes('Team Inbox notice queued'))).toHaveLength(1)

    // A Member's own turn start re-runs the same wake over the same durable
    // facts: it spends no attempt, appends no notice, and logs no second line
    // above diagnostic level.
    ctx.emit('agent/status', { agent, status: 'running' })
    expect(state.calls).toHaveLength(1)
    expect(lines(info).filter(line => line.includes('Team Inbox notice queued'))).toHaveLength(1)
    // The running edge spends no attempt; the commit wake's own stand-down names
    // the ordinary lane's empty material after the timely delivery, and the
    // running edge names the facts a pending notice already presents.
    const commitStandDown = lines(debug).find(line => line.includes('lane \'ordinary\' has no un-presented facts after the timely delivery'))
    expect(commitStandDown).toBeDefined()
    const skipped = lines(debug).find(line => line.includes('running transition') && line.includes('already have a delivery attempt'))
    expect(skipped).toBeDefined()
    expect(skipped).toContain(`memberId '${member.memberId}'`)
    info.mockRestore()
    debug.mockRestore()
  })

  it('answers with the committed result when a synchronous commit listener throws', async () => {
    const { ctx } = await harness()
    ctx.on('agent-team/committed', () => { throw new Error('listener failed (test seam)') })
    const project = await ctx.agentTeam.createProject({ requestId: requestId('listener-project'), workspaceId: alpha, name: 'engineering', description: 'Engineering' })
    expect(project.project.projectRef).toBeDefined()
    expect(ctx.agentTeam.status().sequence).toBe(3)
  })

  it('answers the committed write when a commit listener raises an invariant divergence, and keeps the divergence at error level', async () => {
    const { ctx } = await harness()
    const error = vi.spyOn(ctx.logger, 'error')
    ctx.on('agent-team/committed', () => { throw new agentTeamInvariant.AgentTeamInvariantError('projection diverged (test seam)') })
    // The ledger append happens before any listener runs, so the write answers with the committed
    // Project: 「报错但已建成」 is the bug this seam exists to prevent.
    const created = await ctx.agentTeam.createProject({ requestId: requestId('invariant-project'), workspaceId: alpha, name: 'engineering', description: 'Engineering' })
    expect(created.project.projectRef).toBeDefined()
    expect(ctx.agentTeam.status().sequence).toBe(3)
    expect(error.mock.calls.some(args => String(args[0]).includes('violated an invariant'))).toBe(true)
    error.mockRestore()
  })

  it('keeps a real duplicate-ref divergence out of the committed writes that follow it', async () => {
    const { ctx } = await harness()
    const error = vi.spyOn(ctx.logger, 'error')
    const first = await ctx.agentTeam.createProject({ requestId: requestId('divergence-first'), workspaceId: alpha, name: 'engineering', description: 'Engineering' })
    const posted = await ctx.agentTeam.postMainMessage({ requestId: requestId('divergence-post'), workspaceId: alpha,
      projectRef: first.project.projectRef, body: 'posted once' })
    // Re-record the committed Main stream Message under a new id, request id and next sequence, with its
    // own message sequence moved with it: replay then mints the same Message ref twice — the ledger's own
    // duplicate-ref guard, not a test double.
    const domain = ctx.get('storageDomain') as { get(name: string): { table(name: string): {
      get(key: string): unknown; put(key: string, value: unknown): Promise<void>; entries(): Iterable<[string, unknown]> } } | undefined }
    const table = domain.get('agent_team')!.table('operations')
    const records = [...table.entries()].sort((left, right) => (left[1] as { sequence: number }).sequence - (right[1] as { sequence: number }).sequence)
    const postedOperationId = (posted as { receipt: { operationId: string } }).receipt.operationId
    const stored = records.find(([key]) => key === postedOperationId)![1] as Record<string, unknown> & {
      operationId: string; requestId: string; sequence: number; data: { message: { sequence: number } } }
    const clone = { ...stored, operationId: `${stored.operationId}-copy`, requestId: `${stored.requestId}-copy`,
      sequence: stored.sequence + 1, previousOperationId: stored.operationId,
      data: { ...stored.data, message: { ...stored.data.message, sequence: stored.sequence + 1 } } }
    await table.put(`${stored.operationId}-copy`, clone)
    expect(() => ctx.agentTeam.validateLedger()).toThrow(/repeats entity ref/)

    // Commit A arms the post-commit recheck; the drain then latches the divergence as an error line.
    const armed = await ctx.agentTeam.addMember({ requestId: requestId('divergence-armed'), workspaceId: alpha,
      handle: 'armed', description: 'Committed while diverged', presetId: 'team-member', projectRefs: [] })
    expect(armed.status.member.handle).toBe('armed')
    await new Promise(resolve => setImmediate(resolve))
    expect(error.mock.calls.some(args => String(args[0]).includes('diverged'))).toBe(true)

    // Commit B meets the latched divergence on its own listener frame. It must still answer committed.
    const after = await ctx.agentTeam.addMember({ requestId: requestId('divergence-after'), workspaceId: alpha,
      handle: 'after-divergence', description: 'Committed while diverged', presetId: 'team-member', projectRefs: [] })
    expect(after.status.member.handle).toBe('after-divergence')
    expect(error.mock.calls.some(args => String(args[0]).includes('violated an invariant'))).toBe(true)
    // The divergence is still real and still reported — only the write's answer changed.
    expect(() => ctx.agentTeam.validateLedger()).toThrow(/repeats entity ref/)
    error.mockRestore()
  })

  it('keeps the three committing paths idempotent: a replay returns the stored receipt and appends nothing', async () => {
    const { ctx } = await harness()
    const project = await ctx.agentTeam.createProject({ requestId: requestId('regression-project'), workspaceId: alpha, name: 'engineering', description: 'Engineering' })
    const projectRef = project.project.projectRef
    const member = await addLiveMember(ctx, projectRef, 'regression-owner')
    const seq = () => ctx.agentTeam.status().sequence
    const check = async (label: string, write: () => Promise<{ readonly receipt?: { readonly operationId: string } }>) => {
      const before = seq()
      const first = await write()
      const afterFirst = seq()
      const replay = await write()
      expect(replay.receipt?.operationId, `${label}: the replay answers the stored operation`).toBe(first.receipt?.operationId)
      expect(seq(), `${label}: the replay appends no second operation`).toBe(afterFirst)
      expect(afterFirst, `${label}: the first write really committed`).toBeGreaterThan(before)
    }
    await check('addMember', async () => ctx.agentTeam.addMember({ requestId: requestId('regression-member'), workspaceId: alpha,
      handle: 'regression', description: 'Created once', presetId: 'team-member', projectRefs: [] }))
    const thread = await ctx.agentTeam.startThread({ kind: 'discussion', requestId: requestId('regression-thread'), workspaceId: alpha,
      projectRef, body: 'regression subject' })
    const threadRef = (thread as { threadRef?: string }).threadRef ?? (thread as { thread?: { threadRef: string } }).thread
    await check('postMainMessage', async () => ctx.agentTeam.postMainMessage({ requestId: requestId('regression-post'), workspaceId: alpha,
      projectRef, body: 'posted once' }) as never)
    await check('addProjectOwner', async () => ctx.agentTeam.addProjectOwner({ requestId: requestId('regression-owner'), workspaceId: alpha,
      projectRef, memberId: member.memberId }))
    expect(threadRef).toBeDefined()
  })

  it('reports a deferred notification effect divergence at error level instead of folding it into the retry warn', async () => {
    const { ctx } = await harness()
    const error = vi.spyOn(ctx.logger, 'error')
    const warn = vi.spyOn(ctx.logger, 'warn')
    const project = await ctx.agentTeam.createProject({ requestId: requestId('deferred-invariant-project'), workspaceId: alpha, name: 'engineering', description: 'Engineering' })
    // The deferral only engages at the queue threshold, so the fan-out has to
    // reach it for this path to be the one an invariant divergence lands in.
    const members: AgentTeamMemberActor[] = []
    for (let index = 0; index < 8; index += 1) {
      const member = await addLiveMember(ctx, project.project.projectRef, `diverging-${index}`)
      const seam = wakeSeam()
      seam.state.fail = false
      // A wake that raises the invariant error stands in for any integrity
      // check inside the effect: it must not be answered like a retryable wake.
      seam.agent.steer = () => { throw new agentTeamInvariant.AgentTeamInvariantError('projection diverged (test seam)') }
      seam.agent.followup = seam.agent.steer
      originExecutionFixture(ctx.agentTeam, member.memberId).inject({ agent: seam.agent, dispose: async () => {} })
      members.push(member)
    }
    const body = members.map(member => `@${member.handle}`).join(' ')
    const sent = await ctx.agentTeam.startThread({ kind: 'discussion', requestId: requestId('deferred-invariant'), workspaceId: alpha,
      projectRef: project.project.projectRef, body: `${body} review this` })
    expect(sent.kind).toBe('committed')
    await vi.waitFor(() => {
      expect(error.mock.calls.some(args => String(args[0]).includes('violated an invariant'))).toBe(true)
    })
    // The divergence is not reported as an ordinary retryable delivery failure.
    expect(warn.mock.calls.some(args => String(args[0]).includes('post-commit notification for '))).toBe(false)
    // It stays a real commit: reporting the divergence never rolls anything back.
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
    error.mockRestore()
    warn.mockRestore()
  })

  it('wakes a Member through its Main stream markers: a mention, and its own grant of ownership', async () => {
    const { ctx } = await harness()
    const project = await ctx.agentTeam.createProject({ requestId: requestId('main-project'), workspaceId: alpha, name: 'engineering', description: 'Engineering' })
    const member = await addLiveMember(ctx, project.project.projectRef)
    const { agent, state } = wakeSeam()
    state.fail = false
    originExecutionFixture(ctx.agentTeam, member.memberId).inject({ agent, dispose: async () => {} })

    await ctx.agentTeam.addProjectOwner({ requestId: requestId('main-owner'), workspaceId: alpha, projectRef: project.project.projectRef, memberId: member.memberId })
    const owner = state.calls.at(-1)?.content[0]
    expect(owner).toMatchObject({ type: 'text', text: expect.stringContaining('made you an owner of Project engineering') })

    const posted = await ctx.agentTeam.postMainMessage({ requestId: requestId('main-post'), workspaceId: alpha, projectRef: project.project.projectRef,
      body: `@${member.handle} over to you` })
    expect(posted.kind).toBe('committed')
    const mention = state.calls.at(-1)?.content[0]
    expect(mention).toMatchObject({ type: 'text', text: expect.stringContaining('Direct Main stream mention') })
    expect(mention).toMatchObject({ text: expect.stringContaining(`team_thread read with the relevant workspace and projectRef`) })
  })
  it('wakes the other owners for an ordinary Main stream post and a new discussion, never a new Task', async () => {
    const { ctx } = await harness({ windowMs: 0, cooldownMs: 0 })
    const project = await ctx.agentTeam.createProject({ requestId: requestId('owner-wake-project'), workspaceId: alpha, name: 'platform', description: 'Owner wake' })
    const projectRef = project.project.projectRef
    const member = await addLiveMember(ctx, projectRef)
    await ctx.agentTeam.addProjectOwner({ requestId: requestId('owner-wake-owner'), workspaceId: alpha, projectRef, memberId: member.memberId })
    const { agent, state } = wakeSeam()
    state.fail = false
    originExecutionFixture(ctx.agentTeam, member.memberId).inject({ agent, dispose: async () => {} })
    state.calls.length = 0

    const posted = await ctx.agentTeam.postMainMessage({ requestId: requestId('owner-wake-post'), workspaceId: alpha, projectRef, body: 'Ordinary owner-facing note' })
    expect(posted.kind).toBe('committed')
    await flushOrdinaryRelease()
    // The grant's ownership marker was never presented (no live handle at its
    // commit), so it rides the timely lane first and names the Project; the
    // ordinary post notice is the armed batch's own release.
    expect(state.calls).toHaveLength(2)
    expect(state.calls[0]!.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('made you an owner of Project platform') })
    const post = state.calls.at(-1)!.content[0]
    expect(post).toMatchObject({ type: 'text', text: expect.stringContaining('Main stream') })

    await ctx.agentTeam.startThread({ requestId: requestId('owner-wake-discussion'), workspaceId: alpha, projectRef, kind: 'discussion', body: 'Plan the retro' })
    await flushOrdinaryRelease()
    const discussion = state.calls.at(-1)!.content[0]
    expect(discussion).toMatchObject({ type: 'text', text: expect.stringContaining('Plan the retro') })

    state.calls.length = 0
    await ctx.agentTeam.startThread({ requestId: requestId('owner-wake-task'), workspaceId: alpha, projectRef, kind: 'task', body: 'Build the gateway' })
    await flushOrdinaryRelease()
    expect(state.calls).toEqual([])
  })

  it('wakes an owner for its own Thread\'s first ordinary update, because it follows the Thread it started', async () => {
    const { ctx } = await harness({ windowMs: 0, cooldownMs: 0 })
    const project = await ctx.agentTeam.createProject({ requestId: requestId('threshold-project'), workspaceId: alpha, name: 'engineering', description: 'Engineering' })
    const projectRef = project.project.projectRef
    const member = await addLiveMember(ctx, projectRef)
    await ctx.agentTeam.addProjectOwner({ requestId: requestId('threshold-owner'), workspaceId: alpha, projectRef, memberId: member.memberId })
    const ledger = ctx.agentTeam['ledger']!
    await ledger.readMainStream({ requestId: requestId('threshold-read-grant'), actor: member, workspaceId: alpha, projectRef })
    const started = await ledger.startThread({ requestId: requestId('threshold-start'), actor: member, workspaceId: alpha, projectRef, kind: 'discussion', body: 'Plan the release' })
    if (started.value.kind !== 'committed') throw new Error('expected a started Thread')
    const { agent, state } = wakeSeam()
    state.fail = false
    originExecutionFixture(ctx.agentTeam, member.memberId).inject({ agent, dispose: async () => {} })

    let revision = started.value.thread.revision
    const reply = async (index: number) => {
      const result = await ctx.agentTeam.reply({ requestId: requestId(`threshold-reply-${index}`), workspaceId: alpha, threadRef: started.value.thread.threadRef,
        body: `update ${index}`, baseRevision: revision })
      if (result.kind !== 'committed') throw new Error(`expected a committed reply, got ${result.kind}`)
      revision = result.thread.revision
    }
    await reply(1)
    await flushOrdinaryRelease()
    expect(state.calls).toHaveLength(1)
    expect(state.calls[0]!.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('Your role: follower of this Thread') })
    await reply(2)
    await flushOrdinaryRelease()
    expect(state.calls).toHaveLength(2)
  })
})
