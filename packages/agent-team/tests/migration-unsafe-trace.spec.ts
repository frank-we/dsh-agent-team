import { originSessionFor } from './helpers/member-session.ts'
/**
 * #105 — a beat stopped by an unresolved route attempt leaves a diagnostic.
 *
 * The branch this card fixes decides every beat while one prepared attempt stays
 * open: it restores the input and throws `migration-unsafe` without pausing, so
 * the address looks healthy (`availability: active`) while sending nothing. The
 * same stop kind reaches two other branches that already pause; only this one is
 * silent, which is why the criterion is written against the detail the ledger
 * pause carries rather than against the kind.
 *
 * The world is Host-written on purpose: `recordRouteAdmissionPrepared` is the same
 * writer the gate uses, so the attempt is real, and no retry can fold it away. A
 * refused migration cannot build this world — the refusal pauses the attempt, and
 * a paused attempt is no longer the `prepared` one this branch looks for.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

import { agentTeamHostActor, type AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamMemberId, AgentTeamModelSelection } from '../src/types.ts'
import AgentTeam from '../src/index.ts'
import { realHarnessFastRelease, ScriptedAdapter, textResponse, requestId, waitFor } from './helpers/member-harness.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'

vi.setConfig({ testTimeout: 60_000 })

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

interface World {
  readonly harness: MemberBootResult
  readonly team: MemberBootResult['ctx']['agentTeam']
  readonly adapter: ScriptedAdapter
  readonly ledger: AgentTeamLedger
  readonly memberId: AgentTeamMemberId
  readonly key: { readonly memberId: AgentTeamMemberId; readonly workspaceId: string }
  readonly agent: NonNullable<ReturnType<MemberBootResult['ctx']['agents']['get']>>
  readonly diagnostics: { read(key: unknown): { readonly routePause?: { readonly class: string; readonly detail?: string } } | undefined }
}

function config(model: string) {
  return {
    persona: '', preset: 'team-member', model: { provider: 'mock', model },
    permissions: { shell: { kind: 'unset' as const }, fileWrite: { kind: 'unset' as const }, network: { kind: 'unset' as const } },
    delegation: { kind: 'unset' as const },
    concurrency: { maxParallelAttempts: { kind: 'unset' as const } },
    budget: { maxTokensPerAttempt: { kind: 'unset' as const }, maxAttemptsPerTask: { kind: 'unset' as const } },
    memoryPolicy: { autoPublish: { kind: 'unset' as const }, requireConfirmation: { kind: 'unset' as const } },
  }
}

async function world(handle: string): Promise<World> {
  const adapter = new ScriptedAdapter()
  const harness = await realHarnessFastRelease(adapter, 'jsonl', undefined, true)
  cleanups.push(async () => { await harness.dispose() })
  const team = harness.ctx.agentTeam
  const added = await team.addMember({
    requestId: requestId(`p105-add-${handle}`), workspaceId: harness.workspaceId,
    handle, description: '', presetId: 'team-member', projectRefs: [],
    model: { provider: 'mock', model: 'probe-pinned' },
  })
  const memberId = added.status.member.memberId
  const agent = harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, added.status.member))!
  await agent.whenIdle()
  const ledger = (team as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
  return {
    harness, team, adapter, ledger, memberId,
    key: { memberId, workspaceId: harness.workspaceId },
    agent,
    diagnostics: (team as unknown as { diagnostics: World['diagnostics'] }).diagnostics,
  }
}

const intent: AgentTeamModelSelection = { provider: 'mock', model: 'probe-pinned' }

/** One prepared attempt the gate never closed: exactly the state this card is about. */
async function openAttempt(w: World, attemptId: string): Promise<void> {
  await w.ledger.recordRouteAdmissionPrepared({
    actor: agentTeamHostActor(),
    attempt: {
      attemptId, memberId: w.memberId, sessionId: w.agent.session.id,
      targetVersion: w.ledger.modelTargetOf(w.memberId).targetVersion,
      intent, route: intent,
    },
    workspaceId: w.key.workspaceId as never,
    phase: 'migration', sessionCutoffSeq: 0, turn: 1, step: 1, pendingMessageIds: [],
  })
}

/** One beat at the address; returns what it sent and the stop the gate raised. */
async function beat(w: World, text: string): Promise<{ readonly requests: number; readonly stop?: unknown; readonly detail: string }> {
  const errors: Array<{ readonly message: string; readonly detail: string }> = []
  const off = w.harness.ctx.on('agent/error', (payload: { readonly error?: unknown }) => {
    const error = payload.error as { message?: string; stop?: { kind?: string; detail?: string } } | undefined
    errors.push({ message: String(error?.message ?? ''), detail: String(error?.stop?.detail ?? '') })
  })
  const before = w.adapter.requests.length
  w.adapter.enqueue(textResponse('done'))
  w.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  await w.agent.whenIdle()
  off()
  await (w.team as unknown as { drainRouteWriters(): Promise<void> }).drainRouteWriters()
  // The stop reports one stable token, never the mechanism sentence it used to spell:
  // every stop of this gate answers a token from this closed set.
  const stopTokens = new Set(['CAPACITY_UNKNOWN', 'NORMAL_CAPACITY', 'SUMMARY_FAILED', 'COMMIT_UNKNOWN', 'TARGET_CHANGED',
    'MEMBER_RETIRED', 'MIGRATION_UNSAFE', 'ROUTE_DIVERGED', 'ROUTE_ADMISSION_PAUSED'])
  const stop = errors.find(entry => stopTokens.has(entry.message))
  return {
    requests: w.adapter.requests.length - before,
    stop: stop === undefined ? undefined : stop.message,
    detail: stop?.detail ?? '',
  }
}

describe('#105 migration-unsafe leaves a trace', () => {
  it('judged 1: an unresolved attempt stops the beat and names its attempt on the state face', async () => {
    const w = await world('unclosed')
    // The world first: the ledger really holds one prepared, never-closed attempt.
    await openAttempt(w, 'p105-unclosed')
    const views = (w.ledger as unknown as { routeAttemptViews?(key: unknown): readonly { status: string }[] })
    expect(w.diagnostics.read(w.key)?.routePause, 'nothing is paused before the beat').toBeUndefined()

    const turn = await beat(w, 'a beat facing an unclosed attempt')
    expect(turn.requests, 'that beat dispatches no request at all').toBe(0)
    expect(turn.detail, 'and it stopped on the unresolved-attempt branch, not on a refused migration')
      .toContain('was prepared and never closed')
    expect(turn.detail, 'the stop names the attempt it is about').toContain('p105-unclosed')
    expect(w.diagnostics.read(w.key)?.routePause?.class, 'the state face now names the refusal')
      .toBe('route-admission-paused')
    expect(w.diagnostics.read(w.key)?.routePause?.detail, 'with the same reason the stop carried')
      .toContain('was prepared and never closed')
    // The member row keeps running: the pause is a diagnostic, not a suspension.
    expect(w.ledger.getMember(w.memberId)?.state).toBe('enabled')
    expect(views, 'the probe world left the prepared attempt where this branch finds it').toBeDefined()
  })

  it('judged 2: the same pause survives a Host restart, because it is a ledger fact', async () => {
    const w = await world('durable')
    await openAttempt(w, 'p105-durable')
    const turn = await beat(w, 'the beat that records the pause')
    expect(turn.requests, 'the beat dispatched nothing').toBe(0)
    expect(w.diagnostics.read(w.key)?.routePause?.class, 'the same process shows it').toBe('route-admission-paused')

    // A restart is a different reader: nothing of this process's RAM slot survives
    // it, so a diagnostic after the restart can only come from the ledger.
    await w.team.suspendMember({ requestId: requestId('p105-suspend'), memberId: w.memberId })
    await w.harness.teamFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    await w.harness.ctx.plugin(AgentTeam)
    await w.harness.ctx.agentTeam.resumeMember({ requestId: requestId('p105-resume'), memberId: w.memberId })
    const resumed = await waitFor(() => {
      const restarted = w.harness.ctx.agents.get(w.agent.session.id)
      return restarted !== undefined && restarted.status === 'idle' ? restarted : undefined
    })
    expect(resumed, 'the Member runs again after the restart').toBeDefined()

    const after = w.harness.ctx.agentTeam
    const restartedPause = (after as unknown as { diagnostics: World['diagnostics'] }).diagnostics.read(w.key)?.routePause
    expect(restartedPause?.class, 'and the pause is still there, re-derived from the ledger').toBe('route-admission-paused')
    expect(restartedPause?.detail, 'with the same reason').toContain('was prepared and never closed')
    // The member row keeps running: this is a diagnostic, never a suspension.
    expect(after.members().find(entry => entry.member.memberId === w.memberId)?.member.state).toBe('enabled')
  })
})
