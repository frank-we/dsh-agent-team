/**
 * Which Loader entry registered each exact tool definition, at which scope.
 * `@deepseek-ai/dsh-tools` has no "which plugin registered this tool" query:
 * `tools.get`/`tools.schemas` answer what a scope sees, never who contributed
 * it — the registration call is the only observation point. Cordis resolves
 * `ctx.tools.register` through its traceable-service member lookup, so an
 * accessor on that key sees every read with `this` bound to the accessing
 * Context (the registering row's own context) while `receiver` stays the
 * traceable view that preserves the caller's scope binding.
 *
 * The same version-limited mechanism `session-model-submission.ts` uses: a
 * current Cordis implementation detail, not a declared API, and reads that
 * bypass a Context are not observed. The observer delegates to the original
 * method on the original receiver and returns the exact disposer, so registry
 * semantics behave as unobserved. Records follow the registration lifecycle:
 * superseded by a later registration of the same definition, pruned when a
 * read proves them stale at their recorded scope.
 *
 * @module @contexera/dsh-agent-team/tool-source-observation
 */

import type { Context } from '@deepseek-ai/cordis'
import { symbols } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { scopeOf, type ScopeKey } from '@deepseek-ai/dsh-scope'

/** The Tools service key whose register read this observer associates with. */
export const TOOLS_SERVICE_KEY = 'tools'

/** The single Tools service method that puts a definition into the registry. */
export const TOOLS_REGISTER_METHOD = 'register'

/** Accessor key: a service-member pair, matching Cordis's association lookup. */
const ACCESSOR_KEY = `${TOOLS_SERVICE_KEY}.${TOOLS_REGISTER_METHOD}`

/** One observed registration: the exact definition, its scope, and its Loader row. */
export interface ToolSourceRecord {
  readonly definition: ToolDefinition
  /** Generation scope key for preset rows, `undefined` for the global layer. */
  readonly scope: ScopeKey | undefined
  readonly entryId: string | undefined
  readonly moduleName: string | undefined
}

/** One registration proven stale by a read: its definition no longer resolves at the recorded scope. */
export type ToolSourcePrune = ToolSourceRecord & { readonly reason: 'definition-missing' | 'definition-replaced' }

/** What the observer hands its owner: records and the pruning a directory read observed. */
export interface ToolSourceObserver {
  /** The exact source record of one definition, when this observer saw it registered. */
  sourceOf(definition: ToolDefinition): ToolSourceRecord | undefined
  /** Drop every record that no longer resolves at its recorded scope; returns what was dropped. */
  prune(definitionAt: (name: string, scope: ScopeKey | undefined) => ToolDefinition | undefined): ToolSourcePrune[]
}

/** Construction inputs for {@link installToolSourceObservation}. */
export interface ToolSourceObservationOptions {
  /** Log sink for seam failures; observation never breaks a registration, so failures only warn. */
  readonly log?: (message: string) => void
}

interface ObservationSeam {
  /** The exact registration records the accessor has captured, for the seam's lifetime. */
  readonly records: Map<ToolDefinition, ToolSourceRecord>
}

/**
 * The process seam: the accessor lives in the shared reflect props, so it
 * intercepts every read in the process, and the Host must bind to whichever
 * observer the bundle's row installed regardless of its own row.
 */
const seam: ObservationSeam = { records: new Map() }

/**
 * Install the registration observer from this row: the accessor lands on the
 * loading scope's parent so a Host reload keeps it while a bundle unload
 * unwinds it; re-installing reuses it. Call before the rows whose
 * registrations must be observed — earlier ones stay attributed as unknown.
 *
 * @param ctx - Context whose reads of `tools.register` must be observed.
 * @param options - log sink.
 * @returns the observer this instance binds into the seam.
 */
export function installToolSourceObservation(
  ctx: Context,
  options: ToolSourceObservationOptions = {},
): ToolSourceObserver {
  const parent = ctx.fiber.parent
  seamFor(parent, options.log)
  const records = seam.records
  const observer: ToolSourceObserver = {
    sourceOf: definition => records.get(definition),
    prune: definitionAt => {
      const dropped: ToolSourcePrune[] = []
      for (const [definition, record] of records) {
        const current = definitionAt(record.definition.name, record.scope)
        if (current === definition) continue
        records.delete(definition)
        dropped.push({ ...record, reason: current === undefined ? 'definition-missing' : 'definition-replaced' })
      }
      return dropped
    },
  }
  bindings.set(ctx, observer)
  ctx.effect(() => () => { bindings.delete(ctx) }, 'agentTeam.toolSourceObservation.binding')
  return observer
}

/** Install the process accessor once; the seam object is module-scoped. */
function seamFor(parent: Context, log: ((message: string) => void) | undefined): void {
  if (Object.hasOwn(parent.reflect.props, ACCESSOR_KEY)) { return }
    // A raw fiber effect (not `parent.accessor()`): the entry leaves only at
    // this bundle's own fiber unwind and must not collide with a same-key
    // service property.
    parent.fiber.effect(() => {
      const declared = parent.reflect.props[ACCESSOR_KEY]
      if (declared !== undefined) {
        throw new Error(`property "${ACCESSOR_KEY}" is already declared as ${declared.type}`)
      }
      parent.reflect.props[ACCESSOR_KEY] = {
        type: 'accessor',
        get(this: Context, receiver: unknown) {
          // `this` = the accessing Context (the registering row); `receiver`
          // = the traceable view carrying the caller's scope binding.
          const original = originalOf(receiver)
          const originalMethod = Reflect.get(original as object, TOOLS_REGISTER_METHOD)
          if (typeof originalMethod !== 'function') return originalMethod
          const accessing = this
          const records = seam.records
          return (definition: ToolDefinition): unknown => {
            const disposer = Reflect.apply(originalMethod, receiver, [definition])
            try {
              const entry = accessing.fiber?.entry
              records.set(definition, {
                definition,
                scope: scopeOf(accessing),
                entryId: entry?.id,
                moduleName: typeof entry?.options.name === 'string' ? entry.options.name : undefined,
              })
            } catch (error) {
              log?.(`tool source observation failed to record a registration: ${error instanceof Error ? error.message : String(error)}`)
            }
            return disposer
          }
        },
      }
      return () => {
        delete parent.reflect.props[ACCESSOR_KEY]
      }
    }, 'agentTeam.toolSourceObservation.seam')
}

/** The traceable service view's own target, when the receiver is a traceable proxy. */
function originalOf(receiver: unknown): unknown {
  if (receiver === null || typeof receiver !== 'object') return receiver
  const original = (receiver as Record<symbol, unknown>)[symbols.original]
  return original === undefined ? receiver : original
}

/** The support statement a compatibility record cites. */
export function toolSourceObservationSupport(): {
  readonly seam: string
  readonly limits: readonly string[]
} {
  return Object.freeze({
    seam: 'Cordis ctx accessor on the `tools.register` service-member association lookup',
    limits: Object.freeze([
      'Registrations that bypass a Context read (a raw object or a prototype method invoked directly) are not observed and stay attributed as unknown.',
      'The service-member association lookup is a current Cordis implementation detail, not a declared observation interface.',
      'A row observed without a Loader entry (a plain plugin call) records no entry identity; the definition and scope stay exact.',
    ]),
  })
}

/**
 * The observer the bundle's observation row bound; `undefined` when none
 * installed the seam (sources then report as unobserved). Bindings are per
 * installing fiber: bundles never clear each other.
 */
export function observerFor(): ToolSourceObserver | undefined {
  return [...bindings.values()].at(-1)
}

/** One bound observer per installing fiber; bundles never clear each other. */
const bindings = new Map<Context, ToolSourceObserver>()

/** The bundle row: install the observation seam synchronously in its apply. */
export const name = 'contexera-agent-team-tool-sources'

/** Marker service this row provides; rows injecting it start after the accessor exists. */
export const TOOL_SOURCE_OBSERVED_SERVICE = 'agentTeamToolSourcesObserved'

export function apply(ctx: Context): void {
  installToolSourceObservation(ctx)
  ctx.provide(TOOL_SOURCE_OBSERVED_SERVICE, { ready: true })
}
