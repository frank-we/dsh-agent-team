/**
 * Pre-unified adoption resolution for M3b.3a: one Member's old tool facts
 * resolve into the unified authority's two collections with zero writes and
 * zero activation. Pure over its inputs — the ledger adopts the answer in one
 * operation, or the old allow and optional paths keep serving on `refused`.
 *
 * The baseline producer (ar 12628) hands over already-verified exact facts:
 * grant fields, the exact `ToolDefinition` object it resolved at the preset
 * lease scope, and the digest it proved — never a raw scope key. The lease key
 * stays inside the producer's call and never outlives it, so this module does
 * no scope lookups of its own for the baseline; it validates each fact's
 * name/digest parity and assembles the resolution. The old-optional four
 * states (ar 12710) are the only branch vocabulary; a name is never a re-bind.
 *
 * @module @contexera/dsh-agent-team/tool-adoption-resolver
 */
import { createHash } from 'node:crypto'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ToolSourceObserver } from './tool-source-observation.ts'
import type {
  AgentTeamBaselineResolution,
  AgentTeamBaselineToolGrant,
  AgentTeamGlobalToolIdentityResolution,
  AgentTeamLegacyToolGrant,
  AgentTeamSavedToolSelection,
  AgentTeamUnifiedToolGrant,
} from './types/tool-catalog-contract.ts'
import type { AgentTeamMemberCapabilities } from './types/entities.ts'

/** One old baseline source fact the producer already verified: grant fields plus the exact object. */
export interface AgentTeamBaselineSourceFact {
  /** The row name the producer claims this fact serves. */
  readonly name: string
  /** The exact current definition the producer resolved; preset-row tools are not globally visible. */
  readonly definition: ToolDefinition
}

/** One old optional grant exactly as the pre-unified ledger decoded it. */
export type AgentTeamAdoptionLegacyGrant = AgentTeamLegacyToolGrant

/** The complete adoption answer: every durable payload field of the adoption operation, minus request identity. */
export interface AgentTeamAdoptionResolution {
  readonly baseline: AgentTeamBaselineResolution
  readonly grants: readonly AgentTeamUnifiedToolGrant[]
  readonly legacyGrants: readonly AgentTeamLegacyToolGrant[]
}

/** Everything the resolver reads; all Host-owned, none of it derived here. */
export interface AgentTeamAdoptionResolverDeps {
  /** The Member's durable capabilities snapshot; `undefined` behaves exactly like `tools: undefined`. */
  readonly capabilities?: AgentTeamMemberCapabilities | undefined
  /** The Member's saved tool selection before adoption; absent decodes as the empty legacy shape. */
  readonly savedSelection?: AgentTeamSavedToolSelection | undefined
  /**
   * The preset-scope baseline as verified exact facts, in the registry's own
   * order. `undefined` is a stated gap — the baseline refuses and the old
   * allow plus optional paths keep serving.
   */
  readonly baseline: () => readonly AgentTeamBaselineSourceFact[] | undefined
  /** The Member's required tool names (policy-reserved; Team tools plus working_directory etc.). */
  readonly requiredNames: ReadonlySet<string>
  /** The preset id the Member runs under: identity provenance, never a lookup key. */
  readonly presetId: string
  /** The preset row's stable Loader entry id, proven by the caller before adoption. */
  readonly pluginEntryId: string
  /** The global registry view: the exact object `name` resolves to right now, or `undefined`. */
  readonly globalDefinition: (name: string) => ToolDefinition | undefined
  /** The process-local registration observer, when this process installed one. */
  readonly observer: ToolSourceObserver | undefined
}

/** The declaration digest the whole ledger uses: name, description, parameters, output schema, timeoutMs. */
function declarationDigest(definition: ToolDefinition): string {
  return createHash('sha256').update(JSON.stringify({
    name: definition.name, description: definition.description, parameters: definition.parameters,
    output: definition.output.schema, timeoutMs: definition.timeoutMs,
  })).digest('hex')
}

/** How one adoption resolves one old `global` grant, by the ar 12710 four states. */
export function resolveGlobalIdentity(observer: AgentTeamAdoptionResolverDeps['observer'],
  definition: ToolDefinition | undefined): AgentTeamGlobalToolIdentityResolution {
  if (observer === undefined) return { outcome: 'observer-unavailable' }
  if (definition === undefined) return { outcome: 'registration-unobserved' }
  const record = observer.sourceOf(definition)
  if (record === undefined) return { outcome: 'registration-unobserved' }
  // A record at a preset lease scope is a preset-row registration, not a
  // global-layer one: only an unscoped record can prove a `global` identity.
  if (record.scope !== undefined) return { outcome: 'registration-unobserved' }
  if (record.entryId === undefined) return { outcome: 'entry-id-missing' }
  return { outcome: 'proven', identity: { kind: 'global', pluginEntryId: record.entryId } }
}

/**
 * Resolve one pre-unified Member into the unified authority. Zero ledger
 * writes, zero activation: the caller adopts the answer, or keeps the old
 * paths serving when the baseline refused.
 */
export function resolveAdoption(deps: AgentTeamAdoptionResolverDeps): AgentTeamAdoptionResolution {
  // --- baseline: complete or refused, never partial (ar 12710) ---
  const facts = deps.baseline()
  if (facts === undefined) {
    return { baseline: { outcome: 'refused', reason: 'baseline-unresolved' }, grants: [], legacyGrants: [] }
  }
  const baselineGrants: AgentTeamBaselineToolGrant[] = []
  const saved = deps.savedSelection
  const savedGrants = saved?.grants ?? []
  for (const fact of facts) {
    const definition = fact.definition
    // The producer's fact is the row it claims: an object whose own name
    // contradicts the claimed row, that carries no name at all, or whose name
    // the Member's old optional grants already serve — any of these poisons
    // the whole baseline. No partial grants, no guessing which rows to keep.
    if (definition.name !== fact.name || definition.name.trim() === ''
      || savedGrants.some(grant => grant.name === definition.name)) {
      return { baseline: { outcome: 'refused', reason: 'baseline-unresolved' }, grants: [], legacyGrants: [] }
    }
    // A required name never adopts a grant (the policy already carries it);
    // its presence in the real old baseline keeps the resolution complete.
    if (deps.requiredNames.has(definition.name)) continue
    // A baseline fact whose name an earlier baseline row already carries
    // would collide inside one adoption: refuse whole, first.
    if (baselineGrants.some(grant => grant.name === definition.name)) {
      return { baseline: { outcome: 'refused', reason: 'baseline-unresolved' }, grants: [], legacyGrants: [] }
    }
    baselineGrants.push({
      grantRef: `tool-grant:adopted-baseline-${fact.name}` as never,
      name: fact.name,
      declarationDigest: declarationDigest(definition),
      sourceIdentity: { kind: 'baseline', presetId: deps.presetId, pluginEntryId: deps.pluginEntryId },
    })
  }
  // --- old optional: the four states, per saved grant ---
  const grants: AgentTeamUnifiedToolGrant[] = baselineGrants
  const legacyGrants: AgentTeamLegacyToolGrant[] = []
  for (const grant of savedGrants) {
    // Required rows never adopt (ar 12710): the Member's policy already carries them.
    if (deps.requiredNames.has(grant.name)) continue
    const definition = deps.globalDefinition(grant.name)
    const resolution = resolveGlobalIdentity(deps.observer, definition)
    // A proven observation binds only the exact current object the old grant
    // itself decoded: the old declaration digest must equal the current
    // object's digest, and the observer's record must still cite the exact
    // current object. A same-name tool from a different row is a different
    // source — the old grantRef falls to legacy whole.
    if (resolution.outcome !== 'proven' || definition === undefined
      || declarationDigest(definition) !== grant.declarationDigest) {
      legacyGrants.push({ ...grant })
      continue
    }
    grants.push({ ...grant, sourceIdentity: resolution.identity })
  }
  return { baseline: { outcome: 'complete', grants: baselineGrants }, grants, legacyGrants }
}
