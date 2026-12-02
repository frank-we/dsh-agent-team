import { originSessionFor } from './helpers/member-session.ts'
/**
 * #69 — 解除之后，成员行不再挂着已经不存在的暂停诊断（判据归属 @qa，执行正文见卡面）
 *
 * 对象：实现头 × 本文件 blob。每格读的都是**公开面**：`memberModelTarget()` 的 application、
 * `members()` 的 presence／diagnostic、`changes()` 的 presence scope 版本、以及真实请求。
 *
 * A1／A2 在基点 `c58399e7` 上必须**红**（那时解除只清 fold、不清 RAM 镜像），在新头上必须**绿**；
 * A3b 是 A1 的判别对手：没有它，一个「无条件清镜像」的实现也能让 A1 变绿。
 *
 * 覆盖面说清（免得被读成「四格覆盖四种形状」）：
 *   A1／A2  解除那一次 —— application.kind、presence、diagnostic、presence 事件次数、下一回合真跑
 *   A3b     「时序没变」支：capacity 形状（dispatched=false，规则上可解除）＋同值重存 ⇒ 不得清
 *   A3a     「规则不许」支（:1537 commit-unknown 形状）**本文件没有格**：需真迁移且让
 *           recordRouteMigrationCommitted 抛，夹具成本高于本窗；该形状的一手读数在 #66 的
 *           写入侧探针（判据归属 @qa），本文件不冒充覆盖。
 *   presence 的成功值按实现是 'available'（运行中 'working'）；availability 才是 'active'。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { LlmAdapter, createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { bootMemberHarness, requestId, textResponse, waitForIdle, type MemberBootResult } from './helpers/member-boot.ts'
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

/**
 * `noWindow` makes every route report no context window: the final-capacity branch
 * pauses the turn with the gate's own typed stop (capacity-unknown ⇒ migration-unsafe),
 * which the Host records as a route pause and not as a runtime failure.
 */
class PresenceAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  noWindow = false
  /** Die inside the adapter for this model: the request dispatched, nothing came back. */
  failStreamOn: string | undefined

  override async resolveModel(provider: string, model: string) {
    return {
      provider, id: model, name: model,
      ...(this.noWindow ? {} : { context: { contextWindow: 320_000 } }),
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

const boot = async (adapter: PresenceAdapter) => {
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, true, 'sqlite', {
    realMeter: true, hostDefaultSelection: { provider: 'mock', model: 'good' },
  })
  harnesses.push(harness)
  return { harness, team: harness.ctx.agentTeam }
}

const addMember = async (team: Team, workspaceId: MemberBootResult['workspaceId'], handle: string) => {
  const added = await team.addMember({
    requestId: requestId(`d69-add-${handle}`), workspaceId,
    handle, description: '', presetId: 'team-member', projectRefs: [],
    // The member starts on a different route, so the release below is a real new acceptance.
    model: { provider: 'mock', model: 'pinned' },
  })
  expect(added.status.availability).toBe('active')
  return added.status.member.memberId
}

const drain = async (team: Team): Promise<void> => {
  await (team as unknown as { drainRouteWriters(): Promise<void> }).drainRouteWriters()
}

const targetVersionOf = (team: Team, memberId: AgentTeamMemberId): number =>
  (team as unknown as { requireLedger(): { modelTargetOf(id: AgentTeamMemberId): { targetVersion: number } } })
    .requireLedger().modelTargetOf(memberId).targetVersion

const saveTarget = async (team: Team, memberId: AgentTeamMemberId, tag: string, model: AgentTeamModelSelection) =>
  team.submitMemberModelTarget({
    requestId: requestId(`d69-save-${tag}`), memberId, model,
    expectedTargetVersion: targetVersionOf(team, memberId) as never,
  })

const statusOf = (team: Team, memberId: AgentTeamMemberId) =>
  team.members().find(status => status.member.memberId === memberId)!

const presenceScope = (workspaceId: MemberBootResult['workspaceId']) =>
  ({ kind: 'presence', workspaceId }) as never

/**
 * Pause the turn with the gate's own capacity-unknown stop: the request never reaches
 * the adapter, so the durable pause carries `dispatched === false`, and the Host keeps
 * the typed stop out of the runtime slot.
 */
const pauseWithZeroEffect = async (
  adapter: PresenceAdapter,
  harness: MemberBootResult,
  team: Team,
  memberId: AgentTeamMemberId,
) => {
  const sessionId = originSessionFor(harness.ctx.agentTeam, statusOf(team, memberId).member) as unknown as string
  const agent = harness.ctx.agents.get(sessionId as never)!
  adapter.noWindow = true
  const before = adapter.requests.length
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'kept input' }], source: { kind: 'user' } }))
  await waitForIdle(harness.ctx, agent)
  await drain(team)
  expect(adapter.requests.length, 'an unknown capacity admits no request').toBe(before)
  return { sessionId, agent }
}

describe('A1 a released pause leaves the member row too', () => {
  it('A1: a legal target clears the mirror — application pending, presence available, no diagnostic — and the next turn runs on it', async () => {
    const adapter = new PresenceAdapter()
    const { harness, team } = await boot(adapter)
    const workspaceId = harness.workspaceId
    const memberId = await addMember(team, workspaceId, 'a1')
    await waitForIdle(harness.ctx, harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, statusOf(team, memberId).member) as never)!)

    const { agent } = await pauseWithZeroEffect(adapter, harness, team, memberId)
    // The pause is real and visible before the release: the mirror and the fold agree.
    expect(team.memberModelTarget({ memberId, workspaceId }).application.kind).toBe('paused')
    expect(statusOf(team, memberId).presence).toBe('error')
    expect(statusOf(team, memberId).diagnostic).toMatchObject({ class: 'route-admission-paused' })

    // The release: a newer accepted target supersedes the zero-effect pause.
    adapter.noWindow = false
    expect((await saveTarget(team, memberId, 'a1-good', { provider: 'mock', model: 'good' })).kind).toBe('accepted')
    expect(team.memberModelTarget({ memberId, workspaceId }).application.kind).toBe('pending')
    expect(statusOf(team, memberId).presence, 'a released pause must not keep the row red').toBe('available')
    expect(statusOf(team, memberId).diagnostic, 'a released pause must leave no diagnostic behind').toBeUndefined()

    // A4 (same head as #66's S12): the release really admits the next real turn on the new route.
    const before = adapter.requests.length
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'next real turn' }], source: { kind: 'user' } }))
    await waitForIdle(harness.ctx, agent)
    await drain(team)
    expect(adapter.requests.length).toBeGreaterThan(before)
    expect(adapter.requests.at(-1)).toMatchObject({ provider: 'mock', model: 'good' })
    expect(team.memberModelTarget({ memberId, workspaceId }).application.kind).toBe('applied')
  })
})

describe('A2 the release notifies the client exactly once', () => {
  it('A2: the presence scope advances once on release, and not again on a same-value resubmission', async () => {
    const adapter = new PresenceAdapter()
    const { harness, team } = await boot(adapter)
    const workspaceId = harness.workspaceId
    const memberId = await addMember(team, workspaceId, 'a2')
    await waitForIdle(harness.ctx, harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, statusOf(team, memberId).member) as never)!)
    await pauseWithZeroEffect(adapter, harness, team, memberId)

    const scope = presenceScope(workspaceId)
    const controller = new AbortController()
    const iterator = team.changes({ scope }, controller.signal)[Symbol.asyncIterator]()
    await iterator.next()

    // The release is one client-visible change, not "some change somewhere".
    adapter.noWindow = false
    await saveTarget(team, memberId, 'a2-good', { provider: 'mock', model: 'good' })
    const released = await iterator.next()
    expect(released.done).toBe(false)
    expect((released.value as { version: number }).version).toBeGreaterThan(0)

    // A same-value resubmission writes no operation and clears nothing: no second event.
    expect((await saveTarget(team, memberId, 'a2-same', { provider: 'mock', model: 'good' })).kind).toBe('unchanged')
    const raced = await Promise.race([
      iterator.next().then(() => 'changed' as const),
      new Promise<'quiet'>(resolve => setTimeout(() => resolve('quiet'), 250)),
    ])
    expect(raced, 'a resubmission that changes nothing must not notify again').toBe('quiet')
    controller.abort()
    await iterator.return?.()
  })
})

/**
 * A3b is the "the order did not move" half: the pause comes from capacity-unknown,
 * so its `dispatched` is `false` and the rule alone *would* release it; only the
 * absence of a newer acceptance (a same-value resubmission writes no operation)
 * keeps it. The error here comes from the routePause slot, not the runtime one.
 */
describe('A3b a pause that was not released keeps its diagnostic', () => {
  it('A3b: a same-value resubmission cannot clear a pause that is still in force', async () => {
    const adapter = new PresenceAdapter()
    const { harness, team } = await boot(adapter)
    const workspaceId = harness.workspaceId
    const memberId = await addMember(team, workspaceId, 'a3')
    await waitForIdle(harness.ctx, harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, statusOf(team, memberId).member) as never)!)
    await pauseWithZeroEffect(adapter, harness, team, memberId)

    // No newer acceptance exists, so nothing supersedes the pause; an implementation
    // that clears unconditionally turns this row active while the gate still blocks.
    // Resubmitting the target that is already accepted writes no operation at all.
    expect((await saveTarget(team, memberId, 'a3-same', { provider: 'mock', model: 'pinned' })).kind).toBe('unchanged')
    expect(team.memberModelTarget({ memberId, workspaceId }).application.kind).toBe('paused')
    expect(statusOf(team, memberId).presence, 'an unreleased pause must stay visible').toBe('error')
    expect(statusOf(team, memberId).diagnostic, 'the error must come from the routePause slot, not the runtime one')
      .toMatchObject({ class: 'route-admission-paused' })
  })
})
