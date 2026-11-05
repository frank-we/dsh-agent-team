/**
 * Narrow submission adapter for the Session model-selection entry point.
 *
 * The original Session model control, its shared directory, and the existing
 * `/model` command all submit through one Host method,
 * `sessionController.selectModel`. This adapter sits on that single method
 * *read* seam and decides per call: an ordinary Session runs the captured
 * original method on the caller's own receiver, while a Session bound to a
 * current Team Member never runs it at all.
 *
 * The seam itself is a version-limited low-level mechanism, not a stable
 * delegation contract: Cordis resolves `sessionController.selectModel` through
 * its traceable-service association lookup. Callers that bypass a Context read
 * (a raw object or a prototype method invoked directly) are not intercepted.
 * {@link sessionModelSubmissionSupport} states that limit for the record.
 *
 * ## Lifetime across a running Host reload
 *
 * `ctx.accessor()` registers its effect on the calling Context's *fiber*, so an
 * accessor installed on the Host service's own context disappears the moment
 * that Host fiber reloads — leaving a window where a Team Session submission
 * would reach the original method again. To close that window the accessor is
 * installed once on the **Context that loads the Host** (`ctx.fiber.parent`),
 * whose fiber outlives a Host-entry reload but still unwinds on a full bundle
 * unload. That single accessor consults a mutable holder for the *current*
 * adapter, so a reload swaps the adapter underneath a seam that never blinks:
 * during the gap no adapter is bound and every submission fails closed instead
 * of delegating. Installing once (remembered per parent Context) also means a
 * reload never leaves a duplicate accessor behind.
 *
 * ## Unload order
 *
 * A full bundle unload must remove the accessor last. The parent Context's
 * fiber unwinds its disposables newest-first and concurrently, so an eager
 * accessor cleanup would delete the entry before the Host instance's own
 * disposal sequence (drain accepted operations, release Member Agents) has
 * run — opening a window where a Team Session submission reaches the original
 * method. The accessor's cleanup therefore waits for the current Host
 * instance to report its disposal outcome, and only then removes the entry;
 * a faulted disposal keeps the accessor instead of exposing the original
 * method. {@link SessionModelSubmissionAdapter.settleHostDisposal} is the one
 * signal the Host's disposal sequence must deliver.
 *
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import { symbols } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'

/** The Session Controller service key this adapter protects. */
export const SESSION_CONTROLLER_SERVICE = 'sessionController'

/** The single Session Controller method the original model entry points submit through. */
export const SESSION_SELECT_MODEL_METHOD = 'selectModel'

/** Accessor key: a service-member pair, which is how Cordis associates a method read with its service. */
const ACCESSOR_KEY = `${SESSION_CONTROLLER_SERVICE}.${SESSION_SELECT_MODEL_METHOD}`

/** How the adapter treats one submission. */
export type SessionModelSubmissionVerdict =
  /** A Session this adapter could positively identify as outside the Team: run the original method. */
  | { readonly kind: 'ordinary' }
  /** A Session bound to a current Team Member: never run the original method. */
  | { readonly kind: 'team-member'; readonly memberId: string }
  /** No trustworthy verdict: refuse instead of guessing ordinary. */
  | { readonly kind: 'refused'; readonly reason: string }

/** A Session identity the adapter asks the Team Host to classify. */
export interface SessionModelSubmission {
  readonly sessionId: SessionId
  /** Principal kind the carrier reported for this call, or undefined when no invocation identity exists. */
  readonly principalKind: string | undefined
}

/**
 * The Team Host side of the adapter: it owns the durable Member bindings, so
 * only it can answer whether a Session is a current Member's.
 */
export interface SessionModelSubmissionClassifier {
  /**
   * Classify one submission.
   * @param submission - the Session and the carrier-reported principal.
   * @returns the verdict; `refused` when the binding is unresolved, stale, or ambiguous.
   */
  classify(submission: SessionModelSubmission): SessionModelSubmissionVerdict
}

/** What a caller must know before trusting the adapter. */
export interface SessionModelSubmissionSupport {
  /** The Cordis mechanism the seam relies on. */
  readonly seam: string
  /** Whether the adapter is currently admitting submissions. */
  readonly ready: boolean
  /** What the adapter does not protect. */
  readonly limits: readonly string[]
}

/** Reasons the adapter refuses a submission instead of delegating it. */
export const SESSION_MODEL_SUBMISSION_REFUSALS = Object.freeze({
  notReady: 'session/model-selection-unavailable',
  unverifiedIdentity: 'session/model-selection-identity-unverified',
  unauthorized: 'session/model-selection-unauthorized',
  unresolvedBinding: 'session/model-selection-binding-unresolved',
} as const)

/**
 * Refusal thrown for a submission the adapter will not delegate. It carries a
 * stable code so the original control can show a specific error instead of a
 * silent success.
 */
export class SessionModelSubmissionRefusal extends Error {
  /**
   * @param code - stable refusal code the Client can branch on.
   * @param message - operator-facing explanation.
   */
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'SessionModelSubmissionRefusal'
  }
}

/** Construction inputs for {@link installSessionModelSubmissionAdapter}. */
export interface SessionModelSubmissionAdapterOptions {
  /** The classifier, read per call so a Host reload cannot freeze a stale answer. */
  readonly classifier: () => SessionModelSubmissionClassifier | undefined
  /** Called when a positively identified Team Member submission arrives; it must not run the original method. */
  readonly delegateTeamMember: (request: unknown, memberId: string) => Promise<unknown>
  /** Log sink for refusals; the adapter never swallows a refusal silently. */
  readonly log?: (message: string) => void
}

/** How the current Host instance's disposal sequence ended, as the accessor removal must observe it. */
export type SessionModelSubmissionDisposalOutcome =
  /** The Host drained its accepted operations and released its Member Agents: the accessor may leave. */
  | 'released'
  /** The disposal sequence faulted: the accessor stays so no submission reaches the original method. */
  | 'faulted'

/**
 * The persistent seam for one parent Context: the accessor is installed once,
 * and it dispatches to whichever adapter the current Host instance bound here.
 *
 * Kept for the life of the parent Context's fiber, which spans Host-entry
 * reloads. Absent an adapter (between Host instances) every call fails closed.
 */
interface SessionModelSubmissionSeam {
  /** The adapter of the current Host instance, or undefined while it is reloading. */
  adapter?: SessionModelSubmissionAdapter | undefined
  /** The current Host instance's disposal outcome; the accessor removal waits for it. */
  hostDisposal?: Promise<SessionModelSubmissionDisposalOutcome> | undefined
}

/** One seam per parent Context; keyed by the Context that loads the Host. */
const seams = new WeakMap<Context, SessionModelSubmissionSeam>()

/**
 * Install the submission adapter on the Context that owns the Session
 * Controller service.
 *
 * Call this before admitting any Team Session operation: the adapter is the
 * protection, so opening admission first would leave a window where a Team
 * Session submission reaches the original method.
 *
 * The accessor is installed on `ctx.fiber.parent` — the Context that loads this
 * Host — so a Host-fiber reload keeps the seam in place while a full bundle
 * unload still unwinds it. Re-installing after a reload reuses the existing
 * accessor and only rebinds the adapter, so no duplicate accessor accumulates.
 *
 * @param ctx - Context whose reads of `sessionController.selectModel` must be intercepted.
 * @param options - classifier, Team-Member delegate, and log sink.
 * @returns the installed handle; disposing it detaches this Host instance but leaves the seam for a reload.
 */
export function installSessionModelSubmissionAdapter(
  ctx: Context,
  options: SessionModelSubmissionAdapterOptions,
): SessionModelSubmissionAdapter {
  const parent = ctx.fiber.parent
  const seam = seamFor(parent)
  const adapter = new SessionModelSubmissionAdapter(options, seam)
  // Bind eagerly so the seam admits as soon as the Host opens the adapter; the
  // accessor itself already exists, so a reload leaves no unguarded window.
  seam.adapter = adapter
  seam.hostDisposal = adapter.hostDisposal
  return adapter
}

/** Get or create the single seam for a parent Context, installing the accessor once. */
function seamFor(parent: Context): SessionModelSubmissionSeam {
  let seam = seams.get(parent)
  if (seam === undefined) {
    seam = {}
    seams.set(parent, seam)
  }
  const boundSeam: SessionModelSubmissionSeam = seam
  // Re-arm the accessor if this Context's fiber was unloaded and re-mounted
  // (disable → re-enable). A live seam keeps its one accessor; a reload never
  // reaches here twice because the same parent Context is reused.
  if (!Object.hasOwn(parent.reflect.props, ACCESSOR_KEY)) {
    // Registered as a raw fiber effect rather than `parent.accessor()` so the
    // cleanup decides *when* the entry leaves: `accessor()` deletes it eagerly
    // at the start of the parent fiber's unwind, before the Host instance has
    // drained and released — the window the unload order must close.
    parent.fiber.effect(() => {
      const declared = parent.reflect.props[ACCESSOR_KEY]
      if (declared !== undefined) {
        throw new Error(`property "${ACCESSOR_KEY}" is already declared as ${declared.type}`)
      }
      parent.reflect.props[ACCESSOR_KEY] = {
        type: 'accessor',
        get(this: Context, receiver: unknown) {
          // `this` is the accessing Context, which carries `invocation`; the
          // receiver is the traceable service view the caller will bind to.
          const invocation = (this as Context & { invocation?: { peer?: { principal?: { kind?: string } } } }).invocation
          const principalKind = invocation?.peer?.principal?.kind
          const original = originalOf(receiver)
          const originalMethod = Reflect.get(original as object, SESSION_SELECT_MODEL_METHOD)
          if (typeof originalMethod !== 'function') return originalMethod
          return (request: unknown): Promise<unknown> => {
            // Resolve the adapter at call time, not read time: a call during the
            // reload gap finds no adapter and is refused rather than delegated.
            const adapter = boundSeam.adapter
            if (adapter === undefined) {
              return Promise.reject(new SessionModelSubmissionRefusal(
                SESSION_MODEL_SUBMISSION_REFUSALS.notReady,
                'Team model selection protection is between Host instances; retry once the Team Host is ready',
              ))
            }
            return adapter.dispatch(receiver, originalMethod as (request: unknown) => Promise<unknown>, principalKind, request)
          }
        },
      }
      return async () => {
        // The accessor is the last protection to leave a full unload: it waits
        // for the Host instance's disposal sequence (drain, then Agent release)
        // and stays when that sequence faulted, so no submission reaches the
        // original method while the Team is still unwinding.
        const outcome = await boundSeam.hostDisposal
        if (outcome === 'released') delete parent.reflect.props[ACCESSOR_KEY]
      }
    }, 'agentTeam.sessionModelSubmission.seam')
  }
  return boundSeam
}

/**
 * One Host instance's participation in the seam: it decides per call, binds
 * into the seam when opened, and detaches on disposal so a reload gap fails
 * closed. It never removes the seam itself; only the parent Context's unload
 * does, after this instance's disposal sequence settles.
 */
export class SessionModelSubmissionAdapter {
  private ready = false
  private disposed = false
  /** The disposal outcome this instance reports to the seam; the accessor removal waits for it. */
  private readonly settleOutcome: (outcome: SessionModelSubmissionDisposalOutcome) => void
  /** Resolves when this Host instance's disposal sequence has drained and released (or faulted). */
  readonly hostDisposal: Promise<SessionModelSubmissionDisposalOutcome>

  constructor(
    private readonly options: SessionModelSubmissionAdapterOptions,
    private readonly seam: SessionModelSubmissionSeam,
  ) {
    const gate = Promise.withResolvers<SessionModelSubmissionDisposalOutcome>()
    this.hostDisposal = gate.promise
    this.settleOutcome = gate.resolve
  }

  /** Mark the adapter as admitting submissions. Call only after the classifier is usable. */
  open(): void {
    if (this.disposed) throw new Error('session model submission adapter: cannot open a disposed adapter')
    this.seam.adapter = this
    this.ready = true
  }

  /** Stop admitting submissions without removing the seam; a reload keeps the protection. */
  close(): void {
    this.ready = false
  }

  /** Whether this adapter is admitting submissions. */
  get admitting(): boolean {
    return this.ready && !this.disposed
  }

  /**
   * Record disposal so a removed adapter can never reopen, and detach from the
   * seam so a submission during a Host reload is refused instead of delegated
   * by a disposed instance.
   */
  markDisposed(): void {
    this.disposed = true
    this.ready = false
    if (this.seam.adapter === this) this.seam.adapter = undefined
  }

  /**
   * Report how this Host instance's disposal sequence ended; the parent
   * Context's accessor cleanup waits for this before removing the accessor.
   *
   * The Host's disposal effect calls this exactly once, after it has drained
   * its accepted operations and released its Member Agents — with `'faulted'`
   * when that sequence failed, which keeps the accessor instead of exposing
   * the original method. The first call wins; later calls are no-ops.
   */
  settleHostDisposal(outcome: SessionModelSubmissionDisposalOutcome): void {
    this.settleOutcome(outcome)
  }

  /** The support statement a compatibility record cites. */
  support(): SessionModelSubmissionSupport {
    return Object.freeze({
      seam: 'Cordis ctx.accessor on the `sessionController.selectModel` service-member association lookup',
      ready: this.admitting,
      limits: Object.freeze([
        'Calls that bypass a Context read (a raw object or a prototype method invoked directly) are not intercepted.',
        'Only the verified Gateway path is covered; global Remotes and Harness source are unchanged.',
        'The service-member association lookup is a current Cordis implementation detail, not a declared delegation interface.',
        'Unwrapping the traceable service proxy through its original-target symbol is likewise a current Cordis implementation detail, not a declared API.',
      ]),
    })
  }

  /**
   * Decide and dispatch one submission read through this adapter.
   * @param receiver - the traceable service view the caller binds to.
   * @param originalMethod - the method this read resolved before adaptation.
   * @param principalKind - principal kind the carrier reported, or undefined.
   * @param request - the Model-selection request carried through unchanged.
   * @returns the delegated Team result, or the original method's result on the caller's receiver.
   */
  dispatch(
    receiver: unknown,
    originalMethod: (request: unknown) => Promise<unknown>,
    principalKind: string | undefined,
    request: unknown,
  ): Promise<unknown> {
    const refusal = this.refuseBeforeDelegate(principalKind)
    if (refusal !== undefined) return Promise.reject(refusal)
    const sessionId = sessionIdOf(request)
    if (sessionId === undefined) {
      return Promise.reject(new SessionModelSubmissionRefusal(
        SESSION_MODEL_SUBMISSION_REFUSALS.unverifiedIdentity,
        'the model selection request carries no Session identity to verify',
      ))
    }
    const classifier = this.options.classifier()
    if (classifier === undefined) {
      return Promise.reject(new SessionModelSubmissionRefusal(
        SESSION_MODEL_SUBMISSION_REFUSALS.notReady,
        'the Team Host is not available to classify this model selection',
      ))
    }
    const verdict = classifier.classify({ sessionId, principalKind })
    if (verdict.kind === 'refused') {
      try {
        this.refuse(verdict.reason)
      } catch (error) {
        return Promise.reject(error)
      }
    }
    if (verdict.kind === 'team-member') {
      // The original method is never called for a Team Member: it would append
      // a Session selection and save the Host default, creating a second
      // authority beside the Member's durable target.
      return this.options.delegateTeamMember(request, verdict.memberId)
    }
    // Ordinary Session: the captured original runs on this call's own receiver,
    // so validation, normalization, reasoning effort, errors, and the default
    // save all behave exactly as before.
    return originalMethod.call(receiver, request)
  }

  /** Refuse when the adapter cannot trust its own state or the caller's identity. */
  private refuseBeforeDelegate(principalKind: string | undefined): SessionModelSubmissionRefusal | undefined {
    if (!this.admitting) {
      return new SessionModelSubmissionRefusal(
        SESSION_MODEL_SUBMISSION_REFUSALS.notReady,
        'Team model selection protection is not ready; retry once the Team Host has started',
      )
    }
    // No invocation identity means the call did not arrive through a carrier that
    // names its Peer. Team submissions require a real Human Peer, and an
    // unidentifiable caller must not be guessed ordinary.
    if (principalKind === undefined) {
      return new SessionModelSubmissionRefusal(
        SESSION_MODEL_SUBMISSION_REFUSALS.unverifiedIdentity,
        'the model selection call carries no verifiable Peer identity',
      )
    }
    if (principalKind !== 'owner') {
      return new SessionModelSubmissionRefusal(
        SESSION_MODEL_SUBMISSION_REFUSALS.unauthorized,
        `the model selection call speaks for a '${principalKind}' Peer; only the owning Human may change a model`,
      )
    }
    return undefined
  }

  /** Throw a refusal and log it, so a refusal is never a silent success. */
  private refuse(reason: string): never {
    this.options.log?.(`session model submission refused: ${reason}`)
    throw new SessionModelSubmissionRefusal(SESSION_MODEL_SUBMISSION_REFUSALS.unresolvedBinding, reason)
  }
}

/** The traceable service view's own target, when the receiver is a traceable proxy. */
function originalOf(receiver: unknown): unknown {
  if (receiver === null || typeof receiver !== 'object') return receiver
  const original = (receiver as Record<symbol, unknown>)[symbols.original]
  return original === undefined ? receiver : original
}

/** The Session identity a model selection request names. */
function sessionIdOf(request: unknown): SessionId | undefined {
  if (request === null || typeof request !== 'object') return undefined
  const sessionId = (request as { sessionId?: unknown }).sessionId
  return typeof sessionId === 'string' ? sessionId as SessionId : undefined
}
