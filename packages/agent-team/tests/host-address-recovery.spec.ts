/**
 * #10: the Host reads "who runs at this address" through two accessors whose
 * contracts are written as opposites (`executionHandleFor` answers the origin
 * only, `executionHandleAt` answers the address it was given). Every read that
 * acts for an address the caller named must use the second one.
 *
 * These cells measure the shipped entries, not the accessors: an operator
 * recovery, an automatic recovery, an Inbox notice and the model-target
 * projection, each at a test-owned second address. The origin journey is the
 * control in every cell — it must stay exactly as it was.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamMemberId } from '../src/types.ts'
import type { WorkspaceExecutionKey, WorkspaceExecutionOwners } from '../src/workspace-execution-owners.ts'
import { RECOVERY_DELAY_MS } from '../src/recovery.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

const BETA_SESSION = SessionId('session:host-address-beta')
const OPERATOR = 'The operator asked you to resume'
const AUTOMATIC = 'temporary service error'

type LiveAgent = { session: { id: string; ownEvents: () => readonly { type: string; data: unknown }[] } }

/** Every text one exact Agent's own Session really holds. */
function texts(agent: LiveAgent): string[] {
  return agent.session.ownEvents().flatMap(event => event.type !== 'user/message'
    ? []
    : (event.data as { content: readonly { type: string; text?: string }[] }).content
      .flatMap(block => block.type === 'text' && typeof block.text === 'string' ? [block.text] : []))
}

/** How many recovery continuations one Agent's Session holds, by their wording. */
const countOf = (agent: LiveAgent | undefined, text: string): number =>
  agent === undefined ? 0 : texts(agent).filter(entry => entry.includes(text)).length

/**
 * One Member on its origin, plus a second Workspace it really participates in
 * and a committed Binding there. Activation of the second address is left to
 * the shipped recovery entry, so the cells measure the product path.
 */
async function world(tag: string) {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 16; index += 1) adapter.enqueue(textResponse('noted'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId,
    name: `host address ${tag}`, description: 'host address recovery',
  })
  const added = await team.addMember({
    requestId: requestId(`${tag}-add`), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId: AgentTeamMemberId = added.status.member.memberId
  const ledger = team['ledger'] as AgentTeamLedger
  const originHandle = originExecutionFixture(team, memberId).read()!
  await originHandle.agent.whenIdle()

  const beta = WorkspaceId(`workspace:host-address-${tag}`)
  harness.workspaces.set(beta, { id: beta, path: `${harness.root}/beta`, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId(`${tag}-join`), workspaceId: beta, memberId })
  if (originHandle.agent.status !== 'idle') await originHandle.agent.whenIdle()
  const created = await ledger.createExecutionBinding({
    requestId: requestId(`${tag}-bind`), actor: agentTeamHostActor(), memberId,
    workspaceId: beta, sessionId: BETA_SESSION,
  })
  if (!created.committed) throw new Error('the second address holds no committed Binding')
  const owners = team['executionOwners'] as WorkspaceExecutionOwners
  const originKey: WorkspaceExecutionKey = { memberId, workspaceId: harness.workspaceId }
  const betaKey: WorkspaceExecutionKey = { memberId, workspaceId: beta }

  /** Run the shipped operator recovery once, draining the activation turn it may start. */
  const recover = async (key: WorkspaceExecutionKey, suffix: string): Promise<void> => {
    await team.recoverMember({ requestId: requestId(`${tag}-recover-${suffix}`), memberId, workspaceId: key.workspaceId })
    const handle = owners.lookup(key)?.handle
    if (handle !== undefined && handle.agent.status !== 'idle') await handle.agent.whenIdle()
    await Promise.resolve()
  }

  return {
    adapter, harness, team, ledger, memberId, owners, originHandle, originKey, betaKey, recover,
    originAgent: () => owners.lookup(originKey)?.handle?.agent as LiveAgent | undefined,
    betaAgent: () => owners.lookup(betaKey)?.handle?.agent as LiveAgent | undefined,
  }
}

it('格 1: an operator recovery steers the address the request names', async () => {
  const w = await world('operator')
  // Activation of the second address is its own shipped step; the recovery that
  // steers is the next call, and that is the one under test.
  await w.recover(w.betaKey, 'activate')
  const betaLive = w.betaAgent()
  expect(betaLive, 'the second address really holds a live Agent').toBeDefined()
  expect(String((betaLive as LiveAgent).session.id), 'and it runs the second address Session').toBe(String(BETA_SESSION))

  await w.recover(w.betaKey, 'steer')
  expect(countOf(w.betaAgent(), OPERATOR), '格 1: the second address holds the operator continuation').toBe(1)
}, 120_000)

it('格 3: a recovery at the second address never steers the origin Agent', async () => {
  const w = await world('no-crosstalk')
  await w.recover(w.betaKey, 'activate')
  const beta = w.owners.lookup(w.betaKey)!.handle.agent
  const origin = w.owners.lookup(w.originKey)!.handle.agent
  // Two instruments, and the control is a different one from 格 1's: a spy on
  // each Agent's own `steer`. 格 1 reads the continuation the Session ends up
  // holding, so no single assertion is shared by the two cells.
  const betaSteered = vi.spyOn(beta, 'steer')
  const originSteered = vi.spyOn(origin, 'steer')

  await w.recover(w.betaKey, 'steer')
  expect(betaSteered.mock.calls.length, 'control: this round steered the second address itself').toBe(1)
  expect(originSteered.mock.calls.length, '格 3: and never steered the origin Agent').toBe(0)

  // The origin spy is live on this very Agent: steering the origin afterwards
  // makes it read 1, so the 0 above is a refusal and not a dead instrument.
  await w.recover(w.originKey, 'origin-probe')
  expect(originSteered.mock.calls.length, 'the origin spy reads a steer when the origin really is steered').toBe(1)
}, 120_000)

it('格 4: the origin recovery still steers the origin once and nobody else', async () => {
  const w = await world('origin')
  // The second address is activated FIRST, so the last assertion below can be
  // false: with no live Agent there, counting its continuations would read 0
  // whatever the origin recovery did.
  await w.recover(w.betaKey, 'activate')
  expect(w.betaAgent(), 'the second address really holds a live Agent').toBeDefined()
  const before = countOf(w.originAgent(), OPERATOR)

  await w.recover(w.originKey, 'steer')
  expect(countOf(w.originAgent(), OPERATOR), '格 4: the origin recovery steers exactly once').toBe(before + 1)
  expect(countOf(w.betaAgent(), OPERATOR), '格 4: and the second address holds none').toBe(0)
}, 120_000)

it('格 2: an automatic recovery wakes the address the failure happened on, opening its episode first', async () => {
  vi.useFakeTimers()
  const w = await world('automatic')
  await w.recover(w.betaKey, 'activate')
  const beta = w.owners.lookup(w.betaKey)!.handle.agent
  expect(w.betaAgent(), 'the second address holds a live Agent').toBeDefined()

  const recovery = (w.team as unknown as { recovery: { onError: (...args: never[]) => unknown } }).recovery
  const onError = vi.spyOn(recovery, 'onError')
  // The recovery report is the only place this address's own Session is named;
  // its scope is read through the same accessor the wake is.
  const info = vi.spyOn(w.harness.ctx.logger, 'info')
  const before = { origin: countOf(w.originAgent(), AUTOMATIC), beta: countOf(beta as LiveAgent, AUTOMATIC) }

  w.harness.ctx.emit('agent/error', { agent: beta, turn: 1, step: 1, error: new Error('fetch failed') })
  // Reading A: the episode this failure opens. Without it the wake below is
  // never armed, and "no continuation" cannot tell "never opened" from "opened
  // and refused at the last gate".
  expect(onError.mock.calls.length, 'reading A: the failure opens an episode at this address').toBe(1)
  // Reading B: the owner the wake will resolve, before any continuation.
  expect((w.team as unknown as { liveRecoveryOwnerForKey: (key: WorkspaceExecutionKey) => unknown }).liveRecoveryOwnerForKey(w.betaKey),
    'reading B: the address resolves a live recovery owner').toBeDefined()
  // The report for this address names this address's Session: a scope read
  // through the origin gate would leave that field out at a second address.
  const scheduled = info.mock.calls.map(args => String(args[0])).find(line => line.includes('automatic recovery scheduled'))
  expect(scheduled, 'the episode reports itself').toBeDefined()
  expect(scheduled, 'and its scope names the Session this address really runs').toContain(`session '${String(BETA_SESSION)}'`)

  w.adapter.enqueue(textResponse('I will continue the interrupted work.'))
  await vi.advanceTimersByTimeAsync(RECOVERY_DELAY_MS)
  const handle = w.owners.lookup(w.betaKey)?.handle
  if (handle !== undefined && handle.agent.status !== 'idle') await handle.agent.whenIdle()

  expect(countOf(w.betaAgent(), AUTOMATIC), '格 2: the failing address receives the automatic continuation').toBe(before.beta + 1)
  expect(countOf(w.originAgent(), AUTOMATIC), '格 2: the origin address receives none').toBe(before.origin)
}, 120_000)

it('格 5: an Inbox wake delivers at the address the Agent occupies, with the origin as control', async () => {
  const w = await world('notice')
  await w.recover(w.betaKey, 'activate')
  const beta = w.betaAgent()
  expect(beta, 'the second address holds a live Agent').toBeDefined()
  const origin = w.originAgent()
  expect(origin, 'the origin address still holds its own Agent').toBeDefined()

  // The instrument first: a spy on the final delivery gate, whose count is the
  // only reading that separates "the gate refused" from "there was nothing to
  // deliver". The origin is the control that proves it can read 1 at all.
  const deliver = vi.spyOn(w.team as unknown as { deliverInboxNotice: (...args: unknown[]) => unknown }, 'deliverInboxNotice')
  const atWake = (w.team as unknown as {
    notifyMemberAtWake: (memberId: AgentTeamMemberId, agent: unknown, cause: { kind: 'running' }, sequenced: boolean) => Promise<void>
  }).notifyMemberAtWake

  await atWake.call(w.team, w.memberId, w.owners.lookup(w.originKey)!.handle.agent, { kind: 'running' }, false)
  expect(deliver.mock.calls.length, 'control: the origin wake reaches the delivery gate once').toBe(1)

  deliver.mockClear()
  await atWake.call(w.team, w.memberId, w.owners.lookup(w.betaKey)!.handle.agent, { kind: 'running' }, false)
  expect(deliver.mock.calls.length, '格 5: the second address wake reaches the delivery gate once').toBe(1)
}, 120_000)

it('格 6: the model-target projection reports the actuals of the address the request names', async () => {
  const w = await world('model')
  await w.recover(w.betaKey, 'activate')

  const beta = w.team.memberModelTarget({ memberId: w.memberId, workspaceId: w.betaKey.workspaceId })
  const origin = w.team.memberModelTarget({ memberId: w.memberId, workspaceId: w.originKey.workspaceId })
  // The control: the origin address runs the live generation, so its actuals
  // confirm. Without it a `pending` at beta would prove nothing.
  expect(origin.echo.kind, 'control: the origin address confirms its own live selection').toBe('confirmed')
  expect(origin.application.kind, 'control: and reports its own application').toBe('idle')
  // The cell: the second address holds the live generation, so its own read
  // must answer the same two fields from its own execution.
  expect(beta.echo.kind, '格 6: the second address confirms its own live selection').toBe('confirmed')
  expect(beta.application.kind, '格 6: and reports its own application').toBe('idle')
}, 120_000)
