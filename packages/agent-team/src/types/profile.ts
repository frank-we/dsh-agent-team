import type { Branded } from '@deepseek-ai/dsh-brand'
import type { AgentTeamMemberId, AgentTeamRequestId } from './entities.ts'
import type { AgentTeamOperationReceipt } from './requests-results.ts'

export type AgentTeamProfileId = Branded<'AgentTeamProfileId'>
export type AgentTeamProfileRevisionId = Branded<'AgentTeamProfileRevisionId'>

export type AgentTeamProfilePolicyValue<T> =
  | { readonly kind: 'unset' }
  | { readonly kind: 'set'; readonly value: T }

export type AgentTeamProfilePermissionValue = AgentTeamProfilePolicyValue<'granted' | 'revoked'>

export type AgentTeamAgentProfileModel =
  | { readonly kind: 'inherit-host-default' }
  | { readonly kind: 'pinned'; readonly provider: string; readonly model: string; readonly reasoningEffort?: string }

export type AgentTeamProfileAllowList =
  | { readonly kind: 'unrestricted' }
  | { readonly kind: 'limited'; readonly allow: readonly string[] }

export interface AgentTeamAgentProfileConfigInput {
  readonly persona: string
  readonly preset: string
  readonly model?: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }
  readonly skills?: readonly string[]
  readonly tools?: readonly string[]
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

export interface AgentTeamAgentProfileConfigDiff {
  readonly persona?: string
  readonly preset?: string
  readonly model?: AgentTeamAgentProfileModel
  readonly skills?: AgentTeamProfileAllowList
  readonly tools?: AgentTeamProfileAllowList
  readonly permissions?: Partial<{
    readonly shell: AgentTeamProfilePermissionValue
    readonly fileWrite: AgentTeamProfilePermissionValue
    readonly network: AgentTeamProfilePermissionValue
  }>
  readonly delegation?: AgentTeamProfilePolicyValue<string>
  readonly concurrency?: Partial<{ readonly maxParallelAttempts: AgentTeamProfilePolicyValue<number> }>
  readonly budget?: Partial<{
    readonly maxTokensPerAttempt: AgentTeamProfilePolicyValue<number>
    readonly maxAttemptsPerTask: AgentTeamProfilePolicyValue<number>
  }>
  readonly memoryPolicy?: Partial<{
    readonly autoPublish: AgentTeamProfilePolicyValue<boolean>
    readonly requireConfirmation: AgentTeamProfilePolicyValue<boolean>
  }>
}

export type AgentTeamProfileOrigin =
  | { readonly kind: 'authored' }
  | { readonly kind: 'adopted-legacy'; readonly legacyRevisionId: string }
  | {
    readonly kind: 'member-local'
    readonly memberId: AgentTeamMemberId
    readonly sourceRevisionId: AgentTeamProfileRevisionId
    readonly diff: AgentTeamAgentProfileConfigDiff
  }

export interface AgentTeamAgentProfile {
  readonly profileId: AgentTeamProfileId
  readonly name: string
  readonly headRevisionId: AgentTeamProfileRevisionId
  readonly headVersion: number
  readonly createdAt: string
  readonly createdBy: 'human'
}

export interface AgentTeamProfileRevision {
  readonly revisionId: AgentTeamProfileRevisionId
  readonly profileId: AgentTeamProfileId
  readonly version: number
  readonly name: string
  readonly config: AgentTeamAgentProfileConfig
  readonly origin: AgentTeamProfileOrigin
  readonly createdAt: string
  readonly createdBy: 'human'
}

export interface AgentTeamMemberDesiredProfile {
  readonly memberId: AgentTeamMemberId
  readonly revisionId: AgentTeamProfileRevisionId
  readonly version: number
  readonly updatedAt: string
}

export interface AgentTeamInitialProfile {
  readonly profile: AgentTeamAgentProfile
  readonly revision: AgentTeamProfileRevision
  readonly desired: AgentTeamMemberDesiredProfile
  /** The model the Human chose at creation, when it was not the revision's own; the projection prefers it. */
  readonly modelOverride?: AgentTeamAgentProfileModel
}

export interface AgentTeamSubmitAgentProfileRequest {
  readonly requestId: AgentTeamRequestId
    readonly profileId?: AgentTeamProfileId
    readonly expectedVersion: number
  readonly name: string
  readonly config: AgentTeamAgentProfileConfigInput
}

export type AgentTeamAgentProfileRejection =
  | 'unauthorized' | 'host-not-ready' | 'invalid-request'
  | 'profile-unavailable' | 'preset-unavailable' | 'reserved-profile' | 'name-conflict'

export type AgentTeamSubmitAgentProfileResult =
  | { readonly kind: 'accepted'; readonly profile: AgentTeamAgentProfile; readonly revision: AgentTeamProfileRevision; readonly receipt: AgentTeamOperationReceipt }
  | { readonly kind: 'unchanged'; readonly profile: AgentTeamAgentProfile; readonly revision: AgentTeamProfileRevision }
  | { readonly kind: 'conflict'; readonly profile: AgentTeamAgentProfile; readonly headVersion: number }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamAgentProfileRejection }

export interface AgentTeamSubmitMemberProfileRequest {
  readonly requestId: AgentTeamRequestId
  readonly memberId: AgentTeamMemberId
    readonly expectedVersion: number
    readonly sourceRevisionId: AgentTeamProfileRevisionId
  readonly name?: string
  readonly diff: AgentTeamAgentProfileConfigDiff
}

export type AgentTeamMemberProfileRejection =
  | AgentTeamAgentProfileRejection
  | 'member-unavailable'
  | 'revision-unavailable'

export type AgentTeamSubmitMemberProfileResult =
  | { readonly kind: 'accepted'; readonly profile: AgentTeamAgentProfile; readonly revision: AgentTeamProfileRevision; readonly receipt: AgentTeamOperationReceipt }
  | { readonly kind: 'unchanged'; readonly profile: AgentTeamAgentProfile; readonly revision: AgentTeamProfileRevision }
  | { readonly kind: 'conflict'; readonly profile: AgentTeamAgentProfile | undefined; readonly headVersion: number }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamMemberProfileRejection }

export interface AgentTeamMemberProfileSubmission {
  readonly requestId: AgentTeamRequestId
  readonly memberId: AgentTeamMemberId
  readonly expectedVersion: number
  readonly sourceRevisionId: AgentTeamProfileRevisionId
  readonly name: string
  readonly persona: string
}

export interface AgentTeamSetMemberDesiredProfileRequest {
  readonly requestId: AgentTeamRequestId
  readonly memberId: AgentTeamMemberId
  readonly revisionId: AgentTeamProfileRevisionId
  readonly expectedDesiredVersion: number
}

export type AgentTeamMemberDesiredProfileRejection =
  | 'unauthorized' | 'host-not-ready' | 'invalid-request' | 'member-unavailable' | 'revision-unavailable'

export type AgentTeamSetMemberDesiredProfileResult =
  | { readonly kind: 'accepted'; readonly desired: AgentTeamMemberDesiredProfile; readonly receipt: AgentTeamOperationReceipt }
  | { readonly kind: 'unchanged'; readonly desired: AgentTeamMemberDesiredProfile }
  | { readonly kind: 'conflict'; readonly desired: AgentTeamMemberDesiredProfile | undefined }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamMemberDesiredProfileRejection }
