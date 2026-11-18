import { createHash } from 'node:crypto'
import type { AgentTeamMemberCapabilities, AgentTeamMemberId } from '../types/entities.ts'
import type { AgentTeamProfileConfig, AgentTeamProfileRevision } from '../types/profile.ts'

export interface AgentTeamLegacyProfileFacts {
  readonly memberId: AgentTeamMemberId
  readonly presetId: string
  readonly model?: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }
  readonly capabilities?: AgentTeamMemberCapabilities
}

const digestOf = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')

export function synthesizeProfile(member: AgentTeamLegacyProfileFacts): AgentTeamProfileRevision {
  const config: AgentTeamProfileConfig = Object.freeze({
    persona: '',
    preset: member.presetId,
    ...(member.model === undefined ? {} : { model: Object.freeze({ ...member.model }) }),
    skills: Object.freeze([...(member.capabilities?.skills?.allow ?? [])]),
    tools: Object.freeze([...(member.capabilities?.tools?.allow ?? [])]),
    permissions: Object.freeze({ shell: false, fileWrite: false, network: false }),
    concurrency: Object.freeze({ maxParallelAttempts: 1 }),
    budget: Object.freeze({ maxTokensPerAttempt: 0, maxAttemptsPerTask: 1 }),
    memoryPolicy: Object.freeze({ autoPublish: false, requireConfirmation: true }),
  })
  return Object.freeze({
    revisionId: `profile-revision:${digestOf({ memberId: member.memberId, config })}`,
    profileId: `profile:${member.memberId}`,
    version: 1,
    config,
    createdAt: '1970-01-01T00:00:00.000Z',
    createdBy: 'human' as const,
  })
}
