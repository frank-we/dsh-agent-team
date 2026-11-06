import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CompactionResult, CompactionTrigger } from '@deepseek-ai/dsh-compaction'
import BasicCompactionEngine from '@deepseek-ai/dsh-compaction-basic'
import type { AgentTeamModelSelection } from './types.ts'
import type {} from './index.ts'

export default class MemberCompactionEngine extends BasicCompactionEngine {
  /** The route one migration summary runs on; consumed by the next summarize call. */
  private migrationRoute: AgentTeamModelSelection | undefined

  override compactIfNeeded(agent: Agent, trigger: CompactionTrigger, signal: AbortSignal): Promise<CompactionResult | null> {
    if (trigger === 'pressure' && this.ctx.get('agentTeam')?.config.memberCompaction.get().enabled === true) {
      return Promise.resolve(null)
    }
    return super.compactIfNeeded(agent, trigger, signal)
  }

  /**
   * Route the next summarize call to an explicit selection. The route-migration
   * gate sets this before `compactRegion` so the summary call itself runs on
   * the branch the capacity check chose (the approved new route first, the
   * still-approved old route as fallback); the hint is consumed once, so every
   * later summarize reverts to the engine's own durable routed target.
   */
  setSummaryRoute(route: AgentTeamModelSelection): void {
    this.migrationRoute = route
  }

  protected override async summarize(input: Parameters<BasicCompactionEngine['summarize']>[0], agent: Agent, signal?: AbortSignal): Promise<Awaited<ReturnType<BasicCompactionEngine['summarize']>>> {
    const route = this.migrationRoute
    this.migrationRoute = undefined
    if (route === undefined) return super.summarize(input, agent, signal)
    // Shadow the resolved config's summarization target for this one call:
    // the base summarize prefers a configured summarization route over the
    // durable routed history, so a pinned prototype chain carries the
    // migration's route choice without mutating the frozen engine config or
    // reaching into the package's internal summarizer module.
    // A shallow spread copies the frozen config's own properties into a
    // mutable shell: the prototype-chain pin would inherit the frozen
    // summarization fields as non-writable and refuse the write.
    const original = this.config
    ;(this as unknown as { config: typeof original }).config = { ...original, summarizationProvider: route.provider, summarizationModel: route.model }
    try { return await super.summarize(input, agent, signal) }
    finally { (this as unknown as { config: typeof original }).config = original }
  }
}
