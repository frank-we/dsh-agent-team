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
  /**
   * Present only when the exact object came from a pool generation: currentness
   * is then decided by the pool's published generation, not the global registry.
   */
  readonly generationId?: AgentTeamToolSourceGenerationId
  readonly candidate?: PoolToolCandidate
  /**
   * Present only for a baseline fact: the object lives at the preset lease
   * scope, invisible to the global registry view, so currentness is decided by
   * that exact retained scope while the live Agent generation owns it.
   */
  readonly baselineFact?: AgentTeamBaselineToolGrant
  readonly baselineScope?: ScopeKey
  valid: boolean
}
interface Binding {
  readonly grant: AgentTeamToolGrant
  readonly proof: SourceProof
  readonly wrapper: ToolDefinition
}

/** One proven current source fact the catalog may project; only the non-duplicate branch carries a mintable token. */
type CandidateFact = {
  readonly name: string
  readonly definition: ToolDefinition
  readonly digest: string
  readonly identity: AgentTeamToolSourceIdentity
  readonly candidateRef: AgentTeamToolCandidateRef
} & ({ readonly duplicate: true } | { readonly duplicate: false; readonly token: AgentTeamToolSelectionToken })

/** Per-Member live snapshot registry: the one read a submission may answer against, keyed by revision. */
interface CatalogSnapshotRecord extends AgentTeamToolCatalogSnapshot {
  readonly memberId: AgentTeamMemberId
  readonly minted: ReadonlySet<AgentTeamToolSelectionToken>
  /** The producer facts this read accepted, in token order; restore answers from exactly these. */
  readonly baseline: readonly BaselineFact[]
}
/** One captured execution owner: the exact Agent plus the origin Binding it ran as, and whether both still hold. */
export interface MemberToolExecutionOwner {
  readonly agent: Agent
  current(): boolean
}

interface Mount {
  readonly agent: Agent
  readonly owner: MemberToolExecutionOwner
  scope: Scope
  readonly bindings: ReadonlyMap<string, Binding>
  leases: Map<string, PoolToolLease>
  readonly version: AgentTeamToolSelectionVersion
  readonly flights: Set<Promise<unknown>>
  active: boolean
}

/** Host-owned runtime dependencies; durable intent remains in the ledger. */
export interface MemberOptionalToolsDeps {
  readonly ctx: Context
  readonly member: (id: AgentTeamMemberId) => AgentTeamAgentMember | undefined
  readonly agent: (id: AgentTeamMemberId) => Agent | undefined
  /** The durable Member never states which Session may execute: this capture does, and only it. */
  readonly executionOwner: (id: AgentTeamMemberId) => MemberToolExecutionOwner | undefined
  readonly accepting: () => boolean
  readonly forbidden: (id: AgentTeamMemberId) => ReadonlySet<string>
  readonly changed: (id: AgentTeamMemberId) => void
  /** The Host-owned source pool; `undefined` keeps the assembler on the global registry only. */
  readonly pool?: () => ToolSourcePool | undefined
  /**
   * The Host's read-only baseline resolution for one Member: every manageable
   * baseline definition with its exact object and a stable Loader entry id.
   * `undefined` states the absence of a producer, which is a stated gap — the
   * projector then offers no baseline-default tokens and `restore` refuses.
   */
  readonly baseline?: (member: AgentTeamAgentMember) => readonly (AgentTeamBaselineToolGrant & {
    /** The exact current definition the producer resolved; preset-row tools are not globally visible. */
    readonly definition: ToolDefinition
  })[] | undefined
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

/** Why one complete options read cannot resolve an intent; every rejection writes nothing. The
 * vocabulary is the ledger's closed `AgentTeamToolSelectionRejection`: a resolver refusal is an
 * ordinary submission rejection, never a new durability fact. */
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

/** Explicit global-tool grants, their exact runtime proofs, and Agent-owned wrappers. */
export class MemberOptionalTools {
  private readonly selections = new Map<AgentTeamMemberId, Map<string, SourceProof>>()
  private readonly snapshots = new Map<AgentTeamToolCatalogRevision, CatalogSnapshotRecord>()
  private readonly grants = new Map<AgentTeamToolGrantRef, SourceProof>()
  private readonly pendingGrants = new Map<symbol, readonly { readonly grant: AgentTeamToolGrant; readonly proof: SourceProof }[]>()
  private readonly mounts = new Map<AgentTeamMemberId, Mount>()
  private readonly failures = new Map<AgentTeamMemberId, string>()
  private readonly unknown = new Set<AgentTeamMemberId>()
  private readonly jobs = new Map<AgentTeamMemberId, Promise<void>>()
  private readonly requested = new Set<AgentTeamMemberId>()
  private readonly ownedScopes = new Map<AgentTeamMemberId, Set<Scope>>()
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
      rows.set(fact.name, proof)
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

  /** Read currently global definitions and saved/effective state without starting a Member. */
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
    const agent = this.deps.agent(member.memberId)
    const mount = this.mounts.get(member.memberId)
    const effective = agent === undefined ? { kind: 'no-live-session' as const }
      : this.unknown.has(member.memberId) ? { kind: 'unknown' as const }
        : { kind: 'known' as const, grants: [...(mount?.active && mount.agent === agent ? mount.bindings.values() : [])]
          .filter(binding => this.bindingCurrent(member.memberId, mount!, binding)).map(binding => binding.grant) }
    const failure = this.failures.get(member.memberId)
    const confirmation = saved.grants.some(grant => {
      const proof = this.grants.get(grant.grantRef)
      return proof === undefined || !this.sourceCurrent(proof)
    })
    // `applied` claims the saved set is the surface in force, so it needs the same per-binding proof `effective`
    // uses: a wrapper replaced or shadowed inside the Agent scope leaves the intent applied in name only.
    const mounted = mount !== undefined && mount.active && mount.agent === agent && mount.version === saved.version
      && saved.grants.every(grant => {
        const binding = mount.bindings.get(grant.name)
        return binding !== undefined && binding.grant.grantRef === grant.grantRef && this.bindingCurrent(member.memberId, mount, binding)
      })
    const application = failure !== undefined ? { kind: 'failed' as const, detail: failure }
      : confirmation ? { kind: 'confirmation-required' as const }
        : agent !== undefined && (saved.grants.length === 0 && mount === undefined || mounted) ? { kind: 'applied' as const }
          : { kind: 'pending' as const }
    return { saved, options, effective, application }
  }

  /**
   * Project the next-contract catalog from real runtime and source facts.
   * Only a current pool candidate, or a global registration this process's
   * observer saw with an exact object and a Loader entry id, may carry a
   * token: an unverifiable source projects no authorizable row and mints no
   * identity. A pool candidate whose name a required row or an offered global
   * object already carries is a proven `duplicate-name` row. Saved grants link
   * by name *and* exact identity *and* declaration digest — never by name
   * alone — and a token comes from the same process-local proof table
   * `options` mints, so a later submission resolves it exactly once.
   * `baselineDefault` stays `false` here: no manageable-baseline producer
   * exists yet, and a guessed default is worse than a stated gap.
   */
  catalog(member: AgentTeamAgentMember, forbidden: ReadonlySet<string>): AgentTeamMemberToolOptionsContract {
    this.recheckSources()
    const rows = this.selections.get(member.memberId) ?? new Map<string, SourceProof>()
    this.selections.set(member.memberId, rows)
    const options: AgentTeamToolCatalogOption[] = []
    for (const name of forbidden) {
      options.push({ kind: 'required', name, description: this.deps.ctx.tools.get(name)?.description ?? '' })
    }
    const candidates: CandidateFact[] = []
    const observer = observerFor()
    // The Host's baseline producer is the only identity source for `baseline`
    // rows: its absence is a stated gap, never a minted identity or a guessed
    // default. Baseline facts join the candidate set like pool/global rows so
    // the saved-grant link and the restore set share one exactness rule.
    const baselineFacts = this.deps.baseline?.(member)
    const baselineAccepted: BaselineFact[] = []
    for (const grant of baselineFacts ?? []) {
      const name = grant.name
      // The producer cites the exact object it resolved; the registry's global
      // view may not serve a preset-row tool, so the producer's own object is
      // the fact, checked against its cited digest.
      const definition = grant.definition
      if (definition === undefined || definition.name !== name
        || snapshot(definition).digest !== grant.declarationDigest) continue
      const collision = forbidden.has(name) || candidates.some(offered => offered.name === name)
      if (collision) continue
      // A baseline proof is not registry-current (the object is invisible to
      // the global view), so it carries its fact: sourceCurrent re-asks the
      // producer instead of the registry.
      const baselineScope = this.grants.get(grant.grantRef)?.baselineScope
      const proof = { ...this.reuseOrMint(rows, member.memberId, definition, undefined), baselineFact: grant,
        ...(baselineScope === undefined ? {} : { baselineScope }) }
      proof.valid = true
      rows.set(name, proof)
      baselineAccepted.push({ ...grant, token: proof.token })
      candidates.push({ name, definition, digest: proof.digest, duplicate: false, token: proof.token,
        candidateRef: `baseline-tool:${randomUUID()}` as AgentTeamToolCandidateRef, identity: grant.sourceIdentity })
    }
    for (const schema of this.deps.ctx.tools.schemas()) {
      if (forbidden.has(schema.name)) continue
      const definition = this.deps.ctx.tools.get(schema.name)!
      const record = observer?.sourceOf(definition)
      if (record === undefined || record.scope !== undefined || record.entryId === undefined) continue
      const proof = this.reuseOrMint(rows, member.memberId, definition, undefined)
      candidates.push({ name: schema.name, definition, digest: proof.digest, duplicate: false, token: proof.token,
        candidateRef: `global-tool:${randomUUID()}` as AgentTeamToolCandidateRef,
        identity: { kind: 'global', pluginEntryId: record.entryId } })
    }
    for (const candidate of this.deps.pool?.()?.candidates() ?? []) {
      const name = candidate.definition.name
      // A retired generation's candidate is not a source fact any more.
      if (!candidate.current()) continue
      const fact = { name, definition: candidate.definition, identity: candidate.sourceIdentity,
        candidateRef: candidate.candidateRef, digest: snapshot(candidate.definition).digest }
      if (forbidden.has(name) || candidates.some(offered => offered.name === name)) {
        candidates.push({ ...fact, duplicate: true })
        continue
      }
      const proof = this.reuseOrMint(rows, member.memberId, candidate.definition, candidate)
      candidates.push({ ...fact, digest: proof.digest, duplicate: false, token: proof.token })
    }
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
        const named = candidates.filter(fact => fact.name === grant.name && isDeepStrictEqual(fact.identity, identity))
        const exact = named.find(fact => fact.duplicate === false && fact.digest === grant.declarationDigest)
        if (exact !== undefined) { linked.set(exact, grant.grantRef); continue }
        unavailable.push({ kind: 'saved-unavailable', name: grant.name, description: '', grantRef: grant.grantRef, sourceIdentity: identity,
          ...(grant.sourceEvidence === undefined ? {} : { sourceEvidence: grant.sourceEvidence }),
          reason: named.some(fact => fact.duplicate) ? 'source-incompatible'
            : named.length > 0 ? 'confirmation-required' : 'source-missing' })
      }
      for (const grant of saved.legacyGrants) legacy.push(this.legacyRow(grant))
    } else {
      for (const grant of saved.grants) legacy.push(this.legacyRow(grant))
    }
    for (const fact of candidates) {
      if (fact.duplicate === true) {
        options.push({ kind: 'incompatible', name: fact.name, description: fact.definition.description, observedSource: fact.identity,
          reason: { code: 'duplicate-name', detail: `tool '${fact.name}' duplicates a name this Member already carries` } })
        continue
      }
      const ref = linked.get(fact)
      options.push({ kind: 'selectable', name: fact.name, description: fact.definition.description, sourceIdentity: fact.identity,
        candidateRef: fact.candidateRef, token: fact.token,
        baselineDefault: fact.identity.kind === 'baseline',
        ...(ref === undefined ? {} : { savedGrantRef: ref }) })
    }
    options.push(...unavailable, ...legacy, ...corrupt)
    const agent = this.deps.agent(member.memberId)
    const mount = this.mounts.get(member.memberId)
    const effective: AgentTeamToolEffective = agent === undefined ? { kind: 'no-live-session' as const }
      : this.unknown.has(member.memberId) ? { kind: 'unknown' as const }
        : { kind: 'known' as const, grants: [...(mount?.active && mount.agent === agent ? mount.bindings.values() : [])]
          .filter(binding => this.bindingCurrent(member.memberId, mount!, binding)).map(binding => binding.grant) }
    const failure = this.failures.get(member.memberId)
    // Adopted legacy intent never reached the assembler, so it never asks for confirmation.
    const confirmation = saved.grants.some(grant => {
      const proof = this.grants.get(grant.grantRef)
      return proof === undefined || !this.sourceCurrent(proof)
    })
    const mounted = mount !== undefined && mount.active && mount.agent === agent && mount.version === saved.version
      && saved.grants.every(grant => {
        const binding = mount.bindings.get(grant.name)
        return binding !== undefined && binding.grant.grantRef === grant.grantRef && this.bindingCurrent(member.memberId, mount, binding)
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
      if (fact.duplicate === true) continue
      tokens.set(fact.token, { grantRef: `tool-grant:${randomUUID()}` as AgentTeamToolGrantRef, name: fact.name,
        declarationDigest: fact.digest, sourceIdentity: fact.identity })
    }
    const baselineTokens: AgentTeamToolSelectionToken[] = []
    for (const fact of candidates) {
      if (fact.duplicate === true || fact.identity.kind !== 'baseline') continue
      baselineTokens.push(fact.token)
    }
    const record: CatalogSnapshotRecord = { memberId: member.memberId, revision, tokens, baselineTokens,
      contract: { catalogRevision: revision, saved, effective, application, options },
      minted: new Set([...tokens.keys(), ...baselineTokens]), baseline: baselineAccepted }
    this.snapshots.set(revision, record)
    return record.contract
  }

  /**
   * Resolve one submission against one frozen read into the ledger's two
   * collections, or a closed rejection; nothing here writes. Retained unified
   * and legacy grants return exactly as the prior record holds them, new
   * grants carry the exact source identity their read proved, and restore
   * answers with the full baseline-default set only.
   */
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
      const producer = this.deps.baseline?.(prior)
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
      if (producer.length !== snapshot.baseline.length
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

  /** Reuse this Member's existing proof for the exact same source, else mint the next read's credential. */
  private reuseOrMint(rows: Map<string, SourceProof>, memberId: AgentTeamMemberId, definition: ToolDefinition,
    candidate: PoolToolCandidate | undefined): SourceProof {
    const existing = rows.get(definition.name)
    if (existing !== undefined && existing.candidate === candidate && this.sourceCurrent(existing)) return existing
    const proof: SourceProof = { ...snapshot(definition), memberId, token: randomUUID() as AgentTeamToolSelectionToken, valid: true,
      ...(candidate === undefined ? {} : { generationId: candidate.generationId, candidate }) }
    rows.set(definition.name, proof)
    return proof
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

  /**
   * The exact runtime proof per saved grantRef of one Member, read-only: the
   * startup adoption re-binds a grant only through the same object its old
   * runtime decoded, never through a name.
   */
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
    const active = new Set([...this.mounts.get(memberId)?.bindings.values() ?? []].map(binding => binding.grant.grantRef))
    for (const [ref, proof] of this.grants) if (proof.memberId === memberId && !retained.has(ref) && !active.has(ref)) this.grants.delete(ref)
  }

  private bindingCurrent(memberId: AgentTeamMemberId, mount: Mount, binding: Binding): boolean {
    return this.deps.accepting() && !this.stop.signal.aborted && !this.unknown.has(memberId) && mount.active
      && mount.owner.current()
      && this.deps.agent(memberId) === mount.agent && this.sourceCurrent(binding.proof)
      && this.deps.ctx.tools.get(binding.grant.name, mount.agent) === binding.wrapper
  }

  private reportChanged(memberId: AgentTeamMemberId): void {
    try { this.deps.changed(memberId) }
    catch (error) { this.deps.ctx.logger.warn(`Optional tool state invalidation failed: ${error instanceof Error ? error.message : String(error)}`) }
  }

  failureOf(memberId: AgentTeamMemberId): string | undefined {
    return this.failures.get(memberId)
  }

  selectionInstalled(memberId: AgentTeamMemberId, agent: ScopeKey): boolean {
    const mount = this.mounts.get(memberId)
    const version = this.deps.member(memberId)?.toolSelection?.version ?? 0 as AgentTeamToolSelectionVersion
    return mount !== undefined && mount.active && mount.agent === agent && mount.version === version
  }

  /** Definitions the baseline policy explicitly admits as optional for this exact Agent. */
  definitions(memberId: AgentTeamMemberId, agent: ScopeKey): ReadonlyMap<string, ToolDefinition> {
    const mount = this.mounts.get(memberId)
    return new Map(mount === undefined || mount.agent !== agent ? [] : [...mount.bindings]
      .filter(([, binding]) => this.bindingCurrent(memberId, mount, binding)).map(([name, binding]) => [name, binding.wrapper]))
  }

  /** Schedule latest-intent convergence without holding a ledger or lifecycle writer behind a running turn. */
  schedule(memberId: AgentTeamMemberId): void {
    if (this.stop.signal.aborted) return
    this.requested.add(memberId)
    if (this.jobs.has(memberId)) return
    const job = (async () => {
      while (this.requested.delete(memberId) && !this.stop.signal.aborted) {
        try { await this.converge(memberId) }
        catch (error) {
          this.failures.set(memberId, error instanceof ToolSourceRetirementError
            ? `${error.code}: ${error.detail}`
            : error instanceof Error ? error.message : String(error))
          this.reportChanged(memberId)
        }
      }
    })().finally(() => {
      this.jobs.delete(memberId)
      if (this.requested.has(memberId)) this.schedule(memberId)
    })
    this.jobs.set(memberId, job)
  }

  private async converge(memberId: AgentTeamMemberId): Promise<void> {
    while (!this.stop.signal.aborted) {
      const owner = this.deps.executionOwner(memberId)
      const member = this.deps.member(memberId)
      if (owner === undefined) return
      const agent = owner.agent
      if (member?.state !== 'enabled') return
      // Empty intent with no owned effects must not take idle away from activation's compaction work.
      if ((member.toolSelection?.grants.length ?? 0) === 0 && !this.mounts.has(memberId)
        && !this.ownedScopes.has(memberId) && !this.unknown.has(memberId) && !this.failures.has(memberId)) return
      await Promise.race([agent.whenIdle(), this.stopped.promise])
      if (this.stop.signal.aborted || !owner.current()) return
      if (agent.status !== 'idle') continue
      let task: Promise<void>
      try {
        task = agent.runMaintenance(async signal => {
          if (signal.aborted || this.stop.signal.aborted || !owner.current()) return
          const latest = this.deps.member(memberId)
          if (latest === undefined || latest.state !== 'enabled') return
          await this.install(memberId, owner, latest)
        })
      } catch { continue }
      await task
      if (this.stop.signal.aborted || !owner.current()) return
      const latest = this.deps.member(memberId)
      const mount = this.mounts.get(memberId)
      if (latest === undefined) return
      if (mount !== undefined && mount.version === (latest.toolSelection?.version ?? 0)) return
    }
  }

  private createOwnedScope(memberId: AgentTeamMemberId, agent: Agent): Scope {
    const scope = createScope(agent.ctx, agent)
    const scopes = this.ownedScopes.get(memberId) ?? new Set<Scope>()
    scopes.add(scope)
    this.ownedScopes.set(memberId, scopes)
    return scope
  }

  private async disposeOwnedScope(memberId: AgentTeamMemberId, scope: Scope): Promise<void> {
    await scope.dispose()
    const scopes = this.ownedScopes.get(memberId)
    scopes?.delete(scope)
    if (scopes?.size === 0) this.ownedScopes.delete(memberId)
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

  private async install(memberId: AgentTeamMemberId, owner: MemberToolExecutionOwner, member: AgentTeamAgentMember): Promise<void> {
    const agent = owner.agent
    const previous = this.mounts.get(memberId)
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
        await this.disposeOwnedScope(memberId, previous.scope)
        await this.releaseLeases(previous.leases)
      } catch (error) {
        await this.releaseLeases(leases)
        this.unknown.add(memberId)
        throw error
      }
    }
    if (this.stop.signal.aborted || !owner.current()) {
      await this.releaseLeases(leases)
      return
    }
    const scope = this.createOwnedScope(memberId, agent)
    const bindings = new Map<string, Binding>()
    const candidate: Mount = { agent, owner, scope, bindings, leases, version, flights: new Set(), active: false }
    try {
      for (const { grant, proof } of prepared) {
        const original = proof.definition
        const body = original.execute
        const wrapper: ToolDefinition = { ...original,
          execute: (args, exec) => {
            if (exec.agent !== agent || !this.bindingCurrent(memberId, candidate, bindings.get(grant.name)!)) {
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
      this.mounts.set(memberId, candidate)
      this.unknown.delete(memberId)
      this.failures.delete(memberId)
      for (const binding of bindings.values()) if (!this.bindingCurrent(memberId, candidate, binding)) throw new Error(`Optional tool installation could not be verified: ${binding.grant.name}`)
      this.reportChanged(memberId)
    } catch (error) {
      candidate.active = false
      try {
        await this.disposeOwnedScope(memberId, scope)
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
          previous.scope = this.createOwnedScope(memberId, agent)
          for (const binding of previous.bindings.values()) previous.scope.ctx.tools.register(binding.wrapper)
          previous.active = true
          this.mounts.set(memberId, previous)
          this.unknown.delete(memberId)
          for (const binding of previous.bindings.values()) {
            if (!this.bindingCurrent(memberId, previous, binding)) throw new Error(`Previous optional-tool effects could not be restored: ${binding.grant.name}`)
          }
        } else {
          this.mounts.delete(memberId)
        }
      } catch (restoration) {
        if (previous !== undefined) previous.active = false
        this.unknown.add(memberId)
        throw new AggregateError([error, restoration], 'Optional tool application and restoration failed')
      }
      throw error
    }
  }

  /** Remove only this Agent's wrappers; process-local source proofs survive a normal Session replacement. */
  async release(memberId: AgentTeamMemberId): Promise<void> {
    const mount = this.mounts.get(memberId)
    if (mount !== undefined) {
      mount.active = false
      await Promise.allSettled([...mount.flights])
    }
    for (const scope of [...this.ownedScopes.get(memberId) ?? []]) await this.disposeOwnedScope(memberId, scope)
    // Leases go after the wrappers: the last release may drop a retired generation.
    if (mount !== undefined) await this.releaseLeases(mount.leases)
    this.mounts.delete(memberId)
    this.unknown.delete(memberId)
    if (this.deps.member(memberId)?.state === 'inactive') {
      this.selections.delete(memberId)
      for (const [ref, proof] of this.grants) if (proof.memberId === memberId) this.grants.delete(ref)
    }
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
    for (const id of new Set([...this.mounts.keys(), ...this.ownedScopes.keys()])) await this.release(id)
    this.requested.clear()
    this.grants.clear()
    this.pendingGrants.clear()
    this.selections.clear()
    this.failures.clear()
  }
}
