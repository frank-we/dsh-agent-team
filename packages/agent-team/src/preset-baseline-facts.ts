import type { Context } from '@deepseek-ai/cordis'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { AgentTeamAgentMember, AgentTeamBaselineResolution, AgentTeamToolGrantRef } from './types.ts'
import { declarationDigestOf, type AgentTeamBaselineSourceFact } from './tool-adoption-resolver.ts'
import { observerFor } from './tool-source-observation.ts'

export interface AgentTeamPresetBaselineComplete {
  readonly outcome: 'complete'
  readonly scope: ScopeKey
  readonly definitions: ReadonlyMap<string, ToolDefinition>
  readonly facts: readonly AgentTeamBaselineSourceFact[]
}

export interface AgentTeamPresetBaselineRefused {
  readonly outcome: 'refused'
  readonly reason: 'baseline-unresolved'
  readonly definitions: ReadonlyMap<string, ToolDefinition>
}

export type AgentTeamPresetBaselineFacts = AgentTeamPresetBaselineComplete | AgentTeamPresetBaselineRefused

export interface AgentTeamPresetBaselineLease extends AsyncDisposable {
  readonly key: ScopeKey
  readonly baseline: AgentTeamPresetBaselineFacts
}

export class PresetBaselineFacts {
  constructor(private readonly deps: {
    readonly ctx: Context
    readonly requiredNames: ReadonlySet<string>
  }) {}

  async acquire(member: Pick<AgentTeamAgentMember, 'memberId' | 'presetId'>): Promise<AgentTeamPresetBaselineLease> {
    const lease = await this.deps.ctx.agentPresets.acquireScope(member.presetId)
    return {
      key: lease.key,
      baseline: this.atScope(member, lease.key),
      [Symbol.asyncDispose]: () => lease[Symbol.asyncDispose](),
    }
  }

  atScope(member: Pick<AgentTeamAgentMember, 'presetId'>, scope: ScopeKey): AgentTeamPresetBaselineFacts {
    const definitions = new Map<string, ToolDefinition>()
    const facts: AgentTeamBaselineSourceFact[] = []
    const observer = observerFor()
    for (const { name } of this.deps.ctx.tools.schemas(scope)) {
      const definition = this.deps.ctx.tools.get(name, scope)
      if (definition === undefined || (name !== 'working_directory' && definition === this.deps.ctx.tools.get(name))) continue
      definitions.set(name, definition)
      if (this.deps.requiredNames.has(name)) continue
      const record = observer?.sourceOf(definition)
      if (record === undefined || record.definition !== definition || record.scope !== scope
        || record.entryId === undefined || record.entryId.trim() === '') {
        return { outcome: 'refused', reason: 'baseline-unresolved', definitions }
      }
      facts.push({
        grantRef: `tool-grant:baseline-${name}` as AgentTeamToolGrantRef,
        name,
        declarationDigest: declarationDigestOf(definition),
        sourceIdentity: { kind: 'baseline', presetId: member.presetId, pluginEntryId: record.entryId },
        definition,
      })
    }
    return { outcome: 'complete', scope, definitions, facts }
  }

  resolution(baseline: AgentTeamPresetBaselineFacts): AgentTeamBaselineResolution {
    if (baseline.outcome === 'refused') return { outcome: 'refused', reason: baseline.reason }
    return {
      outcome: 'complete',
      grants: baseline.facts.map(({ definition: _definition, ...grant }) => grant),
    }
  }
}
