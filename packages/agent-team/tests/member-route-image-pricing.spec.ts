/**
 * M05 S12 — the migration summary's image-pricing refusal, driven through the
 * real production chain: the engine's public `summarize` entry with migration
 * candidates armed, its own request metering, and the refusal a route with no
 * declared image price produces.
 *
 * 本 spec 覆盖 **engine 层的未知 image price 拒绝**（public `summarize`＋真实计量）；它不代证整段真实图旅程——
 * S12 的端到端旅程在 `m05-image-path.spec.ts`：测试在独立 Context 用官方 `LocalAttachmentStore` 真实生成 durable
 * ref 后交 Member followup（raw bytes 的 admission／storage 归 Harness 挂载方，Team 只消费已 admitted 的 ImageBlock）。
 */
import { Context } from '@deepseek-ai/cordis'
import { installModelSelection, type Agent, type ModelSelectionRef } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, LlmAdapter, type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { afterEach, describe, expect, it } from 'vitest'
import MemberCompactionEngine from '../src/member-compaction-engine.ts'
import { DEFAULT_MEMBER_COMPACTION, installMemberCompaction, MEMBER_SUMMARY_TOKENS, type MemberCompactionConfig } from '../src/member-compaction.ts'

/** The observable adapter: real windows, and no image request price on any route. */
class ImageAdapter extends LlmAdapter {
  readonly summaries: GenerateOptions[] = []

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 2_000_000 }, defaultMaxTokens: MEMBER_SUMMARY_TOKENS })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (options.purpose === 'compaction') this.summaries.push(options)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Durable checkpoint: continue the requested work.' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

async function fixture(settings: MemberCompactionConfig = { ...DEFAULT_MEMBER_COMPACTION }): Promise<{
  readonly ctx: Context
  readonly agent: Agent
  readonly adapter: ImageAdapter
  readonly engine: MemberCompactionEngine
}> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(TokenMeter)
  const adapter = new ImageAdapter()
  ctx.llm.registerAdapter(['image-test'], adapter)
  ctx.provide('agentTeam', { config: { memberCompaction: { get: () => settings } } } as never)
  await ctx.plugin(MemberCompactionEngine, { maxTokens: MEMBER_SUMMARY_TOKENS })
  const engine = ctx.get('compaction') as MemberCompactionEngine
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(SessionId('image-pricing-route'), { provider: 'image-test', model: 'priced-route' })
  const selection: ModelSelectionRef = { current: { provider: 'image-test', model: 'priced-route' }, assembled: undefined }
  installModelSelection(agent.ctx, selection)
  installMemberCompaction(agent.ctx, agent, () => settings, () => engine, () => false)
  return { ctx, agent, adapter, engine }
}

describe('M05 S12: an image on a route with no declared image price refuses the migration summary', () => {
  it('meters the image envelope unknown and sends no summary', async () => {
    const { agent, adapter, engine } = await fixture()
    // One approved candidate, on the route that declares no image price: its
    // metered envelope carries an image, so the candidate is never sendable.
    engine.setMigrationCandidates([{ route: { provider: 'image-test', model: 'priced-route' }, contextWindow: 2_000_000 }])
    const imageMessage = createUserMessage({
      source: { kind: 'user' },
      content: [
        { type: 'text', text: 'check this screenshot' },
        { type: 'image', attachment: { attachmentId: 'attachment:s12' as never, mediaType: 'image/png' as never, bytes: 2048, width: 64, height: 64 } },
      ],
    })
    // `summarize` is the engine's protected customization hook; drive the very
    // entry the parent engine calls with the migration candidates armed.
    const summarize = (engine as unknown as { summarize(input: { readonly messages: readonly unknown[] }, agent: Agent): Promise<unknown> }).summarize
    await expect(summarize.call(engine, { messages: [imageMessage] }, agent)).rejects.toThrow(/request pricing is unknown/)
    // No summary request reached the adapter: the refusal precedes any send.
    expect(adapter.summaries).toHaveLength(0)
    engine.clearMigrationCandidates()
  })
})
