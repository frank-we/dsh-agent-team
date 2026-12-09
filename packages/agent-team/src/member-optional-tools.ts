import { randomUUID, createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { createScope, type Scope, type ScopeKey } from '@deepseek-ai/dsh-scope'
import type { AgentTeamToolChoiceResolution } from './ledger.ts'
import { observerFor } from './tool-source-observation.ts'
import type { AgentTeamLegacyGrantProof } from './tool-adoption-resolver.ts'
import { ToolSourceRetirementError } from './tool-source-pool.ts'
import type { WorkspaceExecutionKey } from './workspace-execution-owners.ts'
import type { AgentTeamPresetBaselineFacts } from './preset-baseline-facts.ts'
import type { AgentTeamToolSourceGenerationId, PoolToolCandidate, PoolToolLease, ToolSourcePool } from './tool-source-pool.ts'
import type {
  AgentTeamAgentMember,
  AgentTeamBaselineToolGrant,
  AgentTeamMemberId,
  AgentTeamMemberToolOptionsContract,
  AgentTeamMemberToolOptionsResult,
  AgentTeamSavedUnavailableToolOption,
  AgentTeamSavedToolSelection,
  AgentTeamToolCandidateRef,
  AgentTeamToolCatalogOption,
  AgentTeamToolCatalogRevision,
  AgentTeamCorruptUnavailableToolOption,
  AgentTeamLegacyToolOption,
  AgentTeamToolChoice,
  AgentTeamToolEffective,
  AgentTeamToolGrant,
  AgentTeamToolGrantRef,
  AgentTeamLegacyToolGrant,
  AgentTeamToolSelectionToken,
  AgentTeamToolSelectionVersion,
  AgentTeamToolOption,
  AgentTeamToolSourceIdentity,
  AgentTeamUnifiedToolGrant,
  AgentTeamToolSelectionIntent,
  AgentTeamToolSelectionRejection,
} from './types.ts'

interface DefinitionSnapshot {
  readonly definition: ToolDefinition
  readonly digest: string
  readonly callbacks: readonly unknown[]
}
interface SourceProof extends DefinitionSnapshot {
  readonly memberId: AgentTeamMemberId
  readonly token: AgentTeamToolSelectionToken
  /** Pool generation: currentness is the published generation, not the registry. */
  readonly generationId?: AgentTeamToolSourceGenerationId
  readonly candidate?: PoolToolCandidate
  /** Baseline fact: object lives at the preset lease scope, so the producer decides currentness. */
  readonly baselineFact?: AgentTeamBaselineToolGrant
  readonly baselineScope?: ScopeKey
  valid: boolean
}
interface Binding {
  readonly grant: AgentTeamToolGrant
  readonly proof: SourceProof
  readonly wrapper: ToolDefinition
}

/** One live source object's published ref, held while that exact object is still served. */
interface HeldCandidateRef {
  readonly ref: AgentTeamToolCandidateRef
  readonly definition: ToolDefinition
}

/** One proven current source fact, before this read decides how its same-name group projects. */
interface ProvenCandidate {
  readonly name: string
  readonly definition: ToolDefinition
  readonly digest: string
  readonly identity: AgentTeamToolSourceIdentity
  readonly candidateRef: AgentTeamToolCandidateRef
  /** Absent only for a branch-A taken name: still a current observation, never a token. */
  readonly proof?: SourceProof
  readonly baselineFact?: AgentTeamBaselineToolGrant
}

/** `blocked` is the only place the two refusal classes differ; only the unblocked branch carries a token. */
type CandidateFact = ProvenCandidate & (
  | { readonly blocked: 'duplicate-name' }
  | { readonly blocked: 'definition-conflict' }
  | { readonly blocked?: undefined; readonly token: AgentTeamToolSelectionToken })

/** Partition a same-name group into classes the user cannot tell apart: distinguishable iff `sourceIdentity` or `description` differs. `digest` never decides — a difference only it could see was never a choice. */
function indistinguishableClasses(facts: readonly ProvenCandidate[]): ProvenCandidate[][] {
  const classes: ProvenCandidate[][] = []
  for (const fact of facts) {
    const peers = classes.find(group => group[0]!.definition.description === fact.definition.description
      && isDeepStrictEqual(group[0]!.identity, fact.identity))
    if (peers === undefined) classes.push([fact])
    else peers.push(fact)
  }
  return classes
}

/** Per-Member live snapshot registry: the one read a submission may answer against, keyed by revision. */
interface CatalogSnapshotRecord extends AgentTeamToolCatalogSnapshot {
  readonly memberId: AgentTeamMemberId
  readonly minted: ReadonlySet<AgentTeamToolSelectionToken>
  /** The producer facts this read accepted, in token order; restore answers from exactly these. */
  readonly baseline: readonly BaselineFact[]
  readonly baselineScope?: ScopeKey
}
function isDefaultFactOf(fact: CandidateFact, defaults: ReadonlySet<string> | undefined): boolean {
  if (fact.blocked !== undefined || fact.identity.kind !== 'baseline') return false
  return defaults === undefined || defaults.has(fact.name)
}

const addressOf = (key: WorkspaceExecutionKey): string => `${key.memberId}\u0000${key.workspaceId}`

export const DECLARED_DEFAULT_TOOLS: readonly string[] = [
  'read', 'write', 'edit', 'glob', 'grep',
  'todo_write',
]

export interface MemberToolExecutionOwner {
  readonly key: WorkspaceExecutionKey
  readonly agent: Agent
  current(): boolean
}

interface Mount {
  readonly key: WorkspaceExecutionKey
  readonly agent: Agent
  readonly owner: MemberToolExecutionOwner
  scope: Scope
  readonly bindings: ReadonlyMap<string, Binding>
  leases: Map<string, PoolToolLease>
  readonly version: AgentTeamToolSelectionVersion
  readonly flights: Set<Promise<unknown>>
  active: boolean
}

/** Baseline resolution: exact object + stable entry id per fact. `undefined` is a stated gap. */
type BaselineSourceProducer = (member: AgentTeamAgentMember) => readonly (AgentTeamBaselineToolGrant & {
  /** The exact current definition the producer resolved; preset-row tools are not globally visible. */
  readonly definition: ToolDefinition
})[] | undefined

/** Host-owned runtime dependencies; durable intent remains in the ledger. */
export interface MemberOptionalToolsDeps {
  readonly ctx: Context
  readonly member: (id: AgentTeamMemberId) => AgentTeamAgentMember | undefined
  readonly agent: (key: WorkspaceExecutionKey) => Agent | undefined
  readonly executionOwner: (key: WorkspaceExecutionKey) => MemberToolExecutionOwner | undefined
  readonly accepting: () => boolean
  readonly forbidden: (id: AgentTeamMemberId) => ReadonlySet<string>
  readonly declaredDefaults?: (member: AgentTeamAgentMember) => ReadonlySet<string> | undefined
  readonly changed: (id: AgentTeamMemberId) => void
  /** The Host-owned source pool; `undefined` keeps the assembler on the global registry only. */
  readonly pool?: () => ToolSourcePool | undefined
  readonly baseline?: BaselineSourceProducer
  readonly baselineAtScope?: (member: AgentTeamAgentMember, scope: ScopeKey) => ReturnType<BaselineSourceProducer>
}

/** One complete frozen read: the revision a submission returns plus the exact credentials it may spend. */
export interface AgentTeamToolCatalogSnapshot {
  readonly revision: AgentTeamToolCatalogRevision
  /** Every current token minted by this read, with the source fact it names. */
  readonly tokens: ReadonlyMap<AgentTeamToolSelectionToken, AgentTeamUnifiedToolGrant>
  /** The complete `baselineDefault:true` token set of this read; restore-default must return it exactly. */
  readonly baselineTokens: readonly AgentTeamToolSelectionToken[]
  readonly contract: AgentTeamMemberToolOptionsContract
}

/** The producer facts one frozen read captured, for the restore answer's exact identity. */
interface BaselineFact extends AgentTeamBaselineToolGrant {
  readonly token: AgentTeamToolSelectionToken
  /** The exact object the producer resolved for this fact; the restore re-check compares it against the producer's current one. */
  readonly definition: ToolDefinition
}

/** Why one complete options read cannot resolve an intent; every rejection writes nothing, and a resolver refusal is an ordinary submission rejection. */
export type AgentTeamToolIntentRejection = Extract<AgentTeamToolSelectionRejection, 'invalid-request' | 'selection-expired' | 'tool-conflict'>

function snapshot(definition: ToolDefinition): DefinitionSnapshot {
  const digest = createHash('sha256').update(JSON.stringify({
    name: definition.name, description: definition.description, parameters: definition.parameters,
    output: definition.output.schema, timeoutMs: definition.timeoutMs,
  })).digest('hex')
  return { definition, digest, callbacks: [definition.execute, definition.output, definition.output.render,
    definition.output.presentationMeta, definition.projectContent, definition.finalizeContent,
    definition.isConcurrencySafe, definition.presentCall, definition.presentResult] }
}

/** Whether a proof-table key names one candidate source object (not the legacy name-keyed surface). */
function isCandidateKey(key: string): boolean {
  return key.startsWith('baseline-tool:') || key.startsWith('global-tool:') || key.startsWith('pool-tool:')
}

/** The proof-table key of one baseline fact: its durable grant names exactly one source object. */
function baselineCandidateKey(grantRef: AgentTeamToolGrantRef): string {
  return `baseline-tool:${grantRef}`
}

/** The proof-table key of one observed global registration: entry id + name. */
function globalCandidateKey(entryId: string, name: string): string {
  return `global-tool:${entryId}:${name}`
}

/** Explicit global-tool grants, their exact runtime proofs, and Agent-owned wrappers. */
export class MemberOptionalTools {
  private readonly selections = new Map<AgentTeamMemberId, Map<string, SourceProof>>()
  /** Per-Member `candidateRef` table, replaced by each read's exact live set (§3.5). */
  private readonly candidateRefs = new Map<AgentTeamMemberId, Map<string, HeldCandidateRef>>()
  private readonly snapshots = new Map<AgentTeamToolCatalogRevision, CatalogSnapshotRecord>()
  private readonly grants = new Map<AgentTeamToolGrantRef, SourceProof>()
  private readonly pendingGrants = new Map<symbol, readonly { readonly grant: AgentTeamToolGrant; readonly proof: SourceProof }[]>()
  private readonly mounts = new Map<string, Mount>()
  private readonly failures = new Map<string, { readonly key: WorkspaceExecutionKey; readonly detail: string }>()
  private readonly unknown = new Set<string>()
  private readonly jobs = new Map<string, Promise<void>>()
  private readonly requested = new Map<string, MemberToolExecutionOwner>()
  private readonly ownedScopes = new Map<string, Set<Scope>>()
  private readonly addresses = new Map<string, WorkspaceExecutionKey>()
  private readonly stop = new AbortController()
  private readonly stopped = Promise.withResolvers<void>()

  constructor(private readonly deps: MemberOptionalToolsDeps) {
    deps.ctx.on('tools/change', () => { this.recheckSources() })
  }

  adoptBaselineFacts(memberId: AgentTeamMemberId, baseline: AgentTeamPresetBaselineFacts): void {
    if (baseline.outcome !== 'complete') return
    const retained = new Map(this.deps.member(memberId)?.toolSelection?.grants.map(grant => [grant.grantRef, grant]))
    const rows = this.selections.get(memberId) ?? new Map<string, SourceProof>()
    this.selections.set(memberId, rows)
    for (const fact of baseline.facts) {
      const grant = retained.get(fact.grantRef)
      if (grant === undefined || grant.name !== fact.name || grant.declarationDigest !== fact.declarationDigest
        || !isDeepStrictEqual(grant.sourceIdentity, fact.sourceIdentity)) continue
      const proof = { ...snapshot(fact.definition), memberId, token: randomUUID() as AgentTeamToolSelectionToken,
        baselineFact: fact, baselineScope: baseline.scope, valid: true }
      // Keyed by candidate identity, not name: a name slot would overwrite one of two sources.
      rows.set(baselineCandidateKey(fact.grantRef), proof)
      this.grants.set(fact.grantRef, proof)
    }
  }

  private sourceCurrent(proof: SourceProof): boolean {
    if (!proof.valid) return false
    // A baseline fact's object lives at the preset lease scope, invisible to
    // the global registry view: currentness is the producer still resolving
    // this exact object with the same digest — never the global lookup.
    if (proof.baselineFact !== undefined) {
      const current = proof.baselineScope === undefined
        ? this.deps.baseline?.({ memberId: proof.memberId } as AgentTeamAgentMember)
          ?.find(grant => grant.grantRef === proof.baselineFact!.grantRef)?.definition
        : this.deps.ctx.tools.get(proof.definition.name, proof.baselineScope)
      if (current !== proof.definition) { proof.valid = false; return false }
      const now = snapshot(current)
      if (now.digest !== proof.digest) { proof.valid = false; return false }
      return true
    }
    // A pool proof must still be the current generation's exact object; a
    // retired generation invalidates every proof minted from it immediately.
    let current: ToolDefinition | undefined
    if (proof.generationId === undefined) current = this.deps.ctx.tools.get(proof.definition.name)
    else if (proof.candidate !== undefined) current = proof.candidate.current() ? proof.candidate.definition : undefined
    else {
      const generation = this.deps.pool?.()?.current()
      current = generation?.generationId === proof.generationId ? generation.definitions.get(proof.definition.name) : undefined
    }
    if (current !== proof.definition) { proof.valid = false; return false }
    const now = snapshot(current)
    if (now.digest !== proof.digest || !now.callbacks.every((value, index) => value === proof.callbacks[index])) {
      proof.valid = false
      return false
    }
    return true
  }

  private recheckSources(): void {
    const changed = new Set<AgentTeamMemberId>()
    for (const proof of new Set([...this.grants.values(), ...[...this.selections.values()].flatMap(rows => [...rows.values()]),
      ...[...this.pendingGrants.values()].flatMap(rows => rows.map(entry => entry.proof))])) {
      if (proof.valid && !this.sourceCurrent(proof)) changed.add(proof.memberId)
    }
    for (const id of changed) this.reportChanged(id)
  }

  /** Pre-contract read: collapses by name on purpose, so it emits no same-name pair and keeps name-keyed proof slots. */
  options(member: AgentTeamAgentMember, forbidden: ReadonlySet<string>): AgentTeamMemberToolOptionsResult {
    this.recheckSources()
    const rows = this.selections.get(member.memberId) ?? new Map<string, SourceProof>()
    this.selections.set(member.memberId, rows)
    const options: AgentTeamToolOption[] = this.deps.ctx.tools.schemas().filter(schema => !forbidden.has(schema.name)).map(schema => {
      const definition = this.deps.ctx.tools.get(schema.name)!
      let proof = rows.get(schema.name)
      if (proof === undefined || !this.sourceCurrent(proof)) {
        proof = { ...snapshot(definition), memberId: member.memberId, token: randomUUID() as AgentTeamToolSelectionToken, valid: true }
        rows.set(schema.name, proof)
      }
      return { name: schema.name, description: schema.description, source: 'unknown' as const, verification: 'unverified' as const,
        availability: { kind: 'available' as const, token: proof.token } }
    })
    // Pool tools join the same directory; a name collision leaves the global
    // tool as the only offered object, and baseline-conflicting names stay unoffered.
    for (const candidate of this.deps.pool?.()?.candidates() ?? []) {
      const name = candidate.definition.name
      if (options.some(option => option.name === name) || forbidden.has(name)) continue
      let proof = rows.get(name)
      if (proof === undefined || !this.sourceCurrent(proof) || proof.candidate !== candidate) {
        proof = { ...snapshot(candidate.definition), memberId: member.memberId, token: randomUUID() as AgentTeamToolSelectionToken, valid: true,
          generationId: candidate.generationId, candidate }
        rows.set(name, proof)
      }
      options.push({ name, description: candidate.definition.description, source: 'unknown', verification: 'unverified',
        availability: { kind: 'available', token: proof.token } })
    }
    const saved = member.toolSelection ?? { version: 0 as AgentTeamToolSelectionVersion, grants: [] }
    for (const grant of saved.grants) if (!options.some(option => option.name === grant.name)) {
      options.push({ name: grant.name, description: '', source: 'unknown', verification: 'unverified',
        availability: { kind: 'unavailable', reason: forbidden.has(grant.name) ? 'conflict' : 'definition-missing' } })
    }
    const key = this.originKeyOf(member)
    const address = this.track(key)
    const agent = this.deps.agent(key)
    const mount = this.mounts.get(address)
    const effective = agent === undefined ? { kind: 'no-live-session' as const }
      : this.unknown.has(address) ? { kind: 'unknown' as const }
        : { kind: 'known' as const, grants: [...(mount?.active && mount.agent === agent ? mount.bindings.values() : [])]
          .filter(binding => this.bindingCurrent(key, mount!, binding)).map(binding => binding.grant) }
    const failure = this.failureOf(member.memberId)
    const confirmation = saved.grants.some(grant => {
      const proof = this.grants.get(grant.grantRef)
      return proof === undefined || !this.sourceCurrent(proof)
    })
    // `applied` claims the saved set is the surface in force, so it needs the same per-binding proof `effective`
    // uses: a wrapper replaced or shadowed inside the Agent scope leaves the intent applied in name only.
    const mounted = mount !== undefined && mount.active && mount.agent === agent && mount.version === saved.version
      && saved.grants.every(grant => {
        const binding = mount.bindings.get(grant.name)
        return binding !== undefined && binding.grant.grantRef === grant.grantRef && this.bindingCurrent(key, mount, binding)
      })
    const application = failure !== undefined ? { kind: 'failed' as const, detail: failure }
      : confirmation ? { kind: 'confirmation-required' as const }
        : agent !== undefined && (saved.grants.length === 0 && mount === undefined || mounted) ? { kind: 'applied' as const }
          : { kind: 'pending' as const }
    return { saved, options, effective, application }
  }

  /**
   * Project the next-contract catalog from real runtime and source facts. Only a
   * current pool candidate, or a global registration the observer saw with an
   * exact object and a Loader entry id, may carry a token.
   *
   * Two facts sharing one name are *not* one unusable row: a carried name is
   * `duplicate-name` (unchanged), two merely shared names are `selectable` if
   * `sourceIdentity` or `description` differs, else `incompatible` under
   * `definition-conflict` — never `duplicate-name`, which would print "the name
   * is taken" about a name offered twice. Proofs are keyed by ref (§3.4): bucketed
   * by name a later source overwrites an earlier one, so the first row's token
   * would resolve to the *other* row's definition.
   */
  catalog(member: AgentTeamAgentMember, forbidden: ReadonlySet<string>,
    scopedBaseline?: BaselineSourceProducer, scope?: ScopeKey): AgentTeamMemberToolOptionsContract {
    this.recheckSources()
    const rows = this.selections.get(member.memberId) ?? new Map<string, SourceProof>()
    this.selections.set(member.memberId, rows)
    const options: AgentTeamToolCatalogOption[] = []
    for (const name of forbidden) {
      options.push({ kind: 'required', name, description: this.deps.ctx.tools.get(name)?.description ?? '' })
    }
    const proven: ProvenCandidate[] = []
    const observer = observerFor()
    // This read's exact live ref set becomes the next read's reuse table.
    const heldRefs = this.candidateRefs.get(member.memberId) ?? new Map<string, HeldCandidateRef>()
    const liveRefs = new Map<string, HeldCandidateRef>()
    // The Host's baseline producer is the only identity source for `baseline`
    // rows: its absence is a stated gap, never a minted identity or a guessed
    // default. Baseline facts join the candidate set like pool/global rows so
    // the saved-grant link and the restore set share one exactness rule.
    const baselineFacts = (scopedBaseline ?? this.deps.baseline)?.(member)
    for (const grant of baselineFacts ?? []) {
      const name = grant.name
      // The producer cites the exact object it resolved; the registry's global
      // view may not serve a preset-row tool, so the producer's own object is
      // the fact, checked against its cited digest.
      const definition = grant.definition
      if (definition === undefined || definition.name !== name
        || snapshot(definition).digest !== grant.declarationDigest) continue
      // The `required` row above already speaks for a name this Member must carry.
      if (forbidden.has(name)) continue
      // Not registry-current: sourceCurrent re-asks the producer.
      const baselineScope = this.grants.get(grant.grantRef)?.baselineScope ?? scope
      const key = baselineCandidateKey(grant.grantRef)
      const candidateRef = this.stableCandidateRef(heldRefs, liveRefs, key, definition, 'baseline-tool')
      const proof = { ...this.reuseOrMint(rows, member.memberId, definition, undefined, key),
        baselineFact: grant, ...(baselineScope === undefined ? {} : { baselineScope }) }
      proof.valid = true
      rows.set(key, proof)
      proven.push({ name, definition, digest: proof.digest, identity: grant.sourceIdentity, candidateRef, proof,
        baselineFact: grant })
    }
    for (const schema of this.deps.ctx.tools.schemas()) {
      if (forbidden.has(schema.name)) continue
      const definition = this.deps.ctx.tools.get(schema.name)!
      const record = observer?.sourceOf(definition)
      if (record === undefined || record.scope !== undefined || record.entryId === undefined) continue
      const key = globalCandidateKey(record.entryId, schema.name)
      const candidateRef = this.stableCandidateRef(heldRefs, liveRefs, key, definition, 'global-tool')
      const proof = this.reuseOrMint(rows, member.memberId, definition, undefined, key)
      proven.push({ name: schema.name, definition, digest: proof.digest,
        identity: { kind: 'global', pluginEntryId: record.entryId }, candidateRef, proof })
    }
    for (const candidate of this.deps.pool?.()?.candidates() ?? []) {
      const name = candidate.definition.name
      // A retired generation's candidate is not a source fact any more.
      if (!candidate.current()) continue
      const key = `pool-tool:${candidate.candidateRef}`
      // The pool's own ref: a generation admits one row per name, so it is per-row
      // unique and it still changes when the generation swaps (§3.5).
      const candidateRef = this.stableCandidateRef(heldRefs, liveRefs, key, candidate.definition, 'pool-tool',
        () => candidate.candidateRef)
      const takenName = forbidden.has(name)
      // Branch A mints nothing: the `required` row already speaks for this name.
      if (takenName) {
        proven.push({ name, definition: candidate.definition, digest: snapshot(candidate.definition).digest,
          identity: candidate.sourceIdentity, candidateRef })
        continue
      }
      const proof = this.reuseOrMint(rows, member.memberId, candidate.definition, candidate, key)
      proven.push({ name, definition: candidate.definition, digest: proof.digest, identity: candidate.sourceIdentity,
        candidateRef, proof })
    }
    // Branch A answers `duplicate-name` on its own; the rest split by what the user can tell apart.
    const conflicts = new Set<ProvenCandidate>()
    const groups = new Map<string, ProvenCandidate[]>()
    for (const fact of proven) {
      if (fact.proof === undefined) continue
      const group = groups.get(fact.name) ?? []
      group.push(fact)
      groups.set(fact.name, group)
    }
    for (const group of groups.values()) {
      for (const peers of indistinguishableClasses(group)) {
        if (peers.length === 1) continue
        for (const fact of peers) conflicts.add(fact)
      }
    }
    const candidates: CandidateFact[] = proven.flatMap((fact): CandidateFact[] => {
      if (fact.proof === undefined) return [{ ...fact, blocked: 'duplicate-name' as const }]
      if (conflicts.has(fact)) return [{ ...fact, blocked: 'definition-conflict' as const }]
      return [{ ...fact, token: fact.proof.token }]
    })
    this.candidateRefs.set(member.memberId, liveRefs)
    // Drop next-credential slots of sources no longer live: their keys are
    // unreachable, and one per retired generation would live forever. The legacy
    // `options` read's name-keyed slots are not candidate keys and stay.
    for (const key of [...rows.keys()]) if (isCandidateKey(key) && !liveRefs.has(key)) rows.delete(key)
    // Restore answers with exactly the baseline facts this read could offer.
    const declaredDefaults = this.deps.declaredDefaults?.(member)
    const baselineAccepted: BaselineFact[] = candidates
      .filter((fact): fact is CandidateFact & { blocked?: undefined } => fact.blocked === undefined)
      .flatMap(fact => fact.baselineFact === undefined
        || (declaredDefaults !== undefined && !declaredDefaults.has(fact.name))
        ? [] : [{ ...fact.baselineFact, token: fact.token, definition: fact.definition }])
    const saved = member.toolSelection ?? { version: 0 as AgentTeamToolSelectionVersion, grants: [] }
    const linked = new Map<CandidateFact, AgentTeamToolGrantRef>()
    const unavailable: AgentTeamSavedUnavailableToolOption[] = []
    const legacy: AgentTeamLegacyToolOption[] = []
    const corrupt: AgentTeamCorruptUnavailableToolOption[] = []
    if (saved.authority === 'unified') {
      for (const grant of saved.grants) {
        const identity = (grant as { readonly sourceIdentity?: AgentTeamToolSourceIdentity }).sourceIdentity
        // A unified grant without identity is damaged history, not a legacy grant.
        if (identity === undefined) {
          corrupt.push({ kind: 'corrupt-unavailable', name: grant.name, description: '', grantRef: grant.grantRef,
            reason: 'unified-source-identity-missing' })
          continue
        }
        // A blocked fact still observes the grant's source, so it decides incompatible vs missing.
        const named = candidates.filter(fact => fact.name === grant.name && isDeepStrictEqual(fact.identity, identity))
        const exact = named.find(fact => fact.blocked === undefined && fact.digest === grant.declarationDigest)
        if (exact !== undefined) { linked.set(exact, grant.grantRef); continue }
        unavailable.push({ kind: 'saved-unavailable', name: grant.name, description: '', grantRef: grant.grantRef, sourceIdentity: identity,
          ...(grant.sourceEvidence === undefined ? {} : { sourceEvidence: grant.sourceEvidence }),
          reason: named.some(fact => fact.blocked !== undefined) ? 'source-incompatible'
            : named.length > 0 ? 'confirmation-required' : 'source-missing' })
      }
      for (const grant of saved.legacyGrants) legacy.push(this.legacyRow(grant))
    } else {
      for (const grant of saved.grants) legacy.push(this.legacyRow(grant))
    }
    for (const fact of candidates) {
      if (fact.blocked !== undefined) {
        // Different sentences on purpose: a carried name vs two rows the user cannot tell apart.
        options.push({ kind: 'incompatible', name: fact.name, description: fact.definition.description, observedSource: fact.identity,
          reason: fact.blocked === 'duplicate-name'
            ? { code: 'duplicate-name', detail: `tool '${fact.name}' duplicates a name this Member already carries` }
            : { code: 'definition-conflict',
              detail: `tool '${fact.name}' has more than one current definition and no visible difference tells them apart` } })
        continue
      }
      const ref = linked.get(fact)
      options.push({ kind: 'selectable', name: fact.name, description: fact.definition.description, sourceIdentity: fact.identity,
        candidateRef: fact.candidateRef, token: fact.token,
        baselineDefault: isDefaultFactOf(fact, declaredDefaults),
        ...(ref === undefined ? {} : { savedGrantRef: ref }) })
    }
    options.push(...unavailable, ...legacy, ...corrupt)
    const originKey = this.originKeyOf(member)
    const agent = this.deps.agent(originKey)
    const address = this.track(originKey)
    const mount = this.mounts.get(address)
    const effective: AgentTeamToolEffective = agent === undefined ? { kind: 'no-live-session' as const }
      : this.unknown.has(address) ? { kind: 'unknown' as const }
        : { kind: 'known' as const, grants: [...(mount?.active && mount.agent === agent ? mount.bindings.values() : [])]
          .filter(binding => this.bindingCurrent(mount!.key, mount!, binding)).map(binding => binding.grant) }
    const failure = this.failureOf(member.memberId)
    // Adopted legacy intent never reached the assembler, so it never asks for confirmation.
    const confirmation = saved.grants.some(grant => {
      const proof = this.grants.get(grant.grantRef)
      return proof === undefined || !this.sourceCurrent(proof)
    })
    const mounted = mount !== undefined && mount.active && mount.agent === agent && mount.version === saved.version
      && saved.grants.every(grant => {
        const binding = mount.bindings.get(grant.name)
        return binding !== undefined && binding.grant.grantRef === grant.grantRef && this.bindingCurrent(mount.key, mount, binding)
      })
    const application = failure !== undefined ? { kind: 'failed' as const, detail: failure }
      : confirmation ? { kind: 'confirmation-required' as const }
        : agent !== undefined && (saved.grants.length === 0 && mount === undefined || mounted) ? { kind: 'applied' as const }
          : { kind: 'pending' as const }
    // Freeze this read: the revision names exactly these credentials, so a
    // later submission resolves only what this read proved and minted.
    const revision = randomUUID() as AgentTeamToolCatalogRevision
    const tokens = new Map<AgentTeamToolSelectionToken, AgentTeamUnifiedToolGrant>()
    for (const fact of candidates) {
      // Baseline facts join the same token map: an ordinary replace clicking a
      // baseline token resolves exactly like any other offered source.
      if (fact.blocked !== undefined) continue
      tokens.set(fact.token, { grantRef: `tool-grant:${randomUUID()}` as AgentTeamToolGrantRef, name: fact.name,
        declarationDigest: fact.digest, sourceIdentity: fact.identity })
    }
    const baselineTokens: AgentTeamToolSelectionToken[] = candidates.flatMap(fact =>
      isDefaultFactOf(fact, declaredDefaults) && fact.blocked === undefined ? [fact.token] : [])
    const record: CatalogSnapshotRecord = { memberId: member.memberId, revision, tokens, baselineTokens,
      contract: { catalogRevision: revision, saved, effective, application, options },
      minted: new Set([...tokens.keys(), ...baselineTokens]), baseline: baselineAccepted,
      ...(scope === undefined ? {} : { baselineScope: scope }) }
    this.snapshots.set(revision, record)
    return record.contract
  }

  /** Resolve one submission against one frozen read, or a closed rejection; nothing here writes. */
  resolveSubmission(acceptance: symbol, prior: AgentTeamAgentMember, submission: {
    readonly intent: AgentTeamToolSelectionIntent
  }): import('./types/tool-selection.ts').AgentTeamUnifiedToolSelectionResolution {
    const rejection = (reason: AgentTeamToolIntentRejection):
      import('./types/tool-selection.ts').AgentTeamUnifiedToolSelectionResolution => ({ kind: 'rejected', reason })
    // A restore names its revision; a replace is answered only by the read
    // that minted every token it selects — an unknown token is a stale read.
    const snapshot = submission.intent.kind === 'restore-baseline-defaults'
      ? this.snapshots.get(submission.intent.catalogRevision)
      : [...this.snapshots.values()].find(record => {
        if (submission.intent.kind !== 'replace') return false
        return record.memberId === prior.memberId
          && submission.intent.selected.every(choice => choice.kind === 'retain' || record.minted.has(choice.token))
      })
    if (snapshot === undefined || snapshot.memberId !== prior.memberId) return rejection('invalid-request')
    if (submission.intent.kind === 'restore-baseline-defaults') {
      const producer = snapshot.baselineScope === undefined
        ? this.deps.baseline?.(prior)
        : this.deps.baselineAtScope?.(prior, snapshot.baselineScope)
      if (producer === undefined) return rejection('invalid-request')
      const tokens = submission.intent.baselineTokens
      const unique = new Set(tokens)
      // Set equality with this read's complete defaults: missing, extra or
      // duplicated tokens answer nothing and write nothing.
      if (unique.size !== tokens.length || tokens.length !== snapshot.baselineTokens.length
        || tokens.some(token => !snapshot.baselineTokens.includes(token))) return rejection('invalid-request')
      // Currentness re-check per token against THIS call's producer: a stale
      // snapshot's facts never answer — the exact object, its digest and the
      // producer's complete set must still hold right now, or nothing writes.
      const current = new Map(producer.map(grant => [grant.grantRef, grant]))
      const defaults = this.deps.declaredDefaults?.(prior)
      const expected = producer.filter(grant => defaults === undefined || defaults.has(grant.name))
      if (expected.length !== snapshot.baseline.length
        || snapshot.baseline.some(fact => {
          const now = current.get(fact.grantRef)
          return now === undefined || now.name !== fact.name || now.declarationDigest !== fact.declarationDigest
            || now.definition !== fact.definition
            || !isDeepStrictEqual(now.sourceIdentity, fact.sourceIdentity)
        })) return rejection('selection-expired')
      // Restore answers with this read's own accepted facts in token order: the
      // grantRef survives and the identity is the one the read proved.
      const grants = snapshot.baseline.map(grant => ({ grantRef: grant.grantRef, name: grant.name,
        declarationDigest: grant.declarationDigest, sourceIdentity: grant.sourceIdentity }))
      const pending: Array<{ grant: AgentTeamToolGrant; proof: SourceProof }> = []
      for (const [index, fact] of snapshot.baseline.entries()) {
        const grant = grants[index]!
        const proof = [...this.selections.get(prior.memberId)?.values() ?? []]
          .find(value => value.token === fact.token && value.definition === fact.definition)
        if (proof === undefined || !this.sourceCurrent(proof)) return rejection('selection-expired')
        pending.push({ grant, proof })
      }
      this.pendingGrants.set(acceptance, pending)
      return { kind: 'resolved', grants, legacyGrants: [] }
    }
    const grants: AgentTeamUnifiedToolGrant[] = []
    const pending: Array<{ grant: AgentTeamToolGrant; proof: SourceProof }> = []
    // Adopted legacy intent survives only when this submission names it.
    const keptLegacy: AgentTeamLegacyToolGrant[] = prior.toolSelection?.authority === 'unified'
      ? prior.toolSelection.legacyGrants.filter(grant =>
        submission.intent.kind === 'replace' && submission.intent.selected.some(choice =>
          choice.kind === 'retain' && choice.grantRef === grant.grantRef))
      : []
    for (const choice of submission.intent.kind === 'replace' ? submission.intent.selected : []) {
      if (choice.kind === 'retain') {
        const unified = prior.toolSelection?.authority === 'unified'
          ? prior.toolSelection.grants.find(value => value.grantRef === choice.grantRef)
          : undefined
        if (unified !== undefined) { grants.push(unified); continue }
        // Naming adopted legacy intent keeps exactly that row, unchanged.
        if (prior.toolSelection?.authority === 'unified'
          && prior.toolSelection.legacyGrants.some(value => value.grantRef === choice.grantRef)) continue
        return rejection('invalid-request')
      }
      const grant = snapshot.tokens.get(choice.token)
      const proof = [...this.selections.get(prior.memberId)?.values() ?? []].find(value => value.token === choice.token)
      if (grant === undefined || proof === undefined || !this.sourceCurrent(proof)) return rejection('selection-expired')
      if (this.deps.forbidden(prior.memberId).has(grant.name)) return rejection('tool-conflict')
      // The minted grant and its exact proof travel together: `settleAcceptance`
      // publishes the proof under the durable grantRef only after the ledger
      // commits, so the assembler never serves an uncommitted authority.
      pending.push({ grant, proof })
      grants.push(grant)
    }
    this.pendingGrants.set(acceptance, pending)
    return { kind: 'resolved', grants, legacyGrants: keptLegacy }
  }

  private legacyRow(grant: AgentTeamLegacyToolGrant): AgentTeamLegacyToolOption {
    return { kind: 'legacy', name: grant.name, description: '', grantRef: grant.grantRef,
      ...(grant.sourceIdentity === undefined ? {} : { sourceIdentity: grant.sourceIdentity }),
      ...(grant.sourceEvidence === undefined ? {} : { sourceEvidence: grant.sourceEvidence }) }
  }

  /** Reuse the proof for the exact same source, else mint. Keyed by candidate identity, never name (§3.4). */
  private reuseOrMint(rows: Map<string, SourceProof>, memberId: AgentTeamMemberId, definition: ToolDefinition,
    candidate: PoolToolCandidate | undefined, key: string): SourceProof {
    const existing = rows.get(key)
    if (existing !== undefined && existing.candidate === candidate && this.sourceCurrent(existing)) return existing
    const proof: SourceProof = { ...snapshot(definition), memberId, token: randomUUID() as AgentTeamToolSelectionToken, valid: true,
      ...(candidate === undefined ? {} : { generationId: candidate.generationId, candidate }) }
    rows.set(key, proof)
    return proof
  }

  /** The one `candidateRef` a live source object carries across reads (§3.5); `live` is the next reuse table. */
  private stableCandidateRef(held: ReadonlyMap<string, HeldCandidateRef>, live: Map<string, HeldCandidateRef>,
    key: string, definition: ToolDefinition, prefix: string, mint?: () => AgentTeamToolCandidateRef): AgentTeamToolCandidateRef {
    const previous = held.get(key)
    const ref = previous !== undefined && previous.definition === definition
      ? previous.ref
      : mint?.() ?? `${prefix}:${randomUUID()}` as AgentTeamToolCandidateRef
    live.set(key, { ref, definition })
    return ref
  }

  /** Resolve only this Member's exact current tokens; retained invalid grants preserve intent, not permission. */
  resolve(acceptance: symbol, member: AgentTeamAgentMember, choices: readonly AgentTeamToolChoice[]): AgentTeamToolChoiceResolution {
    const grants: AgentTeamToolGrant[] = []
    const pending: Array<{ grant: AgentTeamToolGrant; proof: SourceProof }> = []
    for (const choice of choices) {
      if (choice.kind === 'retain') {
        const grant = member.toolSelection?.grants.find(value => value.grantRef === choice.grantRef)
        if (grant === undefined) return { kind: 'rejected', reason: 'invalid-request' }
        grants.push(grant)
      } else {
        const proof = [...this.selections.get(member.memberId)?.values() ?? []].find(value => value.token === choice.token)
        if (proof === undefined || !this.sourceCurrent(proof)) return { kind: 'rejected', reason: 'selection-expired' }
        if (this.deps.forbidden(member.memberId).has(proof.definition.name)) return { kind: 'rejected', reason: 'tool-conflict' }
        const grant = { grantRef: `tool-grant:${randomUUID()}` as AgentTeamToolGrantRef, name: proof.definition.name, declarationDigest: proof.digest }
        pending.push({ grant, proof })
        grants.push(grant)
      }
    }
    this.pendingGrants.set(acceptance, pending)
    return { kind: 'resolved', grants }
  }

  /** The exact runtime proof per saved grantRef: adoption re-binds by object, never by name. */
  proofTable(memberId: AgentTeamMemberId): ReadonlyMap<AgentTeamToolGrantRef, AgentTeamLegacyGrantProof> {
    const proofs = new Map<AgentTeamToolGrantRef, AgentTeamLegacyGrantProof>()
    for (const [ref, proof] of this.grants) {
      if (proof.memberId !== memberId) continue
      proofs.set(ref, { definition: proof.definition, declarationDigest: proof.digest })
    }
    return proofs
  }

  /** Publish only this request's durable grants; failed writes cannot widen the runtime. */
  settleAcceptance(acceptance: symbol, memberId: AgentTeamMemberId): void {
    const retained = new Set(this.deps.member(memberId)?.toolSelection?.grants.map(grant => grant.grantRef))
    for (const entry of this.pendingGrants.get(acceptance) ?? []) {
      if (retained.has(entry.grant.grantRef)) this.grants.set(entry.grant.grantRef, entry.proof)
    }
    this.pendingGrants.delete(acceptance)
    const active = new Set([...this.mounts.values()].filter(mount => mount.key.memberId === memberId)
      .flatMap(mount => [...mount.bindings.values()]).map(binding => binding.grant.grantRef))
    for (const [ref, proof] of this.grants) if (proof.memberId === memberId && !retained.has(ref) && !active.has(ref)) this.grants.delete(ref)
  }

  private bindingCurrent(key: WorkspaceExecutionKey, mount: Mount, binding: Binding): boolean {
    return this.deps.accepting() && !this.stop.signal.aborted && !this.unknown.has(addressOf(key)) && mount.active
      && mount.owner.current()
      && this.deps.agent(key) === mount.agent && this.sourceCurrent(binding.proof)
      && this.deps.ctx.tools.get(binding.grant.name, mount.agent) === binding.wrapper
  }

  private originKeyOf(member: AgentTeamAgentMember): WorkspaceExecutionKey {
    return { memberId: member.memberId, workspaceId: member.workspaceId }
  }

  private track(key: WorkspaceExecutionKey): string {
    const address = addressOf(key)
    this.addresses.set(address, key)
    return address
  }

  private mountOf(memberId: AgentTeamMemberId, agent: ScopeKey): Mount | undefined {
    for (const mount of this.mounts.values()) if (mount.key.memberId === memberId && mount.agent === agent) return mount
    return undefined
  }

  private reportChanged(memberId: AgentTeamMemberId): void {
    try { this.deps.changed(memberId) }
    catch (error) { this.deps.ctx.logger.warn(`Optional tool state invalidation failed: ${error instanceof Error ? error.message : String(error)}`) }
  }

  /** The Member row's one diagnostic: the most recent address failure; nothing authorizes through it. */
  failureOf(memberId: AgentTeamMemberId): string | undefined {
    let latest: string | undefined
    for (const [address, failure] of this.failures) if (failure.key.memberId === memberId) latest = this.failures.get(address)!.detail
    return latest
  }

  selectionInstalled(memberId: AgentTeamMemberId, agent: ScopeKey): boolean {
    const mount = this.mountOf(memberId, agent)
    const version = this.deps.member(memberId)?.toolSelection?.version ?? 0 as AgentTeamToolSelectionVersion
    return mount !== undefined && mount.active && mount.version === version
  }

  /** Definitions the baseline policy explicitly admits as optional for this exact Agent. */
  definitions(memberId: AgentTeamMemberId, agent: ScopeKey): ReadonlyMap<string, ToolDefinition> {
    const mount = this.mountOf(memberId, agent)
    return new Map(mount === undefined ? [] : [...mount.bindings]
      .filter(([, binding]) => this.bindingCurrent(mount.key, mount, binding)).map(([name, binding]) => [name, binding.wrapper]))
  }

  /** Converge this address's latest intent; the captured owner decides which generation may install, never a re-read after an await. */
  schedule(owner: MemberToolExecutionOwner): void {
    if (this.stop.signal.aborted) return
    const address = this.track(owner.key)
    this.requested.set(address, owner)
    if (this.jobs.has(address)) return
    const job = (async () => {
      while (!this.stop.signal.aborted) {
        const next = this.requested.get(address)
        if (next === undefined) break
        this.requested.delete(address)
        try { await this.converge(next) }
        catch (error) {
          this.failures.delete(address)
          this.failures.set(address, { key: next.key, detail: error instanceof ToolSourceRetirementError
            ? `${error.code}: ${error.detail}`
            : error instanceof Error ? error.message : String(error) })
          this.reportChanged(next.key.memberId)
        }
      }
    })().finally(() => {
      this.jobs.delete(address)
      const pending = this.requested.get(address)
      if (pending !== undefined) this.schedule(pending)
    })
    this.jobs.set(address, job)
  }

  private async converge(owner: MemberToolExecutionOwner): Promise<void> {
    const key = owner.key
    const address = addressOf(key)
    while (!this.stop.signal.aborted) {
      const member = this.deps.member(key.memberId)
      if (member?.state !== 'enabled') return
      if (!owner.current()) return
      // Empty intent with no owned effects must not take idle away from activation's compaction work.
      if ((member.toolSelection?.grants.length ?? 0) === 0 && !this.mounts.has(address)
        && !this.ownedScopes.has(address) && !this.unknown.has(address) && !this.failures.has(address)) return
      const agent = owner.agent
      await Promise.race([agent.whenIdle(), this.stopped.promise])
      if (this.stop.signal.aborted || !owner.current()) return
      if (agent.status !== 'idle') continue
      let task: Promise<void>
      try {
        task = agent.runMaintenance(async signal => {
          if (signal.aborted || this.stop.signal.aborted || !owner.current()) return
          const latest = this.deps.member(key.memberId)
          if (latest === undefined || latest.state !== 'enabled') return
          await this.install(owner, latest)
        })
      } catch { continue }
      await task
      if (this.stop.signal.aborted || !owner.current()) return
      const latest = this.deps.member(key.memberId)
      const mount = this.mounts.get(address)
      if (latest === undefined) return
      if (mount !== undefined && mount.version === (latest.toolSelection?.version ?? 0)) return
    }
  }

  private createOwnedScope(key: WorkspaceExecutionKey, agent: Agent): Scope {
    const address = this.track(key)
    const scope = createScope(agent.ctx, agent)
    const scopes = this.ownedScopes.get(address) ?? new Set<Scope>()
    scopes.add(scope)
    this.ownedScopes.set(address, scopes)
    return scope
  }

  private async disposeOwnedScope(address: string, scope: Scope): Promise<void> {
    await scope.dispose()
    const scopes = this.ownedScopes.get(address)
    scopes?.delete(scope)
    if (scopes?.size === 0) this.ownedScopes.delete(address)
  }

  private retain(proof: SourceProof): PoolToolLease | undefined {
    if (proof.generationId === undefined) return undefined
    const candidate = proof.candidate
    if (candidate === undefined) throw new Error(`Pool tool '${proof.definition.name}' has no retaining candidate`)
    return candidate.retain()
  }

  private async releaseLeases(leases: Map<string, PoolToolLease>): Promise<void> {
    for (const lease of [...leases.values()]) await lease[Symbol.asyncDispose]()
    leases.clear()
  }

  private async install(owner: MemberToolExecutionOwner, member: AgentTeamAgentMember): Promise<void> {
    const key = owner.key
    const memberId = key.memberId
    const address = this.track(key)
    const agent = owner.agent
    const previous = this.mounts.get(address)
    const version = member.toolSelection?.version ?? 0 as AgentTeamToolSelectionVersion
    const prepared: Array<{ grant: AgentTeamToolGrant; proof: SourceProof }> = []
    for (const grant of member.toolSelection?.grants ?? []) {
      const proof = this.grants.get(grant.grantRef)
      if (proof === undefined || !this.sourceCurrent(proof)) continue
      if (this.deps.forbidden(memberId).has(grant.name)) throw new Error(`Optional tool conflicts with baseline: ${grant.name}`)
      prepared.push({ grant, proof })
    }
    if (previous?.active && previous.agent === agent && previous.version === version && previous.owner.current()
      && isDeepStrictEqual([...previous.bindings.values()].map(value => value.grant), prepared.map(value => value.grant))) return
    const leases = new Map<string, PoolToolLease>()
    try {
      for (const { grant, proof } of prepared) {
        const lease = this.retain(proof)
        if (lease !== undefined) leases.set(grant.name, lease)
      }
    } catch (error) {
      await this.releaseLeases(leases)
      throw error
    }
    if (previous !== undefined) {
      previous.active = false
      try {
        await Promise.allSettled([...previous.flights])
        await this.disposeOwnedScope(address, previous.scope)
        await this.releaseLeases(previous.leases)
      } catch (error) {
        await this.releaseLeases(leases)
        this.unknown.add(address)
        throw error
      }
    }
    if (this.stop.signal.aborted || !owner.current()) {
      await this.releaseLeases(leases)
      return
    }
    const scope = this.createOwnedScope(key, agent)
    const bindings = new Map<string, Binding>()
    const candidate: Mount = { key, agent, owner, scope, bindings, leases, version, flights: new Set(), active: false }
    try {
      for (const { grant, proof } of prepared) {
        const original = proof.definition
        const body = original.execute
        const wrapper: ToolDefinition = { ...original,
          execute: (args, exec) => {
            if (exec.agent !== agent || !this.bindingCurrent(key, candidate, bindings.get(grant.name)!)) {
              throw new Error(`Optional tool authorization is no longer valid: ${grant.name}`)
            }
            const started = body.call(original, args, exec)
            candidate.flights.add(started)
            void started.then(() => candidate.flights.delete(started), () => candidate.flights.delete(started))
            return started
          },
          ...(original.projectContent === undefined ? {} : { projectContent: original.projectContent.bind(original) }),
          ...(original.finalizeContent === undefined ? {} : { finalizeContent: original.finalizeContent.bind(original) }),
          ...(original.isConcurrencySafe === undefined ? {} : { isConcurrencySafe: original.isConcurrencySafe.bind(original) }),
          ...(original.presentCall === undefined ? {} : { presentCall: original.presentCall.bind(original) }),
          ...(original.presentResult === undefined ? {} : { presentResult: original.presentResult.bind(original) }),
        }
        bindings.set(grant.name, { grant, proof, wrapper })
        scope.ctx.tools.register(wrapper)
      }
      candidate.active = true
      this.mounts.set(address, candidate)
      this.unknown.delete(address)
      this.failures.delete(address)
      for (const binding of bindings.values()) if (!this.bindingCurrent(key, candidate, binding)) throw new Error(`Optional tool installation could not be verified: ${binding.grant.name}`)
      this.reportChanged(memberId)
    } catch (error) {
      candidate.active = false
      try {
        await this.disposeOwnedScope(address, scope)
        await this.releaseLeases(leases)
        if (previous !== undefined && !this.stop.signal.aborted && previous.owner.current()) {
          const restored = new Map<string, PoolToolLease>()
          try {
            for (const binding of previous.bindings.values()) {
              const lease = this.retain(binding.proof)
              if (lease !== undefined) restored.set(binding.grant.name, lease)
            }
          } catch (unretainable) {
            await this.releaseLeases(restored)
            throw unretainable
          }
          previous.leases = restored
          previous.scope = this.createOwnedScope(key, agent)
          for (const binding of previous.bindings.values()) previous.scope.ctx.tools.register(binding.wrapper)
          previous.active = true
          this.mounts.set(address, previous)
          this.unknown.delete(address)
          for (const binding of previous.bindings.values()) {
            if (!this.bindingCurrent(key, previous, binding)) throw new Error(`Previous optional-tool effects could not be restored: ${binding.grant.name}`)
          }
        } else {
          this.mounts.delete(address)
        }
      } catch (restoration) {
        if (previous !== undefined) previous.active = false
        this.unknown.add(address)
        throw new AggregateError([error, restoration], 'Optional tool application and restoration failed')
      }
      throw error
    }
  }

  /** Remove only this exact generation's wrappers: a successor under the same address is a different Agent, so a late release answers `false`. */
  async releaseExact(owner: MemberToolExecutionOwner): Promise<boolean> {
    const address = addressOf(owner.key)
    const mount = this.mounts.get(address)
    if (mount === undefined || mount.agent !== owner.agent) return false
    await this.dropAddress(address, mount)
    return true
  }

  async releaseMember(memberId: AgentTeamMemberId): Promise<void> {
    for (const [address, key] of [...this.addresses]) {
      if (key.memberId !== memberId) continue
      await this.dropAddress(address, this.mounts.get(address))
    }
    if (this.deps.member(memberId)?.state === 'inactive') {
      this.selections.delete(memberId)
      for (const [ref, proof] of this.grants) if (proof.memberId === memberId) this.grants.delete(ref)
    }
  }

  private async dropAddress(address: string, mount: Mount | undefined): Promise<void> {
    if (mount !== undefined) {
      mount.active = false
      await Promise.allSettled([...mount.flights])
    }
    for (const scope of [...this.ownedScopes.get(address) ?? []]) await this.disposeOwnedScope(address, scope)
    // Leases go after the wrappers: the last release may drop a retired generation.
    if (mount !== undefined) await this.releaseLeases(mount.leases)
    this.mounts.delete(address)
    this.unknown.delete(address)
    this.failures.delete(address)
    this.addresses.delete(address)
  }

  /** Stop new optional calls and cancel idle waits before Host teardown drains Agents. */
  close(): void {
    this.stop.abort()
    this.stopped.resolve()
  }

  /** Drain accepted application tasks and release every Team-owned optional registration. */
  async dispose(): Promise<void> {
    this.close()
    await Promise.all(this.jobs.values())
    const members = new Set([...this.addresses.values()].map(key => key.memberId))
    for (const memberId of members) await this.releaseMember(memberId)
    this.requested.clear()
    this.grants.clear()
    this.pendingGrants.clear()
    this.selections.clear()
    this.failures.clear()
    this.addresses.clear()
  }
}
