/** Puts the composer's `sessionController.prompt` behind the Member budget, before the original runs. @module */

import type { Context } from '@deepseek-ai/cordis'
import { symbols } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { AgentTeamMemberId } from './types.ts'
import type { WorkspaceExecutionKey } from './workspace-execution-owners.ts'
import type {
  MemberConcurrencyAdmission,
  MemberConcurrencyBudget,
  MemberConcurrencyOutcome,
} from './member-concurrency-admission.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'team/concurrency-budget-exceeded': { readonly memberId: string; readonly maxParallelAttempts: number }
    'team/concurrency-budget-unavailable': { readonly memberId: string; readonly detail: string }
    'team/session-identity-unverified': { readonly sessionId: string; readonly detail: string }
    'team/prompt-admission-unavailable': { readonly detail: string }
  }
}

export const SESSION_CONTROLLER_SERVICE = 'sessionController'

export const SESSION_PROMPT_METHOD = 'prompt'

const ACCESSOR_KEY = `${SESSION_CONTROLLER_SERVICE}.${SESSION_PROMPT_METHOD}`

export interface SessionPromptSubmission {
  readonly sessionId: SessionId
}

export interface SessionPromptAdmissionTarget {
  readonly memberId: AgentTeamMemberId
  readonly key: WorkspaceExecutionKey
  readonly agent: Agent
}

export type SessionPromptAdmissionVerdict =
  | { readonly kind: 'ordinary' }
  | ({ readonly kind: 'team-member' } & SessionPromptAdmissionTarget)
  | { readonly kind: 'refused'; readonly reason: string }

export interface SessionPromptAdmissionClassifier {
  classify(submission: SessionPromptSubmission): SessionPromptAdmissionVerdict
}

export interface SessionPromptAdmissionSupport {
  readonly seam: string
  readonly ready: boolean
  readonly limits: readonly string[]
}

export interface SessionPromptAdmissionAdapterOptions {
  readonly classifier: () => SessionPromptAdmissionClassifier | undefined
  readonly admission: () => MemberConcurrencyAdmission | undefined
  readonly budgetFor: (target: SessionPromptAdmissionTarget) => MemberConcurrencyBudget | undefined
  readonly log?: (message: string) => void
}

export type SessionPromptAdmissionDisposalOutcome = 'released' | 'faulted'

interface SessionPromptSeam {
  adapter?: SessionPromptAdmissionAdapter | undefined
  hostDisposal?: Promise<SessionPromptAdmissionDisposalOutcome> | undefined
}

const seams = new WeakMap<Context, SessionPromptSeam>()

export function installSessionPromptAdmissionAdapter(
  ctx: Context,
  options: SessionPromptAdmissionAdapterOptions,
): SessionPromptAdmissionAdapter {
  const parent = ctx.fiber.parent
  const seam = seamFor(parent)
  const adapter = new SessionPromptAdmissionAdapter(options, seam)
  seam.adapter = adapter
  seam.hostDisposal = adapter.hostDisposal
  return adapter
}

function seamFor(parent: Context): SessionPromptSeam {
  let seam = seams.get(parent)
  if (seam === undefined) {
    seam = {}
    seams.set(parent, seam)
  }
  const boundSeam: SessionPromptSeam = seam
  if (!Object.hasOwn(parent.reflect.props, ACCESSOR_KEY)) {
    parent.fiber.effect(() => {
      const declared = parent.reflect.props[ACCESSOR_KEY]
      if (declared !== undefined) {
        throw new Error(`property "${ACCESSOR_KEY}" is already declared as ${declared.type}`)
      }
      parent.reflect.props[ACCESSOR_KEY] = {
        type: 'accessor',
        get(this: Context, receiver: unknown) {
          const original = originalOf(receiver)
          const originalMethod = Reflect.get(original as object, SESSION_PROMPT_METHOD)
          if (typeof originalMethod !== 'function') return originalMethod
          return (...args: unknown[]): unknown => {
            const adapter = boundSeam.adapter
            if (adapter === undefined) {
              throw new RemoteError(
                'team/prompt-admission-unavailable',
                'Team concurrency admission is between Host instances; retry once the Team Host is ready',
                { detail: 'no Team Host instance is bound to the Session Controller seam' },
              )
            }
            return adapter.dispatch(receiver, originalMethod as (...args: unknown[]) => unknown, args)
          }
        },
      }
      return async () => {
        const outcome = await boundSeam.hostDisposal
        if (outcome === 'released') delete parent.reflect.props[ACCESSOR_KEY]
      }
    }, 'agentTeam.sessionPromptAdmission.seam')
  }
  return boundSeam
}

export class SessionPromptAdmissionAdapter {
  private ready = false
  private disposed = false
  private readonly settleOutcome: (outcome: SessionPromptAdmissionDisposalOutcome) => void
  readonly hostDisposal: Promise<SessionPromptAdmissionDisposalOutcome>

  constructor(
    private readonly options: SessionPromptAdmissionAdapterOptions,
    private readonly seam: SessionPromptSeam,
  ) {
    const gate = Promise.withResolvers<SessionPromptAdmissionDisposalOutcome>()
    this.hostDisposal = gate.promise
    this.settleOutcome = gate.resolve
  }

  open(): void {
    if (this.disposed) throw new Error('session prompt admission adapter: cannot open a disposed adapter')
    this.seam.adapter = this
    this.ready = true
  }

  close(): void {
    this.ready = false
  }

  get admitting(): boolean {
    return this.ready && !this.disposed
  }

  markDisposed(): void {
    this.disposed = true
    this.ready = false
    if (this.seam.adapter === this) this.seam.adapter = undefined
  }

  settleHostDisposal(outcome: SessionPromptAdmissionDisposalOutcome): void {
    this.settleOutcome(outcome)
  }

  support(): SessionPromptAdmissionSupport {
    return Object.freeze({
      seam: 'Cordis fiber effect on the `sessionController.prompt` service-member association lookup',
      ready: this.admitting,
      limits: Object.freeze([
        'Calls that bypass a Context read are not intercepted.',
        'Only Sessions this Host proves are a current Member execution are budgeted; every other Session runs the original method unchanged.',
        'The association lookup and the traceable proxy unwrap are current Cordis implementation details, not declared interfaces.',
      ]),
    })
  }

  dispatch(receiver: unknown, originalMethod: (...args: unknown[]) => unknown, args: readonly unknown[]): unknown {
    this.assertAdmitting()
    const sessionId = sessionIdOf(args[0])
    if (sessionId === undefined) {
      this.refuseIdentity(sessionId, 'the prompt carries no Session identity to verify')
    }
    const classifier = this.options.classifier()
    if (classifier === undefined) {
      throw new RemoteError('team/prompt-admission-unavailable', 'the Team Host is not available to classify this prompt', {
        detail: 'no Team Host instance answered the classifier',
      })
    }
    const verdict = classifier.classify({ sessionId })
    if (verdict.kind === 'refused') this.refuseIdentity(sessionId, verdict.reason)
    if (verdict.kind === 'ordinary') {
      return originalMethod.call(receiver, ...args)
    }
    const admission = this.options.admission()
    if (admission === undefined) {
      throw new RemoteError('team/prompt-admission-unavailable', 'the Member admission is not available', {
        detail: 'the Team Host has no Member admission instance bound',
      })
    }
    const target: SessionPromptAdmissionTarget = { memberId: verdict.memberId, key: verdict.key, agent: verdict.agent }
    const budget = this.options.budgetFor(target)
    let started: unknown
    const start = (): void => { started = originalMethod.call(receiver, ...args) }
    if (steersRunningTurn(args[0], target.agent.status)) {
      admission.startExistingTurn(start)
      return started
    }
    const outcome = admission.startNewTurn({
      key: target.key,
      agent: target.agent,
      budget,
      start,
    })
    if (outcome.kind === 'refused') this.refuseBudget(outcome, target, budget)
    if (outcome.kind !== 'started' || outcome.reservation === undefined) return started
    // The real `prompt` is async and rejects after the slot was taken; a rejected
    // admission hands it back, a fulfilled one keeps it for the turn lifecycle.
    const reservation = outcome.reservation
    return releaseWhenRejected(started, () => admission.release(reservation))
  }

  private assertAdmitting(): void {
    if (this.admitting) return
    throw new RemoteError(
      'team/prompt-admission-unavailable',
      'Team concurrency admission is not ready; retry once the Team Host has started',
      { detail: 'the prompt admission adapter is closed or disposed' },
    )
  }

  private refuseIdentity(sessionId: SessionId | undefined, reason: string): never {
    this.options.log?.(`session prompt admission refused: ${reason}`)
    throw new RemoteError(
      'team/session-identity-unverified',
      `the prompt was refused rather than run as an ordinary Session: ${reason}`,
      { sessionId: sessionId === undefined ? 'unknown' : String(sessionId), detail: reason },
    )
  }

  private refuseBudget(
    outcome: Extract<MemberConcurrencyOutcome, { readonly kind: 'refused' }>,
    target: SessionPromptAdmissionTarget,
    budget: MemberConcurrencyBudget | undefined,
  ): never {
    this.options.log?.(`session prompt admission refused for member '${target.memberId}': ${outcome.reason} — ${outcome.detail}`)
    if (outcome.reason === 'budget-exceeded' && budget?.kind === 'limited') {
      throw new RemoteError(
        'team/concurrency-budget-exceeded',
        `Member '${target.memberId}' already runs ${budget.maxParallelAttempts} of ${budget.maxParallelAttempts} admitted new turns: this prompt started no turn. Wait for a running turn to finish and send it again.`,
        { memberId: String(target.memberId), maxParallelAttempts: budget.maxParallelAttempts },
      )
    }
    throw new RemoteError(
      'team/concurrency-budget-unavailable',
      `Member '${target.memberId}' has an effective concurrency budget that cannot be enforced: ${outcome.detail}`,
      { memberId: String(target.memberId), detail: outcome.detail },
    )
  }
}

function originalOf(receiver: unknown): unknown {
  if (receiver === null || typeof receiver !== 'object') return receiver
  const original = (receiver as Record<symbol, unknown>)[symbols.original]
  return original === undefined ? receiver : original
}

function sessionIdOf(request: unknown): SessionId | undefined {
  if (request === null || typeof request !== 'object') return undefined
  const sessionId = (request as { sessionId?: unknown }).sessionId
  return typeof sessionId === 'string' ? sessionId as SessionId : undefined
}

/** Hand back a slot whose original admission rejected asynchronously; a fulfilled value keeps it. */
function releaseWhenRejected(started: unknown, release: () => void): unknown {
  if (started === null || (typeof started !== 'object' && typeof started !== 'function')) return started
  if (typeof (started as { readonly then?: unknown }).then !== 'function') return started
  return Promise.resolve(started).catch((error: unknown) => {
    release()
    throw error
  })
}

function steersRunningTurn(request: unknown, status: 'idle' | 'running'): boolean {
  if (status !== 'running' || request === null || typeof request !== 'object') return false
  return (request as { mode?: unknown }).mode === 'steer'
}
