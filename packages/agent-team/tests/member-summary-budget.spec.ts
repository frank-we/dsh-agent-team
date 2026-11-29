import { Context } from '@deepseek-ai/cordis'
import { installModelSelection, type Agent, type ModelSelectionRef } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, LlmAdapter, type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { ExecutionDiagnostics } from '../src/execution-diagnostics.ts'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { afterEach, describe, expect, it } from 'vitest'
import MemberCompactionEngine from '../src/member-compaction-engine.ts'
import { DEFAULT_MEMBER_COMPACTION, installMemberCompaction, MEMBER_SUMMARY_TOKENS, type MemberCompactionConfig, type MemberPruneOutcome } from '../src/member-compaction.ts'

/** `mid` holds a normal request but not a whole-history summary; `large` holds both. */
const WINDOWS: Record<string, number> = { large: 2_000_000, mid: 96_000, tiny: 20_480 }

class WindowAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  readonly summaries: GenerateOptions[] = []
  outputLimit = 128_000
  summary = 'Durable checkpoint: continue the requested work.'
  /** When set, a compaction request ends this way instead of producing a summary. */
  summaryFinish: 'max-tokens' | undefined

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model,
      context: { contextWindow: WINDOWS[model] ?? 2_000_000 }, defaultMaxTokens: this.outputLimit })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const summarizing = options.purpose === 'compaction'
    if (summarizing) this.summaries.push(options)
    else this.requests.push(options)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: summarizing ? this.summary : 'Acknowledged.' } }
    if (summarizing && this.summaryFinish === 'max-tokens') {
      yield { type: 'finish', reason: { kind: 'max-tokens' } }
      return
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/** The envelope a summary request actually carries: its messages, tool surface, and its own output cap. */
const envelopeOf = (options: GenerateOptions): number => {
  const text = options.messages.flatMap(message => message.content.flatMap(block =>
    block.type === 'text' ? [block.text] : [])).join('')
  return Math.ceil(text.length / 4) + (options.tools?.length ?? 0) + (options.maxTokens ?? 0)
}

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

async function fixture(model: string, settings: MemberCompactionConfig = { ...DEFAULT_MEMBER_COMPACTION }, cap = MEMBER_SUMMARY_TOKENS, onPrune?: (outcome: MemberPruneOutcome) => void): Promise<{
  ctx: Context; agent: Agent; adapter: WindowAdapter; engine: MemberCompactionEngine; selection: ModelSelectionRef;
  harness: { create: (id: SessionId, options: { provider: string; model: string }) => Promise<Agent> };
}> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(TokenMeter)
  const adapter = new WindowAdapter()
  ctx.llm.registerAdapter(['budget-test'], adapter)
  ctx.provide('agentTeam', { config: { memberCompaction: { get: () => settings } } } as never)
  await ctx.plugin(MemberCompactionEngine, { maxTokens: cap })
  const engine = ctx.get('compaction') as MemberCompactionEngine
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(SessionId(`summary-budget-${model}`), { provider: 'budget-test', model })
  const selection: ModelSelectionRef = { current: { provider: 'budget-test', model }, assembled: undefined }
  installModelSelection(agent.ctx, selection)
  installMemberCompaction(agent.ctx, agent, () => settings, () => engine, () => false, onPrune)
  return { ctx, agent, adapter, engine, selection, harness }
}

async function send(agent: Agent, tokens: number): Promise<void> {
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'e'.repeat(tokens * 4) }] }))
  await agent.whenIdle()
}

/** A second Member address on the same engine: its own Session, its own policy install. */
async function secondAgent(ctx: Context, harness: { create: (id: SessionId, options: { provider: string; model: string }) => Promise<Agent> }, engine: MemberCompactionEngine, model: string, settings: MemberCompactionConfig): Promise<Agent> {
  const agent = await harness.create(SessionId(`summary-budget-${model}-b`), { provider: 'budget-test', model })
  installModelSelection(agent.ctx, { current: { provider: 'budget-test', model }, assembled: undefined })
  installMemberCompaction(agent.ctx, agent, () => settings, () => engine, () => false)
  return agent
}

describe('the budget slot keeps its place in the roster projection', () => {
  it('reports a failed prune ahead of a turn cancellation, and clears on a reclaim', () => {
    const diagnostics = new ExecutionDiagnostics()
    const key = { memberId: 'm-1' as never, workspaceId: WorkspaceId('w-1') }
    const cancelled = { class: 'runtime' as const, detail: 'turn cancelled' }
    diagnostics.set(key, 'preTurnCancellation', cancelled)
    expect(diagnostics.read(key)?.compactionBudget).toBeUndefined()
    diagnostics.set(key, 'compactionBudget', { class: 'runtime', detail: 'prune failed' })
    expect(diagnostics.read(key)?.compactionBudget?.detail).toBe('prune failed')
    diagnostics.clear(key, 'compactionBudget')
    expect(diagnostics.read(key)?.compactionBudget).toBeUndefined()
    expect(diagnostics.read(key)?.preTurnCancellation?.detail).toBe('turn cancelled')
  })
})

describe('a compaction summary must fit the route it is sent on', () => {
  // The policy is enabled after the history already grew: a Member whose budget
  // was off (or raised) carries a surface the ordinary threshold never bounded,
  // which is the only way an ordinary summary can outgrow the route it runs on.
  it('sends a summary that fits the window by shrinking the range, not the cap', async () => {
    const settings: { enabled: boolean; tokens: number } = { enabled: false, tokens: 256_000 }
    const { agent, adapter } = await fixture('mid', settings as MemberCompactionConfig)
    await send(agent, 70_000)
    await send(agent, 70_000)
    settings.enabled = true
    await send(agent, 1_000)
    expect(envelopeOf(adapter.summaries[0]!)).toBeLessThanOrEqual(WINDOWS.mid!)
    expect(adapter.summaries[0]!.maxTokens).toBe(MEMBER_SUMMARY_TOKENS)
    expect(agent.session.snapshotEvents().filter(event => event.type === 'compaction/end').length).toBeGreaterThan(0)
    expect(agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('completed')
  })

  // ③b: the summary's own output cap is the fixed component that cannot shrink
  // with the range, so no range can ever fit — the stop must name that, not a range.
  it('sends no summary when the output cap alone already exceeds the window', async () => {
    const { agent, adapter } = await fixture('tiny', { ...DEFAULT_MEMBER_COMPACTION }, 32_768)
    for (let turn = 0; turn < 6; turn += 1) await send(agent, 1_500)
    expect(adapter.summaries).toHaveLength(0)
    expect(agent.inbox.nextTurn.length).toBeGreaterThan(0)
    expect(agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('error')
  })

  it('does not let one address\'s refusal latch block another address', async () => {
    const tight: MemberCompactionConfig = { enabled: true, tokens: 256_000 }
    const { ctx, agent, adapter, engine, harness } = await fixture('tiny', tight, 32_768)
    for (let turn = 0; turn < 6; turn += 1) await send(agent, 1_500)
    expect(adapter.summaries).toHaveLength(0)
    const comfortable: MemberCompactionConfig = { enabled: true, tokens: 100_000 }
    const other = await secondAgent(ctx, harness, engine, 'large', comfortable)
    await send(other, 70_000)
    await send(other, 40_000)
    expect(adapter.summaries.length).toBeGreaterThan(0)
    expect(adapter.summaries.at(-1)!.sessionId).toBe(other.session.id)
    expect(other.session.snapshotEvents().findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('completed')
  })

  it('does not let a second address evict the first one\'s refusal memory', async () => {
    const tight: MemberCompactionConfig = { enabled: true, tokens: 256_000 }
    const { ctx, agent, adapter, engine, harness } = await fixture('tiny', tight, 32_768)
    for (let turn = 0; turn < 6; turn += 1) await send(agent, 1_500)
    const mine = (): number => agent.session.snapshotEvents().filter(event => event.type === 'compaction/start').length
    const first = mine()
    expect(first).toBeGreaterThan(0)
    const other = await secondAgent(ctx, harness, engine, 'tiny', tight)
    for (let turn = 0; turn < 6; turn += 1) await send(other, 1_500)
    expect(mine()).toBe(first)
    await send(agent, 1_500)
    expect(mine()).toBe(first)
    expect(adapter.summaries).toHaveLength(0)
  })

  it('keeps the original surface when the summary truncates instead of replacing it', async () => {
    const { agent, adapter } = await fixture('large', { enabled: true, tokens: 100_000 })
    await send(agent, 70_000)
    adapter.summaryFinish = 'max-tokens'
    await send(agent, 40_000)
    const checkpoints = agent.session.snapshotEvents().filter(event => event.type === 'user/message'
      && JSON.stringify(event.data.content).includes('compacted-summary'))
    expect(checkpoints).toHaveLength(0)
    expect(agent.session.snapshotEvents().filter(event => event.type === 'compaction/end')
      .every(event => event.data.error !== undefined)).toBe(true)
    expect(agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('error')
  })

  it('reports which prune outcome happened instead of swallowing all four', async () => {
    const seen: MemberPruneOutcome[] = []
    const failing = { pruneSession: () => { throw new Error('fixture prune failure') } }
    let pruner: unknown
    const { agent, ctx } = await fixture('large', { enabled: true, tokens: 100_000 }, MEMBER_SUMMARY_TOKENS, outcome => seen.push(outcome))
    // The preset scope answers first, so the override has to be replaced where the
    // policy actually reads it, not registered as a second root service.
    ctx.provide('agentPresets', { serviceFor: () => pruner } as never)
    await send(agent, 70_000)
    await send(agent, 20_000)
    await send(agent, 20_000)
    expect(seen).toContain('absent')
    // Each outcome needs its own crossing of the threshold: the policy only prunes
    // when the offered input is already over budget.
    pruner = failing
    await send(agent, 100_000)
    expect(seen).toContain('failed')
    pruner = { pruneSession: () => {} }
    await send(agent, 100_000)
    expect(seen).toContain('no-change')
  })

  it('does not attempt the same refused summary again until the surface or an explicit recovery changes', async () => {
    const { agent, engine } = await fixture('tiny', { ...DEFAULT_MEMBER_COMPACTION }, 32_768)
    for (let turn = 0; turn < 6; turn += 1) await send(agent, 1_500)
    const attempts = agent.session.snapshotEvents().filter(event => event.type === 'compaction/start').length
    expect(attempts).toBeGreaterThan(0)
    await send(agent, 1_500)
    await send(agent, 1_500)
    expect(agent.session.snapshotEvents().filter(event => event.type === 'compaction/start')).toHaveLength(attempts)
    // An explicit recovery is not the automatic loop: it re-evaluates the same surface.
    await expect(engine.compactNow(agent, new AbortController().signal)).rejects.toThrow()
    expect(agent.session.snapshotEvents().filter(event => event.type === 'compaction/start').length)
      .toBeGreaterThan(attempts)
  })

  it('sends no summary at all when no range can both fit and cover the overflow', async () => {
    const settings: { enabled: boolean; tokens: number } = { enabled: false, tokens: 256_000 }
    const { agent, adapter } = await fixture('mid', settings as MemberCompactionConfig)
    await send(agent, 78_000)
    await send(agent, 78_000)
    settings.enabled = true
    await send(agent, 1_000)
    expect(adapter.summaries).toHaveLength(0)
    expect(agent.inbox.nextTurn).toHaveLength(1)
    expect(agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('error')
  })
})
