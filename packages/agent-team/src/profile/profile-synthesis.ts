import { createHash } from 'node:crypto'
import type { AgentTeamMemberCapabilities, AgentTeamMemberId } from '../types/entities.ts'
import type { AgentTeamAgentProfileConfig, AgentTeamProfileRevision, AgentTeamProfileRevisionId } from '../types/profile.ts'

export interface AgentTeamLegacyProfileFacts {
  readonly memberId: AgentTeamMemberId
  readonly presetId: string
  readonly handle?: string
  readonly model?: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }
  readonly capabilities?: AgentTeamMemberCapabilities
}

const digestOf = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')

const unset = { kind: 'unset' } as const

/** Every policy axis projects as `unset`, never `false`/`0`: a legacy Member declared no policy, so "said nothing" must not read back as "forbade it". */
export function synthesizeProfile(member: AgentTeamLegacyProfileFacts): AgentTeamProfileRevision {
  const config: AgentTeamAgentProfileConfig = Object.freeze({
    persona: '',
    preset: member.presetId,
    model: member.model === undefined
      ? Object.freeze({ kind: 'inherit-host-default' as const })
      : Object.freeze({ kind: 'pinned' as const, ...member.model }),
    skills: Object.freeze({ kind: 'limited' as const, allow: Object.freeze([...(member.capabilities?.skills?.allow ?? [])]) }),
    tools: Object.freeze({ kind: 'limited' as const, allow: Object.freeze([...(member.capabilities?.tools?.allow ?? [])]) }),
    permissions: Object.freeze({ shell: unset, fileWrite: unset, network: unset }),
    delegation: unset,
    concurrency: Object.freeze({ maxParallelAttempts: unset }),
    budget: Object.freeze({ maxTokensPerAttempt: unset, maxAttemptsPerTask: unset }),
    memoryPolicy: Object.freeze({ autoPublish: unset, requireConfirmation: unset }),
  })
  const legacyRevisionId = `profile-revision:${digestOf({ memberId: member.memberId, config })}`
  return Object.freeze({
    revisionId: legacyRevisionId as AgentTeamProfileRevisionId,
    profileId: `profile:${member.memberId}` as AgentTeamProfileRevision['profileId'],
    version: 1,
    name: member.handle ?? '',
    config,
    origin: Object.freeze({ kind: 'adopted-legacy' as const, legacyRevisionId }),
    createdAt: '1970-01-01T00:00:00.000Z',
    createdBy: 'human' as const,
  })
}
