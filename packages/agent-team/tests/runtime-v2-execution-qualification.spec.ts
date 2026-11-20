import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { AGENT_TEAM_PLUGIN_ID } from '../src/context-source.ts'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamAgentMember, AgentTeamProjectRef } from '../src/types.ts'
import type { AgentTeamMemberId, AgentTeamWorkspaceExecutionBinding } from '../src/types.ts'
import { agentTeamHumanActor } from './helpers/host-harness.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-harness.ts'
import type { MemberBootResult } from './helpers/member-harness.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
  vi.restoreAllMocks()
})

interface Scene {
  readonly harness: MemberBootResult
  readonly team: MemberBootResult['ctx']['agentTeam']
  readonly ledger: AgentTeamLedger
  readonly member: AgentTeamAgentMember
  readonly agent: Agent
  readonly memberId: AgentTeamMemberId
  readonly projectRef: AgentTeamProjectRef
  readonly adapter: ScriptedAdapter
}

/** One real Member with a real origin Binding, activated through the public add. */
async function scene(): Promise<Scene> {
  const adapter = new ScriptedAdapter()
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({ requestId: requestId('qual-project'), workspaceId: harness.workspaceId,
    name: 'qualification', description: 'Origin Binding qualification' })
  const added = await team.addMember({ requestId: requestId('qual-add'), workspaceId: harness.workspaceId,
    handle: 'probe', description: '', presetId: 'team-member', projectRefs: [project.project.projectRef] })
  const member = added.status.member
  const agent = harness.ctx.agents.get(member.sessionId)
  if (agent === undefined) throw new Error('the added Member has no live Agent')
  return { harness, team, ledger: team['ledger']!, member, agent, memberId: member.memberId,
    projectRef: project.project.projectRef, adapter }
}

const bindingOf = (s: Scene) => s.ledger.executionBindingOf(s.memberId, s.harness.workspaceId)
const qualification = (s: Scene, sessionId: SessionId, expected?: AgentTeamWorkspaceExecutionBinding) =>
  s.team['currentOriginBindingFor'](s.memberId, sessionId, expected) as AgentTeamWorkspaceExecutionBinding | undefined
const memberActor = (s: Scene) => ({ kind: 'member' as const, memberId: s.memberId, handle: s.member.handle })
const durableUnread = (s: Scene) => s.ledger.inbox(memberActor(s), { workspaceId: s.harness.workspaceId, limit: 100 }).totalUnreadCount
const readOf = (s: Scene) => s.team['recoverNotificationBookkeeping'](s.member, s.agent, 'operator') as Promise<{ kind: string } | 'superseded'>
const flushOf = (s: Scene) => s.team['verifyRecoveryDurability'](s.member, s.agent,
  { scope: `member '${s.member.handle}' session '${s.agent.id}'`, causeText: 'operator recovery' }) as Promise<'confirmed' | 'stopped' | 'superseded'>

/** Every Team Inbox notice the Member's Session log carries, in arrival order. */
const notices = (agent: Agent): readonly string[] => agent.session.deriveMessages().flatMap(message => message.role === 'user'
  && message.source.kind === AGENT_TEAM_PLUGIN_ID && message.source.form === 'notice'
  ? [message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')]
  : [])

/** A real durable unread written straight into the ledger: no commit event, so nothing wakes or consumes it. */
const writeOwnUnread = (s: Scene, label: string) => s.ledger.startThread({
  requestId: requestId(`qual-unread-${label}`), workspaceId: s.harness.workspaceId, projectRef: s.projectRef,
  kind: 'discussion', body: `@${s.member.handle} keep this for later`, actor: agentTeamHumanActor(),
})

/** Hold one Member's stored-prefix read so a generation can move during its await. */
function holdRead(s: Scene) {
  const reader = s.team['sessionReader'] as unknown as { read: (id: SessionId) => Promise<unknown> }
  const real = reader.read.bind(reader)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let calls = 0
  reader.read = async (id: SessionId) => {
    calls += 1
    entered.resolve()
    await release.promise
    return real(id)
  }
  return { entered: entered.promise, release: release.resolve, calls: () => calls,
    restore: () => { reader.read = real } }
}

/** Hold the durability flush so a generation can move while the writer is still in flight. */
function holdFlush(s: Scene) {
  const store = s.harness.ctx.get('sessions') as { flush: (session: unknown) => Promise<boolean> }
  const real = store.flush.bind(store)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let calls = 0
  let completed = 0
  store.flush = async () => {
    calls += 1
    entered.resolve()
    await release.promise
    // The writer really finishes — a completion the superseded generation must
    // not be able to turn into coverage of its own.
    completed += 1
    return true
  }
  return { entered: entered.promise, release: release.resolve, calls: () => calls, completed: () => completed,
    restore: () => { store.flush = real } }
}

/** Advance the Binding's generation on the SAME Session through the real ledger write. */
function advanceGeneration(s: Scene) {
  const held = bindingOf(s)!
  return s.ledger.replaceExecutionBinding({ requestId: requestId('qual-generation'), actor: agentTeamHostActor(),
    memberId: s.memberId, workspaceId: s.harness.workspaceId,
    expectedSessionId: held.currentSessionId, expectedGeneration: held.generation, sessionId: held.currentSessionId })
}

describe('notification and recovery execution qualification reads the origin Binding', () => {
  it('a public mention delivers a normal Inbox notice and both recovery reads confirm', async () => {
    const s = await scene()
    expect(durableUnread(s), 'the Member starts with nothing unread').toBe(0)
    s.adapter.enqueue(textResponse('Noted.'))
    await s.team.startThread({ kind: 'discussion', requestId: requestId('qual-mention'), workspaceId: s.harness.workspaceId,
      projectRef: s.projectRef, body: '@probe please look at this' })
    await vi.waitFor(() => {
      if (notices(s.agent).length === 0) throw new Error('the mention has not reached a delivered Inbox notice yet')
    }, { timeout: 20_000 })
    await s.agent.whenIdle()
    expect(notices(s.agent)[0]).toContain('unread')
    // Delivery is context, not acknowledgment: the durable fact stays unread.
    expect(durableUnread(s)).toBeGreaterThan(0)
    const operations = s.ledger.status().operationCount
    expect(await readOf(s), 'the enabled origin Binding confirms an ordinary recovery read').toMatchObject({ kind: 'confirmed' })
    expect(await flushOf(s), 'the same generation confirms its flush').toBe('confirmed')
    expect(s.ledger.status().operationCount, 'qualifying a caller writes no second record').toBe(operations)
    expect(qualification(s, s.agent.session.id), 'the interface answers with the durable origin Binding')
      .toEqual(bindingOf(s))
  }, 60_000)

  it('a same-Session generation advance during a held read supersedes that read\'s result', async () => {
    const s = await scene()
    await writeOwnUnread(s, 'read')
    const before = bindingOf(s)!
    const hold = holdRead(s)
    try {
      const read = readOf(s)
      await hold.entered
      expect(hold.calls(), 'the gated read really ran: the held await is this read\'s own').toBe(1)
      const moved = await advanceGeneration(s)
      expect(moved.value.binding.generation, 'the real ledger advanced the generation in place').toBe(before.generation + 1)
      expect(moved.value.binding.currentSessionId, 'the Session the read captured is still the current one').toBe(before.currentSessionId)
      hold.release()
      expect(await read, 'the older generation\'s read result is not applied').toBe('superseded')
      expect(s.team['notificationStops'].has(s.memberId), 'a superseded read writes no stop').toBe(false)
      expect(s.team['recoveredNotificationBatches'].has(s.memberId), 'a superseded read stages no batch').toBe(false)
    } finally {
      hold.release()
      hold.restore()
    }
  }, 60_000)

  it('a same-Session generation advance during a held flush supersedes the confirmation although the writer finished', async () => {
    const s = await scene()
    const before = bindingOf(s)!
    const hold = holdFlush(s)
    try {
      const flush = flushOf(s)
      await hold.entered
      expect(hold.calls()).toBe(1)
      const moved = await advanceGeneration(s)
      expect(moved.value.binding.generation).toBe(before.generation + 1)
      hold.release()
      expect(await flush, 'the completed writer\'s confirmation belongs to a generation that moved on').toBe('superseded')
      expect(hold.completed(), 'the writer really finished: this is not a cancelled flush').toBe(1)
      expect(s.team['notificationStops'].has(s.memberId), 'no stop is cleared or written by a superseded flush').toBe(false)
    } finally {
      hold.release()
      hold.restore()
    }
  }, 60_000)

  it('a cross-Session replacement leaves the canonical Member Session alone and still rejects the old Agent\'s delivery', async () => {
    const s = await scene()
    await writeOwnUnread(s, 'control')
    s.adapter.enqueue(textResponse('Noted the first.'))
    // Control: the enabled origin Binding delivers a real unread as a notice.
    s.team['notifyMember'](s.agent, { kind: 'activation' })
    await s.agent.whenIdle()
    expect(notices(s.agent), 'control: the qualifying Member receives the notice').toHaveLength(1)
    await writeOwnUnread(s, 'gated')
    const before = bindingOf(s)!
    const coverage = structuredClone(s.team['inboxNoticeDeliveries'].get(s.memberId))
    const unread = durableUnread(s)
    const delivered = notices(s.agent).length
    await s.ledger.replaceExecutionBinding({ requestId: requestId('qual-fork'), actor: agentTeamHostActor(),
      memberId: s.memberId, workspaceId: s.harness.workspaceId,
      expectedSessionId: before.currentSessionId, expectedGeneration: before.generation,
      sessionId: SessionId('session:qualification-elsewhere') })
    expect(s.ledger.getMember(s.memberId)?.sessionId,
      'a replacement does not move the canonical Member Session: comparing those two fields alone cannot see this').toBe(before.currentSessionId)
    expect(s.harness.ctx.agents.get(s.agent.session.id), 'the old Agent still holds the Member\'s exact handle').toBe(s.agent)
    s.adapter.enqueue(textResponse('Noted the second.'))
    s.team['notifyMember'](s.agent, { kind: 'activation' })
    await s.agent.whenIdle()
    expect(notices(s.agent).length, 'the old Agent gains no notice for the new fact').toBe(delivered)
    expect(structuredClone(s.team['inboxNoticeDeliveries'].get(s.memberId)),
      'no delivery attempt consumed or replaced the earlier coverage').toEqual(coverage)
    expect(durableUnread(s), 'the durable unread facts stay owed to the successor').toBe(unread)
    expect(qualification(s, s.agent.session.id), 'the interface refuses the Agent whose Session the Binding left').toBeUndefined()
  }, 60_000)

  it('a retired origin Binding rejects all three points and never seeds the qualification from the Member Session', async () => {
    const s = await scene()
    await writeOwnUnread(s, 'retired')
    const before = bindingOf(s)!
    expect(await readOf(s), 'control: a live origin Binding confirms').toMatchObject({ kind: 'confirmed' })
    expect(await flushOf(s)).toBe('confirmed')
    await s.ledger.retireExecutionBinding({ requestId: requestId('qual-retire'), actor: agentTeamHostActor(),
      memberId: s.memberId, workspaceId: s.harness.workspaceId,
      expectedSessionId: before.currentSessionId, expectedGeneration: before.generation })
    expect(s.ledger.getMember(s.memberId)?.sessionId,
      'the Member record still names the live Agent\'s Session, so a seed fallback would wrongly qualify').toBe(s.agent.session.id)
    expect(qualification(s, s.agent.session.id), 'a non-active Binding qualifies nothing').toBeUndefined()
    expect(await readOf(s), 'the recovery read refuses a retired Binding').toBe('superseded')
    expect(await flushOf(s), 'the flush confirmation refuses a retired Binding').toBe('superseded')
    const coverage = structuredClone(s.team['inboxNoticeDeliveries'].get(s.memberId))
    const unread = durableUnread(s)
    const delivered = notices(s.agent).length
    s.team['notifyMember'](s.agent, { kind: 'activation' })
    await s.agent.whenIdle()
    expect(notices(s.agent).length, 'the delivery gate refuses a retired Binding').toBe(delivered)
    expect(structuredClone(s.team['inboxNoticeDeliveries'].get(s.memberId))).toEqual(coverage)
    expect(durableUnread(s), 'the unread facts stay owed').toBe(unread)
  }, 60_000)

  it('a suspended Member, a lost exact handle, a diverged expectation and an unloading Host each reject', async () => {
    const s = await scene()
    const before = bindingOf(s)!
    // The interface itself: the exact durable Binding, and only that value.
    expect(qualification(s, s.agent.session.id, before), 'the captured Binding equals the current one').toEqual(before)
    expect(qualification(s, s.agent.session.id, { ...before, generation: before.generation - 1 }),
      'a same-Session generation the caller captured earlier no longer qualifies').toBeUndefined()
    expect(qualification(s, SessionId('session:qualification-other')), 'another Session qualifies nothing').toBeUndefined()

    // A lost exact handle: the Member is enabled with an active Binding, the
    // Agent is simply no longer this Member's handle.
    const handle = s.team['handles'].get(s.memberId)!
    s.team['handles'].delete(s.memberId)
    try {
      expect(qualification(s, s.agent.session.id), 'the Binding is still there for the helper to read').toEqual(before)
      expect(await readOf(s), 'a lost handle ends the read before it starts').toBe('superseded')
    } finally {
      s.team['handles'].set(s.memberId, handle)
    }

    // An unloaded Host: the caller's own accepting guard still stands.
    s.team['accepting'] = false
    try {
      expect(await readOf(s), 'a Host that no longer accepts starts no read').toBe('superseded')
      expect(await flushOf(s), 'and confirms no flush').toBe('superseded')
    } finally {
      s.team['accepting'] = true
    }

    // A globally suspended Member: the Agent stops receiving anything, and the
    // interface refuses on the ledger's own state rather than on a handle.
    await s.team.suspendMember({ requestId: requestId('qual-suspend'), memberId: s.memberId })
    expect(s.ledger.getMember(s.memberId)?.state).toBe('suspended')
    expect(qualification(s, before.currentSessionId), 'a non-enabled Member qualifies nothing').toBeUndefined()
    expect(await readOf(s), 'the recovery read refuses a suspended Member').toBe('superseded')
  }, 60_000)
})