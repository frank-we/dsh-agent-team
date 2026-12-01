/**
 * A Workspace leave that commits while a capability edit is waiting at a turn boundary.
 *
 * The edit's candidate set is a snapshot and the loop awaits, so a leave can land in between: the address has
 * already withdrawn its participation, while its handle — and the Binding the guard reads — are still there.
 * The wait resumes with a surface that is being torn down, and the record it writes is deleted moments later
 * by the same teardown, so the residue cannot tell "written then cleaned" from "never written".
 *
 * Each cell therefore reads an instrument the teardown cannot erase: the per-address apply calls in ②a, and the
 * reported effect in ②b. ③ is the control that the re-check never reaches the origin, which cannot leave.
 */
import { afterEach, expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamAgentMember, AgentTeamMemberCapabilities } from '../src/types.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

const BETA_SESSION = SessionId('session:leave-edit-beta')
const EDITED: AgentTeamMemberCapabilities = { skills: { allow: ['edited-during-leave'] } }

/**
 * Holds only the joined address's turn: the origin's own turns pass through. Gating by call order would
 * block the origin's activation turn instead, and the fixture would then wait on it until the timeout.
 */
class BetaGatedAdapter extends ScriptedAdapter {
  readonly started = Promise.withResolvers<void>()
  readonly release = Promise.withResolvers<void>()

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if ((options as { sessionId?: string }).sessionId !== BETA_SESSION) {
      yield* super.stream(options)
      return
    }
    this.requests.push(options)
    this.started.resolve()
    const aborted = new Promise<'abort'>(resolve => {
      const signal = options.signal
      if (signal === undefined) return
      if (signal.aborted) { resolve('abort'); return }
      signal.addEventListener('abort', () => resolve('abort'), { once: true })
    })
    const outcome = await Promise.race([this.release.promise.then(() => 'release' as const), aborted])
    if (outcome === 'abort') return
    for (const chunk of textResponse('Initial work finished.')) yield chunk
  }
}

interface Readings {
  appliedCapabilitiesMatch(key: WorkspaceExecutionKey, capabilities: AgentTeamMemberCapabilities | undefined): boolean
  appliedRecordPresence(key: WorkspaceExecutionKey): 'absent' | 'present'
}

/** The apply calls this card counts. Private surface: it locates the event, the effect face decides the colour. */
interface ApplyRecorder {
  recordAppliedCapabilities(key: WorkspaceExecutionKey, capabilities: AgentTeamMemberCapabilities | undefined): void
}

async function world(tag: string, adapter: ScriptedAdapter) {
  for (let index = 0; index < 12; index += 1) adapter.enqueue(textResponse('noted'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId,
    name: `leave during edit ${tag}`, description: 'one Member, two addresses',
  })
  const added = await team.addMember({
    requestId: requestId(`${tag}-add`), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const ledger = team['ledger'] as AgentTeamLedger
  const originHandle = originExecutionFixture(team, memberId).read()!
  await originHandle.agent.whenIdle()

  const beta = WorkspaceId(`workspace:leave-edit-${tag}`)
  harness.workspaces.set(beta, { id: beta, path: `${harness.root}/leave-edit-${tag}`, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId(`${tag}-join`), workspaceId: beta, memberId })
  if (originHandle.agent.status !== 'idle') await originHandle.agent.whenIdle()
  const binding = await ledger.createExecutionBinding({
    requestId: requestId(`${tag}-bind`), actor: agentTeamHostActor(), memberId,
    workspaceId: beta, sessionId: BETA_SESSION,
  })
  if (!binding.committed) throw new Error('the joined address holds no committed Binding')

  const readings = team['memberRuntime'] as unknown as Readings
  const originKey: WorkspaceExecutionKey = { memberId, workspaceId: harness.workspaceId }
  const betaKey: WorkspaceExecutionKey = { memberId, workspaceId: beta }
  const activateBeta = async (suffix: string) => {
    await team.recoverMember({ requestId: requestId(`${tag}-recover-${suffix}`), memberId, workspaceId: beta })
    return team['executionOwners'].lookup(betaKey)?.handle
  }
  const suspendOrigin = async (suffix: string) => {
    const current = ledger.executionBindingOf(memberId, originKey.workspaceId)!
    await team.suspendMemberAt({
      requestId: requestId(`${tag}-suspend-${suffix}`), memberId, workspaceId: originKey.workspaceId,
      expectedSessionId: current.currentSessionId, expectedGeneration: current.generation,
    })
  }
  /**
   * Count the apply calls per address. Wrapped after activation: activation records its own address too, and a
   * counter started earlier would report that call instead of the edit's. Counting per address matters — a
   * member-level total reads 1 in both worlds once either address applies.
   */
  const watchAppliedWrites = () => {
    const counts = new Map<string, number>()
    const runtime = team['memberRuntime'] as unknown as ApplyRecorder
    const record = runtime.recordAppliedCapabilities
    runtime.recordAppliedCapabilities = function (key, capabilities) {
      counts.set(key.workspaceId, (counts.get(key.workspaceId) ?? 0) + 1)
      record.call(runtime, key, capabilities)
    }
    return (key: WorkspaceExecutionKey) => counts.get(key.workspaceId) ?? 0
  }
  const currentMember = (): AgentTeamAgentMember => ledger.getMember(memberId)!
  const edit = (suffix: string, capabilities: AgentTeamMemberCapabilities) =>
    team.updateMember({
      requestId: requestId(`${tag}-edit-${suffix}`), memberId, handle: tag, description: '', capabilities,
    })
  const leave = (suffix: string) =>
    team.leaveWorkspace({ requestId: requestId(`${tag}-leave-${suffix}`), workspaceId: beta, memberId })
  const diagnostics = team['diagnostics'] as unknown as {
    read(key: WorkspaceExecutionKey): { capabilityApply?: { detail: string } } | undefined
  }
  return {
    adapter, harness, team, ledger, memberId, originHandle, readings, originKey, betaKey, beta,
    activateBeta, suspendOrigin, watchAppliedWrites, currentMember, edit, leave, diagnostics,
  }
}

/** Runs the edit into a leave that commits while it waits, and reports what the wait resumed into. */
async function editIntoLeave(w: Awaited<ReturnType<typeof world>>, tag: string) {
  const beta = await w.activateBeta('once')
  expect(beta, 'the joined address holds a live handle').toBeDefined()
  const countOf = w.watchAppliedWrites()
  // A real turn on that address, held at the gate: the edit will have something to wait for.
  beta!.agent.followup(createUserMessage({
    content: [{ type: 'text', text: 'hold this turn' }], source: { kind: 'user' },
  }))
  await (w.adapter as BetaGatedAdapter).started.promise

  const editing = w.edit(tag, EDITED)
  await Promise.resolve()
  // Positive control for the window itself: an edit that already settled never waited, and every reading below
  // would then be about an idle address instead of a surface being torn down mid-turn.
  expect(await Promise.race([editing.then(() => 'done'), Promise.resolve('pending')]),
    'the edit is still waiting at the turn boundary when the leave lands').toBe('pending')

  const left = await w.leave('mid')
  expect(left.receipt, 'the leave committed inside that window').toBeDefined()
  ;(w.adapter as BetaGatedAdapter).release.resolve()
  const outcome = await editing.then(
    result => ({ kind: 'resolved' as const, effect: result.effect }),
    error => ({ kind: 'rejected' as const, message: error instanceof Error ? error.message : String(error) }),
  )
  return { countOf, outcome }
}

it('②a skips the withdrawn address at the write while the live origin is still repaired', async () => {
  const adapter = new BetaGatedAdapter()
  const w = await world('count', adapter)
  const { countOf, outcome } = await editIntoLeave(w, 'count')

  expect(outcome.kind, 'the edit does not fail because a surface was leaving underneath it').toBe('resolved')
  expect(outcome.kind === 'resolved' ? outcome.effect : undefined,
    'the live origin still took the edit, so the effect is a real apply').toBe('applied')
  // The control that makes the zero below mean something: the same instrument, in the same run, counted the
  // origin's own apply — and counted it under the origin's key, not the joined address's.
  expect(countOf(w.originKey), 'the instrument counted the origin address applying').toBe(1)
  expect(w.readings.appliedCapabilitiesMatch(w.originKey, EDITED),
    'and the origin record carries the edited intent').toBe(true)
  expect(countOf(w.betaKey), 'the address that left was never written to').toBe(0)
  // Its record is gone because the teardown deleted it, in both worlds: this line pins the world, not the closure.
  expect(w.readings.appliedRecordPresence(w.betaKey), 'the withdrawn address holds no record afterwards').toBe('absent')
  expect(w.diagnostics.read(w.betaKey)?.capabilityApply, 'the skipped address carries no failure diagnostic').toBeUndefined()
})

it('②b reports a live surface only when one is left', async () => {
  const adapter = new BetaGatedAdapter()
  const w = await world('effect', adapter)
  // Take the origin's handle away first: from here the joined address is the only live surface, so the shape
  // "the only surface left while the edit waited" is reachable at all.
  await w.suspendOrigin('only')
  expect(w.team['executionOwners'].lookup(w.originKey)?.handle, 'the origin holds no live Agent').toBeUndefined()
  const { countOf, outcome } = await editIntoLeave(w, 'effect')

  expect(outcome.kind, 'the edit resolves instead of failing').toBe('resolved')
  expect(outcome.kind === 'resolved' ? outcome.effect : undefined,
    'no live surface is left, and the effect says exactly that').toBe('deferred:no-live-handle')
  expect(countOf(w.betaKey), 'the withdrawn address — the only one that was live — was never written to').toBe(0)
  expect(w.readings.appliedRecordPresence(w.betaKey), 'and its record was deleted by the teardown').toBe('absent')
  expect(w.diagnostics.read(w.originKey)?.capabilityApply, 'the suspended origin carries no failure diagnostic').toBeUndefined()
})

it('③ keeps the ordinary origin-only edit exactly where it was', async () => {
  const w = await world('origin', new ScriptedAdapter())
  // No joined address is activated and nothing leaves: the re-check reads the origin, which cannot leave.
  const countOf = w.watchAppliedWrites()
  const result = await w.edit('origin', EDITED)

  expect(result.effect, 'the origin-only edit still reports a real apply').toBe('applied')
  expect(countOf(w.originKey), 'the origin was written exactly once').toBe(1)
  expect(countOf(w.betaKey), 'and the address that never ran stays untouched').toBe(0)
  expect(w.readings.appliedCapabilitiesMatch(w.originKey, EDITED), 'the origin record is the edited intent').toBe(true)
  expect(w.readings.appliedRecordPresence(w.betaKey), 'no record appears at the address that never ran').toBe('absent')
})