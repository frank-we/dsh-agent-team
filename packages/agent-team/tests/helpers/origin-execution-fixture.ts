import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type AgentTeam from '../../src/index.ts'
import type { AgentTeamMemberId } from '../../src/types.ts'

/** The test-owned view of one Member's origin execution entry. */
export interface OriginExecutionFixture {
  readonly key: { readonly memberId: AgentTeamMemberId; readonly workspaceId: WorkspaceId }
  read(): AgentHandle | undefined
  inject(handle: AgentHandle): void
  remove(): void
}

/**
 * The origin execution handle fixture every fault family writes through.
 *
 * It delegates to the one live handle store the Host already owns, so a later
 * index replacement changes this Adapter alone. The key is navigation for the
 * tests, never a cached runtime fact: it is captured from the durable Member
 * row, and nothing here adopts a Binding, mounts a preset, or disposes an
 * object the caller captured.
 */
export function originExecutionFixture(team: AgentTeam, memberId: AgentTeamMemberId): OriginExecutionFixture {
  const member = team['ledger']?.getMember(memberId)
  if (member === undefined) throw new Error('origin fixture requires a durable Member')
  const key = Object.freeze({ memberId, workspaceId: member.workspaceId })
  return {
    key,
    read: () => team['executionOwners'].lookup(key)?.handle,
    inject: handle => {
      // Replace, never overwrite: the store refuses a second occupant, so the
      // slot's current entry leaves by its own exact handle first. `:current`
      // is the slot's, not the caller's — the two differ whenever a successor
      // replaces a live generation.
      const current = team['executionOwners'].lookup(key)?.handle
      if (current !== undefined) team['executionOwners'].removeExact(key, current)
      team['executionOwners'].install(key, handle)
      // The notification record is published WITH the execution — activation
      // installs both at the same point (see the Host's activation step). A
      // fixture that installs the handle alone leaves the address with no
      // record, and every read then answers "not this address" — which looks
      // like a product decision rather than a missing fixture step.
      team['notifications'].install(key, handle.agent)
    },
    remove: () => {
      // The exact handle, never the key alone: a successor may already hold this
      // address. Note the inverse of the replace above — a Member that leaves
      // `enabled` has its origin entry drained by `disposeMemberSession`, so an
      // inject after a suspension lands on an empty slot and must not be read as
      // "a second key survived".
      const current = team['executionOwners'].lookup(key)?.handle
      if (current !== undefined) team['executionOwners'].removeExact(key, current)
    },
  }
}
