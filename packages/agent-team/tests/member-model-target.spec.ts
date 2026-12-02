import { originSessionFor } from './helpers/member-session.ts'
/**
 * M04 member model target — the durable narrow submission and its projection.
 *
 * Covered here: the edit entry's acceptance (ledger atomic, versioned,
 * receipted), the fixed verdict order (requestId identity, version fence,
 * same-value suppression), the closed rejection vocabulary, the legacy entries
 * delegating into the same logic, the derived echo tri-state and application
 * projection, and the durable replay across a restart. The adapter's
 * entry-point protection itself is the accepted M01–M03 surface and is not
 * re-proved here; what M04 adds is the delegate's durable submission.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { isDeepStrictEqual } from 'node:util'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse, type MemberBootResult } from './helpers/member-boot.ts'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamMemberId, AgentTeamModelSelection, AgentTeamSubmitMemberModelTargetResult, AgentTeamTargetVersion } from '../src/types.ts'

const harnesses: MemberBootResult[] = []

afterEach(async () => {
  while (harnesses.length > 0) {
    const harness = harnesses.pop()!
    await harness.ctx.fiber.dispose().catch(() => {})
    await harness.dispose()
  }
})

interface Boot {
  readonly harness: MemberBootResult
  readonly adapter: ScriptedAdapter
  readonly team: MemberBootResult['ctx']['agentTeam']
}

const boot = async (backend: 'memory' | 'sqlite' = 'memory'): Promise<Boot> => {
  const adapter = new ScriptedAdapter()
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, backend)
  harnesses.push(harness)
  return { harness, adapter, team: harness.ctx.agentTeam }
}

const addMember = async (team: Boot['team'], workspaceId: Boot['harness']['workspaceId'], handle: string): Promise<AgentTeamMemberId> => {
  const added = await team.addMember({
    requestId: requestId(`m04-add-${handle}`), workspaceId,
    handle, description: '', presetId: 'team-member', projectRefs: [],
  })
  expect(added.status.availability).toBe('active')
  return added.status.member.memberId
}

const selection = (model: string): AgentTeamModelSelection => ({ provider: 'mock', model })

const version = (value: number): AgentTeamTargetVersion => value as AgentTeamTargetVersion

const kindOf = (result: AgentTeamSubmitMemberModelTargetResult): string => result.kind

/** The durable ledger behind the booted Host, for lifecycle seams the Remote surface does not expose. */
const ledgerOf = (team: Boot['team']): AgentTeamLedger =>
  (team as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()

interface LiveModelRefs {
  current: AgentTeamModelSelection | undefined
  assembled: AgentTeamModelSelection | undefined
}
interface ExecutionModelPort {
  read(key: { memberId: AgentTeamMemberId; workspaceId: WorkspaceId }, agent: unknown): { readonly selection?: LiveModelRefs; readonly admission?: unknown } | undefined
  forgetExact(key: { memberId: AgentTeamMemberId; workspaceId: WorkspaceId }, agent: unknown): void
  install(key: { memberId: AgentTeamMemberId; workspaceId: WorkspaceId }, agent: unknown, value: { admission: unknown }): unknown
}

/** The address-owned model registry the Host keeps, for fault-window injection. */
const executionModelsOf = (team: Boot['team']): ExecutionModelPort =>
  (team as unknown as { executionModels: ExecutionModelPort }).executionModels

/** The live Agent this Member's address runs, located through the public registry. */
const liveAgentOf = (boot: Boot, memberId: AgentTeamMemberId): unknown => {
  const status = boot.team.members().find(item => item.member.memberId === memberId)!
  return boot.harness.ctx.agents.get(originSessionFor(boot.harness.ctx.agentTeam, status.member))!
}

/** One address's live selection reference. */
const selectionRefOf = (boot: Boot, memberId: AgentTeamMemberId): LiveModelRefs =>
  executionModelsOf(boot.team).read({ memberId, workspaceId: boot.harness.workspaceId }, liveAgentOf(boot, memberId))!.selection!

/**
 * Drop just this address's selection while its admission keeps working — the
 * same observable state the old Member-keyed slot produced by deleting its key.
 */
const forgetSelectionOf = (boot: Boot, memberId: AgentTeamMemberId): void => {
  const key = { memberId, workspaceId: boot.harness.workspaceId }
  const agent = liveAgentOf(boot, memberId)
  const models = executionModelsOf(boot.team)
  const held = models.read(key, agent)
  models.forgetExact(key, agent)
  if (held?.admission !== undefined) models.install(key, agent, { admission: held.admission })
}

describe('M04: the edit entry accepts a durable model target', () => {
  it('accepts atomically, writes the echo, and leaves the application pending with no model call', async () => {
    const { harness, adapter, team } = await boot()
    const workspaceId = harness.workspaceId
    const memberId = await addMember(team, workspaceId, 'editor')
    const before = team.members().find(status => status.member.memberId === memberId)!.member
    const requestsBefore = adapter.requests.length

    const result = await team.submitMemberModelTarget({
      requestId: requestId('m04-save-1'), memberId,
      model: selection('target-model'), expectedTargetVersion: version(0),
    })
    expect(result.kind).toBe('accepted')
    if (result.kind !== 'accepted') return
    expect(result.target).toEqual(selection('target-model'))
    expect(result.targetVersion).toBe(1)
    expect(result.receipt).toMatch(/^receipt:/)

    // The projection derives from the acceptance: saved target, session echo,
    // application still pending, and nothing proven about a real request.
    const read = team.memberModelTarget({ memberId, workspaceId })
    expect(read.target).toEqual(selection('target-model'))
    expect(read.targetVersion).toBe(1)
    expect(read.echo.kind).toBe('confirmed')
    expect(read.application.kind).toBe('pending')
    expect(read.lastActual).toBeNull()

    // The Member's other durable facts are untouched, and no model request
    // went out: saving is a ledger write plus a session echo, never a call.
    const after = team.members().find(status => status.member.memberId === memberId)!.member
    expect(originSessionFor(harness.ctx.agentTeam, after)).toBe(originSessionFor(harness.ctx.agentTeam, before))
    expect(after.handle).toBe(before.handle)
    expect(after.description).toBe(before.description)
    expect(after.model).toEqual(selection('target-model'))
    expect(adapter.requests.length).toBe(requestsBefore)

    // A second Member is untouched by the first one's target.
    const peerId = await addMember(team, workspaceId, 'peer')
    const peerRead = team.memberModelTarget({ memberId: peerId, workspaceId })
    expect(peerRead.target).toBeNull()
    expect(peerRead.targetVersion).toBe(0)
    expect(peerRead.echo.kind).toBe('confirmed')
  })

  it('replays the requestId identity before the version fence, then suppresses same values', async () => {
    const { harness, team } = await boot()
    const workspaceId = harness.workspaceId
    const memberId = await addMember(team, workspaceId, 'retry')
    const first = await team.submitMemberModelTarget({
      requestId: requestId('m04-retry-1'), memberId,
      model: selection('first-target'), expectedTargetVersion: version(0),
    })
    expect(first.kind).toBe('accepted')
    if (first.kind !== 'accepted') return

    // Same requestId, same intent: the original acceptance replays — even
    // though a newer target has since landed, the old request never resubmits.
    await team.submitMemberModelTarget({
      requestId: requestId('m04-retry-2'), memberId,
      model: selection('second-target'), expectedTargetVersion: version(1),
    })
    const replay = await team.submitMemberModelTarget({
      requestId: requestId('m04-retry-1'), memberId,
      model: selection('first-target'), expectedTargetVersion: version(0),
    })
    expect(replay).toEqual(first)

    // Same requestId, different intent: the durable identity answers the
    // current target as a conflict without entering the fence.
    const conflicting = await team.submitMemberModelTarget({
      requestId: requestId('m04-retry-1'), memberId,
      model: selection('other-target'), expectedTargetVersion: version(99),
    })
    expect(conflicting.kind).toBe('conflict')
    if (conflicting.kind === 'conflict') {
      expect(conflicting.currentTarget).toEqual(selection('second-target'))
      expect(conflicting.currentTargetVersion).toBe(2)
    }

    // Fresh requestId, same value, matching version: same-value suppression.
    const unchanged = await team.submitMemberModelTarget({
      requestId: requestId('m04-retry-3'), memberId,
      model: selection('second-target'), expectedTargetVersion: version(2),
    })
    expect(unchanged.kind).toBe('unchanged')
    if (unchanged.kind === 'unchanged') expect(unchanged.targetVersion).toBe(2)
    expect(team.memberModelTarget({ memberId, workspaceId }).targetVersion).toBe(2)

    // Fresh requestId, same value, stale version: the fence wins over suppression.
    const stale = await team.submitMemberModelTarget({
      requestId: requestId('m04-retry-4'), memberId,
      model: selection('second-target'), expectedTargetVersion: version(1),
    })
    expect(stale.kind).toBe('conflict')
  })

  it('rejects with the closed vocabulary instead of throwing business failures', async () => {
    const { harness, team } = await boot()
    const workspaceId = harness.workspaceId
    const memberId = await addMember(team, workspaceId, 'gated')
    const missing = await team.submitMemberModelTarget({
      requestId: requestId('m04-reject-1'), memberId: 'member:m04-missing' as AgentTeamMemberId,
      model: selection('anything'), expectedTargetVersion: version(0),
    })
    expect(missing).toEqual({ kind: 'rejected', reason: 'binding-unresolved' })

    await ledgerOf(team).suspendMember({ requestId: requestId('m04-reject-2'), memberId, actor: { kind: 'human', memberId: 'member:human' as AgentTeamMemberId, handle: 'human' } })
    const suspended = await team.submitMemberModelTarget({
      requestId: requestId('m04-reject-3'), memberId,
      model: selection('anything'), expectedTargetVersion: version(0),
    })
    expect(suspended).toEqual({ kind: 'rejected', reason: 'member-not-enabled' })
    await ledgerOf(team).resumeMember({ requestId: requestId('m04-reject-4'), memberId, actor: { kind: 'human', memberId: 'member:human' as AgentTeamMemberId, handle: 'human' } })

    const malformed = await team.submitMemberModelTarget({
      requestId: requestId('m04-reject-5'), memberId,
      model: { provider: '  ', model: 'x' }, expectedTargetVersion: version(0),
    })
    expect(malformed).toEqual({ kind: 'rejected', reason: 'invalid-request' })

    const unrouted = await team.submitMemberModelTarget({
      requestId: requestId('m04-reject-6'), memberId,
      model: { provider: 'no-such-provider', model: 'x' }, expectedTargetVersion: version(0),
    })
    expect(unrouted).toEqual({ kind: 'rejected', reason: 'invalid-request' })

    // Authorization rides the Member's durable workspace binding: the request
    // carries no workspace claim, so denying the registry lookup for the
    // workspace the Host itself resolves is the unauthorized surface.
    const registry = (harness.ctx as { workspaceRegistry: { get(id: WorkspaceId): unknown } }).workspaceRegistry
    const resolvingGet = registry.get.bind(registry)
    registry.get = (id: WorkspaceId) => (id === workspaceId ? undefined : resolvingGet(id))
    const unauthorized = await team.submitMemberModelTarget({
      requestId: requestId('m04-reject-7'), memberId,
      model: selection('anything'), expectedTargetVersion: version(0),
    })
    registry.get = resolvingGet
    expect(unauthorized).toEqual({ kind: 'rejected', reason: 'unauthorized' })

    // None of the rejections touched the durable target.
    expect(team.memberModelTarget({ memberId, workspaceId }).targetVersion).toBe(0)
  })

  it('keeps preparing and paused unreachable in M04', async () => {
    const { harness, team } = await boot()
    const workspaceId = harness.workspaceId
    const memberId = await addMember(team, workspaceId, 'states')
    await team.submitMemberModelTarget({
      requestId: requestId('m04-states-1'), memberId,
      model: selection('stateful'), expectedTargetVersion: version(0),
    })
    const read = team.memberModelTarget({ memberId, workspaceId })
    expect(kindOf({ kind: read.application.kind } as never)).toBe(read.application.kind)
    expect(['idle', 'pending', 'applied']).toContain(read.application.kind)
    expect(read.application.kind).toBe('pending')
  })
})

describe('M04: the legacy entries submit the same durable target', () => {
  it('delegates a legacy session submission into the ledger without fencing or version forgery', async () => {
    const { harness, team } = await boot()
    const workspaceId = harness.workspaceId
    const memberId = await addMember(team, workspaceId, 'legacy')
    const delegate = team as unknown as {
      delegateMemberModelSubmission(request: unknown, memberId: string): Promise<unknown>
    }

    const first = await delegate.delegateMemberModelSubmission({ provider: 'mock', model: 'legacy-model' }, memberId)
    expect(first).toEqual({
      memberId,
      accepted: { provider: 'mock', model: 'legacy-model' },
      applied: false,
    })
    const read = team.memberModelTarget({ memberId, workspaceId })
    expect(read.target).toEqual(selection('legacy-model'))
    expect(read.targetVersion).toBe(1)
    expect(read.echo.kind).toBe('confirmed')

    // A repeat of the same route suppresses: no second version, no fake migration.
    await delegate.delegateMemberModelSubmission({ provider: 'mock', model: 'legacy-model' }, memberId)
    expect(team.memberModelTarget({ memberId, workspaceId }).targetVersion).toBe(1)

    // A different route lands in acceptance order, on top of the first.
    await delegate.delegateMemberModelSubmission({ provider: 'mock', model: 'legacy-next' }, memberId)
    const after = team.memberModelTarget({ memberId, workspaceId })
    expect(after.target).toEqual(selection('legacy-next'))
    expect(after.targetVersion).toBe(2)

    // An effort-only change updates the intent without faking a route switch.
    await delegate.delegateMemberModelSubmission({ provider: 'mock', model: 'legacy-next', reasoningEffort: 'high' }, memberId)
    const effortOnly = team.memberModelTarget({ memberId, workspaceId })
    expect(effortOnly.target).toEqual({ provider: 'mock', model: 'legacy-next', reasoningEffort: 'high' })
    expect(effortOnly.targetVersion).toBe(3)
  })
})

describe('M04: the echo tri-state separates the fault windows', () => {
  it('reports a missed echo as failed while the target stays saved', async () => {
    const { harness, team } = await boot()
    const workspaceId = harness.workspaceId
    const memberId = await addMember(team, workspaceId, 'echo')
    const accepted = await team.submitMemberModelTarget({
      requestId: requestId('m04-echo-1'), memberId,
      model: selection('echoed-model'), expectedTargetVersion: version(0),
    })
    expect(accepted.kind).toBe('accepted')
    expect(team.memberModelTarget({ memberId, workspaceId }).echo.kind).toBe('confirmed')

    // Simulate the refused echo write: a live session whose selection the echo
    // never reached. The read derives the failure; nothing rolls back.
    selectionRefOf({ harness, adapter: undefined as never, team }, memberId).current = selection('stale-selection')
    const failed = team.memberModelTarget({ memberId, workspaceId })
    expect(failed.echo).toMatchObject({ kind: 'failed', code: 'selection-echo-refused' })
    expect(failed.target).toEqual(selection('echoed-model'))
    expect(failed.targetVersion).toBe(1)
    expect(failed.application.kind).toBe('pending')

    // An explicit resubmission of the same value heals the echo without a
    // second version: unchanged is a success outcome for the Client.
    const healed = await team.submitMemberModelTarget({
      requestId: requestId('m04-echo-2'), memberId,
      model: selection('echoed-model'), expectedTargetVersion: version(1),
    })
    expect(healed.kind).toBe('unchanged')
    expect(team.memberModelTarget({ memberId, workspaceId }).echo.kind).toBe('confirmed')
  })

  it('reports an unknowable echo as pending while the target stays saved', async () => {
    const { harness, team } = await boot()
    const workspaceId = harness.workspaceId
    const memberId = await addMember(team, workspaceId, 'pending-echo')
    await team.submitMemberModelTarget({
      requestId: requestId('m04-pending-1'), memberId,
      model: selection('pending-model'), expectedTargetVersion: version(0),
    })
    // No live binding: the echo is not knowable and rebuilds at activation.
    forgetSelectionOf({ harness, adapter: undefined as never, team }, memberId)
    const read = team.memberModelTarget({ memberId, workspaceId })
    expect(read.echo.kind).toBe('pending')
    expect(read.target).toEqual(selection('pending-model'))
    expect(read.targetVersion).toBe(1)
    expect(read.application.kind).toBe('pending')
  })

  it('proves applied only from a real ordinary request, never from the selection read (M05 durable proof)', async () => {
    const { harness, adapter, team } = await boot()
    const workspaceId = harness.workspaceId
    const memberId = await addMember(team, workspaceId, 'applied')
    await team.submitMemberModelTarget({
      requestId: requestId('m05-applied-1'), memberId,
      model: selection('real-model'), expectedTargetVersion: version(0),
    })
    const live = selectionRefOf({ harness, adapter: undefined as never, team }, memberId)
    // M05 strengthened the proof: an assembled snapshot alone proves nothing —
    // only a real ordinary request's durable header route, taken under the
    // accepted version, does. A poke without a real request stays pending.
    live.assembled = selection('real-model')
    const poked = team.memberModelTarget({ memberId, workspaceId })
    expect(poked.application.kind).toBe('pending')

    // A real ordinary request under the frozen target proves applied.
    const agent = harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, team.members().find(status => status.member.memberId === memberId)!.member))!
    adapter.enqueue(textResponse('Acknowledged.'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Take the first look.' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    // The proof is the durable association the real request left, so the writer
    // that records it is awaited rather than guessed at.
    await (team as unknown as { drainRouteWriters(): Promise<void> }).drainRouteWriters()
    const applied = team.memberModelTarget({ memberId, workspaceId })
    expect(applied.application.kind).toBe('applied')
    expect(applied.lastActual).toEqual(selection('real-model'))
    expect(isDeepStrictEqual(applied.target, applied.lastActual)).toBe(true)
  })
})

describe('M04: the config path and the target share one version authority', () => {
  it('advances the target version when a config edit changes the model', async () => {
    const { harness, team } = await boot()
    const workspaceId = harness.workspaceId
    const memberId = await addMember(team, workspaceId, 'config')
    await team.submitMemberModelTarget({
      requestId: requestId('m04-config-1'), memberId,
      model: selection('from-target'), expectedTargetVersion: version(0),
    })
    await team.updateMember({
      requestId: requestId('m04-config-2'), memberId,
      handle: 'config', description: '',
      model: selection('from-config'),
    })
    const read = team.memberModelTarget({ memberId, workspaceId })
    expect(read.target).toEqual(selection('from-config'))
    expect(read.targetVersion).toBe(2)

    // A stale fence against the config-advanced version conflicts instead of
    // overwriting the later edit.
    const stale = await team.submitMemberModelTarget({
      requestId: requestId('m04-config-3'), memberId,
      model: selection('from-target'), expectedTargetVersion: version(1),
    })
    expect(stale.kind).toBe('conflict')
    if (stale.kind === 'conflict') expect(stale.currentTarget).toEqual(selection('from-config'))

    // A config edit that keeps the model moves no version.
    await team.updateMember({
      requestId: requestId('m04-config-4'), memberId,
      handle: 'config-renamed', description: '',
    })
    expect(team.memberModelTarget({ memberId, workspaceId }).targetVersion).toBe(2)
  })
})

describe('M04: the target replays from the ledger across a restart', () => {
  it('rebuilds the same target, version, and receipt, and re-derives the echo from durable facts', { timeout: 120_000 }, async () => {
    const first = await boot('sqlite')
    const workspaceId = first.harness.workspaceId
    const memberId = await addMember(first.team, workspaceId, 'replay')
    const accepted = await first.team.submitMemberModelTarget({
      requestId: requestId('m04-replay-1'), memberId,
      model: selection('durable-model'), expectedTargetVersion: version(0),
    })
    expect(accepted.kind).toBe('accepted')
    if (accepted.kind !== 'accepted') return
    const receipt = accepted.receipt

    // Tear the Host down but keep the durable tree, then boot a fresh Host
    // over the same root: the ledger replays the target from its bytes.
    const root = first.harness.root
    await first.harness.ctx.fiber.dispose().catch(() => {})
    await first.harness.storageDomain.closeAll()
    harnesses.splice(harnesses.indexOf(first.harness), 1)

    const adapter = new ScriptedAdapter()
    const rebooted = await bootMemberHarness(adapter, 'jsonl', { root }, false, 'sqlite')
    harnesses.push(rebooted)
    const team = rebooted.ctx.agentTeam

    const read = team.memberModelTarget({ memberId, workspaceId })
    expect(read.target).toEqual(selection('durable-model'))
    expect(read.targetVersion).toBe(1)
    // The replayed acceptance resolves to the same durable receipt.
    const replay = await team.submitMemberModelTarget({
      requestId: requestId('m04-replay-1'), memberId,
      model: selection('durable-model'), expectedTargetVersion: version(1),
    })
    expect(replay.kind).toBe('accepted')
    if (replay.kind === 'accepted') expect(replay.receipt).toBe(receipt)

    // The rebuilt Member activation re-derives the echo from durable facts:
    // the session the recovery activated reflects the replayed target.
    expect(read.echo.kind).toBe('confirmed')
    expect(rebooted.ctx.agents.get(readEchoSession(team, memberId))).toBeDefined()
  })
})

function readEchoSession(team: Boot['team'], memberId: AgentTeamMemberId) {
  return originSessionFor(team, team.members().find(status => status.member.memberId === memberId)!.member)
}
