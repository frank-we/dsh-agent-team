import { isDeepStrictEqual } from 'node:util'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { WorkspaceExecutionKey } from '../workspace-execution-owners.ts'
import type {
  AgentTeamAgentProfileConfig, AgentTeamAgentProfileModel, AgentTeamProfileAllowList,
  AgentTeamProfileRevisionId,
} from '../types/profile.ts'
import type { AgentTeamEffectiveProfile } from '../types/effective-profile.ts'
import type { AgentTeamWorkspaceExecutionBinding } from '../types/binding.ts'
import type {
  AgentTeamProfileActual, AgentTeamProfileApplicationState, AgentTeamProfileApplyFailureCode,
  AgentTeamProfileApplications, AgentTeamProfileExecutionCapture, AgentTeamProfileFieldActual,
  AgentTeamProfileFieldName, AgentTeamProfileFieldState, AgentTeamProfilePendingReason,
} from '../types/profile-application.ts'

const FIELDS: readonly AgentTeamProfileFieldName[] = [
  'model', 'skills', 'tools', 'preset',
  'persona', 'permissions', 'concurrency', 'budget', 'memoryPolicy', 'delegation',
]

const INSTALLABLE = ['model', 'skills', 'tools', 'preset'] as const

export interface AgentTeamProfileInstallOutcome {
  readonly state: 'applied' | 'pending' | 'failed'
  readonly detail?: string
  readonly pendingReason?: AgentTeamProfilePendingReason
  readonly failureCode?: AgentTeamProfileApplyFailureCode
}

export interface AgentTeamProfileInstallContext {
  readonly key: WorkspaceExecutionKey
  readonly agent: Agent
}

export interface AgentTeamProfileInstaller {
  model(context: AgentTeamProfileInstallContext, model: AgentTeamAgentProfileModel): AgentTeamProfileInstallOutcome
  skills(context: AgentTeamProfileInstallContext, skills: AgentTeamProfileAllowList): AgentTeamProfileInstallOutcome
  tools(context: AgentTeamProfileInstallContext, tools: AgentTeamProfileAllowList): AgentTeamProfileInstallOutcome
  preset(context: AgentTeamProfileInstallContext, preset: string): AgentTeamProfileInstallOutcome
}

export interface AgentTeamProfileDesiredPort {
  desiredFor(key: WorkspaceExecutionKey): {
    readonly revisionId: AgentTeamProfileRevisionId
    readonly source: 'durable' | 'legacy-synthesis'
  }
}

interface ApplicationRecord {
  readonly key: WorkspaceExecutionKey
  readonly agent: Agent
  readonly revisionId: AgentTeamProfileRevisionId
  readonly source: 'durable' | 'legacy-synthesis'
  readonly fields: readonly AgentTeamProfileFieldActual[]
  readonly pendingReason?: AgentTeamProfilePendingReason
  readonly failure?: { readonly code: AgentTeamProfileApplyFailureCode; readonly detail: string }
}

function addressOf(key: WorkspaceExecutionKey): string {
  return `${key.memberId}\u0000${key.workspaceId}`
}

function policyConfigured(value: { readonly kind: 'unset' | 'set' } | undefined): boolean {
  return value?.kind === 'set'
}

function allowListConfigured(value: AgentTeamProfileAllowList | undefined): boolean {
  return value !== undefined && value.kind === 'limited'
}

function configuredFields(config: AgentTeamAgentProfileConfig): Set<AgentTeamProfileFieldName> {
  const configured = new Set<AgentTeamProfileFieldName>()
  if (config.model.kind !== 'inherit-host-default') configured.add('model')
  if (allowListConfigured(config.skills)) configured.add('skills')
  if (allowListConfigured(config.tools)) configured.add('tools')
  if (config.persona !== '') configured.add('persona')
  const permissions = [config.permissions.shell, config.permissions.fileWrite, config.permissions.network]
  if (permissions.some(policyConfigured)) configured.add('permissions')
  if (policyConfigured(config.delegation)) configured.add('delegation')
  if (policyConfigured(config.concurrency.maxParallelAttempts)) configured.add('concurrency')
  const budget = [config.budget.maxTokensPerAttempt, config.budget.maxAttemptsPerTask]
  if (budget.some(policyConfigured)) configured.add('budget')
  const memory = [config.memoryPolicy.autoPublish, config.memoryPolicy.requireConfirmation]
  if (memory.some(policyConfigured)) configured.add('memoryPolicy')
  configured.add('preset')
  return configured
}

function fieldsOf(
  configured: ReadonlySet<AgentTeamProfileFieldName>,
  installed: ReadonlyMap<AgentTeamProfileFieldName, AgentTeamProfileInstallOutcome>,
): readonly AgentTeamProfileFieldActual[] {
  return FIELDS.map((field) => {
    if (!configured.has(field)) return { field, state: 'unconfigured' as AgentTeamProfileFieldState }
    const outcome = installed.get(field)
    if (outcome === undefined) {
      return {
        field,
        state: 'not-enforced' as AgentTeamProfileFieldState,
        detail: 'this revision configures the field and no executor claims it yet',
      }
    }
    return outcome.detail === undefined
      ? { field, state: outcome.state }
      : { field, state: outcome.state, detail: outcome.detail }
  })
}

export function deriveApplicationVerdict(
  revisionId: AgentTeamProfileRevisionId,
  fields: readonly AgentTeamProfileFieldActual[],
  pendingReason: AgentTeamProfilePendingReason = 'awaiting-retry',
): AgentTeamProfileApplicationState {
  const failed = fields.find(entry => entry.state === 'failed')
  if (failed !== undefined) {
    return {
      kind: 'failed',
      revisionId,
      code: 'capability-apply-failed',
      detail: `'${failed.field}' did not install${failed.detail === undefined ? '' : `: ${failed.detail}`}`,
    }
  }
  const unenforced = fields.filter(entry => entry.state === 'not-enforced')
  if (unenforced.length > 0) {
    return {
      kind: 'failed',
      revisionId,
      code: 'field-not-enforced',
      detail: `configured and not enforced: ${unenforced.map(entry => entry.field).join(', ')}`,
    }
  }
  const pending = fields.find(entry => entry.state === 'pending')
  if (pending !== undefined) return { kind: 'pending', revisionId, reason: pendingReason }
  return { kind: 'applied', revisionId }
}

function pendingReasonOf(
  installed: ReadonlyMap<AgentTeamProfileFieldName, AgentTeamProfileInstallOutcome>,
): AgentTeamProfilePendingReason | undefined {
  for (const outcome of installed.values()) {
    if (outcome.state === 'pending' && outcome.pendingReason !== undefined) return outcome.pendingReason
  }
  return undefined
}

function noneLive(
  key: WorkspaceExecutionKey,
  desired: { readonly revisionId: AgentTeamProfileRevisionId; readonly source: 'durable' | 'legacy-synthesis' },
  reason: AgentTeamProfilePendingReason,
): AgentTeamProfileActual {
  return Object.freeze({
    key: Object.freeze({ memberId: key.memberId, workspaceId: key.workspaceId }),
    desired,
    application: Object.freeze({
      kind: 'pending', revisionId: desired.revisionId, reason,
    }) as AgentTeamProfileApplicationState,
    fields: Object.freeze([]) as readonly AgentTeamProfileFieldActual[],
  })
}

export class ProfileApplications implements AgentTeamProfileApplications {
  private readonly byAddress = new Map<string, ApplicationRecord>()

  constructor(
    private readonly desired: AgentTeamProfileDesiredPort,
    private readonly installer: AgentTeamProfileInstaller,
  ) {}

  async apply(
    capture: AgentTeamProfileExecutionCapture,
    effective: AgentTeamEffectiveProfile,
  ): Promise<AgentTeamProfileActual> {
    const desired = this.desired.desiredFor(capture.key)
    if (effective.kind === 'rejected') {
      return this.recordFailure(capture, desired, 'capability-apply-failed',
        `the effective Profile was rejected as '${effective.reason}', so nothing was installed`)
    }
    if (!capture.current()) {
      return this.recordFailure(capture, desired, 'capability-apply-failed',
        'the capture no longer answers for this address, so nothing was installed')
    }
    const revisionId = effective.revisionId as AgentTeamProfileRevisionId
    const configured = configuredFields(effective.config)
    const installed = new Map<AgentTeamProfileFieldName, AgentTeamProfileInstallOutcome>()
    for (const field of INSTALLABLE) {
      if (!configured.has(field)) continue
      try {
        installed.set(field, this.installOne(field, { key: capture.key, agent: capture.agent }, effective.config))
      } catch (error: unknown) {
        // An executor that throws has still produced a fact: without this record the address would keep the previous
        // revision and the page would have nothing to read after the settled signal.
        return this.recordFailure(capture, desired, 'capability-apply-failed',
          `'${field}' threw while installing: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const reason = pendingReasonOf(installed)
    const record: ApplicationRecord = {
      key: capture.key,
      agent: capture.agent,
      revisionId,
      source: desired.source,
      fields: fieldsOf(configured, installed),
      ...(reason === undefined ? {} : { pendingReason: reason }),
    }
    this.byAddress.set(addressOf(capture.key), record)
    return this.project(record)
  }

  read(key: WorkspaceExecutionKey, actualAgent: Agent | undefined): AgentTeamProfileActual {
    const desired = this.desired.desiredFor(key)
    const record = this.byAddress.get(addressOf(key))
    if (record === undefined || record.agent !== actualAgent) return noneLive(key, desired, 'no-live-execution')
    return this.project(record)
  }

  releaseExact(capture: AgentTeamProfileExecutionCapture): void {
    const address = addressOf(capture.key)
    const record = this.byAddress.get(address)
    if (record === undefined || record.agent !== capture.agent) return
    this.byAddress.delete(address)
  }

  private installOne(
    field: typeof INSTALLABLE[number],
    context: AgentTeamProfileInstallContext,
    config: AgentTeamAgentProfileConfig,
  ): AgentTeamProfileInstallOutcome {
    switch (field) {
      case 'model': return this.installer.model(context, config.model)
      case 'skills': return this.installer.skills(context, config.skills)
      case 'tools': return this.installer.tools(context, config.tools)
      case 'preset': return this.installer.preset(context, config.preset)
    }
  }

  private recordFailure(
    capture: AgentTeamProfileExecutionCapture,
    desired: { readonly revisionId: AgentTeamProfileRevisionId; readonly source: 'durable' | 'legacy-synthesis' },
    code: AgentTeamProfileApplyFailureCode,
    detail: string,
  ): AgentTeamProfileActual {
    const record: ApplicationRecord = {
      key: capture.key,
      agent: capture.agent,
      revisionId: desired.revisionId,
      source: desired.source,
      fields: Object.freeze([]) as readonly AgentTeamProfileFieldActual[],
      failure: { code, detail },
    }
    this.byAddress.set(addressOf(capture.key), record)
    return this.project(record)
  }

  private project(record: ApplicationRecord): AgentTeamProfileActual {
    const application = record.failure !== undefined
      ? Object.freeze({
        kind: 'failed' as const,
        revisionId: record.revisionId,
        code: record.failure.code,
        detail: record.failure.detail,
      })
      : deriveApplicationVerdict(record.revisionId, record.fields, record.pendingReason)
    return Object.freeze({
      key: Object.freeze({ memberId: record.key.memberId, workspaceId: record.key.workspaceId }),
      desired: Object.freeze(this.desired.desiredFor(record.key)),
      application,
      fields: record.fields,
    })
  }
}

export interface AgentTeamProfileCaptureFacts {
  readonly accepting: boolean
  readonly participation: boolean
  readonly liveAgent: Agent | undefined
  readonly bindingStillCurrent: boolean
  readonly retiring: boolean
  readonly scopeActive: boolean
}

export function captureStillAnswers(
  agent: Agent,
  facts: AgentTeamProfileCaptureFacts,
): boolean {
  return facts.accepting
    && facts.participation
    && facts.liveAgent === agent
    && facts.bindingStillCurrent
    && !facts.retiring
    && facts.scopeActive
}

export interface AgentTeamProfileCaptureSources {
  readonly key: WorkspaceExecutionKey
  readonly agent: Agent
  readonly binding: AgentTeamWorkspaceExecutionBinding
  readonly accepting: () => boolean
  readonly participation: () => boolean
  readonly liveAgent: () => Agent | undefined
  readonly bindingStillCurrent: () => boolean
  readonly retiring: () => boolean
  readonly scopeActive: () => boolean
}

export function captureFrom(sources: AgentTeamProfileCaptureSources): AgentTeamProfileExecutionCapture {
  return Object.freeze({
    key: sources.key,
    agent: sources.agent,
    binding: sources.binding,
    accepting: sources.accepting(),
    participation: sources.participation(),
    current: () => captureStillAnswers(sources.agent, {
      accepting: sources.accepting(),
      participation: sources.participation(),
      liveAgent: sources.liveAgent(),
      bindingStillCurrent: sources.bindingStillCurrent(),
      retiring: sources.retiring(),
      scopeActive: sources.scopeActive(),
    }),
  })
}

export type AgentTeamProfileDispatchAxis = 'shell' | 'fileWrite' | 'network'

export interface AgentTeamProfileCeilingFacts {
  readonly memberEnabled: boolean
  readonly participating: boolean
  readonly bindingCurrent: boolean
  readonly revoked: Readonly<Record<AgentTeamProfileDispatchAxis, boolean>>
  readonly enforceable: Readonly<Record<AgentTeamProfileDispatchAxis, boolean>>
}

export interface AgentTeamProfileDispatchRequest {
  readonly axis?: AgentTeamProfileDispatchAxis
  readonly startedBeforeCeiling: boolean
}

export type AgentTeamProfileDispatchVerdict =
  | { readonly kind: 'admitted' }
  | { readonly kind: 'denied'; readonly reason: 'revoked' | 'revocation-unenforceable' | 'authority-gone'; readonly detail: string }

export function admitDispatch(
  facts: AgentTeamProfileCeilingFacts,
  request: AgentTeamProfileDispatchRequest,
): AgentTeamProfileDispatchVerdict {
  if (request.startedBeforeCeiling) return { kind: 'admitted' }
  if (!facts.memberEnabled) {
    return { kind: 'denied', reason: 'authority-gone', detail: 'the Member is not enabled, so this address starts no new execution' }
  }
  if (!facts.participating) {
    return { kind: 'denied', reason: 'authority-gone', detail: 'the Workspace is no longer granted to this Member' }
  }
  if (!facts.bindingCurrent) {
    return { kind: 'denied', reason: 'authority-gone', detail: 'the binding moved on, so this address is not the current execution' }
  }
  const axis = request.axis
  if (axis === undefined || facts.revoked[axis] !== true) return { kind: 'admitted' }
  if (facts.enforceable[axis] !== true) {
    return { kind: 'denied', reason: 'revocation-unenforceable', detail: `'${axis}' is revoked and nothing at this address can enforce it` }
  }
  return { kind: 'denied', reason: 'revoked', detail: `'${axis}' is revoked for this address` }
}

export interface AgentTeamProfileInstallReadings {
  readonly modelSelection: (context: AgentTeamProfileInstallContext) => { readonly current: unknown } | undefined
  readonly visibleToolNames: (context: AgentTeamProfileInstallContext) => readonly string[]
  readonly memberPresetId: (memberId: AgentTeamProfileInstallContext['key']['memberId']) => string | undefined
  readonly skillSelection?: (context: AgentTeamProfileInstallContext) => readonly string[] | undefined
}

export type AgentTeamPinnedProfileModel = Extract<AgentTeamAgentProfileModel, { readonly kind: 'pinned' }>

export interface AgentTeamProfileModelWritePort {
  install(context: AgentTeamProfileInstallContext, model: AgentTeamPinnedProfileModel): void
}

export function profileInstallerFrom(
  readings: AgentTeamProfileInstallReadings,
  modelWrites?: AgentTeamProfileModelWritePort,
): AgentTeamProfileInstaller {
  return {
    model: (context, model) => {
      if (readings.modelSelection(context) === undefined) {
        return Object.freeze({ state: 'failed', detail: 'this address has no live model selection to read' })
      }
      if (model.kind === 'inherit-host-default') {
        return Object.freeze({ state: 'failed', detail: 'an inherited model is not an installed one' })
      }
      if (modelWrites === undefined) {
        return Object.freeze({
          state: 'failed',
          detail: 'this installer holds no write port, so the configured model cannot be installed on the live selection',
        })
      }
      modelWrites.install(context, model)
      return Object.freeze({ state: 'applied' })
    },
    skills: (context, skills) => {
      if (readings.skillSelection === undefined) {
        return Object.freeze({
          state: 'failed',
          detail: 'this address exposes no read surface for its mounted skill selection, so the allow list cannot be proven installed',
        })
      }
      if (skills.kind !== 'limited') {
        return Object.freeze({ state: 'failed', detail: 'an unrestricted skill set is not an installed one' })
      }
      const selected = readings.skillSelection(context)
      if (selected === undefined) {
        return Object.freeze({ state: 'failed', detail: 'this address mounts no skill selection at all' })
      }
      const configured = [...skills.allow].sort()
      return isDeepStrictEqual([...selected].sort(), configured)
        ? Object.freeze({ state: 'applied' })
        : Object.freeze({ state: 'failed', detail: 'the mounted skill selection is not the configured allow list' })
    },
    tools: (context, tools) => {
      if (tools.kind !== 'limited') {
        return Object.freeze({ state: 'failed', detail: 'an unrestricted tool set is not an installed one' })
      }
      const visible = new Set(readings.visibleToolNames(context))
      const missing = tools.allow.filter(name => !visible.has(name))
      return missing.length === 0
        ? Object.freeze({ state: 'applied' })
        : Object.freeze({ state: 'failed', detail: `these configured tools are not visible at this address: ${missing.join(', ')}` })
    },
    preset: (context, preset) => {
      const held = readings.memberPresetId(context.key.memberId)
      if (held === undefined) return Object.freeze({ state: 'failed', detail: 'the Member row is gone' })
      return held === preset
        ? Object.freeze({ state: 'applied' })
        : Object.freeze({
          state: 'pending',
          pendingReason: 'requires-generation-replacement' as const,
          detail: `this execution carries preset '${held}', so '${preset}' needs a replaced generation`,
        })
    },
  }
}
