import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { MemberConcurrencyAdmission } from '../src/member-concurrency-admission.ts'
import type { MemberConcurrencyBudget } from '../src/member-concurrency-admission.ts'
import { SessionPromptAdmissionAdapter } from '../src/session-prompt-admission.ts'
import type { SessionPromptAdmissionTarget, SessionPromptAdmissionVerdict } from '../src/session-prompt-admission.ts'
import type { AgentTeamMemberId } from '../src/types.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'

const sessionOf = (name: string): SessionId => `session:${name}` as SessionId
const keyOf = (memberId: string, workspaceId: string): WorkspaceExecutionKey =>
  ({ memberId: memberId as AgentTeamMemberId, workspaceId: workspaceId as never })
const agentOf = (name: string, status: 'idle' | 'running' = 'idle'): Agent =>
  ({ id: `agent:${name}`, status } as unknown as Agent)

/** One adapter over a real admission, a fixed verdict per Session, and a real budget per address. */
function adapterOf(options: {
  readonly verdict: (sessionId: SessionId) => SessionPromptAdmissionVerdict
  readonly budget?: (target: SessionPromptAdmissionTarget) => MemberConcurrencyBudget | undefined
  readonly admission?: MemberConcurrencyAdmission | undefined
}) {
  const admission = options.admission ?? new MemberConcurrencyAdmission()
  const adapter = new SessionPromptAdmissionAdapter({
    classifier: () => ({ classify: submission => options.verdict(submission.sessionId) }),
    admission: () => admission,
    budgetFor: target => (options.budget === undefined ? { kind: 'unlimited' } : options.budget(target)),
  }, {} as never)
  adapter.open()
  return { adapter, admission }
}

const teamVerdict = (agent: Agent, memberId = 'member:a'): SessionPromptAdmissionVerdict =>
  ({ kind: 'team-member', memberId: memberId as AgentTeamMemberId, key: keyOf(memberId, 'w1'), agent })

/**
 * The composer prompt rides the same Member budget as every Team-owned followup.
 *
 * These cells read the Team-owned prompt seam alone: the Host that installs it over `sessionController.prompt`
 * is proven by the Host specs, so a green cell here means "the seam budgets what it is told to budget", not
 * "the assembled Host intercepts every call" — the adapter's own `support().limits` says which calls escape.
 */
describe('session prompt admission', () => {
  it('U7 runs an ordinary Session through the original method and consults no budget', () => {
    const started = vi.fn((request: unknown) => ({ ran: request }))
    const { adapter, admission } = adapterOf({ verdict: () => ({ kind: 'ordinary' }) })
    const newTurn = vi.spyOn(admission, 'startNewTurn')
    const existing = vi.spyOn(admission, 'startExistingTurn')
    expect(adapter.dispatch({}, started, [{ sessionId: sessionOf('ordinary') }])).toEqual({ ran: { sessionId: sessionOf('ordinary') } })
    expect(started).toHaveBeenCalledTimes(1)
    expect(newTurn).not.toHaveBeenCalled()
    expect(existing).not.toHaveBeenCalled()
  })

  it('U7 holds a Member slot for a Team Session and refuses the next one before it starts', () => {
    const started = vi.fn(() => 'ran')
    const agent = agentOf('a')
    const { adapter } = adapterOf({
      verdict: () => teamVerdict(agent),
      budget: () => ({ kind: 'limited', maxParallelAttempts: 1 }),
    })
    expect(adapter.dispatch({}, started, [{ sessionId: sessionOf('team') }])).toBe('ran')
    expect(started).toHaveBeenCalledTimes(1)
    // The second prompt is refused before the original method runs, with the actionable typed error.
    expect(() => adapter.dispatch({}, started, [{ sessionId: sessionOf('team') }])).toThrowError(/already runs 1 of 1 admitted new turns/)
    expect(started).toHaveBeenCalledTimes(1)
  })

  it('U7 refuses a budget it cannot read instead of running the prompt', () => {
    const started = vi.fn(() => 'ran')
    const { adapter } = adapterOf({ verdict: () => teamVerdict(agentOf('a')), budget: () => undefined })
    expect(() => adapter.dispatch({}, started, [{ sessionId: sessionOf('team') }])).toThrowError(/cannot be enforced/)
    expect(started).not.toHaveBeenCalled()
  })

  it('U7 lets a steer on the running turn through without taking a second slot', () => {
    const started = vi.fn(() => 'ran')
    // The Agent's status decides the branch, so the cell flips it rather than building a second adapter.
    let agent = agentOf('a', 'running')
    const { adapter } = adapterOf({
      verdict: () => teamVerdict(agent),
      budget: () => ({ kind: 'limited', maxParallelAttempts: 1 }),
    })
    for (let index = 0; index < 3; index += 1) {
      expect(adapter.dispatch({}, started, [{ sessionId: sessionOf('team'), mode: 'steer' }])).toBe('ran')
    }
    expect(started).toHaveBeenCalledTimes(3)
    // Nothing was charged by those three steers: the same adapter still admits exactly one new turn.
    agent = agentOf('a', 'idle')
    expect(adapter.dispatch({}, started, [{ sessionId: sessionOf('team') }])).toBe('ran')
    expect(() => adapter.dispatch({}, started, [{ sessionId: sessionOf('team') }])).toThrowError(/already runs 1 of 1/)
    expect(started).toHaveBeenCalledTimes(4)
  })

  it('U7 refuses a prompt that carries no Session identity rather than guessing', () => {
    const started = vi.fn(() => 'ran')
    const { adapter } = adapterOf({ verdict: () => teamVerdict(agentOf('a')) })
    expect(() => adapter.dispatch({}, started, [{ body: 'no session here' }])).toThrowError(/carries no Session identity/)
    expect(started).not.toHaveBeenCalled()
  })

  it('U7 hands the slot back when the started prompt rejects asynchronously', async () => {
    const agent = agentOf('a')
    const { adapter } = adapterOf({
      verdict: () => teamVerdict(agent),
      budget: () => ({ kind: 'limited', maxParallelAttempts: 1 }),
    })
    const rejecting = vi.fn(() => Promise.reject(new Error('the gateway refused the prompt')))
    await expect(Promise.resolve(adapter.dispatch({}, rejecting, [{ sessionId: sessionOf('team') }]))).rejects.toThrow('the gateway refused the prompt')
    // The rejected admission must not keep the Member permanently refused.
    expect(adapter.dispatch({}, () => 'ran', [{ sessionId: sessionOf('team') }])).toBe('ran')
  })

  it('U7 refuses every prompt while the seam is closed', () => {
    const started = vi.fn(() => 'ran')
    const { adapter } = adapterOf({ verdict: () => ({ kind: 'ordinary' }) })
    adapter.close()
    expect(() => adapter.dispatch({}, started, [{ sessionId: sessionOf('ordinary') }])).toThrowError(/not ready/)
    expect(started).not.toHaveBeenCalled()
  })
})
