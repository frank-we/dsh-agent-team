export type AgentTeamProfilePolicyValue<T> =
  | { readonly kind: 'unset' }
  | { readonly kind: 'set'; readonly value: T }

export type AgentTeamProfileAllowList =
  | { readonly kind: 'unrestricted' }
  | { readonly kind: 'limited'; readonly allow: readonly string[] }

export type AgentTeamAgentProfileModel =
  | { readonly kind: 'inherit-host-default' }
  | { readonly kind: 'pinned'; readonly provider: string; readonly model: string; readonly reasoningEffort?: string }

export type AgentTeamProfilePermissionValue = AgentTeamProfilePolicyValue<'granted' | 'revoked'>

export interface AgentTeamAgentProfileConfig {
  readonly persona: string
  readonly preset: string
  readonly model: AgentTeamAgentProfileModel
  readonly skills: AgentTeamProfileAllowList
  readonly tools: AgentTeamProfileAllowList
  readonly permissions: {
    readonly shell: AgentTeamProfilePermissionValue
    readonly fileWrite: AgentTeamProfilePermissionValue
    readonly network: AgentTeamProfilePermissionValue
  }
  readonly delegation: AgentTeamProfilePolicyValue<string>
  readonly concurrency: { readonly maxParallelAttempts: AgentTeamProfilePolicyValue<number> }
  readonly budget: {
    readonly maxTokensPerAttempt: AgentTeamProfilePolicyValue<number>
    readonly maxAttemptsPerTask: AgentTeamProfilePolicyValue<number>
  }
  readonly memoryPolicy: {
    readonly autoPublish: AgentTeamProfilePolicyValue<boolean>
    readonly requireConfirmation: AgentTeamProfilePolicyValue<boolean>
  }
}

export interface AgentTeamEffectiveProfileRevision {
  readonly revisionId: string
  readonly config: AgentTeamAgentProfileConfig
}

export type AgentTeamProfilePermissionAxis = 'shell' | 'fileWrite' | 'network'

export type AgentTeamProfileNarrowing = {
  readonly tools?: { readonly allow?: readonly string[] } | undefined
  readonly skills?: { readonly allow?: readonly string[] } | undefined
  readonly permissions?: Partial<Record<AgentTeamProfilePermissionAxis, 'revoked'>>
}

export interface AgentTeamEffectiveProfileInput {
  readonly revision: AgentTeamEffectiveProfileRevision
  readonly policies: {
    readonly task?: AgentTeamProfileNarrowing
    readonly project?: AgentTeamProfileNarrowing
    readonly host: AgentTeamProfileNarrowing
  }
}

export interface AgentTeamEffectiveProfileNarrowingRecord {
  readonly field: string
  readonly by: 'task' | 'project' | 'host'
  readonly detail: string
}

export type AgentTeamEffectiveProfileRejection = 'unsourced-widening' | 'invalid-config' | 'policy-conflict'

export type AgentTeamEffectiveProfile =
  | {
    readonly kind: 'resolved'
    readonly revisionId: string
    readonly config: AgentTeamAgentProfileConfig
    readonly narrowing: readonly AgentTeamEffectiveProfileNarrowingRecord[]
  }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamEffectiveProfileRejection }
