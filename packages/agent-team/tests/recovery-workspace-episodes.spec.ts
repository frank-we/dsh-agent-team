/**
 * #63 target: one Member's recovery episodes are keyed by its execution
 * address, not by the Member alone.
 *
 * These cells state the contract the card asks for, not the current behaviour:
 * they are red at the fixed base and turn green when the coordinator owns its
 * state by `WorkspaceExecutionKey`. The one exception is marked GUARD — it
 * records a property this card must not lose, and is expected to be green on
 * both sides of the change.
 *
 * Every observation is flattened to a string before it is compared: a key is a
 * plain frozen value, but the failure formatter is not the place to discover
 * that.
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import {
  RecoveryCoordinator, RECOVERY_DELAY_MS, RECOVERY_MAX_CONSECUTIVE_ERRORS, type RecoveryFact,
} from '../src/recovery.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'
import type { AgentTeamMemberId } from '../src/types.ts'

const member = 'member:shared' as AgentTeamMemberId
const alpha: WorkspaceExecutionKey = Object.freeze({ memberId: member, workspaceId: WorkspaceId('workspace:alpha') })
const beta: WorkspaceExecutionKey = Object.freeze({ memberId: member, workspaceId: WorkspaceId('workspace:beta') })
const other: WorkspaceExecutionKey = Object.freeze({ memberId: 'member:other' as AgentTeamMemberId, workspaceId: WorkspaceId('workspace:alpha') })

/** One address as a flat string: the only form these cells compare. */
const keyString = (key: WorkspaceExecutionKey): string => `${String(key.memberId)}@${String(key.workspaceId)}`

/**
 * The `scheduled` facts one address opened. A fact whose identity is missing is
 * not silently skipped: it simply does not match, so a Module that reports a
 * member id instead of a key fails here rather than passing on a subset.
 */
/** The address a fact reports, or the empty string when it reports none. */
function identityOf(fact: RecoveryFact): string {
  const key = (fact as { key?: WorkspaceExecutionKey }).key
  return key === undefined ? '' : keyString(key)
}

function scheduledFor(facts: readonly RecoveryFact[], key: WorkspaceExecutionKey): RecoveryFact[] {
  return facts.filter(fact => fact.kind === 'scheduled'
    && (fact as { key?: WorkspaceExecutionKey }).key !== undefined
    && keyString((fact as { key: WorkspaceExecutionKey }).key) === keyString(key))
}

function harness() {
  const wakeups: WorkspaceExecutionKey[] = []
  const facts: RecoveryFact[] = []
  const coordinator = new RecoveryCoordinator({
    wake: fired => { wakeups.push(fired) },
    report: fact => { facts.push(fact) },
  })
  return { coordinator, wakeups, facts }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('W1: two addresses of one Member count, arm, and stand down independently', () => {
  const { coordinator, facts } = harness()
  coordinator.onError(alpha, 'fetch failed')
  coordinator.onError(beta, 'fetch failed')
  // The same address again, as an equal value rather than the identical object:
  // a Module that indexes by object identity would open a third episode here.
  coordinator.onError({ ...beta }, 'HTTP 429')

  expect(scheduledFor(facts, alpha).map(fact => fact.kind === 'scheduled' ? fact.consecutiveFailures : 0),
    'alpha counts only its own occurrence').toEqual([1])
  expect(scheduledFor(facts, beta).map(fact => fact.kind === 'scheduled' ? fact.consecutiveFailures : 0),
    'beta counts its own two occurrences, the second equal-valued').toEqual([1, 2])
  expect(vi.getTimerCount(), 'three armed waits, not four').toBe(3)
})

it('W2 GUARD: the wake callback fires with the address the episode was opened for', () => {
  const { coordinator, wakeups } = harness()
  coordinator.onError(alpha, 'fetch failed')
  coordinator.onError(beta, 'fetch failed')
  coordinator.onError(beta, 'HTTP 429')
  // alpha's own wait is cancelled by its clean turn; beta's two survive.
  coordinator.onCleanTurnEnd(alpha)
  vi.advanceTimersByTime(RECOVERY_DELAY_MS * 3)

  expect(wakeups.map(keyString), 'only beta wakes, twice, by its own address').toEqual([keyString(beta), keyString(beta)])
})

it('W3: clearing one address leaves the other address of the same Member tracking', () => {
  const { coordinator, facts, wakeups } = harness()
  coordinator.onError(alpha, 'fetch failed')
  coordinator.onError(beta, 'fetch failed')
  coordinator.stopTracking(alpha, 'manual')

  const cleared = facts.filter(fact => fact.kind === 'cleared')
  expect(cleared.map(fact => fact.kind === 'cleared' ? identityOf(fact) : ''), 'only alpha reports its clear')
    .toEqual([keyString(alpha)])

  vi.advanceTimersByTime(RECOVERY_DELAY_MS)
  expect(wakeups.map(keyString), 'beta still wakes after alpha was cleared').toEqual([keyString(beta)])
})

it('W4: a Member-level stop clears every address that Member owns and no other Member', () => {
  const { coordinator, facts } = harness()
  coordinator.onError(alpha, 'fetch failed')
  coordinator.onError(beta, 'HTTP 429')
  coordinator.onError(other, 'fetch failed')

  // The Member-level stop is part of the Interface this card fixes: assert the
  // surface first, so the red names the missing contract instead of a crash.
  expect(typeof coordinator.stopMember, 'the Module exposes a Member-level stop').toBe('function')
  coordinator.stopMember(member, 'manual')

  const cleared = facts.filter(fact => fact.kind === 'cleared')
  expect(cleared.map(fact => fact.kind === 'cleared' ? identityOf(fact) : '').sort(),
    'the Member stop clears both of its addresses and leaves the other Member').toEqual([keyString(alpha), keyString(beta)].sort())
  expect(vi.getTimerCount(), 'the other Member keeps its armed wait').toBe(1)
  vi.advanceTimersByTime(RECOVERY_DELAY_MS)
  expect(facts.filter(fact => fact.kind === 'woke').map(fact => fact.kind === 'woke' ? identityOf(fact) : ''),
    'the surviving address is the other Member').toEqual([keyString(other)])
})

it('W5: dispose clears every real timer and reports one host-disposed clear per address', () => {
  const { coordinator, facts } = harness()
  coordinator.onError(alpha, 'fetch failed')
  coordinator.onError(beta, 'HTTP 429')
  expect(vi.getTimerCount()).toBe(2)

  coordinator.dispose()

  expect(vi.getTimerCount(), 'no armed wait survives the Host dispose').toBe(0)
  expect(facts.filter(fact => fact.kind === 'cleared' && fact.reason === 'host-disposed')
    .map(fact => fact.kind === 'cleared' ? identityOf(fact) : '').sort(),
  'each address is reported once').toEqual([keyString(alpha), keyString(beta)].sort())
})

it('W6: the policy constants stay at their accepted values', () => {
  expect(RECOVERY_DELAY_MS).toBe(120_000)
  expect(RECOVERY_MAX_CONSECUTIVE_ERRORS).toBe(3)
})

it('W7: the episode owns the address it was opened for, whatever the caller does to its object', () => {
  const { coordinator, facts, wakeups } = harness()
  const callerOwned = { memberId: member, workspaceId: WorkspaceId('workspace:alpha') }
  coordinator.onError(callerOwned, 'fetch failed')
  // The object belongs to the caller, not to the Module: TypeScript's `readonly`
  // is not a runtime freeze, and a later write must not move the episode.
  callerOwned.workspaceId = WorkspaceId('workspace:beta')

  expect(facts.filter(fact => fact.kind === 'scheduled').map(identityOf),
    'the scheduled fact still names the address the error arrived on').toEqual([keyString(alpha)])
  vi.advanceTimersByTime(RECOVERY_DELAY_MS)
  expect(wakeups.map(keyString), 'and the wake still goes there').toEqual([keyString(alpha)])

  // The same ownership decides what a stop addresses: the original one clears
  // this episode, the address the caller moved its object to owns nothing.
  const second = { memberId: member, workspaceId: WorkspaceId('workspace:alpha') }
  coordinator.onError(second, 'HTTP 429')
  second.workspaceId = WorkspaceId('workspace:beta')
  coordinator.stopTracking(beta, 'manual')
  expect(vi.getTimerCount(), 'stopping the other address leaves the original episode armed').toBe(1)
  coordinator.stopTracking(alpha, 'manual')
  expect(vi.getTimerCount(), 'and the original address still clears it').toBe(0)
})
