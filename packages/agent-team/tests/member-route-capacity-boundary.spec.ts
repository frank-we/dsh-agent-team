import { originSessionFor } from './helpers/member-session.ts'
/**
 * M05 T8 — the complete capacity boundary, pinned component by component.
 *
 * The migration summary's envelope and the final normal's envelope are each
 * metered as the whole request the LLM runtime will project and dispatch — the
 * projected messages, the tool surface the session's tool history derives, the
 * instruction message, the request's own output cap, and (for the normal) the
 * output reserve and the assembled system prompt. This spec pins each part:
 *   - the tool declarations and an image occurrence move the metered envelope by
 *     exactly their own price, so a window between the two values refuses one
 *     and accepts the other;
 *   - the output cap is inside the envelope, so the exact-by-one boundary sits at
 *     the metered total, with no hidden slack;
 *   - a fully priced image journey still sends (the boundary is closed, not
 *     absent);
 *   - the final normal's boundary is its metered input plus the output reserve:
 *     a window one token below refuses with a zero send, a window at it sends.
 */

import { Context } from '@deepseek-ai/cordis'
import { installModelSelection, type Agent, type ModelSelectionRef } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, LlmAdapter, type GenerateOptions, type ImageBlock, type LlmImageRequestPricing, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { afterEach, describe, expect, it } from 'vitest'
import MemberCompactionEngine from '../src/member-compaction-engine.ts'
import { DEFAULT_MEMBER_COMPACTION, installMemberCompaction, MEMBER_OUTPUT_RESERVE, MEMBER_SUMMARY_TOKENS, type MemberCompactionConfig } from '../src/member-compaction.ts'

/** One image occurrence's declared request price, in tokens. */
const IMAGE_PRICE = 512

/** A window too small to hold the Member's fixed context reserve plus its output reserve. */
const SUB_RESERVE_WINDOW = 8_000

/** The observable adapter: a controllable window, a declared image price, and the summary requests it received. */
class BoundaryAdapter extends LlmAdapter {
  contextWindow = 2_000_000
  readonly summaries: GenerateOptions[] = []
  /** When set, every image occurrence is priced at `IMAGE_PRICE`; otherwise the route declares none. */
  imagePricing: LlmImageRequestPricing | undefined = {
    priceImages: (images: readonly ImageBlock[]) => images.map(() => ({ visualTokens: IMAGE_PRICE, text: '' })),
  }

  /** The route's own declared pricing for every image occurrence, or none. */
  override imageRequestPricing(_provider: string, _model: string): LlmImageRequestPricing | undefined {
    return this.imagePricing
  }

  override resolveModel(_provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider: 'priced', id: model, name: model, context: { contextWindow: this.contextWindow }, defaultMaxTokens: MEMBER_SUMMARY_TOKENS })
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
  readonly adapter: BoundaryAdapter
  readonly engine: MemberCompactionEngine
}> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(TokenMeter)
  const adapter = new BoundaryAdapter()
  ctx.llm.registerAdapter(['priced'], adapter)
  ctx.provide('agentTeam', { config: { memberCompaction: { get: () => settings } } } as never)
  await ctx.plugin(MemberCompactionEngine, { maxTokens: MEMBER_SUMMARY_TOKENS })
  const engine = ctx.get('compaction') as MemberCompactionEngine
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(SessionId('capacity-boundary-route'), { provider: 'priced', model: 'metered' })
  const selection: ModelSelectionRef = { current: { provider: 'priced', model: 'metered' }, assembled: undefined }
  installModelSelection(agent.ctx, selection)
  installMemberCompaction(agent.ctx, agent, () => settings, () => engine, () => false)
  return { ctx, agent, adapter, engine }
}

/** Meter one summary envelope exactly as the engine does, through its own prepare step. */
async function meterEnvelope(engine: MemberCompactionEngine, agent: Agent, adapter: BoundaryAdapter, input: { readonly messages: readonly unknown[]; readonly tools?: unknown }): Promise<number> {
  const prepare = (engine as unknown as {
    prepareMigrationRequest(candidate: unknown, input: unknown, agent: Agent): Promise<{ readonly options: GenerateOptions; readonly requiredTokens: number } | undefined>
  }).prepareMigrationRequest
  const prepared = await prepare.call(engine, { route: { provider: 'priced', model: 'metered' }, contextWindow: adapter.contextWindow }, input, agent)
  if (prepared === undefined) throw new Error('the envelope could not be metered')
  return prepared.requiredTokens
}

const textMessage = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
const imageMessage = (text: string) => createUserMessage({
  source: { kind: 'user' },
  content: [
    { type: 'text', text },
    { type: 'image', attachment: { attachmentId: 'attachment:t8' as never, mediaType: 'image/png' as never, bytes: 2048, width: 64, height: 64 } },
  ],
})
/** A tool declaration large enough that its own price is unmistakable. */
const heavyTool = { name: 'heavy_tool', description: 't'.repeat(4_000), parameters: { type: 'object', properties: {} } }

describe('M05 T8: the complete capacity boundary, component by component', () => {
  it('prices the tool surface into the envelope and refuses a window it does not fit', async () => {
    const { agent, adapter, engine } = await fixture()
    const bare = await meterEnvelope(engine, agent, adapter, { messages: [textMessage('summarize this history')] })
    const withTools = await meterEnvelope(engine, agent, adapter, { messages: [textMessage('summarize this history')], tools: [heavyTool] })
    // The tool declarations are part of the metered envelope, not an aside.
    expect(withTools).toBeGreaterThan(bare)
    // A window that fits the bare envelope does not fit the one carrying tools:
    // the same messages, the same route, a different refuse/accept answer.
    adapter.contextWindow = withTools - 1
    const summarize = (engine as unknown as { summarize(input: { readonly messages: readonly unknown[]; readonly tools?: readonly unknown[] }, agent: Agent): Promise<unknown> }).summarize
    engine.setMigrationCandidates([{ route: { provider: 'priced', model: 'metered' }, contextWindow: adapter.contextWindow }])
    await expect(summarize.call(engine, { messages: [textMessage('summarize this history')], tools: [heavyTool] }, agent))
      .rejects.toThrow(/exceeds every approved route's context window/)
    expect(adapter.summaries).toHaveLength(0)
    // The bare envelope still fits that window and sends.
    await summarize.call(engine, { messages: [textMessage('summarize this history')] }, agent)
    expect(adapter.summaries).toHaveLength(1)
    engine.clearMigrationCandidates()
  })

  it('carries the output cap inside the envelope, so the boundary is exact by one token', async () => {
    const { agent, adapter, engine } = await fixture()
    const bare = await meterEnvelope(engine, agent, adapter, { messages: [textMessage('a single short line')] })
    // The cap the request itself carries is part of the metered total.
    expect(bare).toBeGreaterThanOrEqual(MEMBER_SUMMARY_TOKENS)
    // One token under the metered total refuses; exactly at it sends.
    adapter.contextWindow = bare - 1
    const summarize = (engine as unknown as { summarize(input: { readonly messages: readonly unknown[] }, agent: Agent): Promise<unknown> }).summarize
    engine.setMigrationCandidates([{ route: { provider: 'priced', model: 'metered' }, contextWindow: adapter.contextWindow }])
    await expect(summarize.call(engine, { messages: [textMessage('a single short line')] }, agent))
      .rejects.toThrow(/exceeds every approved route's context window/)
    expect(adapter.summaries).toHaveLength(0)
    adapter.contextWindow = bare
    engine.setMigrationCandidates([{ route: { provider: 'priced', model: 'metered' }, contextWindow: adapter.contextWindow }])
    await summarize.call(engine, { messages: [textMessage('a single short line')] }, agent)
    expect(adapter.summaries).toHaveLength(1)
    engine.clearMigrationCandidates()
  })

  it('prices each image occurrence and still sends a fully priced image envelope', async () => {
    const { agent, adapter, engine } = await fixture()
    const textOnly = await meterEnvelope(engine, agent, adapter, { messages: [textMessage('look at this screenshot')] })
    const oneImage = await meterEnvelope(engine, agent, adapter, { messages: [imageMessage('look at this screenshot')] })
    const twoTextOnly = await meterEnvelope(engine, agent, adapter, { messages: [textMessage('a'), textMessage('b')] })
    const twoImages = await meterEnvelope(engine, agent, adapter, { messages: [imageMessage('a'), imageMessage('b')] })
    // Each occurrence adds exactly the same amount, and that amount carries the
    // route's declared visual tokens (the reference text the price names rides
    // with it): an image is never metered as free.
    const perOccurrence = oneImage - textOnly
    expect(perOccurrence).toBeGreaterThanOrEqual(IMAGE_PRICE)
    // Two occurrences in two messages add that same amount twice, on top of the
    // two text-only messages' own metering.
    expect(twoImages - twoTextOnly).toBe(2 * perOccurrence)
    // A window that fits the text-only envelope does not fit the image one.
    adapter.contextWindow = textOnly + perOccurrence - 1
    const summarize = (engine as unknown as { summarize(input: { readonly messages: readonly unknown[] }, agent: Agent): Promise<unknown> }).summarize
    engine.setMigrationCandidates([{ route: { provider: 'priced', model: 'metered' }, contextWindow: adapter.contextWindow }])
    await expect(summarize.call(engine, { messages: [imageMessage('look at this screenshot')] }, agent))
      .rejects.toThrow(/exceeds every approved route's context window/)
    expect(adapter.summaries).toHaveLength(0)
    // The positive half: a fully priced image envelope still summarizes, and the
    // request that goes out carries the image itself.
    adapter.contextWindow = oneImage
    engine.setMigrationCandidates([{ route: { provider: 'priced', model: 'metered' }, contextWindow: adapter.contextWindow }])
    await summarize.call(engine, { messages: [imageMessage('look at this screenshot')] }, agent)
    expect(adapter.summaries).toHaveLength(1)
    expect(JSON.stringify(adapter.summaries[0])).toContain('image')
    engine.clearMigrationCandidates()
  })

  it('refuses a route that declares no image price rather than sending an unpriced image', async () => {
    const { agent, adapter, engine } = await fixture()
    // The opposite configuration: the route declares no image request price.
    adapter.imagePricing = undefined
    const prepare = (engine as unknown as {
      prepareMigrationRequest(candidate: unknown, input: unknown, agent: Agent): Promise<unknown>
    }).prepareMigrationRequest
    const prepared = await prepare.call(engine, { route: { provider: 'priced', model: 'metered' }, contextWindow: 2_000_000 }, { messages: [imageMessage('unpriced')] }, agent)
    // An unknown price is never a sendable candidate: the envelope cannot be metered.
    expect(prepared).toBeUndefined()
    const summarize = (engine as unknown as { summarize(input: { readonly messages: readonly unknown[] }, agent: Agent): Promise<unknown> }).summarize
    engine.setMigrationCandidates([{ route: { provider: 'priced', model: 'metered' }, contextWindow: 2_000_000 }])
    await expect(summarize.call(engine, { messages: [imageMessage('unpriced')] }, agent))
      .rejects.toThrow(/context window \(or a route's capacity or request pricing is unknown\)/)
    expect(adapter.summaries).toHaveLength(0)
    engine.clearMigrationCandidates()
  })
})

/**
 * The final normal's own boundary: its metered input plus the output reserve,
 * checked against the frozen route's live window before the request goes out.
 * Driven over the shipped composition with the harness meter, whose measured
 * input for this journey is zero — so the reserve alone sets the boundary.
 */
describe('M05 T8: the final normal closes on its own output reserve', () => {
  const bootBoundary = async (contextWindow: number): Promise<{
    readonly sent: readonly GenerateOptions[]
    readonly detail: string | undefined
  }> => {
    const { bootMemberHarness, textResponse, requestId, waitForIdle } = await import('./helpers/member-boot.ts')
    const { LlmAdapter } = await import('@deepseek-ai/dsh-llm')
    class WindowAdapter extends LlmAdapter {
      readonly sent: GenerateOptions[] = []
      private readonly responses: StreamChunk[][] = []
      constructor(private readonly window: number) { super() }
      override resolveModel(provider: string, model: string) {
        return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: this.window } })
      }
      enqueue(response: StreamChunk[]): void { this.responses.push(response) }
      override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        this.sent.push(options)
        const response = this.responses.shift()
        if (response === undefined) {
          yield { type: 'finish', reason: { kind: 'stop' } }
          return
        }
        yield* response
      }
    }
    const adapter = new WindowAdapter(contextWindow)
    const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
    try {
      const added = await harness.ctx.agentTeam.addMember({
        requestId: requestId('t8-reserve'), workspaceId: harness.workspaceId,
        handle: 'reserve', description: '', presetId: 'team-member', projectRefs: [],
      })
      const agent = harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, added.status.member))!
      // A same-route target: no migration, so the only capacity check on this
      // normal is its own final re-verification.
      await harness.ctx.agentTeam.submitMemberModelTarget({
        requestId: requestId('t8-target'), memberId: added.status.member.memberId,
        model: { provider: 'mock', model: 'mock' }, expectedTargetVersion: 0 as never,
      })
      adapter.enqueue(textResponse('answered'))
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
      await waitForIdle(harness.ctx, agent)
      const projection = harness.ctx.agentTeam.memberModelTarget({ memberId: added.status.member.memberId, workspaceId: harness.workspaceId })
      return { sent: adapter.sent, detail: projection.application.kind === 'paused' ? String(projection.application.detail) : undefined }
    } finally {
      await harness.ctx.fiber.dispose().catch(() => {})
      await harness.dispose()
    }
  }

  it('sends at a window that fits the metered input plus the reserve', async () => {
    const { sent, detail } = await bootBoundary(MEMBER_OUTPUT_RESERVE)
    expect(detail).toBeUndefined()
    expect(sent).toHaveLength(1)
  })

  it('refuses one token below it, with the reserve named and zero sends', async () => {
    const { sent, detail } = await bootBoundary(MEMBER_OUTPUT_RESERVE - 1)
    expect(sent).toHaveLength(0)
    expect(detail).toContain('plus its output allowance')
    expect(detail).toContain(String(MEMBER_OUTPUT_RESERVE - 1))
  })
})

/**
 * The final normal's pending input is metered under the route it actually sends
 * on. The meter prices durable nodes through the route's request projection,
 * but offered input is not a node yet: priced at the fixed heuristic, an image
 * the route charges for would look almost free, and a window the real request
 * overflows would still accept it. These journeys pin the re-priced boundary.
 */
describe('M05 T8: the final normal prices its own pending image input', () => {
  const bootImageBoundary = async (contextWindow: number, imagePrice: number | undefined): Promise<{
    readonly sent: readonly GenerateOptions[]
    readonly detail: string | undefined
  }> => {
    const { bootMemberHarness, textResponse, requestId, waitForIdle } = await import('./helpers/member-boot.ts')
    const { LlmAdapter } = await import('@deepseek-ai/dsh-llm')
    class PricedAdapter extends LlmAdapter {
      readonly sent: GenerateOptions[] = []
      private readonly responses: StreamChunk[][] = []
      constructor(private readonly window: number) { super() }
      override resolveModel(provider: string, model: string) {
        return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: this.window } })
      }
      override imageRequestPricing(_provider: string, _model: string): LlmImageRequestPricing | undefined {
        return imagePrice === undefined ? undefined : {
          priceImages: (images: readonly ImageBlock[]) => images.map(() => ({ visualTokens: imagePrice, text: '' })),
        }
      }
      enqueue(response: StreamChunk[]): void { this.responses.push(response) }
      override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        this.sent.push(options)
        const response = this.responses.shift()
        if (response === undefined) {
          yield { type: 'finish', reason: { kind: 'stop' } }
          return
        }
        yield* response
      }
    }
    const adapter = new PricedAdapter(contextWindow)
    const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory')
    try {
      const added = await harness.ctx.agentTeam.addMember({
        requestId: requestId('t8-image'), workspaceId: harness.workspaceId,
        handle: 'imaged', description: '', presetId: 'team-member', projectRefs: [],
      })
      const agent = harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, added.status.member))!
      // A same-route target: no migration, so the only capacity check on this
      // normal is its own final re-verification.
      await harness.ctx.agentTeam.submitMemberModelTarget({
        requestId: requestId('t8-image-target'), memberId: added.status.member.memberId,
        model: { provider: 'mock', model: 'mock' }, expectedTargetVersion: 0 as never,
      })
      adapter.enqueue(textResponse('answered'))
      agent.followup(imageMessage('inspect this screenshot'))
      await waitForIdle(harness.ctx, agent)
      const projection = harness.ctx.agentTeam.memberModelTarget({ memberId: added.status.member.memberId, workspaceId: harness.workspaceId })
      return { sent: adapter.sent, detail: projection.application.kind === 'paused' ? String(projection.application.detail) : undefined }
    } finally {
      await harness.ctx.fiber.dispose().catch(() => {})
      await harness.dispose()
    }
  }

  it('refuses a pending image the route prices above the window, with zero sends', async () => {
    const { sent, detail } = await bootImageBoundary(320_000, 500_000)
    // The image's own route price, not a heuristic, sets the boundary: a window
    // far larger than the whole journey still refuses, and nothing is sent. The
    // compaction budget catches it first — its measure is the same re-priced
    // one — so the refusal names that budget rather than the final envelope.
    expect(sent).toHaveLength(0)
    expect(detail).toContain('context still exceeds the Member budget after compaction')
    expect(detail).toContain('499969')
  })

  it('closes the final envelope on a window too small for the compaction budget to act', async () => {
    const { sent, detail } = await bootImageBoundary(SUB_RESERVE_WINDOW, 500_000)
    // A window that cannot hold the Member's fixed context reserve leaves the
    // compaction policy no room to act, so the final normal's own envelope is
    // the boundary: the same re-priced image pins it, and it names the window.
    expect(sent).toHaveLength(0)
    expect(detail).toContain('plus its output allowance')
    expect(detail).toContain(String(SUB_RESERVE_WINDOW))
  })

  it('sends the same pending image when the route prices it inside the window', async () => {
    const { sent, detail } = await bootImageBoundary(320_000, IMAGE_PRICE)
    // The boundary is closed, not absent: the same journey with a price that
    // fits still sends, so the refusal above is the price, not the image.
    expect(detail).toBeUndefined()
    expect(sent).toHaveLength(1)
    expect(JSON.stringify(sent[0])).toContain('image')
  })
})
