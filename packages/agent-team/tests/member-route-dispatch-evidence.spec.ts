import { originSessionFor } from './helpers/member-session.ts'
/**
 * #66 修复窗 — 暂停记录的「已派发」证据（结对 SPEC，判据归属 @qa）
 *
 * 对象：实现头 × 本文件 blob。判据在开窗前写死（卡面 18:20 节形态 + @qa 18:18 三条修正），
 * 不因读数调整。每个格读的都是 **fold 里的 attempt 状态**（等 drain 收敛后），
 * 不是「某方法被调用过」或「日志里出现过一行」。
 *
 * 格名用 S 前缀，避免与 @qa 判据块里的 D1／D2（capacity-unknown／写入被拒）撞名；映射见 Thread。
 *
 * 本文件定义的是 Interface 的可观测面，实现未落地前应当**红**，且红在「字段/行为还不存在」这一点上。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { LlmAdapter, createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { bootMemberHarness, requestId, textResponse, waitForIdle, type MemberBootResult } from './helpers/member-boot.ts'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamMemberId, AgentTeamModelSelection } from '../src/types.ts'

const harnesses: MemberBootResult[] = []

afterEach(async () => {
  while (harnesses.length > 0) {
    const harness = harnesses.pop()!
    await harness.ctx.fiber.dispose().catch(() => {})
    await harness.dispose()
  }
})

type Team = MemberBootResult['ctx']['agentTeam']

/** The fold row as the ledger exposes it, plus the field this window adds. */
interface AttemptRow {
  readonly attempt: { readonly attemptId: string; readonly sessionId: string; readonly targetVersion: number }
  readonly status: 'prepared' | 'stopped' | 'committed' | 'associated' | 'paused'
  readonly phase: string
  readonly turn: number
  readonly step: number
  readonly sessionCutoffSeq: number
  readonly stage?: string
  readonly detail?: string
  /** Added by this window: was this attempt's ordinary request handed to the adapter? */
  readonly dispatched?: boolean
}

const routeRows = (team: Team): readonly AttemptRow[] =>
  [...(team as unknown as { requireLedger(): { routeAttemptStates(): ReadonlyMap<string, AttemptRow> } })
    .requireLedger().routeAttemptStates().values()]

const pausedRows = (team: Team): readonly AttemptRow[] => routeRows(team).filter(row => row.status === 'paused')

const preparedRows = (team: Team): readonly AttemptRow[] => routeRows(team).filter(row => row.status === 'prepared')

/** The Host's in-flight route-writer chains: settle → flush → ledger association. */
const drain = async (team: Team): Promise<void> => {
  await (team as unknown as { drainRouteWriters(): Promise<void> }).drainRouteWriters()
}

const targetVersionOf = (team: Team, memberId: AgentTeamMemberId): number =>
  (team as unknown as { requireLedger(): { modelTargetOf(id: AgentTeamMemberId): { targetVersion: number } } })
    .requireLedger().modelTargetOf(memberId).targetVersion

const saveTarget = async (team: Team, memberId: AgentTeamMemberId, tag: string, model: AgentTeamModelSelection) =>
  team.submitMemberModelTarget({
    requestId: requestId(`d66-save-${tag}`), memberId, model,
    expectedTargetVersion: targetVersionOf(team, memberId) as never,
  })

const lastTurnEnd = (harness: MemberBootResult, sessionId: string): string | undefined =>
  harness.ctx.agents.get(sessionId as never)?.session.ownEvents()
    .filter(event => event.type === 'turn/end').at(-1)?.data.reason.kind

const sessionEvents = (harness: MemberBootResult, sessionId: string): readonly string[] =>
  harness.ctx.agents.get(sessionId as never)?.session.ownEvents().map(event => event.type) ?? []

/**
 * `bad` is an unresolvable model of a *registered* provider — the resolution
 * fails with the configuration's own reason, never with unknown capacity — and
 * every other model resolves with a real window. `failStreamOn` makes a
 * dispatched request die inside the adapter, so the turn has a header but no
 * assistant event: the shape the strict predicate must keep blocked.
 */
class DispatchAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  failStreamOn: string | undefined
  /** When set, `resolveModel` reports no context window (capacity unknown). */
  noWindow = false
  /** A per-model window, so the final-capacity branch can be driven deliberately. */
  windows = new Map<string, number>()

  override async resolveModel(provider: string, model: string) {
    if (model === 'bad') throw new Error('configured provider has no model bad')
    const window = this.windows.get(model) ?? 320_000
    return {
      provider, id: model, name: model,
      ...(this.noWindow ? {} : { context: { contextWindow: window } }),
    }
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    if (this.failStreamOn === options.model) {
      this.failStreamOn = undefined
      throw new Error(`the route '${options.model}' answered nothing (test seam)`)
    }
    yield* textResponse('answer on the admitted route')
  }
}

const boot = async (
  adapter: DispatchAdapter,
  hostDefaultSelection: { readonly provider: string; readonly model: string },
): Promise<{ readonly harness: MemberBootResult; readonly team: Team }> => {
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, true, 'sqlite', {
    realMeter: true, hostDefaultSelection,
  })
  harnesses.push(harness)
  return { harness, team: harness.ctx.agentTeam }
}

const addMember = async (team: Team, workspaceId: MemberBootResult['workspaceId'], handle: string) => {
  const added = await team.addMember({
    requestId: requestId(`d66-add-${handle}`), workspaceId,
    handle, description: '', presetId: 'team-member', projectRefs: [],
    model: { provider: 'mock', model: 'good' },
  })
  expect(added.status.availability).toBe('active')
  return {
    memberId: added.status.member.memberId,
    sessionId: originSessionFor(team, added.status.member) as unknown as string,
  }
}

describe('S1 a route failure that never dispatched is provably zero-effect', () => {
  it('S1: the paused row says dispatched=false, and a legal target then runs the next turn on the same Member', async () => {
    // Criteria (fixed before the window): an unresolvable route fails the turn
    // before any request is built, so the durable pause must carry
    // `dispatched === false`; saving a resolvable target then leaves the Member
    // not-paused and its next real turn completes on the new route — same
    // Member, same Session, no recovery call, no new Member.
    const adapter = new DispatchAdapter()
    const { harness, team } = await boot(adapter, { provider: 'mock', model: 'good' })
    const workspaceId = harness.workspaceId
    const { memberId, sessionId } = await addMember(team, workspaceId, 'd1')
    const agent = harness.ctx.agents.get(sessionId as never)!
    await waitForIdle(harness.ctx, agent)

    expect((await saveTarget(team, memberId, 'bad', { provider: 'mock', model: 'bad' })).kind).toBe('accepted')
    const beforeFailure = adapter.requests.length
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'kept input' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    await drain(team)

    expect(adapter.requests.length, 'the unresolvable route admits no request').toBe(beforeFailure)
    const paused = pausedRows(team)
    expect(paused, 'the failure is a durable pause, not a RAM-only fact').toHaveLength(1)
    expect(paused[0]!.dispatched, 'a failure inside the waterfall never dispatched a request').toBe(false)

    // No unguarded state: a failure leaves either a durable pause or an open attempt.
    expect(pausedRows(team).length + preparedRows(team).length).toBeGreaterThan(0)

    const beforeSave = adapter.requests.length
    expect((await saveTarget(team, memberId, 'good', { provider: 'mock', model: 'good' })).kind).toBe('accepted')
    expect(adapter.requests.length, 'saving never wakes a model').toBe(beforeSave)
    expect(team.memberModelTarget({ memberId, workspaceId }).application.kind).toBe('pending')

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'next real turn' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    await drain(team)
    expect(lastTurnEnd(harness, sessionId)).toBe('completed')
    expect(adapter.requests.at(-1)).toMatchObject({ provider: 'mock', model: 'good' })
    expect(team.memberModelTarget({ memberId, workspaceId }).application.kind).toBe('applied')
    expect(originSessionFor(harness.ctx.agentTeam, team.members().find(status => status.member.memberId === memberId)!.member)).toBe(sessionId)
  })
})

describe('S2 a request that reached the adapter is never reported as zero-effect', () => {
  it('S2: a header without any assistant event keeps the Member stopped after a legal target', async () => {
    // Criteria (fixed before the window): when the request was built and handed
    // to the adapter but the adapter produced nothing, the pause must not claim
    // `dispatched === false`; a later legal target must not unlock it, and no
    // ordinary request may go out. This is the shape `externalEffectStarted`
    // alone would mis-read as "no effect".
    const adapter = new DispatchAdapter()
    const { harness, team } = await boot(adapter, { provider: 'mock', model: 'good' })
    const workspaceId = harness.workspaceId
    const { memberId, sessionId } = await addMember(team, workspaceId, 'd2')
    const agent = harness.ctx.agents.get(sessionId as never)!
    await waitForIdle(harness.ctx, agent)

    // The route resolves; the adapter dies after the request was dispatched.
    adapter.failStreamOn = 'silent'
    expect((await saveTarget(team, memberId, 'silent', { provider: 'mock', model: 'silent' })).kind).toBe('accepted')
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'dispatched then silent' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    await drain(team)

    const types = sessionEvents(harness, sessionId)
    expect(types, 'premise: the request was built').toContain('request/header')
    expect(types, 'premise: the adapter produced no assistant event').not.toContain('assistant/message')
    for (const row of pausedRows(team)) {
      expect(row.dispatched, 'a dispatched request is never proven zero-effect').not.toBe(false)
    }

    const beforeSave = adapter.requests.length
    expect((await saveTarget(team, memberId, 'good', { provider: 'mock', model: 'good' })).kind).toBe('accepted')
    expect(adapter.requests.length).toBe(beforeSave)

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'must stay stopped' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    await drain(team)
    expect(adapter.requests.length, 'an unprovable dispatch is never re-sent').toBe(beforeSave)
    expect(team.memberModelTarget({ memberId, workspaceId }).application.kind).toBe('paused')
  })
})

describe('S4 an unverifiable capacity is a durable stop, not a RAM-only one', () => {
  it('S4: an unknown context window leaves a durable paused row that survives a restart', async () => {
    // Criteria (fixed before the window): the capacity-unknown branch stops the
    // Member for a real admission-safety reason, so its pause must be durable —
    // a projection that only reads the fold must still see it, and a fresh
    // process must re-derive the same stop instead of resuming over it.
    const adapter = new DispatchAdapter()
    const { harness, team } = await boot(adapter, { provider: 'mock', model: 'good' })
    const workspaceId = harness.workspaceId
    const { memberId, sessionId } = await addMember(team, workspaceId, 'd4')
    const agent = harness.ctx.agents.get(sessionId as never)!
    await waitForIdle(harness.ctx, agent)

    adapter.noWindow = true
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'unknown window' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    await drain(team)

    expect(team.memberModelTarget({ memberId, workspaceId }).application.kind).toBe('paused')
    const paused = pausedRows(team)
    expect(paused, 'an admission-safety stop must be a durable fact').toHaveLength(1)
    // Anchors fixed on the card (18:32), tightened to EXACT equality because a
    // substring is not discriminating here: the migration path already writes a
    // durable `capacity-unknown` pause whose detail names the token meter
    // (`member-route-admission.ts:1396-1400`), so any substring test would let
    // that path satisfy this cell while the inline branch stays untouched.
    expect(paused[0]!.stage).toBe('capacity-unknown')
    expect(paused[0]!.detail).toBe('the frozen route\'s context capacity is unknown; the final request cannot be verified to fit')
    expect(paused[0]!.dispatched, 'an unknown window stops before dispatch').toBe(false)

    // The same stop must be re-derived from the fold alone, with no live gate.
    const root = harness.root
    await harness.ctx.fiber.dispose().catch(() => {})
    await harness.storageDomain.closeAll()
    harnesses.splice(harnesses.indexOf(harness), 1)

    const reopened = await bootMemberHarness(new DispatchAdapter(), 'jsonl', { root }, true, 'sqlite', {
      realMeter: true, hostDefaultSelection: { provider: 'mock', model: 'good' },
    })
    harnesses.push(reopened)
    expect(reopened.ctx.agentTeam.memberModelTarget({ memberId, workspaceId: reopened.workspaceId }).application.kind)
      .toBe('paused')
  })
})

describe('S5 the final-capacity branch is a durable stop too', () => {
  it('S5: a window too small for the output reserve leaves a durable paused row with its own diagnostic', async () => {
    // Criteria (fixed before the window): the three inline branches carry three
    // different diagnostics and each is a real admission-safety failure. This
    // cell pins the "window exceeded" one: it must reach the ledger, not just
    // RAM, and it must say which failure it was — a single shared cell for all
    // three would let the other two break unread.
    const adapter = new DispatchAdapter()
    const { harness, team } = await boot(adapter, { provider: 'mock', model: 'good' })
    const workspaceId = harness.workspaceId
    const { memberId, sessionId } = await addMember(team, workspaceId, 's5')
    const agent = harness.ctx.agents.get(sessionId as never)!
    await waitForIdle(harness.ctx, agent)

    adapter.windows.set('tiny', 3_000)
    expect((await saveTarget(team, memberId, 'tiny', { provider: 'mock', model: 'tiny' })).kind).toBe('accepted')
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'window too small' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    await drain(team)

    expect(team.memberModelTarget({ memberId, workspaceId }).application.kind).toBe('paused')
    const paused = pausedRows(team)
    expect(paused, 'a window that cannot hold the reserve is a durable stop').toHaveLength(1)
    // The detail carries the measured tokens and the window, so it cannot be an
    // exact literal; the prefix plus the distinguishing phrase is the anchor.
    expect(paused[0]!.stage).toBe('normal-capacity')
    expect(paused[0]!.detail ?? '').toMatch(/^the final request's metered input \(\d+ tokens\) plus its output allowance \(\d+\) exceeds the frozen route's context window \(\d+\)/)
    expect(paused[0]!.dispatched, 'the final-capacity branch stops before dispatch').toBe(false)
  })
})

describe('S6 the missing-meter branch', () => {
  it.skip('S6: a Host without a token meter stops durably (unreachable through this harness)', async () => {
    // Card anchors for this branch (18:32): stage 'normal-capacity', detail EXACTLY
    // 'the token meter is unavailable; the final request cannot be metered'. The
    // stage is what keeps it apart from the migration path's durable
    // `capacity-unknown` pause at :1396-1400, whose detail also names the token
    // meter — a substring test would be satisfied by that path instead.
    // No reading this window, and the reason is the instrument, not the product:
    // `bootMemberHarness` always provides `tokenMeter` (the real plugin with
    // `realMeter`, otherwise a fake service), so `ctx.get('tokenMeter') === undefined`
    // cannot be produced here. The branch is real (`member-route-admission.ts:1649`)
    // and carries its own diagnostic; until a harness omits the meter it has no cell,
    // and S4/S5 must not be read as covering it.
    expect(true).toBe(true)
  })
})

/**
 * Write a prepared attempt frozen at whatever target version is current, then
 * pause it — the shape a cold reconciliation produces. The two ledger seams are
 * the same ones the Host uses, so the rows replay exactly like production rows.
 */
const recordAttempt = async (
  team: Team, workspaceId: MemberBootResult['workspaceId'], memberId: AgentTeamMemberId, sessionId: string,
  attemptId: string, route: AgentTeamModelSelection, cutoff: number, turn: number,
): Promise<void> => {
  const ledger = (team as unknown as {
    requireLedger(): { recordRouteAdmissionPrepared(request: unknown): Promise<{ committed: boolean }> }
  }).requireLedger()
  const prepared = await ledger.recordRouteAdmissionPrepared({
    actor: agentTeamHostActor(),
    attempt: {
      attemptId, memberId, sessionId, targetVersion: targetVersionOf(team, memberId),
      intent: route, route,
    },
    workspaceId, phase: 'same', sessionCutoffSeq: cutoff, turn, step: 1, pendingMessageIds: [],
  })
  expect(prepared.committed, 'the fixture attempt must land durably').toBe(true)
}

const pauseAttempt = async (
  team: Team, attemptId: string, stage: string, detail: string, dispatched?: boolean,
): Promise<void> => {
  const ledger = (team as unknown as {
    requireLedger(): { recordRouteAdmissionPaused(request: unknown): Promise<{ committed: boolean }> }
  }).requireLedger()
  const paused = await ledger.recordRouteAdmissionPaused({
    actor: agentTeamHostActor(), attemptId, stage, detail,
    ...(dispatched === undefined ? {} : { dispatched }),
  })
  expect(paused.committed, 'the fixture pause must land durably').toBe(true)
}

describe('S7 a pause born after its target is still a stop', () => {
  it('S7: a pause claimed after the target was accepted keeps the Member stopped, across a restart', async () => {
    // Criteria (fixed before the window, @qa's ②-1/②-2/②-3):
    // ②-1 a pause whose sequence is LATER than the accepted target's sequence is
    //      not superseded — the Member stays paused and the next normal is
    //      blocked, even though `dispatched === false`;
    // ②-2 a pause with no comparable sequence fails closed (skipped below: no
    //      seam to drop a receipt or leave a latch without a row);
    // ②-3 a restart reaches the same verdict, so the two sequences must both be
    //      facts the fold can read rather than process-local state.
    const adapter = new DispatchAdapter()
    const { harness, team } = await boot(adapter, { provider: 'mock', model: 'good' })
    const workspaceId = harness.workspaceId
    const { memberId, sessionId } = await addMember(team, workspaceId, 's7')
    const agent = harness.ctx.agents.get(sessionId as never)!
    await waitForIdle(harness.ctx, agent)

    // The target is accepted FIRST (sequence A) — the Member is created with it,
    // so `saveTarget` would be a same-value submission and would not move the
    // version at all. Then the attempt is written frozen at that version and
    // paused (sequence P > A).
    expect(targetVersionOf(team, memberId), 'the accepted target predates the pause').toBe(0)
    const cutoff = agent.session.ownEvents().length
    await recordAttempt(team, workspaceId, memberId, sessionId, 'attempt:s7', { provider: 'mock', model: 'good' }, cutoff, 1)
    await pauseAttempt(team, 'attempt:s7', 'normal-capacity', 'the route admission was prepared and never closed (fixture)')

    const before = adapter.requests.length
    expect(team.memberModelTarget({ memberId, workspaceId }).application.kind,
      'a pause later than its target is not superseded').toBe('paused')

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'must stay stopped' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    await drain(team)
    expect(adapter.requests.length, 'no request may go out while the pause stands').toBe(before)
    expect(routeRows(team).some(row => row.attempt.attemptId === 'attempt:s7' && row.status === 'paused'),
      'the row is kept, not deleted').toBe(true)

    // ②-3: the same verdict from the fold alone, after a real restart.
    const root = harness.root
    await harness.ctx.fiber.dispose().catch(() => {})
    await harness.storageDomain.closeAll()
    harnesses.splice(harnesses.indexOf(harness), 1)

    const reopened = await bootMemberHarness(new DispatchAdapter(), 'jsonl', { root }, true, 'sqlite', {
      realMeter: true, hostDefaultSelection: { provider: 'mock', model: 'good' },
    })
    harnesses.push(reopened)
    expect(reopened.ctx.agentTeam.memberModelTarget({ memberId, workspaceId: reopened.workspaceId }).application.kind,
      'the cold read reaches the same verdict').toBe('paused')
  })
})

describe('S8 a pause older than its target is still superseded', () => {
  it('S8: a pause written before the target moves is released by that move (the reverse of S7)', async () => {
    // Criteria: the same rule, the other order. The pause is written while the
    // Member still inherits the Host default (target sequence A1), and the legal
    // target is accepted afterwards (A2 > P). Superseding is then correct, and
    // the next real turn must run on the new route — this is the guard that
    // stops S7 from being satisfied by "never supersede anything".
    const adapter = new DispatchAdapter()
    const { harness, team } = await boot(adapter, { provider: 'mock', model: 'good' })
    const workspaceId = harness.workspaceId
    const { memberId, sessionId } = await addMember(team, workspaceId, 's8')
    const agent = harness.ctx.agents.get(sessionId as never)!
    await waitForIdle(harness.ctx, agent)

    const cutoff = agent.session.ownEvents().length
    await recordAttempt(team, workspaceId, memberId, sessionId, 'attempt:s8', { provider: 'mock', model: 'good' }, cutoff, 1)
    await pauseAttempt(team, 'attempt:s8', 'normal-capacity', 'the route admission was prepared and never closed (fixture)', false)
    expect(team.memberModelTarget({ memberId, workspaceId }).application.kind, 'the pause stands first').toBe('paused')

    // A2 > P: the target is accepted after the pause. The Member was created
    // with `mock/good`, so this moves to a *different* resolvable route —
    // resubmitting the same value would be `unchanged` and move nothing.
    expect((await saveTarget(team, memberId, 'good2', { provider: 'mock', model: 'good-two' })).kind).toBe('accepted')
    expect(team.memberModelTarget({ memberId, workspaceId }).application.kind,
      'a pause older than the accepted target is superseded').toBe('pending')

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'next real turn' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    await drain(team)
    expect(lastTurnEnd(harness, sessionId)).toBe('completed')
    expect(team.memberModelTarget({ memberId, workspaceId }).application.kind).toBe('applied')
  })
})

describe('S9 the pause with no comparable sequence', () => {
  it.skip('S9: a pause whose sequences cannot be read fails closed (no seam in this harness)', async () => {
    // ②-2 of @qa's criteria. The fail-closed branch needs one of: a missing target
    // receipt, an operation absent from the ledger, or a process-local latch with
    // no durable row. None is reachable from the public seams this harness
    // exposes — a dropped receipt or a refused pause write has no injection point —
    // so this cell carries the criterion and NO reading. S7/S8 must not be read
    // as covering it.
    expect(true).toBe(true)
  })
})

describe('S10 an unknown dispatch is never superseded', () => {
  it('S10: a commit-unknown pause (dispatched absent) survives a later accepted target', async () => {
    // Criteria (fixed before the window, @qa's a/b/c attribution):
    //   a  the row's `dispatched` is ABSENT — not false;
    //   b  the medium read cannot stand in for it (`pausedEffect` never proves `none`
    //      for a row that was never dispatched-proven);
    //   c  the target version really moved.
    // Only a+b+c together mean "the unknown dispatch kept it blocked"; any one of them
    // alone can produce the same `paused` reading for the wrong reason.
    //
    // Scope: this pins the RULE on a row the fixture writes. It does not drive the
    // gate's own commit-unknown writer — that path needs an unprovable association,
    // which this harness cannot reach; the writer's argument is verified by reading
    // the call sites, not here.
    const adapter = new DispatchAdapter()
    const { harness, team } = await boot(adapter, { provider: 'mock', model: 'good' })
    const workspaceId = harness.workspaceId
    const { memberId, sessionId } = await addMember(team, workspaceId, 's10')
    const agent = harness.ctx.agents.get(sessionId as never)!
    await waitForIdle(harness.ctx, agent)

    const cutoff = agent.session.ownEvents().length
    await recordAttempt(team, workspaceId, memberId, sessionId, 'attempt:s10', { provider: 'mock', model: 'good' }, cutoff, 1)
    // No `dispatched`: the writer did not prove the request was never sent.
    await pauseAttempt(team, 'attempt:s10', 'commit-unknown', 'the route admission outcome cannot be proven (fixture)')

    const row = pausedRows(team).find(candidate => candidate.attempt.attemptId === 'attempt:s10')
    expect(row, 'the pause is durable').toBeDefined()
    // (a) the field is absent, not false — this is the whole point of the fix.
    expect(row!.dispatched, 'an unproven dispatch must not be recorded as false').toBeUndefined()

    const versionBefore = targetVersionOf(team, memberId)
    expect((await saveTarget(team, memberId, 'good-two', { provider: 'mock', model: 'good-two' })).kind).toBe('accepted')
    // (c) the target really moved, so "still paused" cannot be explained by "no new target".
    expect(targetVersionOf(team, memberId)).toBe(versionBefore + 1)

    const application = team.memberModelTarget({ memberId, workspaceId }).application
    // (b) with `dispatched` absent the order rule cannot supersede, whatever the medium says.
    expect(application.kind, 'an unknown dispatch keeps the Member stopped').toBe('paused')

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'must stay stopped' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    await drain(team)
    expect(team.memberModelTarget({ memberId, workspaceId }).application.kind).toBe('paused')
  })
})

/** Record an association the Session cannot prove: the gate's own unproven-association path. */
const associateUnprovably = async (team: Team, attemptId: string, turn: number): Promise<void> => {
  const ledger = (team as unknown as {
    requireLedger(): { recordRouteRequestAssociated(request: unknown): Promise<{ committed: boolean }> }
  }).requireLedger()
  const associated = await ledger.recordRouteRequestAssociated({
    actor: agentTeamHostActor(),
    attemptId,
    settlementType: 'assistant/message',
    // A sequence this Session never wrote: nothing can stand behind it.
    settlementSeq: 999_999,
    headerSeq: 0,
    turn,
    step: 1,
  })
  expect(associated.committed, 'the fixture association must land durably').toBe(true)
}

describe('S11 an unprovable association is blocked without a durable pause', () => {
  it('S11: the gate cannot pause an associated attempt, so it blocks by re-derivation instead', async () => {
    // Reading, not preference: the `route-admission-paused` operation requires
    // `prior.status === 'prepared'` (ledger.ts:5017), while the gate's
    // unproven-association branch (:1226) names an attempt whose status is
    // `associated`. The write is therefore refused and `pauseAdmission` degrades to
    // its process-local latch — so this path never carries a `dispatched` value at
    // all, and the Member is kept out by re-detecting the association each request.
    const adapter = new DispatchAdapter()
    const { harness, team } = await boot(adapter, { provider: 'mock', model: 'good' })
    const workspaceId = harness.workspaceId
    const { memberId, sessionId } = await addMember(team, workspaceId, 's11')
    const agent = harness.ctx.agents.get(sessionId as never)!
    await waitForIdle(harness.ctx, agent)

    const cutoff = agent.session.ownEvents().length
    await recordAttempt(team, workspaceId, memberId, sessionId, 'attempt:s11', { provider: 'mock', model: 'good' }, cutoff, 1)
    await associateUnprovably(team, 'attempt:s11', 1)

    const before = adapter.requests.length
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'meet the unprovable association' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    await drain(team)
    expect(adapter.requests.length, 'the unprovable association admits no request').toBe(before)

    // The ledger refused the pause, so no durable row carries a `dispatched` value here.
    expect(pausedRows(team).filter(row => row.stage === 'commit-unknown'),
      'a pause over an associated attempt cannot be written').toHaveLength(0)

    // A legal target must not buy a request either: the block is re-derived, not stored.
    expect((await saveTarget(team, memberId, 'good-two', { provider: 'mock', model: 'good-two' })).kind).toBe('accepted')
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'still blocked' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    await drain(team)
    expect(adapter.requests.length, 'a legal target does not unlock an unprovable association').toBe(before)
  })
})

describe('S12 a gate-written zero-effect pause is released by a later target', () => {
  it('S12: capacity-unknown writes dispatched=false, and a later resolvable target runs the next turn', async () => {
    // The release side, with a row the GATE wrote (not the fixture seam): this is
    // the reading @ar required for criterion ②. A seam-written row carries no
    // `dispatched`, and `pauseSuperseded` requires `dispatched === false`, so such a
    // row can never be released on any head — the shape itself could not discriminate.
    // Here the capacity-unknown branch writes `false` (a truthful "nothing was sent"),
    // and the later target must therefore be able to supersede it.
    const adapter = new DispatchAdapter()
    const { harness, team } = await boot(adapter, { provider: 'mock', model: 'good' })
    const workspaceId = harness.workspaceId
    const { memberId, sessionId } = await addMember(team, workspaceId, 's12')
    const agent = harness.ctx.agents.get(sessionId as never)!
    await waitForIdle(harness.ctx, agent)

    // 1) The gate stops on an unknown capacity and records the pause itself.
    adapter.noWindow = true
    expect((await saveTarget(team, memberId, 'nowindow', { provider: 'mock', model: 'no-window' })).kind).toBe('accepted')
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'unknown capacity' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    await drain(team)

    const paused = pausedRows(team).find(row => row.stage === 'capacity-unknown')
    expect(paused, 'the gate wrote the capacity-unknown pause itself').toBeDefined()
    expect(paused!.dispatched, 'this branch truthfully proves nothing was sent').toBe(false)

    // 2) A later resolvable target is accepted (its sequence is past the pause).
    adapter.noWindow = false
    const versionBefore = targetVersionOf(team, memberId)
    expect((await saveTarget(team, memberId, 'good', { provider: 'mock', model: 'good' })).kind).toBe('accepted')
    expect(targetVersionOf(team, memberId)).toBe(versionBefore + 1)

    // 3) The next turn goes out on the new route: the zero-effect pause is released.
    const before = adapter.requests.length
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'next real turn' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    await drain(team)
    expect(adapter.requests.length, 'a proven zero-effect pause must not outlive a newer target').toBeGreaterThan(before)
    // The request that went out must be the NEW route: "some request happened" would
    // not distinguish a release from a retry of the stopped one.
    expect(adapter.requests.at(-1)).toMatchObject({ provider: 'mock', model: 'good' })
    expect(lastTurnEnd(harness, sessionId)).toBe('completed')
  })
})
