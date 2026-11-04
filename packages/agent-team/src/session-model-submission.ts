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

/**
 * Install the submission adapter on the Context that owns the Session
 * Controller service.
 *
 * Call this before admitting any Team Session operation: the adapter is the
 * protection, so opening admission first would leave a window where a Team
 * Session submission reaches the original method.
 *
 * @param ctx - Context whose reads of `sessionController.selectModel` must be intercepted.
 * @param options - classifier, Team-Member delegate, and log sink.
 * @returns the installed handle; disposing it removes the protection.
 */
export function installSessionModelSubmissionAdapter(
  ctx: Context,
  options: SessionModelSubmissionAdapterOptions,
): SessionModelSubmissionAdapter {
  const adapter = new SessionModelSubmissionAdapter(options)
  ctx.accessor(ACCESSOR_KEY, {
    get(this: Context, receiver: unknown) {
      // `this` is the accessing Context, which carries `invocation`; the
      // receiver is the traceable service view the caller will bind to.
      const invocation = (this as Context & { invocation?: { peer?: { principal?: { kind?: string } } } }).invocation
      const principalKind = invocation?.peer?.principal?.kind
      const original = originalOf(receiver)
      const originalMethod = Reflect.get(original as object, SESSION_SELECT_MODEL_METHOD)
      if (typeof originalMethod !== 'function') return originalMethod
      return adapter.wrap(receiver, originalMethod as (request: unknown) => Promise<unknown>, principalKind)
    },
  })
  return adapter
}

/**
 * The installed protection: it decides per call, and reports its own readiness
 * so startup can refuse Team operations until the protection is live.
 */
export class SessionModelSubmissionAdapter {
  private ready = false
  private disposed = false

  constructor(private readonly options: SessionModelSubmissionAdapterOptions) {}

  /** Mark the adapter as admitting submissions. Call only after the classifier is usable. */
  open(): void {
    if (this.disposed) throw new Error('session model submission adapter: cannot open a disposed adapter')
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

  /** Record disposal so a removed adapter can never reopen. */
  markDisposed(): void {
    this.disposed = true
    this.ready = false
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
   * Build the replacement method for one read.
   * @param receiver - the traceable service view the caller binds to.
   * @param originalMethod - the method this read resolved before adaptation.
   * @param principalKind - principal kind the carrier reported, or undefined.
   * @returns a method that decides, then either delegates or refuses.
   */
  wrap(
    receiver: unknown,
    originalMethod: (request: unknown) => Promise<unknown>,
    principalKind: string | undefined,
  ): (request: unknown) => Promise<unknown> {
    return async (request: unknown): Promise<unknown> => {
      const refusal = this.refuseBeforeDelegate(principalKind)
      if (refusal !== undefined) throw refusal
      const sessionId = sessionIdOf(request)
      if (sessionId === undefined) {
        throw new SessionModelSubmissionRefusal(
          SESSION_MODEL_SUBMISSION_REFUSALS.unverifiedIdentity,
          'the model selection request carries no Session identity to verify',
        )
      }
      const classifier = this.options.classifier()
      if (classifier === undefined) {
        throw new SessionModelSubmissionRefusal(
          SESSION_MODEL_SUBMISSION_REFUSALS.notReady,
          'the Team Host is not available to classify this model selection',
        )
      }
      const verdict = classifier.classify({ sessionId, principalKind })
      if (verdict.kind === 'refused') {
        this.refuse(verdict.reason)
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
