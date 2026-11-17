/**
 * Pre-unified adoption resolution for M3b.3a: one Member's old tool facts
 * resolve into the unified authority's two collections with zero writes and
 * zero activation. Pure over its inputs — the ledger adopts the answer in one
 * operation, or the old allow and optional paths keep serving on `refused`.
 *
 * The baseline producer hands over per-row verified facts (ar 12628): each
 * `AgentTeamBaselineSourceFact` already carries its durable grant fields, the
 * exact `ToolDefinition` object it resolved at the preset lease scope, and the
 * row's proven `presetId`/`pluginEntryId` identity. This module fabricates
 * nothing: a fact missing any stable field, or contradicting its own object,
 * refuses the whole baseline — no partial grants, no minted refs, no uniform
 * identity across Loader rows. An explicit `capabilities.tools.allow` narrows
 * the baseline to its intersection with the real preset facts before any
 * grant is minted; only `undefined` takes the full set. The old-optional
 * four states (ar 12710) branch per saved grant on an exact-object proof: the
 * current global object must BE the grant's original proof object, observed
 * at a global-layer entry id, with matching digest. A name is never a re-bind.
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
  AgentTeamToolSourceIdentity,
  AgentTeamUnifiedToolGrant,
} from './types/tool-catalog-contract.ts'
import type { AgentTeamMemberCapabilities } from './types/entities.ts'

/** One baseline row the producer already verified: the durable grant fields and the exact object. */
export interface AgentTeamBaselineSourceFact extends AgentTeamBaselineToolGrant {
  /** The exact current definition the producer resolved; preset-row tools are not globally visible. */
  readonly definition: ToolDefinition
}

/** The exact runtime proof one old optional grant decoded from: presence is the only proven path. */
export interface AgentTeamLegacyGrantProof {
  /** The exact object the old grant decoded from; only this object may re-bind the grantRef. */
  readonly definition: ToolDefinition
  /** The declaration digest the old grant decoded with, cited at decode time. */
  readonly declarationDigest: string
}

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
   * The preset-scope baseline as per-row verified facts, in the registry's
   * own order. `undefined` is a stated gap — the baseline refuses and the old
   * allow plus optional paths keep serving.
   */
  readonly baseline: () => readonly AgentTeamBaselineSourceFact[] | undefined
  /** The Member's required tool names (policy-reserved; Team tools plus working_directory etc.). */
  readonly requiredNames: ReadonlySet<string>
  /** The preset id the Member runs under: every baseline fact's identity must name exactly this. */
  readonly expectedPresetId: string
  /**
   * The exact runtime proof per old optional grantRef, when the old runtime
   * still holds one. A grant without its proof can never take the proven
   * path: it falls to legacy whole.
   */
  readonly legacyProofs?: ReadonlyMap<AgentTeamLegacyToolGrant['grantRef'], AgentTeamLegacyGrantProof | undefined> | undefined
  /** The global registry view: the exact object `name` resolves to right now, or `undefined`. */
  readonly globalDefinition: (name: string) => ToolDefinition | undefined
  /** The process-local registration observer, when this process installed one. */
  readonly observer: ToolSourceObserver | undefined
}

/** How one adoption resolves one old optional grant: proven keeps the grantRef in unified; every other answer sends it to legacy whole. */
export type AgentTeamLegacyGrantAdoption =
  | { readonly outcome: 'proven'; readonly identity: Extract<AgentTeamToolSourceIdentity, { kind: 'global' }> }
  | { readonly outcome: 'proof-missing' }
  | { readonly outcome: 'object-replaced' }
  | { readonly outcome: 'observer-unavailable' }
  | { readonly outcome: 'registration-unobserved' }
  | { readonly outcome: 'entry-id-missing' }

/** Whether one old optional grant's exact runtime proof still binds: the current object must BE the proof's object. */
export function resolveLegacyGrant(observer: AgentTeamAdoptionResolverDeps['observer'],
  proof: AgentTeamLegacyGrantProof | undefined, current: ToolDefinition | undefined): AgentTeamLegacyGrantAdoption {
  if (proof === undefined) return { outcome: 'proof-missing' }
  // Exact object identity first: a same-name same-declaration replacement is
  // a different source, whatever its digest says.
  if (current !== proof.definition) return { outcome: 'object-replaced' }
  if (observer === undefined) return { outcome: 'observer-unavailable' }
  const record = observer.sourceOf(current)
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
  const saved = deps.savedSelection
  const savedGrants = saved?.grants ?? []
  // An explicit allow narrows the baseline to its intersection with the real
  // preset facts; `undefined` (absent capability intent) takes the full set.
  // The filter runs before any grant is minted: a name the user did not allow
  // never enters the unified authority through adoption.
  const allow = deps.capabilities?.tools?.allow
  const allowed = allow === undefined ? undefined : new Set(allow)
  const baselineGrants: AgentTeamBaselineToolGrant[] = []
  for (const fact of facts) {
    // The producer's fact is already verified: this module mints nothing. A
    // fact whose object contradicts its cited digest, whose object carries a
    // different name, or that lacks the proven identity refuses the whole
    // baseline — no partial grants, no guessing which rows to keep.
    // ar 12710's four conditions are CONJUNCTIVE, never a subset: the row
    // name matches the object's own name, the identity names THIS Member's
    // preset with a stable entry id, and the cited digest equals the exact
    // object's real digest. Any miss refuses the whole baseline.
    if (fact.definition.name !== fact.name || fact.definition.name.trim() === ''
      || fact.sourceIdentity.kind !== 'baseline'
      || fact.sourceIdentity.presetId !== deps.expectedPresetId
      || fact.sourceIdentity.presetId.trim() === ''
      || fact.sourceIdentity.pluginEntryId.trim() === ''
      || fact.declarationDigest.trim() === ''
      || fact.declarationDigest !== declarationDigestOf(fact.definition)) {
      return { baseline: { outcome: 'refused', reason: 'baseline-unresolved' }, grants: [], legacyGrants: [] }
    }
    // A required name never adopts a grant (the policy already carries it);
    // its presence in the real old baseline keeps the resolution complete.
    if (deps.requiredNames.has(fact.name)) continue
    // The allow intersection drops the row silently here: the Member's own
    // capability intent excludes it, so adoption neither grants nor refuses it.
    if (allowed !== undefined && !allowed.has(fact.name)) continue
    // A baseline row colliding with the Member's old optional grants would
    // duplicate a name inside one adoption: refuse whole, first.
    if (savedGrants.some(grant => grant.name === fact.name)) {
      return { baseline: { outcome: 'refused', reason: 'baseline-unresolved' }, grants: [], legacyGrants: [] }
    }
    if (baselineGrants.some(grant => grant.name === fact.name)) {
      return { baseline: { outcome: 'refused', reason: 'baseline-unresolved' }, grants: [], legacyGrants: [] }
    }
    baselineGrants.push({
      grantRef: fact.grantRef, name: fact.name, declarationDigest: fact.declarationDigest,
      sourceIdentity: fact.sourceIdentity,
      ...(fact.sourceEvidence === undefined ? {} : { sourceEvidence: fact.sourceEvidence }),
    })
  }
  // --- old optional: the four states, per saved grant ---
  const grants: AgentTeamUnifiedToolGrant[] = baselineGrants
  const legacyGrants: AgentTeamLegacyToolGrant[] = []
  for (const grant of savedGrants) {
    // Required rows never adopt (ar 12710): the policy already carries them.
    if (deps.requiredNames.has(grant.name)) continue
    const current = deps.globalDefinition(grant.name)
    const proof = deps.legacyProofs?.get(grant.grantRef)
    const resolution = resolveLegacyGrant(deps.observer, proof, current)
    // The saved grant's decoded digest must still equal the exact current
    // object's real digest: an object-identical but digest-drifted grant is a
    // stale proof and falls to legacy with the same grantRef.
    const digestCurrent = resolution.outcome === 'proven' && current !== undefined
      && declarationDigestOf(current) === grant.declarationDigest
      && proof !== undefined && proof.declarationDigest === grant.declarationDigest
    if (resolution.outcome !== 'proven' || !digestCurrent) {
      // The input grantRef survives whole into legacyGrants — zero calling
      // authority, exactly the decoded row, never re-bound by name.
      legacyGrants.push({ ...grant })
      continue
    }
    grants.push({ ...grant, sourceIdentity: resolution.identity })
  }
  return { baseline: { outcome: 'complete', grants: baselineGrants }, grants, legacyGrants }
}

/** The declaration digest a fact's exact object really hashes to right now. */
export function declarationDigestOf(definition: ToolDefinition): string {
  return createHash('sha256').update(JSON.stringify({
    name: definition.name, description: definition.description, parameters: definition.parameters,
    output: definition.output.schema, timeoutMs: definition.timeoutMs,
  })).digest('hex')
}

export type { AgentTeamGlobalToolIdentityResolution }
