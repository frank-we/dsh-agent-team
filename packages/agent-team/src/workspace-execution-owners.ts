import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamMemberId } from './types.ts'

/**
 * The address one live execution handle is filed under. Both halves come from the
 * Member row: neither an Agent's Session id nor the Workspace a request arrived
 * in says which Workspace the Member executes in.
 */
export interface WorkspaceExecutionKey {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
}

export interface OwnedWorkspaceExecution {
  readonly key: WorkspaceExecutionKey
  readonly handle: AgentHandle
}

/**
 * The Host's one store of live execution handles, addressed by Member and
 * Workspace.
 *
 * It is not an authority on anything else: it does not read the ledger, check
 * enabled state, or grant leave to run, and an entry existing never means a
 * Binding was published. Mounting, adoption, and disposal stay with the Host.
 */
export class WorkspaceExecutionOwners {
  /**
   * Addresses index the store; identity is always the entry's own key. Decoding
   * an address back into a key would make a second spelling of one identity.
   */
  private readonly byAddress = new Map<string, OwnedWorkspaceExecution>()

  /** The entry filed under this exact key, or nothing. Never a permission check. */
  lookup(key: WorkspaceExecutionKey): OwnedWorkspaceExecution | undefined {
    return this.byAddress.get(addressOf(key))
  }

  /**
   * The entry holding this exact Agent object. Strict identity, not Session
   * equality: a successor reuses its predecessor's Session id, and answering by
   * Session would hand a stale caller the generation that replaced it.
   */
  forAgent(agent: Agent): OwnedWorkspaceExecution | undefined {
    for (const entry of this.byAddress.values()) {
      if (entry.handle.agent === agent) return entry
    }
    return undefined
  }

  /**
   * File a handle under its key. Re-installing the same exact handle is idempotent;
   * any other occupant is a conflict that leaves the store untouched, because
   * overwriting would drop the entry a previous generation still owns. One Agent
   * may not sit under two keys, or `forAgent` answers twice for one identity.
   */
  install(key: WorkspaceExecutionKey, handle: AgentHandle): void {
    const address = addressOf(key)
    const existing = this.byAddress.get(address)
    if (existing !== undefined) {
      if (existing.handle === handle) return
      throw new Error(`a different handle is already installed for Member '${key.memberId}' in Workspace '${key.workspaceId}'`)
    }
    if (this.forAgent(handle.agent) !== undefined) {
      throw new Error(`the Agent for Member '${key.memberId}' is already installed under another key`)
    }
    this.byAddress.set(address, Object.freeze({
      key: Object.freeze({ memberId: key.memberId, workspaceId: key.workspaceId }),
      handle,
    }))
  }

  /**
   * Drop the entry only while it still holds this exact handle. A successor filed
   * under the same key after a swap must survive a retire that captured the
   * previous handle, so deleting by Member would release the wrong object.
   */
  removeExact(key: WorkspaceExecutionKey, handle: AgentHandle): boolean {
    const address = addressOf(key)
    const existing = this.byAddress.get(address)
    if (existing === undefined || existing.handle !== handle) return false
    this.byAddress.delete(address)
    return true
  }

  /**
   * A snapshot in install order, optionally narrowed to one Member. Each call
   * returns its own array, so a drain that already read it keeps every entry it
   * still has to release; a live view would empty beneath that loop.
   */
  entries(memberId?: AgentTeamMemberId): readonly OwnedWorkspaceExecution[] {
    const all = [...this.byAddress.values()]
    return Object.freeze(memberId === undefined ? all : all.filter(entry => entry.key.memberId === memberId))
  }
}

const addressOf = (key: WorkspaceExecutionKey): string => JSON.stringify([key.memberId, key.workspaceId])
