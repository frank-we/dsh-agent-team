import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { MemberConcurrencyAdmission } from '../src/member-concurrency-admission.ts'
import type { MemberConcurrencyBudget } from '../src/member-concurrency-admission.ts'
import type { AgentTeamMemberId } from '../src/types.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'

/** One address of one Member, as the Host names a reservation's owner. */
const keyOf = (memberId: string, workspaceId = 'w1'): WorkspaceExecutionKey =>
  ({ memberId: memberId as AgentTeamMemberId, workspaceId: workspaceId as never })

/** The admission only ever compares an Agent by identity, so a bare marker stands in for a live one. */
const agentOf = (name: string): Agent => ({ name } as unknown as Agent)

const limited = (maxParallelAttempts: number): MemberConcurrencyBudget => ({ kind: 'limited', maxParallelAttempts })
const unlimited: MemberConcurrencyBudget = { kind: 'unlimited' }

const newTurn = (admission: MemberConcurrencyAdmission, memberId: string, budget: MemberConcurrencyBudget,
  options: { workspaceId?: string, agent?: Agent, start?: () => void } = {}) =>
  admission.startNewTurn({
    key: keyOf(memberId, options.workspaceId),
    agent: options.agent ?? agentOf(memberId),
    budget,
    start: options.start ?? (() => {}),
  })

/**
 * The Member-wide admission budget, one cell per承重格.
 *
 * Every case here reads the Module alone: the Host wiring (which call sites go through it, which budget the
 * ledger resolves) is proven separately in the Host spec, so a green cell here never stands in for the wiring.
 */
describe('Member concurrency admission', () => {
  it('U1 keeps the legacy behaviour while the effective policy is unset', () => {
    const admission = new MemberConcurrencyAdmission()
    const start = vi.fn()
    expect(newTurn(admission, 'member:a', unlimited, { start })).toEqual({ kind: 'bypassed' })
    expect(start).toHaveBeenCalledTimes(1)
    // Nothing was taken: the same Member can still admit the single slot an explicit budget of one allows.
    expect(newTurn(admission, 'member:a', limited(1))).toMatchObject({ kind: 'started' })
    expect(newTurn(admission, 'member:a', limited(1))).toMatchObject({ kind: 'refused', reason: 'budget-exceeded' })
  })

  it('U3 admits up to the explicit budget across two addresses of the same Member', () => {
    const admission = new MemberConcurrencyAdmission()
    const first = newTurn(admission, 'member:a', limited(2), { workspaceId: 'w1' })
    const second = newTurn(admission, 'member:a', limited(2), { workspaceId: 'w2' })
    expect(first.kind).toBe('started')
    expect(second.kind).toBe('started')
    // The budget belongs to the Member, not the address: a second Workspace does not get its own two slots.
    expect(newTurn(admission, 'member:a', limited(2), { workspaceId: 'w3' })).toEqual({
      kind: 'refused',
      reason: 'budget-exceeded',
      detail: expect.stringContaining('starts no external effect and is not queued'),
    })
  })

  it('U4 refuses before any external effect, and the slot is reusable once released', () => {
    const admission = new MemberConcurrencyAdmission()
    const held = newTurn(admission, 'member:a', limited(1))
    if (held.kind !== 'started' || held.reservation === undefined) throw new Error('the first turn was not admitted')
    const start = vi.fn()
    expect(newTurn(admission, 'member:a', limited(1), { start })).toMatchObject({ kind: 'refused', reason: 'budget-exceeded' })
    // The refused turn produced no external effect at all — the start callback never ran.
    expect(start).not.toHaveBeenCalled()
    admission.release(held.reservation)
    expect(newTurn(admission, 'member:a', limited(1))).toMatchObject({ kind: 'started' })
  })

  it('U5 releases exactly one reservation, idempotently, and survives a throwing start', () => {
    const admission = new MemberConcurrencyAdmission()
    const first = newTurn(admission, 'member:a', limited(2))
    const second = newTurn(admission, 'member:a', limited(2))
    if (first.kind !== 'started' || second.kind !== 'started') throw new Error('two turns were not admitted')
    admission.release(first.reservation!)
    admission.release(first.reservation!)
    // Only one slot came back: the second reservation still holds, so the third turn is still refused.
    expect(newTurn(admission, 'member:a', limited(2))).toMatchObject({ kind: 'started' })
    expect(newTurn(admission, 'member:a', limited(2))).toMatchObject({ kind: 'refused' })
    // A start that throws takes no slot with it.
    const thrown = new Error('the turn never began')
    expect(() => admission.startNewTurn({ key: keyOf('member:b'), agent: agentOf('b'), budget: limited(1), start: () => { throw thrown } })).toThrow(thrown)
    expect(newTurn(admission, 'member:b', limited(1))).toMatchObject({ kind: 'started' })
  })

  it('U6 lets an already-running turn proceed without taking a second slot', () => {
    const admission = new MemberConcurrencyAdmission()
    const first = newTurn(admission, 'member:a', limited(1))
    expect(first).toMatchObject({ kind: 'started' })
    const steer = vi.fn()
    // A steer on the running turn is not a new turn: it neither consults the budget nor consumes a slot.
    expect(admission.startExistingTurn(steer)).toEqual({ kind: 'started' })
    expect(steer).toHaveBeenCalledTimes(1)
    expect(newTurn(admission, 'member:a', limited(1))).toMatchObject({ kind: 'refused' })
  })

  it('U8 refuses an unreadable or invalid budget instead of running the turn', () => {
    const admission = new MemberConcurrencyAdmission()
    for (const budget of [undefined, limited(0), limited(-1), limited(1.5), limited(Number.NaN)]) {
      const start = vi.fn()
      const outcome = admission.startNewTurn({ key: keyOf('member:a'), agent: agentOf('a'), budget: budget as MemberConcurrencyBudget | undefined, start })
      expect(outcome).toMatchObject({ kind: 'refused', reason: 'budget-unavailable' })
      expect(start).not.toHaveBeenCalled()
    }
  })

  it('U9 releases by address, by Member, or globally, and never across Members', () => {
    const admission = new MemberConcurrencyAdmission()
    const a1 = agentOf('a1')
    const a2 = agentOf('a2')
    const b1 = agentOf('b1')
    expect(newTurn(admission, 'member:a', limited(2), { workspaceId: 'w1', agent: a1 })).toMatchObject({ kind: 'started' })
    expect(newTurn(admission, 'member:a', limited(2), { workspaceId: 'w2', agent: a2 })).toMatchObject({ kind: 'started' })
    expect(newTurn(admission, 'member:b', limited(1), { workspaceId: 'w1', agent: b1 })).toMatchObject({ kind: 'started' })
    // One address leaving frees that address only.
    admission.releaseKey(keyOf('member:a', 'w1'))
    expect(newTurn(admission, 'member:a', limited(2), { workspaceId: 'w1' })).toMatchObject({ kind: 'started' })
    expect(newTurn(admission, 'member:a', limited(2), { workspaceId: 'w2' })).toMatchObject({ kind: 'refused' })
    // A Member-wide release frees that Member's addresses and leaves the other Member's slot alone.
    admission.releaseMember('member:a' as AgentTeamMemberId)
    expect(newTurn(admission, 'member:a', limited(2), { workspaceId: 'w2' })).toMatchObject({ kind: 'started' })
    expect(newTurn(admission, 'member:b', limited(1), { workspaceId: 'w1' })).toMatchObject({ kind: 'refused' })
    // Disposal clears every Member and refuses every later turn.
    admission.dispose()
    expect(newTurn(admission, 'member:b', limited(1), { workspaceId: 'w1' })).toMatchObject({ kind: 'refused', reason: 'budget-unavailable' })
  })
})
