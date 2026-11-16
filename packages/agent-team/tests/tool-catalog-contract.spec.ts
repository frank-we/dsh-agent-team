import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { defineTool } from '@deepseek-ai/dsh-tools'
import * as ToolTodo from '@deepseek-ai/dsh-tool-todo'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import AgentTeam from '../src/index.ts'
import { ToolSourcePool, type ToolSourceRow } from '../src/tool-source-pool.ts'
import type {
  AgentTeamLegacyToolGrant,
  AgentTeamLegacyToolSelection,
  AgentTeamMemberToolOptionsContract,
  AgentTeamMemberToolSelectionSubmission,
  AgentTeamToolCandidateRef,
  AgentTeamToolCapabilityWriteRefusal,
  AgentTeamBaselineResolution,
  AgentTeamGlobalToolIdentityResolution,
  AgentTeamToolCatalogChangeResult,
  AgentTeamToolCatalogChangeScope,
  AgentTeamToolCatalogOption,
  AgentTeamToolCatalogRevision,
  AgentTeamToolGrantRef,
  AgentTeamSavedUnavailableReason,
  AgentTeamToolSelectionIntent,
  AgentTeamToolSelectionToken,
  AgentTeamToolSelectionVersion,
  AgentTeamToolSourceEvidence,
  AgentTeamToolSourceIdentity,
  AgentTeamUnifiedToolGrant,
  AgentTeamUnifiedToolSelection,
} from '../src/types.ts'
import type { AgentTeamMemberId, AgentTeamRequestId } from '../src/types.ts'
import type { PoolToolCandidate, PoolToolLease } from '../src/tool-source-pool.ts'

const candidateRef = (value: string): AgentTeamToolCandidateRef => value as AgentTeamToolCandidateRef
const catalogRevision = (value: string): AgentTeamToolCatalogRevision => value as AgentTeamToolCatalogRevision
const grantRef = (value: string): AgentTeamToolGrantRef => value as AgentTeamToolGrantRef
const memberId = (value: string): AgentTeamMemberId => value as AgentTeamMemberId
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId
const token = (value: string): AgentTeamToolSelectionToken => value as AgentTeamToolSelectionToken
const selectionVersion = (value: number): AgentTeamToolSelectionVersion => value as AgentTeamToolSelectionVersion

/** Identity provenance frozen by C0: baseline and pool keys are stable, global comes only from an observer. */
const baselineIdentity: AgentTeamToolSourceIdentity = { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'entry-bash' }
const globalIdentity: AgentTeamToolSourceIdentity = { kind: 'global', pluginEntryId: 'entry-timer' }
const poolIdentity: AgentTeamToolSourceIdentity = { kind: 'pool', rowId: 'official-tool-todo' }
const knownEvidence: AgentTeamToolSourceEvidence = { pluginName: 'dsh-core', pluginVersion: '0.2.1' }

const unifiedGrant = (grantRefValue: string, name: string, digest: string, identity: AgentTeamToolSourceIdentity, evidence?: AgentTeamToolSourceEvidence): AgentTeamUnifiedToolGrant => {
  const grant: AgentTeamUnifiedToolGrant = { grantRef: grantRef(grantRefValue), name, declarationDigest: digest, sourceIdentity: identity }
  if (evidence !== undefined) return { ...grant, sourceEvidence: evidence }
  return grant
}

const identityLessLegacy: AgentTeamLegacyToolGrant = { grantRef: grantRef('tool-grant:lost'), name: 'lost_tool', declarationDigest: 'd'.repeat(64) }

/** One unified selection carrying all three identities plus an unverifiable adopted intent. */
const unified: AgentTeamUnifiedToolSelection = {
  authority: 'unified',
  version: selectionVersion(3),
  grants: [
    unifiedGrant('tool-grant:1', 'bash', 'a'.repeat(64), baselineIdentity, knownEvidence),
    unifiedGrant('tool-grant:2', 'timer_agent', 'b'.repeat(64), globalIdentity),
    unifiedGrant('tool-grant:3', 'todo_write', 'c'.repeat(64), poolIdentity),
  ],
  legacyGrants: [identityLessLegacy],
}

const legacySelection: AgentTeamLegacyToolSelection = {
  version: selectionVersion(1),
  grants: [{ grantRef: grantRef('tool-grant:old'), name: 'old_probe', declarationDigest: 'e'.repeat(64), sourceEvidence: { pluginName: 'legacy' } }],
}

/** A definition exactly as a shipped tool declares it; the candidate fixture consumes the real shape. */
const todoDefinition: ToolDefinition = defineTool({
  name: 'todo_write', description: 'A contract fixture definition', parameters: {},
  output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
  execute: async () => 'done',
})

const lease: PoolToolLease = {
  definition: todoDefinition,
  current: () => true,
  [Symbol.asyncDispose]: async () => {},
}

const candidate: PoolToolCandidate = {
  candidateRef: candidateRef('candidate:todo'),
  generationId: 'generation:1' as PoolToolCandidate['generationId'],
  sourceIdentity: { kind: 'pool', rowId: 'official-tool-todo' },
  definition: todoDefinition,
  current: () => true,
  retain: () => lease,
}
void candidate

const optionFixture: AgentTeamToolCatalogOption[] = [
  { kind: 'required', name: 'bash', description: 'Always carried', sourceIdentity: baselineIdentity, sourceEvidence: knownEvidence },
  { kind: 'selectable', name: 'todo_write', description: 'A pool candidate', sourceIdentity: poolIdentity,
    candidateRef: candidateRef('candidate:todo'), token: token('token:todo'), baselineDefault: true, savedGrantRef: grantRef('tool-grant:3') },
  { kind: 'selectable', name: 'timer_agent', description: 'Evidence unknown, still selectable', sourceIdentity: globalIdentity,
    candidateRef: candidateRef('candidate:timer'), token: token('token:timer'), baselineDefault: false },
  { kind: 'incompatible', name: 'heavy_probe', description: 'Observed but unusable', observedSource: globalIdentity,
    reason: { code: 'required-service-missing', detail: 'observed global registration entry-timer runs no tool-only surface' } },
  { kind: 'legacy', name: 'lost_tool', description: 'Adopted intent', grantRef: grantRef('tool-grant:lost') },
  { kind: 'saved-unavailable', name: 'old_probe', description: 'Saved but gone', grantRef: grantRef('tool-grant:old'),
    sourceIdentity: baselineIdentity, reason: 'source-missing' satisfies AgentTeamSavedUnavailableReason },
  { kind: 'corrupt-unavailable', name: 'damaged_grant', description: 'Damaged history', grantRef: grantRef('tool-grant:broken'), reason: 'unified-source-identity-missing' },
]

const optionsResult: AgentTeamMemberToolOptionsContract = {
  catalogRevision: catalogRevision('catalog:r1'),
  saved: unified,
  effective: { kind: 'unknown' },
  application: { kind: 'pending' },
  options: optionFixture,
}

/** Producer-side exhaustiveness: every class renders through its own narrowing, no fallback branch. */
function describeOption(option: AgentTeamToolCatalogOption): string {
  switch (option.kind) {
    case 'required': return `required:${option.name}`
    case 'selectable': return `selectable:${option.name}:${option.baselineDefault}`
    case 'incompatible': return `incompatible:${option.reason.code}`
    case 'legacy': return `legacy:${option.grantRef}`
    case 'saved-unavailable': return `saved-unavailable:${option.reason}`
    case 'corrupt-unavailable': return `corrupt-unavailable:${option.grantRef}`
  }
}

/** Only a narrowed `selectable` row carries a grant token. */
function tokenOf(option: AgentTeamToolCatalogOption): AgentTeamToolSelectionToken | undefined {
  if (option.kind === 'selectable') return option.token
  return undefined
}

const replaceIntent: AgentTeamToolSelectionIntent = { kind: 'replace', selected: [{ kind: 'grant', token: token('token:todo') }] }
const restoreIntent: AgentTeamToolSelectionIntent = {
  kind: 'restore-baseline-defaults',
  catalogRevision: optionsResult.catalogRevision,
  baselineTokens: optionFixture.flatMap(option => option.kind === 'selectable' && option.baselineDefault ? [option.token] : []),
}

const submission: AgentTeamMemberToolSelectionSubmission = {
  requestId: requestId('request:tools-1'),
  memberId: memberId('member:tools'),
  expectedSelectionVersion: selectionVersion(3),
  intent: replaceIntent,
}

const capabilityWriteRefusal: AgentTeamToolCapabilityWriteRefusal = 'tool-selection-required'
const catalogScope: AgentTeamToolCatalogChangeScope = { kind: 'tool-catalog' }
const catalogChange: AgentTeamToolCatalogChangeResult = { kind: 'tool-catalog', toolCatalogEpoch: 4 }

/** Every global-identity resolution outcome the adoption resolver can report, exhaustively. */
const globalResolutions: AgentTeamGlobalToolIdentityResolution[] = [
  { outcome: 'proven', identity: { kind: 'global', pluginEntryId: 'entry-timer' } },
  { outcome: 'observer-unavailable' },
  { outcome: 'registration-unobserved' },
  { outcome: 'entry-id-missing' },
]

const baselineComplete: AgentTeamBaselineResolution = {
  outcome: 'complete',
  grants: [
    { grantRef: grantRef('tool-grant:1'), name: 'bash', declarationDigest: 'a'.repeat(64), sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'entry-bash' } },
    { grantRef: grantRef('tool-grant:4'), name: 'old_baseline_probe', declarationDigest: 'f'.repeat(64), sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'entry-legacy' }, sourceEvidence: { pluginName: 'dsh-core' } },
  ],
}
const baselineResolutions: AgentTeamBaselineResolution[] = [baselineComplete, { outcome: 'refused', reason: 'baseline-unresolved' }]

/** A proven global resolution is the only one that may carry an identity into unified `grants`. */
function resolvedGlobalGrant(resolution: AgentTeamGlobalToolIdentityResolution): AgentTeamUnifiedToolGrant | undefined {
  if (resolution.outcome !== 'proven') return undefined
  return unifiedGrant('tool-grant:2', 'timer_agent', 'b'.repeat(64), resolution.identity)
}

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

/** The real Loader composition with an owning fiber, but without a `loader` inject declaration. */
async function bootWithoutLoaderInject(): Promise<ToolSourcePool> {
  const ctx = new Context()
  contexts.push(ctx)
  ctx.baseUrl = import.meta.url
  await ctx.plugin(Loader)
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (specifier !== '@deepseek-ai/dsh-tool-todo') throw new Error(`unexpected Loader import: ${specifier}`)
      return ToolTodo
    },
  } as unknown as NonNullable<typeof ctx.loader.internal>
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const owner = await ctx.plugin({ name: 'tool-catalog-owner-unverified', inject: ['tools'], apply() {} })
  return new ToolSourcePool({ ctx: owner.ctx })
}

const todoRow = (): ToolSourceRow => ({ id: 'official-tool-todo', name: '@deepseek-ai/dsh-tool-todo', config: { allowParallelInProgress: false } })

describe('C0 tool catalog contract', () => {
  it('freezes the durable double-collection selection and the assembler binding input', () => {
    expect(unified.authority).toBe('unified')
    expect(unified.legacyGrants).toEqual([identityLessLegacy])
    expect(legacySelection.authority).toBeUndefined()
    // The assembler binds only current unified grants; the same identity-less grant stays legal as legacy intent.
    const binding = { grants: unified.grants }
    expect(binding.grants.map(grant => grant.sourceIdentity.kind)).toEqual(['baseline', 'global', 'pool'])
    expect(identityLessLegacy.sourceIdentity).toBeUndefined()
  })

  it('renders every option class through one exhaustive discriminated switch', () => {
    const rendered = optionFixture.map(describeOption)
    expect(rendered).toEqual([
      'required:bash',
      'selectable:todo_write:true',
      'selectable:timer_agent:false',
      'incompatible:required-service-missing',
      'legacy:tool-grant:lost',
      'saved-unavailable:source-missing',
      'corrupt-unavailable:tool-grant:broken',
    ])
    expect(new Set(optionFixture.map(option => option.kind)).size).toBe(6)
    expect(optionsResult.options).toHaveLength(7)
    // Only selectable rows can answer with a token.
    expect(optionFixture.filter(option => tokenOf(option) !== undefined).map(option => option.name)).toEqual(['todo_write', 'timer_agent'])
  })

  it('freezes the submit intents: replace without revision, restore-default with revision and the full baseline set', () => {
    expect(replaceIntent.kind).toBe('replace')
    expect(restoreIntent.kind).toBe('restore-baseline-defaults')
    expect(restoreIntent.catalogRevision).toBe(optionsResult.catalogRevision)
    expect(restoreIntent.baselineTokens).toEqual([token('token:todo')])
    expect(submission.intent).toBe(replaceIntent)
    expect(capabilityWriteRefusal).toBe('tool-selection-required')
    expect(catalogScope).toEqual({ kind: 'tool-catalog' })
    expect(catalogChange).toEqual({ kind: 'tool-catalog', toolCatalogEpoch: 4 })
    expect(globalResolutions.map(resolution => resolution.outcome)).toEqual(['proven', 'observer-unavailable', 'registration-unobserved', 'entry-id-missing'])
    expect(globalResolutions.filter(resolution => resolvedGlobalGrant(resolution) !== undefined)).toHaveLength(1)
    // The fixture actually reads complete grants: only baseline identities may ride an adoption.
    const complete = baselineResolutions[0]!
    expect(complete.outcome).toBe('complete')
    if (complete.outcome !== 'complete') throw new Error('fixture shape')
    expect(complete.grants.map(grant => grant.sourceIdentity.presetId)).toEqual(['team-member', 'team-member'])
    expect(complete.grants.map(grant => grant.sourceIdentity.kind)).toEqual(['baseline', 'baseline'])
    expect(complete.grants.map(grant => grant.name)).toEqual(['bash', 'old_baseline_probe'])
    // An empty complete set is a fully resolved "no manageable baseline", not a failure.
    expect(({ outcome: 'complete', grants: [] }) as AgentTeamBaselineResolution).toEqual({ outcome: 'complete', grants: [] })
    expect(baselineResolutions[1]).toEqual({ outcome: 'refused', reason: 'baseline-unresolved' })
    // Negative shapes stay compile-only: an identity-less grant cannot enter unified `grants`, the same
    // object is legal inside `legacyGrants`, and a saved-unavailable row cannot drop its identity. The
    // exhaustive producer above is the compile proof for the union itself.
    expect(identityLessLegacy.name).toBe('lost_tool')
    expect(tokenOf(optionFixture[3]!)).toBeUndefined()
  })

  it('declares the loader inject on the Host row', () => {
    expect(AgentTeam.inject).toContain('loader')
    expect(AgentTeam.inject).toContain('tools')
  })

  it('refuses to compose when the owning fiber does not declare the loader inject', async () => {
    const pool = await bootWithoutLoaderInject()
    const error = await pool.prepare([todoRow()]).then(() => undefined, (reason: unknown) => reason)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain('loader')
    expect((error as Error).message).toContain('without inject')
  })
})

// Compile-only negative fixtures: each `@ts-expect-error` marks a shape the contract forbids.

// An identity-less grant must not enter unified `grants`.
const badUnifiedGrants: AgentTeamUnifiedToolGrant[] = [
  // @ts-expect-error -- a unified grant requires its stable source identity
  identityLessLegacy,
]
void badUnifiedGrants

// The same object is legal inside `legacyGrants`.
const adoptedLegacy: AgentTeamLegacyToolGrant[] = [identityLessLegacy]
void adoptedLegacy

// The assembler binding input cannot receive legacy grants.
const badBinding = { grants: unified.legacyGrants }
// @ts-expect-error -- adopted legacy intent is never callable and never reaches the assembler
const binding: { grants: AgentTeamUnifiedToolGrant[] } = badBinding
void binding

// A saved-unavailable row must carry the saved technical identity.
// @ts-expect-error -- only a valid unified grant can project this row, so identity is mandatory
const badSavedUnavailable: AgentTeamToolCatalogOption = {
  kind: 'saved-unavailable', name: 'old_probe', description: 'Saved but gone', grantRef: grantRef('tool-grant:old'),
  reason: 'source-missing',
}
void badSavedUnavailable

// Non-selectable rows cannot carry a grant token.
const badLegacyToken: AgentTeamToolCatalogOption = {
  kind: 'legacy', name: 'lost_tool', description: 'Adopted intent', grantRef: grantRef('tool-grant:lost'),
  // @ts-expect-error -- `legacy` rows retain or remove only; they never mint a token
  token: token('token:lost'),
}
void badLegacyToken

const badIncompatibleToken: AgentTeamToolCatalogOption = {
  kind: 'incompatible', name: 'heavy_probe', description: 'Observed but unusable', observedSource: globalIdentity,
  reason: { code: 'not-tool-only', detail: 'observed registration exposes no tool surface' },
  // @ts-expect-error -- an incompatible row is a Host observation, never a token carrier
  token: token('token:bad'),
}
void badIncompatibleToken

const badIncompatibleUnknown: AgentTeamToolCatalogOption = {
  kind: 'incompatible', name: 'heavy_probe', description: 'Observed but unusable',
  // @ts-expect-error -- `incompatible` requires a currently observed identity; unknown attribution is not one
  observedSource: { kind: 'unknown' },
  reason: { code: 'not-tool-only', detail: 'observed registration exposes no tool surface' },
}
void badIncompatibleUnknown

// @ts-expect-error -- an evidence object with no proven fact matches neither union member; omit the field instead
const badEvidence: AgentTeamToolSourceEvidence = {}
void badEvidence

// An unverifiable resolution outcome carries no identity field at all.
// @ts-expect-error -- only `proven` may carry a global identity; the three unverifiable outcomes yield legacy grants
const badUnverified: AgentTeamGlobalToolIdentityResolution = { outcome: 'registration-unobserved', identity: { kind: 'global', pluginEntryId: 'entry-timer' } }
void badUnverified

// @ts-expect-error -- a refused baseline resolution returns no partial grants
const badPartialBaseline: AgentTeamBaselineResolution = { outcome: 'refused', reason: 'baseline-unresolved', grants: [grantRef('tool-grant:1')] }
void badPartialBaseline

// A pool-row grant cannot ride a baseline adoption in.
const badBaselinePool: AgentTeamBaselineResolution = {
  outcome: 'complete',
  grants: [{
    grantRef: grantRef('tool-grant:3'), name: 'todo_write', declarationDigest: 'c'.repeat(64),
    // @ts-expect-error -- `complete.grants` forces the baseline identity branch
    sourceIdentity: { kind: 'pool', rowId: 'official-tool-todo' },
  }],
}
void badBaselinePool

// Neither can a global-row grant.
const badBaselineGlobal: AgentTeamBaselineResolution = {
  outcome: 'complete',
  grants: [{
    grantRef: grantRef('tool-grant:2'), name: 'timer_agent', declarationDigest: 'b'.repeat(64),
    // @ts-expect-error -- `complete.grants` forces the baseline identity branch
    sourceIdentity: { kind: 'global', pluginEntryId: 'entry-timer' },
  }],
}
void badBaselineGlobal
void badIncompatibleUnknown

// A plain replace carries no catalogRevision; only restore-default proves the complete defaults set.
const badReplaceIntent: AgentTeamToolSelectionIntent = {
  kind: 'replace', selected: [],
  // @ts-expect-error -- ordinary `replace` defends with expectedSelectionVersion, not a catalog revision
  catalogRevision: catalogRevision('catalog:r9'),
}
void badReplaceIntent

// @ts-expect-error -- restore-default without the full baseline token set is not expressible; revision is mandatory
const badRestoreIntent: AgentTeamToolSelectionIntent = {
  kind: 'restore-baseline-defaults', baselineTokens: [token('token:todo')],
}
void badRestoreIntent
