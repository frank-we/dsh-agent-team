import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CompactionResult, CompactionTrigger } from '@deepseek-ai/dsh-compaction'
import BasicCompactionEngine from '@deepseek-ai/dsh-compaction-basic'
import { selectCompactableRange } from '@deepseek-ai/dsh-compaction-basic/src/region.ts'
import {
  BlockAssembler, contentHasFile, contentHasImage, LlmError, projectFilesToText, projectImagesForTextModel,
  projectToolUpdates,
  type ContentBlock, type FinishReason, type GenerateOptions, type ImageBlock, type LlmImageRequestPricing,
  type LlmResolvedModelInfo, type LlmRuntime, type Message, type RequestMessage,
} from '@deepseek-ai/dsh-llm'
import { estimateContent, estimateMessage, estimateStructuralBlock, estimateToolsTokens } from '@deepseek-ai/dsh-token-meter/estimate'
import { memberCompactionThreshold } from './member-compaction.ts'
import type { AgentTeamModelSelection } from './types.ts'
import type {} from './index.ts'

/** The refused summary's route, live window and exact envelope price, split so a caller sees what its range controls. */
export interface MemberSummaryBudgetDetail {
  readonly provider: string
  readonly model: string
  readonly window: number
  readonly requiredTokens: number
  readonly messagesTokens: number
  readonly maxTokens: number
}

/** Team-owned refusal thrown from the `llm/stream` waterfall before the adapter, so refused and never-sent are one fact. */
export class MemberSummaryBudgetError extends Error {
  readonly code = 'MEMBER_SUMMARY_BUDGET'

  constructor(readonly detail: MemberSummaryBudgetDetail, message: string) {
    super(message)
    this.name = 'MemberSummaryBudgetError'
  }
}

/**
 * One approved candidate route the migration summary may run on, with the
 * context window the admission approved it under. Ordered by preference: the
 * approved new route first, the still-approved old actual route as the only
 * fallback. The window is the approval-time value; the summary re-resolves the
 * route's live capacity before sending and refuses when it became unknown.
 */
export interface MigrationSummaryCandidate {
  readonly route: AgentTeamModelSelection
  readonly contextWindow: number
}

/** The migration summary's own instruction, metered as the message it sends; re-sync the section list when the parent's evolves. */
const MIGRATION_INSTRUCTION_TEXT = [
  'You are now acting as a compaction engine for this AI coding assistant. Condense the conversation ABOVE into a structured checkpoint that lets another model resume the work with no loss of essential context.',
  '',
  'Output EXACTLY the Markdown structure below: keep every section, in order. Use terse bullets, not prose paragraphs. Write "(none)" for an empty section — never drop a section.',
  '',
  '## Primary Request and Intent',
  "- [the user's original and evolving goals; quote verbatim where the exact wording matters]",
  '',
  '## Key Technical Concepts',
  '- [technologies, frameworks, patterns, and conventions in play]',
  '',
  '## Files and Code',
  '- [exact path: why it matters, key changes or snippets]',
  '',
  '## Errors and Fixes',
  '- [error: how it was resolved, plus any related user feedback]',
  '',
  '## Pending Jobs',
  '- [explicitly requested work not yet completed]',
  '',
  '## Current Work',
  '- [precisely what was in progress at this checkpoint]',
  '',
  '## Next Step',
  '- [the single next action, directly in line with the most recent request, or "(none)"]',
  '',
  '## Critical Context',
  '- [decisions and their rationale, constraints, user preferences, open questions, data needed to continue]',
  '',
  'Rules:',
  '- Write concise English engineering prose. Preserve exact file paths, commands, error strings, identifiers, numeric values, function signatures, and syntax fragments.',
  '- Capture user feedback and explicit instructions faithfully, especially corrections.',
  '- Do NOT mention this summarization request or that the context was compacted.',
  '- Output only the checkpoint text: do not call any tool or take any other action.',
  '- The conversation may contain a prior `<compacted-summary>` block: treat it as a PRIOR checkpoint — preserve still-true facts, drop stale ones, and merge newer information into one consolidated summary under the same structure.',
].join('\n')

const MIGRATION_INSTRUCTION_MESSAGE: RequestMessage = Object.freeze({
  role: 'user',
  content: Object.freeze([{ type: 'text' as const, text: MIGRATION_INSTRUCTION_TEXT }]),
})

export default class MemberCompactionEngine extends BasicCompactionEngine {
  /** Ordered approved candidates for the pending migration summary; cleared by the gate when the compaction call ends. */
  private migrationCandidates: readonly MigrationSummaryCandidate[] | undefined

  /** Whether this engine is currently metering one ordinary summary; one admission scope per engine. */
  private summarizeArmed = false

  /** Per Session: the surface/route/cap that last proved infeasible, so one unchanged input is not re-attempted and one address never evicts another. */
  private readonly summaryRefusals = new Map<string, string>()

  override compactIfNeeded(agent: Agent, trigger: CompactionTrigger, signal: AbortSignal): Promise<CompactionResult | null> {
    if (trigger === 'pressure' && this.ctx.get('agentTeam')?.config.memberCompaction.get().enabled === true) {
      return Promise.resolve(null)
    }
    if (trigger !== 'context-overflow') return super.compactIfNeeded(agent, trigger, signal)
    return this.compactOverflowWithinBudget(agent, signal)
  }

  /**
   * Provide the ordered approved candidates for the pending migration summary.
   * The candidates stay armed across the whole `compactRegion` call — including
   * its internal summary retries — so a retry re-runs on the approved routes
   * instead of falling back to the parent's default; the gate clears whatever
   * is left when the call ends, and a completed send clears them immediately.
   */
  setMigrationCandidates(candidates: readonly MigrationSummaryCandidate[]): void {
    this.migrationCandidates = candidates
  }

  /** Drop any pending candidates: no later ordinary compaction may inherit a migration's approved routes. */
  clearMigrationCandidates(): void {
    this.migrationCandidates = undefined
  }

  protected override async summarize(input: Parameters<BasicCompactionEngine['summarize']>[0], agent: Agent, signal?: AbortSignal): Promise<Awaited<ReturnType<BasicCompactionEngine['summarize']>>> {
    const candidates = this.migrationCandidates
    if (candidates === undefined) return this.summarizeWithinBudget(input, agent, signal)
    // A migration is pending: the approved candidates are the only routes this
    // summary may use. An empty list means the admission approved nothing —
    // the summary refuses instead of falling back to the parent's default
    // (a third route the migration never approved), and the gate's catch
    // pauses the Session.
    if (candidates.length === 0) {
      throw new Error('agent-team: the route migration approved no summary route; the Session pauses instead of summarizing on an unapproved route')
    }
    return this.streamMigrationSummary(candidates, input, agent, signal)
  }

  /** Meter the ordinary summary's own envelope before dispatch; a synchronous throw in the waterfall escapes at `llm.stream`, before the adapter. */
  private async summarizeWithinBudget(input: Parameters<BasicCompactionEngine['summarize']>[0], agent: Agent, signal?: AbortSignal): Promise<Awaited<ReturnType<BasicCompactionEngine['summarize']>>> {
    const llm = this.ctx.get('llm')
    if (llm === undefined) return super.summarize(input, agent, signal)
    const route = agent.session.requestHeader()?.config ?? agent.options
    if (route.provider === undefined || route.model === undefined) return super.summarize(input, agent, signal)
    let modelInfo: LlmResolvedModelInfo
    try {
      modelInfo = await llm.resolveModelInfo(route.provider, route.model, signal)
    } catch (error) {
      if (signal?.aborted === true) throw error
      return super.summarize(input, agent, signal)
    }
    const window = modelInfo.context?.contextWindow
    if (window === undefined || window <= 0) return super.summarize(input, agent, signal)
    // One metering scope per engine: a second concurrent summary would have to
    // share this flag and could be admitted under the other call's route.
    if (this.summarizeArmed) {
      throw new Error('agent-team: a Member summary is already being metered on this engine; concurrent summaries would share one admission scope')
    }
    const provider = route.provider
    const model = route.model
    const stop = this.ctx.on('llm/stream', (options, next) => {
      if (!this.summarizeArmed || options.purpose !== 'compaction') return next()
      if (options.provider !== provider || options.model !== model) {
        throw new MemberSummaryBudgetError(
          { provider: options.provider, model: options.model, window, requiredTokens: 0, messagesTokens: 0, maxTokens: options.maxTokens ?? 0 },
          `agent-team: the summary was about to be sent on ${options.provider}/${options.model} while it was metered on ${provider}/${model}; the Session stops instead of sending on an unmetered route`,
        )
      }
      const required = this.meterMigrationRequest(options, modelInfo, llm)
      const messages = this.meteredMessagesTokens(options, modelInfo, llm)
      if (required === undefined || messages === undefined) {
        throw new MemberSummaryBudgetError(
          { provider, model, window, requiredTokens: 0, messagesTokens: 0, maxTokens: options.maxTokens ?? 0 },
          `agent-team: the summary request's price is unknown on ${provider}/${model} (an image without a route price); the Session stops instead of sending an unmetered request`,
        )
      }
      if (required > window) {
        throw new MemberSummaryBudgetError(
          { provider, model, window, requiredTokens: required, messagesTokens: messages, maxTokens: options.maxTokens ?? 0 },
          `agent-team: the summary request needs ${required} tokens but ${provider}/${model} holds ${window}; the Session stops instead of sending a request that cannot fit`,
        )
      }
      return next()
    })
    this.summarizeArmed = true
    try {
      return await super.summarize(input, agent, signal)
    } finally {
      this.summarizeArmed = false
      stop()
    }
  }

  /** Overflow compaction: the parent's full-range attempt, then a bounded retry on a smaller range. */
  private async compactOverflowWithinBudget(agent: Agent, signal: AbortSignal): Promise<CompactionResult | null> {
    const session = agent.session.id
    const signature = this.refusalSignature(agent)
    if (this.summaryRefusals.get(session) === signature) {
      throw new Error('agent-team: this surface, route and output cap already refused an ordinary summary once; the input stays queued for explicit recovery or a real surface/route change instead of another identical attempt')
    }
    try {
      const result = await super.compactIfNeeded(agent, 'context-overflow', signal)
      this.summaryRefusals.delete(session)
      return result
    } catch (error) {
      if (!(error instanceof MemberSummaryBudgetError)) throw error
      try {
        const result = await this.shrinkOverflow(agent, error, signal)
        this.summaryRefusals.delete(session)
        return result
      } catch (stop) {
        this.summaryRefusals.set(session, signature)
        throw stop
      }
    }
  }

  /** The identity of "the same unchanged input": one surface tail, one route and one cap, per Session. */
  private refusalSignature(agent: Agent): string {
    const nodes = agent.session.surface.nodes
    const config = agent.session.requestHeader()?.config
    return `${nodes[nodes.length - 1] ?? 0}|${config?.provider ?? ''}/${config?.model ?? ''}|${this.config.maxTokens}`
  }

  /** Retry on smaller ranges: `selectCompactableRange` keeps a priced tail, so a larger tail yields a smaller summarized range. */
  private async shrinkOverflow(agent: Agent, refusal: MemberSummaryBudgetError, signal: AbortSignal): Promise<CompactionResult | null> {
    const meter = this.ctx.get('tokenMeter')
    if (meter === undefined) throw new Error('agent-team: token meter unavailable')
    const { window, requiredTokens, messagesTokens } = refusal.detail
    // Everything the request carries that a smaller range does not remove:
    // instruction, tool surface and the output cap.
    const overhead = Math.max(0, requiredTokens - messagesTokens)
    const threshold = memberCompactionThreshold(this.ctx.get('agentTeam')?.config.memberCompaction.get().tokens ?? 0, window)
    let measurement = meter.measure(agent.session)
    const mustReduce = threshold === undefined ? 0 : Math.max(0, measurement.totalTokens - threshold)
    const budget = window - overhead
    if (budget <= 0) {
      throw new Error(`agent-team: the summary's fixed overhead (${overhead} tokens: instruction, tools and output cap) leaves no room in ${window}; the Session stops`)
    }
    let tail = Math.max(0, measurement.totalTokens - budget)
    let last: CompactionResult | null = null
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const range = selectCompactableRange(agent.session, measurement, tail)
      if (range === null) break
      const rangeTokens = measurement.nodes
        .filter(node => node.seq >= range.start && node.seq <= range.end)
        .reduce((sum, node) => sum + node.tokens, 0)
      if (rangeTokens < mustReduce) break
      try {
        last = await this.compactRegion(range.start, range.end, agent, signal)
        return last
      } catch (error) {
        if (!(error instanceof MemberSummaryBudgetError)) throw error
        measurement = meter.measure(agent.session)
        tail += Math.max(1_024, Math.floor(measurement.totalTokens * 0.1))
      }
    }
    throw new Error(
      `agent-team: no summary range both fits ${window} tokens and covers the ${mustReduce}-token overflow`
      + `${last === null ? '' : ' after a partial compaction'}; the pending input stays queued for explicit recovery`,
    )
  }

  /** The request's message price alone; the gap to `meterMigrationRequest` is the fixed overhead a smaller range cannot remove. */
  private meteredMessagesTokens(options: GenerateOptions, modelInfo: LlmResolvedModelInfo, llm: LlmRuntime): number | undefined {
    let messages: readonly RequestMessage[] = options.messages
    if (messages.some(message => contentHasFile(message.content))) {
      messages = projectFilesToText(messages, ref => llm.fileRequestText(ref))
    }
    if (modelInfo.inputModalities !== undefined && !modelInfo.inputModalities.includes('image')
      && messages.some(message => contentHasImage(message.content))) {
      messages = projectImagesForTextModel(messages)
    }
    const projected = projectToolUpdates(messages, options.tools, modelInfo.toolUpdate, options.toolHistory)
    return this.estimateProjectedMessages(projected.messages, llm.imageRequestPricing(options.provider, options.model))
  }

  /** Send on the first approved candidate whose live capacity fits the metered call-local request; unknown capacity is never sent on faith. */
  private async streamMigrationSummary(candidates: readonly MigrationSummaryCandidate[], input: Parameters<BasicCompactionEngine['summarize']>[0], agent: Agent, signal?: AbortSignal): Promise<Awaited<ReturnType<BasicCompactionEngine['summarize']>>> {
    for (const candidate of candidates) {
      const prepared = await this.prepareMigrationRequest(candidate, input, agent, signal)
      if (prepared === undefined) continue
      if (prepared.requiredTokens > candidate.contextWindow) continue
      return this.sendMigrationSummary(prepared.options)
    }
    throw new Error(
      `agent-team: the migration summary's metered request exceeds every approved route's context window`
      + ` (or a route's capacity or request pricing is unknown); the Session pauses for explicit recovery`,
    )
  }

  /**
   * Build the migration summary request for one candidate and meter the exact
   * envelope the LLM runtime will project and dispatch from it. Returns
   * `undefined` when the route's capacity or request pricing is unknown —
   * such a candidate is never sent.
   */
  private async prepareMigrationRequest(candidate: MigrationSummaryCandidate, input: Parameters<BasicCompactionEngine['summarize']>[0], agent: Agent, signal?: AbortSignal): Promise<{ readonly options: GenerateOptions; readonly requiredTokens: number } | undefined> {
    const llm = this.ctx.get('llm')
    if (llm === undefined) return undefined
    let modelInfo: LlmResolvedModelInfo
    try {
      modelInfo = await llm.resolveModelInfo(candidate.route.provider, candidate.route.model, signal)
    } catch (error) {
      if (signal?.aborted === true) throw error
      return undefined
    }
    if (modelInfo.context?.contextWindow === undefined || modelInfo.context.contextWindow <= 0) return undefined
    // The request object below is both the metering input and the dispatch
    // input: the LLM runtime projects files, images, and tool declarations
    // from exactly these fields, and the metering mirrors that projection
    // step for step with the same public projections the runtime uses.
    const options: GenerateOptions = {
      provider: candidate.route.provider,
      model: candidate.route.model,
      messages: [...input.messages, MIGRATION_INSTRUCTION_MESSAGE],
      toolHistory: agent.session.toolHistory(),
      ...(input.tools === undefined ? {} : { tools: [...input.tools] }),
      maxTokens: MIGRATION_SUMMARY_TOKENS,
      sessionId: agent.session.id,
      purpose: 'compaction',
      ...(signal === undefined ? {} : { signal }),
    }
    const requiredTokens = this.meterMigrationRequest(options, modelInfo, llm)
    if (requiredTokens === undefined) return undefined
    return { options, requiredTokens }
  }

  /**
   * Meter the request the runtime will send from `options`: project files to
   * their request text, project images away for text-only routes, project the
   * tool declarations the route's update mode derives from the session's tool
   * history, then price the resulting messages and tool schemas plus the
   * request's own output cap. Returns `undefined` when a price is unknown —
   * an image on a route that declares no image pricing is metered unknown,
   * never sent on a heuristic.
   */
  private meterMigrationRequest(options: GenerateOptions, modelInfo: LlmResolvedModelInfo, llm: LlmRuntime): number | undefined {
    let messages: readonly RequestMessage[] = options.messages
    if (messages.some(message => contentHasFile(message.content))) {
      messages = projectFilesToText(messages, ref => llm.fileRequestText(ref))
    }
    if (modelInfo.inputModalities !== undefined && !modelInfo.inputModalities.includes('image')
      && messages.some(message => contentHasImage(message.content))) {
      messages = projectImagesForTextModel(messages)
    }
    const projected = projectToolUpdates(messages, options.tools, modelInfo.toolUpdate, options.toolHistory)
    const pricing = llm.imageRequestPricing(options.provider, options.model)
    const messageTokens = this.estimateProjectedMessages(projected.messages, pricing)
    if (messageTokens === undefined) return undefined
    const toolTokens = projected.tools === undefined || projected.tools.length === 0 ? 0
      : estimateToolsTokens({ config: { provider: options.provider, model: options.model }, tools: [...projected.tools] })
    return messageTokens + toolTokens + (options.maxTokens ?? 0)
  }

  /**
   * Price the projected request messages under the fixed heuristic, with every
   * image occurrence at its route-declared request price. Returns `undefined`
   * when an image has no route price.
   */
  private estimateProjectedMessages(messages: readonly RequestMessage[], pricing: LlmImageRequestPricing | undefined): number | undefined {
    const images = messages.flatMap(message => message.content.filter((block): block is ImageBlock => block.type === 'image'))
    if (images.length > 0 && pricing === undefined) return undefined
    const prices = pricing?.priceImages(images) ?? []
    if (prices.length !== images.length) return undefined
    let cursor = 0
    let total = 0
    for (const message of messages) {
      const imageBlocks = message.content.filter((block): block is ImageBlock => block.type === 'image')
      // The estimator prices role and content only, so a request-only user
      // input prices identically to its durable form.
      let tokens = estimateMessage(message as Message)
      for (const block of imageBlocks) tokens -= estimateStructuralBlock(block)
      // The heuristic price of each image reference is replaced by the route's
      // request price, mirroring the meter's own surface algebra.
      for (const price of prices.slice(cursor, cursor + imageBlocks.length)) {
        tokens += price.visualTokens + estimateContent([{ type: 'text', text: price.text }])
      }
      cursor += imageBlocks.length
      total += tokens
    }
    return total
  }

  /**
   * Dispatch the metered request object and reduce the stream to the parent
   * summarizer's `SummaryResult` contract: terminal failures and truncation
   * throw fail-closed, image output is rejected, and the summary must carry
   * text. A completed send consumes the pending candidates — the migration's
   * summary has run.
   */
  private async sendMigrationSummary(options: GenerateOptions): Promise<Awaited<ReturnType<BasicCompactionEngine['summarize']>>> {
    const assembler = new BlockAssembler()
    for await (const chunk of this.ctx.llm.stream(options)) assembler.push(chunk)
    const failure = summaryFinishFailure(assembler.finish)
    if (failure !== undefined) throw failure
    const rawOutput = assembler.blocks()
    if (contentHasImage(rawOutput)) throw new LlmError('compaction summary cannot contain image output', 'UNSUPPORTED_CONTENT')
    const summary = rawOutput.filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    if (!summary.some(block => block.text.trim().length > 0)) {
      throw new Error('summarization produced no text summary content')
    }
    this.migrationCandidates = undefined
    return {
      summary,
      rawOutput,
      llmStreamCall: true,
      provider: options.provider,
      model: options.model,
      ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
      ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
    }
  }
}

/** Map a terminal summarization finish to its fail-closed error. */
function summaryFinishFailure(finish: FinishReason): Error | undefined {
  switch (finish.kind) {
    case 'error':
    case 'aborted': {
      return new LlmError(finish.failure.message, finish.failure.code, finish.failure)
    }
    case 'max-tokens': {
      const error = new Error('summarization truncated at the token cap (incomplete checkpoint)') as Error & { code?: string }
      error.code = 'MAX_TOKENS'
      return error
    }
    default:
      return undefined
  }
}

/** The migration summary's output cap: metered and sent as the request's own `maxTokens`. */
export const MIGRATION_SUMMARY_TOKENS = 16_384
