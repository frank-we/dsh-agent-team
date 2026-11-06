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
    // Shadow the resolved config for this one call with the migration's
    // summarization route and an empty modelPolicies: the parent engine's
    // `resolveTargetPolicy` matches policies on the durable routed target (the
    // old route), whose own policy could override the summarization fields and
    // silently send the summary to a third route. Clearing the policies makes
    // the migration's route choice binding for this call — no cross-await
    // mutation survives, and the hint is consumed before any await.
    const original = this.config
    ;(this as unknown as { config: typeof original }).config = {
      ...original,
      summarizationProvider: route.provider,
      summarizationModel: route.model,
      modelPolicies: [],
    }
    try { return await super.summarize(input, agent, signal) }
    finally { (this as unknown as { config: typeof original }).config = original }
  }
}
