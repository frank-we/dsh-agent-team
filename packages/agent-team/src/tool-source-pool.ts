/**
 * The Team-owned tool source pool: hidden preparation generations and an
 * exact published current.
 *
 * Sources prepare OFF the serving surface. `prepare` composes a fresh Loader
 * tree inside a fresh scope, launches every row in turn, and refuses to hand
 * back a draft until each enabled row is genuinely usable — started,
 * activated, and not waiting for a service the composition never supplies.
 * A draft the Host never publishes owns nothing on the serving surface: its
 * tools live in its own scope layer, so a failed or discarded draft leaves
 * the current generation's registrations untouched.
 *
 * Publication is the one moment a generation becomes the pool's current:
 * `publish` swaps atomically and retires the previous generation, which refuses
 * new leases at once while a running body's lease keeps it registered; its
 * registrations go when the last lease is released. A generation's own
 * definitions are read as the delta between its scoped view and the global
 * view, so inherited host-plane tools never leak into the draft, and each row
 * is attributed by mounting rows one at a time — no registry row query.
 *
 * @module @contexera/dsh-agent-team/tool-source-pool
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { EntryTree, type Entry, type EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import { prepareProfileEntries } from '@deepseek-ai/dsh-app-boot'
import { createScope, type Scope, type ScopeKey } from '@deepseek-ai/dsh-scope'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type {
  AgentTeamToolCandidateRef, AgentTeamToolIncompatibilityCode, AgentTeamToolSourceIdentity,
} from './types/tool-catalog-contract.ts'

/** Process-local identity of one prepared tool-source generation; never durable. */
export type AgentTeamToolSourceGenerationId = Branded<'AgentTeamToolSourceGenerationId'>

/**
 * One Host-approved Loader row a generation must launch. Approval happens
 * before the pool sees the row: the pool never accepts a module specifier
 * from a Member's saved selection at prepare time.
 */
export type ToolSourceRow = EntryOptions

/** The exact tool surface one generation registered, with the row that contributed each tool. */
export interface ToolSourceGeneration {
  readonly generationId: AgentTeamToolSourceGenerationId
  /** Definitions this generation itself registered, keyed by tool name; inherited globals are excluded. */
  readonly definitions: ReadonlyMap<string, ToolDefinition>
  /** Per row id, the tool names its registration contributed. */
  readonly rows: ReadonlyMap<string, readonly string[]>
  /** The generation's scope key: the binding point a Member assembler parents Member scopes to. */
  readonly key: ScopeKey
}

/** A generation that passed preparation and may still be published or discarded. */
export interface PreparedToolSourceGeneration extends ToolSourceGeneration {
  /** Drop this draft's hidden scope; a published or already-discarded draft ignores the call. */
  discard(): Promise<void>
}

/** One audit refusal: the row and what made it unusable. */
export class ToolSourcePreparationError extends Error {
  constructor(readonly details: readonly string[]) {
    super(`tool source generation failed preparation:\n${details.join('\n')}`)
    this.name = 'ToolSourcePreparationError'
  }
}

export class ToolSourceRetirementError extends Error {
  readonly code: AgentTeamToolIncompatibilityCode = 'generation-coexistence-unsafe'

  constructor(readonly detail: string) {
    super(detail)
    this.name = 'ToolSourceRetirementError'
  }
}

/** A Loader tree that persists nothing: pool generations are process-local. */
class PoolTree extends EntryTree {
  constructor(ctx: Context) {
    const owner = ctx.fiber.entry
    const subtree = owner?.subtree
    super(ctx)
    if (owner !== undefined) {
      if (subtree === undefined) delete owner.subtree
      else owner.subtree = subtree
    }
  }

  override write(): void {}
}

interface GenerationRecord {
  readonly generation: ToolSourceGeneration
  readonly identities: ReadonlyMap<string, Extract<AgentTeamToolSourceIdentity, { kind: 'pool' }>>
  readonly candidates: Map<string, PoolToolCandidate>
  scope: Scope | undefined
  leases: number
  retired: boolean
}

/** One draft that passed the audit; `consumed` is set by publish and blocks a later scope drop. */
class PreparedDraft implements PreparedToolSourceGeneration {
  consumed = false

  constructor(
    readonly generationId: AgentTeamToolSourceGenerationId,
    readonly definitions: ReadonlyMap<string, ToolDefinition>,
    readonly rows: ReadonlyMap<string, readonly string[]>,
    readonly key: ScopeKey,
    readonly scopeRef: { scope: Scope | undefined },
  ) {}

  async discard(): Promise<void> {
    if (this.consumed) return
    this.consumed = true
    await this.scopeRef.scope?.dispose()
    this.scopeRef.scope = undefined
  }
}

/** Preparation inputs: the Host context whose Loader resolves rows and whose Tools service reads definitions back. */
export interface ToolSourcePoolDeps {
  readonly ctx: Context
  readonly changed?: () => void
}

/**
 * Prepare generations off the serving surface and publish the exact current.
 * Mutations are serialized: one unpublished draft may exist at a time, and a
 * failed prepare disposes its own scope before rejecting, so a failed draft
 * cannot even hold scoped registrations.
 */
export class ToolSourcePool {
  private draft: PreparedDraft | undefined
  private record: GenerationRecord | undefined
  private closed = false
  private tail: Promise<unknown> = Promise.resolve()
  private readonly retiring = new Set<GenerationRecord>()

  constructor(private readonly deps: ToolSourcePoolDeps) {}

  /** The published generation, or `undefined` before the first publish. */
  current(): ToolSourceGeneration | undefined {
    return this.record?.generation
  }

  candidates(): readonly PoolToolCandidate[] {
    const record = this.record
    if (record === undefined) return []
    return [...record.generation.definitions].map(([name, definition]) =>
      this.candidate(record, name, definition))
  }

  private candidate(record: GenerationRecord, name: string, definition: ToolDefinition): PoolToolCandidate {
    const existing = record.candidates.get(name)
    if (existing !== undefined && existing.definition === definition) return existing
    const identity = record.identities.get(name) ?? { kind: 'pool' as const, rowId: name }
    const candidate: PoolToolCandidate = {
      candidateRef: `pool-tool:${record.generation.generationId}:${name}` as AgentTeamToolCandidateRef,
      generationId: record.generation.generationId,
      sourceIdentity: identity,
      definition,
      current: () => !record.retired && this.record === record
        && record.generation.definitions.get(name) === definition && !this.closed,
      retain: () => this.retain(record, name, definition),
    }
    record.candidates.set(name, candidate)
    return candidate
  }

  /**
   * Compose rows into a hidden scope and audit them to a usable draft. Rows
   * waiting for a service the composition does not supply are a failure, not
   * a pending state: a published generation must be complete. A disabled row
   * mounts nothing and is audited as intentionally inactive.
   */
  prepare(rows: readonly ToolSourceRow[]): Promise<PreparedToolSourceGeneration> {
    return this.enqueue(() => this.prepareOnce(rows))
  }

  /** Publish a prepared draft: it becomes current and the previous generation retires at once. */
  publish(prepared: PreparedToolSourceGeneration): Promise<void> {
    return this.enqueue(() => this.publishOnce(prepared))
  }

  /** Discard the unpublished draft, if one is held; the published generation is untouched. */
  discardDraft(): Promise<void> {
    return this.enqueue(async () => {
      if (this.draft === undefined) return
      await this.draft.discard()
      this.draft = undefined
    })
  }

  async dispose(): Promise<void> {
    await this.enqueue(async () => {
      this.closed = true
      const draft = this.draft
      this.draft = undefined
      const record = this.record
      this.record = undefined
      await draft?.discard()
      if (record !== undefined) await this.drop(record)
      const retiring = [...this.retiring]
      this.retiring.clear()
      for (const retired of retiring) await retired.scope?.dispose().then(() => { retired.scope = undefined })
      if (record !== undefined) this.deps.changed?.()
    })
    this.tail = Promise.resolve()
  }

  private retain(record: GenerationRecord, name: string, definition: ToolDefinition): PoolToolLease {
    if (record.retired || this.record !== record || this.closed) {
      throw new ToolSourceRetirementError(`generation '${record.generation.generationId}' no longer serves '${name}'`)
    }
    if (record.generation.definitions.get(name) !== definition) {
      throw new ToolSourceRetirementError(`candidate for '${name}' is not this generation's exact definition`)
    }
    record.leases += 1
    let released = false
    return {
      definition,
      current: () => !record.retired && this.record === record && !this.closed
        && record.generation.definitions.get(name) === definition,
      [Symbol.asyncDispose]: async () => {
        if (released) return
        released = true
        record.leases -= 1
        if (record.retired && record.leases === 0) await this.drop(record)
      },
    }
  }

  private async retire(record: GenerationRecord): Promise<void> {
    record.retired = true
    record.candidates.clear()
    if (record.leases === 0) { await this.drop(record); return }
    this.retiring.add(record)
  }

  private async drop(record: GenerationRecord): Promise<void> {
    this.retiring.delete(record)
    const scope = record.scope
    record.scope = undefined
    if (scope !== undefined) await scope.dispose()
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.tail.then(job, job)
    this.tail = run.catch(() => {})
    return run
  }

  private async prepareOnce(rows: readonly ToolSourceRow[]): Promise<PreparedToolSourceGeneration> {
    if (this.closed) throw new Error('tool source pool is closed')
    if (this.draft !== undefined) throw new Error('tool source pool already holds an unpublished draft')
    const key: ScopeKey = {}
    const scope = createScope(this.deps.ctx, key)
    let tree: PoolTree | undefined
    try {
      tree = new PoolTree(scope.ctx)
      scope.ctx.effect(() => () => { tree?.root.stop() }, 'toolSourcePool.tree')
      const admitted = prepareProfileEntries(scope.ctx, rows, scope.ctx.baseUrl)
      const definitions = new Map<string, ToolDefinition>()
      const rowTools = new Map<string, string[]>()
      for (const row of admitted) {
        if (row.disabled) continue
        await tree.root.create(row)
        await tree.await()
        const problem = await this.auditRow(tree.resolve(row.id))
        if (problem !== undefined) throw new ToolSourcePreparationError([problem])
        for (const schema of this.deps.ctx.tools.schemas(key)) {
          const definition = this.deps.ctx.tools.get(schema.name, key)
          if (definition === undefined || definition === this.deps.ctx.tools.get(schema.name)) continue
          if (definitions.has(schema.name)) continue
          definitions.set(schema.name, definition)
          const names = rowTools.get(row.id) ?? []
          names.push(schema.name)
          rowTools.set(row.id, names)
        }
      }
      const scopeRef: { scope: Scope | undefined } = { scope }
      const draft = new PreparedDraft(
        randomUUID() as AgentTeamToolSourceGenerationId, definitions,
        new Map([...rowTools].map(([rowId, names]) => [rowId, [...names]])), key, scopeRef)
      this.draft = draft
      return draft
    } catch (error) {
      await scope.dispose()
      throw error
    }
  }

  private async publishOnce(prepared: PreparedToolSourceGeneration): Promise<void> {
    if (this.closed) throw new Error('tool source pool is closed')
    if (!(prepared instanceof PreparedDraft)) throw new Error('tool source pool can only publish a draft it prepared')
    if (this.draft !== prepared || prepared.consumed) throw new Error('tool source pool can only publish its current prepared draft')
    const identities = new Map<string, Extract<AgentTeamToolSourceIdentity, { kind: 'pool' }>>()
    for (const [rowId, names] of prepared.rows) {
      for (const name of names) if (!identities.has(name)) identities.set(name, { kind: 'pool', rowId })
    }
    const published: GenerationRecord = {
      generation: {
        generationId: prepared.generationId,
        definitions: prepared.definitions,
        rows: prepared.rows,
        key: prepared.key,
      },
      identities, candidates: new Map(), scope: prepared.scopeRef.scope, leases: 0, retired: false,
    }
    const retired = this.record
    this.draft = undefined
    this.record = published
    prepared.consumed = true
    if (retired !== undefined) await this.retire(retired)
    this.deps.changed?.()
  }

  /** One enabled row must be started, activated, and not waiting on a missing service. */
  private async auditRow(entry: Entry): Promise<string | undefined> {
    const fiber = entry.fiber
    if (fiber === undefined) return `${entry.options.id} (${entry.options.name}): never started`
    try { await fiber.await() } catch (error) {
      return `${entry.options.id} (${entry.options.name}): ${error instanceof Error ? error.message : String(error)}`
    }
    const missing = Object.keys(fiber.inject).filter(name => fiber.ctx.get(name) === undefined)
    if (missing.length > 0) return `${entry.options.id} (${entry.options.name}): waiting for ${missing.join(', ')}`
    return undefined
  }
}

/**
 * One exact current candidate a Member tool catalog may offer for a new grant.
 * The token fence stays process-local: `candidateRef` and `generationId` never
 * persist, `current()` answers whether this candidate is still the pool's
 * published exact definition, and a lease lets the pool release a retired
 * generation only after the legally started binding is disposed.
 */
export interface PoolToolCandidate {
  readonly candidateRef: AgentTeamToolCandidateRef
  readonly generationId: AgentTeamToolSourceGenerationId
  readonly sourceIdentity: Extract<AgentTeamToolSourceIdentity, { kind: 'pool' }>
  readonly definition: ToolDefinition
  current(): boolean
  /** Refuses after retirement; a successful lease owns one legally started binding until disposal. */
  retain(): PoolToolLease
}

/** One legally started binding; disposal (via AsyncDisposable) lets the pool retire its generation. */
export interface PoolToolLease extends AsyncDisposable {
  readonly definition: ToolDefinition
  current(): boolean
}
