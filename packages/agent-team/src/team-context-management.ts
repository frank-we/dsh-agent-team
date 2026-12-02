/**
 * Serializes Host-requested generation swaps and restores legacy rollover
 * intents and checkpoint continuations. Owns process locks only; committed
 * transitions remain recoverable from the ledger and Session log.
 * @module @contexera/dsh-agent-team/team-context-management
 */

import { createHash } from 'node:crypto'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { SessionId as SessionIdBrand } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamMemberExecutionView, AgentTeamRequestId } from './types.ts'
import type { TeamContextProjectionState } from './context-projection.ts'
import { wakeRecycleIdentity, type TransitionIdentity } from './wake-recycle.ts'
import type { WorkspaceExecutionKey } from './workspace-execution-owners.ts'

export type TeamContextState = Pick<TeamContextProjectionState, 'pending' | 'checkpoints' | 'continuations'>

export interface TeamTransitionPlan extends TransitionIdentity {
  /** The address this swap runs for: the callback resolves its Binding and handle from it, never from the Member's origin. */
  readonly workspaceId: WorkspaceId
  readonly previousSessionId: SessionId
}

/** The generation-boundary messages, built by the wiring that owns the codec. */
export interface TeamContextMessages {
  readonly continuation: (checkpointRef: string) => UserMessage
}

export interface TeamContextManagementOptions {
  readonly memberForAgent: (agent: Agent) => AgentTeamMemberExecutionView | undefined
  readonly projectionForKey: (key: WorkspaceExecutionKey, sessionId: SessionId) => TeamContextState | undefined
  readonly executeTransition: (key: WorkspaceExecutionKey, plan: TeamTransitionPlan) => Promise<void>
  readonly messages: TeamContextMessages
  readonly log: (message: string) => void
}

/** Durable identity of one rollover: a result seq is session-local and collides across generations. */
export function teamRolloverIdentity(previousSessionId: SessionId, toolCallId: string): TransitionIdentity {
  const digest = createHash('sha256').update(JSON.stringify([previousSessionId, toolCallId])).digest('hex')
  return { newSessionId: SessionIdBrand(`agent-team-rollover-${digest}`), requestId: `agent-team:rollover:${digest}` as AgentTeamRequestId }
}

/**
 * Every lock, waiter and continuation latch below is held for one execution
 * address, never for a Member: two addresses of the same Member swap, wait and
 * continue independently, and a recovered intent is answered by its own
 * address's state alone.
 */
export class TeamContextManagement {
  private readonly members = new Set<string>()
  private readonly settleWaiters = new Map<string, Array<() => void>>()
  private readonly scheduledContinuations = new Set<string>()
  private readonly spentIntents = new Set<string>()
  private disposed = false

  constructor(private readonly options: TeamContextManagementOptions) {}

  isTransitioning(key: WorkspaceExecutionKey): boolean {
    return this.members.has(address(key))
  }

/** Resolves once no swap is in flight for this address (immediately if none), so callers don't deliver into a Session about to be disposed. */
  whenSettled(key: WorkspaceExecutionKey): Promise<void> {
    const at = address(key)
    if (!this.members.has(at)) return Promise.resolve()
    return new Promise<void>(resolve => {
      this.settleWaiters.set(at, [...this.settleWaiters.get(at) ?? [], resolve])
    })
  }

  dispose(): void {
    this.disposed = true
    this.settleAll()
    this.members.clear()
    this.scheduledContinuations.clear()
    this.spentIntents.clear()
  }

  /**
   * Start the generation swap a Host wake decision asked for. There is no
   * durable intent to wait for: the decision is already taken, and the
   * identity derives from the retired Session so a crash between commit and
   * activation converges on the same successor.
   */
  requestRecycle(key: WorkspaceExecutionKey, member: AgentTeamMemberExecutionView): Promise<void> {
    const at = address(key)
    if (this.disposed || this.members.has(at)) return Promise.resolve()
    this.members.add(at)
    return this.performTransition(key, at, member, wakeRecycleIdentity(member.sessionId))
  }

  private async performTransition(
    key: WorkspaceExecutionKey,
    at: string,
    member: AgentTeamMemberExecutionView,
    identity: TransitionIdentity,
  ): Promise<void> {
    try {
      await this.options.executeTransition(key, {
        workspaceId: key.workspaceId,
        previousSessionId: member.sessionId,
        newSessionId: identity.newSessionId,
        requestId: identity.requestId,
      })
    } catch (error) {
      this.options.log(`context swap did not complete: ${failureText(error)} (member ${key.memberId})`)
    } finally {
      this.members.delete(at)
      this.settleAt(at)
    }
  }

  private settleAt(at: string): void {
    for (const resolve of this.settleWaiters.get(at) ?? []) resolve()
    this.settleWaiters.delete(at)
  }

  private settleAll(): void {
    for (const at of this.settleWaiters.keys()) this.settleAt(at)
  }

  /**
   * Crash-recovery hook the Host runs during activation: finish a rollover a
   * restart interrupted. Only a log written by the retired tool path can carry
   * an intent; its turn must have ended durably, because no live event can
   * complete it afterwards.
   */
  recoverPendingTransition(key: WorkspaceExecutionKey, agent: Agent, sessionId: SessionId): void {
    const at = address(key)
    if (this.disposed || this.members.has(at)) return
    const state = this.options.projectionForKey(key, sessionId)
    const pending = state?.pending
    if (state === undefined || pending == null) return
    if (pending.turnEndSeq === -1) {
      const spent = `${at}:${sessionId}:${pending.toolCallId}`
      if (!this.spentIntents.has(spent)) {
        this.spentIntents.add(spent)
        this.options.log(`discarded a spent rollover intent ${pending.toolCallId}: its turn never ended durably (member ${key.memberId})`)
      }
      return
    }
    const member = this.options.memberForAgent(agent)
    if (member === undefined) return
    this.members.add(at)
    void this.performTransition(key, at, member, teamRolloverIdentity(member.sessionId, pending.toolCallId))
  }

  repairContinuations(key: WorkspaceExecutionKey, agent: Agent, state: TeamContextState): void {
    if (this.disposed) return
    const at = address(key)
    for (const checkpoint of state.checkpoints) {
      if (!this.claimContinuationLatch(at, state, checkpoint)) continue
      try {
        agent.followup(this.options.messages.continuation(checkpoint.checkpointRef))
      } catch (error) {
        this.scheduledContinuations.delete(latchKey(at, checkpoint.checkpointRef))
        this.options.log(`context continuation repair failed: ${failureText(error)}`)
      }
    }
  }

  private claimContinuationLatch(at: string, state: TeamContextState, checkpoint: { readonly checkpointRef: string; readonly turnEndSeq: number }): boolean {
    if (checkpoint.turnEndSeq === -1) return false
    if (state.continuations.some(entry => entry.checkpointRef === checkpoint.checkpointRef && entry.deliveredSeq !== -1)) return false
    const latch = latchKey(at, checkpoint.checkpointRef)
    if (this.scheduledContinuations.has(latch)) return false
    this.scheduledContinuations.add(latch)
    return true
  }
}

function address(key: WorkspaceExecutionKey): string {
  return `${key.memberId}\u0000${key.workspaceId}`
}

function latchKey(at: string, checkpointRef: string): string {
  return `${at}\u0000${checkpointRef}`
}

function failureText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}