import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CompactionResult, CompactionTrigger } from '@deepseek-ai/dsh-compaction'
import BasicCompactionEngine from '@deepseek-ai/dsh-compaction-basic'
import type { AgentTeamModelSelection } from './types.ts'
import type {} from './index.ts'

/**
 * One approved candidate route the migration summary may run on, with its
 * known context window. Ordered by preference: the approved new route first,
 * the still-approved old actual route as the only fallback.
 */
export interface MigrationSummaryCandidate {
  readonly route: AgentTeamModelSelection
  readonly contextWindow: number
}

export default class MemberCompactionEngine extends BasicCompactionEngine {
  /** Ordered approved candidates for the next migration summary; consumed by the next summarize call. */
  private migrationCandidates: readonly MigrationSummaryCandidate[] | undefined

  override compactIfNeeded(agent: Agent, trigger: CompactionTrigger, signal: AbortSignal): Promise<CompactionResult | null> {
    if (trigger === 'pressure' && this.ctx.get('agentTeam')?.config.memberCompaction.get().enabled === true) {
      return Promise.resolve(null)
    }
    return super.compactIfNeeded(agent, trigger, signal)
  }

  /**
   * Provide the ordered approved candidates for the next migration summary.
   * The route-migration gate sets this before `compactRegion`; the `summarize`
   * override consumes it once, meters the actual input it received, and routes
   * the call to the first candidate whose window fits. If no candidate fits,
   * the override throws — the gate's catch pauses the Session.
   */
  setMigrationCandidates(candidates: readonly MigrationSummaryCandidate[]): void {
    this.migrationCandidates = candidates
  }

  protected override async summarize(input: Parameters<BasicCompactionEngine['summarize']>[0], agent: Agent, signal?: AbortSignal): Promise<Awaited<ReturnType<BasicCompactionEngine['summarize']>>> {
    const candidates = this.migrationCandidates
    this.migrationCandidates = undefined
    if (candidates === undefined || candidates.length === 0) return super.summarize(input, agent, signal)
    // The actual summary envelope, metered here where `input.messages` and
    // `input.tools` are the exact artifacts the summary call will send: the
    // meter prices each message individually, the tools ride through the
    // call's own header, and the instruction plus output budget are bounded
    // by the summary call's own cap (not the parent config's). The first
    // candidate whose window fits carries the call; none fitting throws and
    // the gate's catch pauses the Session.
    const meter = this.ctx.get('tokenMeter')
    let inputTokens = 0
    if (meter !== undefined) {
      for (const message of input.messages) inputTokens += meter.estimateMessage(message)
    }
    for (const candidate of candidates) {
      if (inputTokens + COMPACTION_INSTRUCTION_RESERVE + MIGRATION_SUMMARY_TOKENS <= candidate.contextWindow) {
        return this.streamSummaryOn(candidate.route, input, agent, signal)
      }
    }
    throw new Error(
      `agent-team: the migration summary's actual input (${inputTokens} tokens from ${input.messages.length} messages`
      + ` + instruction reserve ${COMPACTION_INSTRUCTION_RESERVE} + output cap ${MIGRATION_SUMMARY_TOKENS})`
      + ` exceeds every approved route's context window; the Session pauses for explicit recovery`,
    )
  }

  /**
   * Stream one summary call on the migration's chosen route. The route is
   * bound in the swapped config's local summarization fields (with
   * modelPolicies cleared so no parent policy can override the choice); the
   * swap is scoped to this one super.summarize call and restored in finally —
   * no cross-call mutation survives.
   */
  private streamSummaryOn(route: AgentTeamModelSelection, input: Parameters<BasicCompactionEngine['summarize']>[0], agent: Agent, signal?: AbortSignal): Promise<Awaited<ReturnType<BasicCompactionEngine['summarize']>>> {
    const original = this.config
    ;(this as unknown as { config: typeof original }).config = {
      ...original,
      summarizationProvider: route.provider,
      summarizationModel: route.model,
      modelPolicies: [],
    }
    try { return super.summarize(input, agent, signal) }
    finally { (this as unknown as { config: typeof original }).config = original }
  }
}

/** Conservative per-call reserve for the compaction instruction message. */
export const COMPACTION_INSTRUCTION_RESERVE = 4_096
/** The migration summary's output cap, aligned with the member summary budget. */
export const MIGRATION_SUMMARY_TOKENS = 16_384
