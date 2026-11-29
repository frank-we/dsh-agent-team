import { isDeepStrictEqual } from 'node:util'
import type {
  AgentTeamAgentProfileConfig,
  AgentTeamAgentProfileConfigDiff,
  AgentTeamAgentProfileConfigInput,
  AgentTeamAgentProfileModel,
  AgentTeamProfileAllowList,
  AgentTeamProfilePermissionValue,
  AgentTeamProfilePolicyValue,
} from '../types/profile.ts'

export class AgentTeamProfileConfigError extends Error {
  constructor(readonly field: string) {
    super(`Agent Profile config is not valid: ${field}`)
    this.name = 'AgentTeamProfileConfigError'
  }
}

type Policy = AgentTeamProfilePolicyValue<unknown>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const readPolicy = (value: unknown, field: string): Policy => {
  if (!isRecord(value)) throw new AgentTeamProfileConfigError(field)
  if (value.kind === 'unset') return { kind: 'unset' }
  if (value.kind === 'set' && 'value' in value) return { kind: 'set', value: value.value }
  throw new AgentTeamProfileConfigError(field)
}

const readPermission = (value: unknown, field: string): AgentTeamProfilePermissionValue => {
  const policy = readPolicy(value, field)
  if (policy.kind === 'unset') return { kind: 'unset' }
  if (policy.value === 'granted' || policy.value === 'revoked') return { kind: 'set', value: policy.value }
  throw new AgentTeamProfileConfigError(field)
}

const normalizeAllow = (list: readonly string[], field: string): AgentTeamProfileAllowList => {
  if (!Array.isArray(list)) throw new AgentTeamProfileConfigError(field)
  for (const name of list) if (typeof name !== 'string') throw new AgentTeamProfileConfigError(field)
  return { kind: 'limited', allow: [...new Set(list)].sort((left, right) => {
    const a = [...left]
    const b = [...right]
    for (let index = 0; index < Math.min(a.length, b.length); index++) {
      const delta = a[index]!.codePointAt(0)! - b[index]!.codePointAt(0)!
      if (delta !== 0) return delta
    }
    return a.length - b.length
  }) }
}

const normalizeModel = (input: AgentTeamAgentProfileConfigInput['model']): AgentTeamAgentProfileModel => {
  if (input === undefined) return { kind: 'inherit-host-default' }
  if (!isRecord(input)) throw new AgentTeamProfileConfigError('model')
  if (typeof input.provider !== 'string' || typeof input.model !== 'string') throw new AgentTeamProfileConfigError('model')
  return {
    kind: 'pinned', provider: input.provider, model: input.model,
    ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
  }
}

export function normalizeConfig(input: AgentTeamAgentProfileConfigInput): AgentTeamAgentProfileConfig {
  if (!isRecord(input)) throw new AgentTeamProfileConfigError('config')
  if (typeof input.persona !== 'string') throw new AgentTeamProfileConfigError('persona')
  if (typeof input.preset !== 'string') throw new AgentTeamProfileConfigError('preset')
  if (!isRecord(input.permissions)) throw new AgentTeamProfileConfigError('permissions')
  if (!isRecord(input.concurrency)) throw new AgentTeamProfileConfigError('concurrency')
  if (!isRecord(input.budget)) throw new AgentTeamProfileConfigError('budget')
  if (!isRecord(input.memoryPolicy)) throw new AgentTeamProfileConfigError('memoryPolicy')
  return Object.freeze({
    persona: input.persona,
    preset: input.preset,
    model: Object.freeze(normalizeModel(input.model)),
    skills: Object.freeze(input.skills === undefined ? { kind: 'unrestricted' as const } : normalizeAllow(input.skills, 'skills')),
    tools: Object.freeze(input.tools === undefined ? { kind: 'unrestricted' as const } : normalizeAllow(input.tools, 'tools')),
    permissions: Object.freeze({
      shell: Object.freeze(readPermission(input.permissions.shell, 'permissions.shell')),
      fileWrite: Object.freeze(readPermission(input.permissions.fileWrite, 'permissions.fileWrite')),
      network: Object.freeze(readPermission(input.permissions.network, 'permissions.network')),
    }),
    delegation: Object.freeze(readPolicy(input.delegation, 'delegation') as AgentTeamProfilePolicyValue<string>),
    concurrency: Object.freeze({
      maxParallelAttempts: Object.freeze(readPolicy(input.concurrency.maxParallelAttempts, 'concurrency.maxParallelAttempts') as AgentTeamProfilePolicyValue<number>),
    }),
    budget: Object.freeze({
      maxTokensPerAttempt: Object.freeze(readPolicy(input.budget.maxTokensPerAttempt, 'budget.maxTokensPerAttempt') as AgentTeamProfilePolicyValue<number>),
      maxAttemptsPerTask: Object.freeze(readPolicy(input.budget.maxAttemptsPerTask, 'budget.maxAttemptsPerTask') as AgentTeamProfilePolicyValue<number>),
    }),
    memoryPolicy: Object.freeze({
      autoPublish: Object.freeze(readPolicy(input.memoryPolicy.autoPublish, 'memoryPolicy.autoPublish') as AgentTeamProfilePolicyValue<boolean>),
      requireConfirmation: Object.freeze(readPolicy(input.memoryPolicy.requireConfirmation, 'memoryPolicy.requireConfirmation') as AgentTeamProfilePolicyValue<boolean>),
    }),
  })
}

export function applyDiff(
  source: AgentTeamAgentProfileConfig,
  diff: AgentTeamAgentProfileConfigDiff,
): AgentTeamAgentProfileConfig {
  const over = <T>(given: T | undefined, inherited: T): T => given === undefined ? inherited : given
  return Object.freeze({
    persona: over(diff.persona, source.persona),
    preset: over(diff.preset, source.preset),
    model: over(diff.model, source.model),
    skills: over(diff.skills, source.skills),
    tools: over(diff.tools, source.tools),
    permissions: Object.freeze({
      shell: over(diff.permissions?.shell, source.permissions.shell),
      fileWrite: over(diff.permissions?.fileWrite, source.permissions.fileWrite),
      network: over(diff.permissions?.network, source.permissions.network),
    }),
    delegation: over(diff.delegation, source.delegation),
    concurrency: Object.freeze({
      maxParallelAttempts: over(diff.concurrency?.maxParallelAttempts, source.concurrency.maxParallelAttempts),
    }),
    budget: Object.freeze({
      maxTokensPerAttempt: over(diff.budget?.maxTokensPerAttempt, source.budget.maxTokensPerAttempt),
      maxAttemptsPerTask: over(diff.budget?.maxAttemptsPerTask, source.budget.maxAttemptsPerTask),
    }),
    memoryPolicy: Object.freeze({
      autoPublish: over(diff.memoryPolicy?.autoPublish, source.memoryPolicy.autoPublish),
      requireConfirmation: over(diff.memoryPolicy?.requireConfirmation, source.memoryPolicy.requireConfirmation),
    }),
  })
}

export function isJsonSafe(value: unknown): boolean {
  try {
    const encoded: unknown = JSON.stringify(value)
    if (typeof encoded !== 'string') return false
    return isDeepStrictEqual(JSON.parse(encoded), value)
  } catch {
    return false
  }
}
