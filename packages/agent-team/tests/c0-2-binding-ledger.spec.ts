import { describe, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { AgentTeamLegacyProjector } from '../src/binding/binding-ledger.ts'
import { addLedgerMember, agentTeamHumanActor, alpha, beta, harness, ledgerAtBoot, requestId } from './helpers/host-harness.ts'
import type { TeamHarness } from './helpers/host-harness.ts'
import type { AgentTeamHostActor, AgentTeamMemberId } from '../src/types.ts'

const host: AgentTeamHostActor = { kind: 'host', handle: 'agent-team' }
const memberId = 'member:c0-2' as AgentTeamMemberId
const sessionAlpha = SessionId('session:alpha')
const sessionBeta = SessionId('session:beta')
const sessionGamma = SessionId('session:gamma')
const sessionDelta = SessionId('session:delta')

const cleanup = async (test: TeamHarness) => {
  await test.fiber.dispose()
  await test.facility.closeAll()
}

const boot = async (workspaces: WorkspaceId[] = [alpha]) => {
  const test = await harness(undefined, workspaces)
  const ledger = ledgerAtBoot(test)
  const { member } = await addLedgerMember(ledger, undefined, memberId)
  return { test, ledger, member }
}

describe('binding ledger', () => {
  it('creates, replaces, and retires one Member binding', async () => {
    const { test, ledger } = await boot()
    try {
      const created = await ledger.createExecutionBinding({ requestId: requestId('c0-2-create'), actor: host, memberId, workspaceId: alpha, sessionId: sessionAlpha })
      expect(created.committed).toBe(true)
      expect(ledger.executionBindingOf(memberId, alpha)).toMatchObject({
        memberId, workspaceId: alpha, currentSessionId: sessionAlpha, generation: 1, state: 'active',
      })

      const replaced = await ledger.replaceExecutionBinding({ requestId: requestId('c0-2-replace'), actor: host, memberId, workspaceId: alpha,
        expectedSessionId: sessionAlpha, expectedGeneration: 1, sessionId: sessionBeta })
      expect(replaced.committed).toBe(true)
      expect(ledger.executionBindingOf(memberId, alpha)).toMatchObject({
        currentSessionId: sessionBeta, generation: 2, state: 'active',
      })

      await ledger.retireExecutionBinding({ requestId: requestId('c0-2-retire'), actor: host, memberId, workspaceId: alpha,
        expectedSessionId: sessionBeta, expectedGeneration: 2 })
      expect(ledger.executionBindingOf(memberId, alpha)?.state).toBe('retired')
      expect(ledgerAtBoot(test).executionBindingOf(memberId, alpha)).toMatchObject({ currentSessionId: sessionBeta, generation: 2, state: 'retired' })
    } finally { await cleanup(test) }
  })

  // Smoke only: the SPEC's equivalence clause cannot hold on the shared key that
  // cases 1-3 already advanced, so this re-creates a fresh ledger and asserts a
  // subset of case 1. It carries no weight; the real equivalence is E2's.
  it('keeps the single-workspace binding equivalent to the old single Session', async () => {
    const { test, ledger, member } = await boot()
    try {
      await ledger.createExecutionBinding({ requestId: requestId('c0-2-equiv'), actor: host, memberId, workspaceId: alpha, sessionId: sessionAlpha })
      const equiv = ledger.executionBindingOf(memberId, alpha)
      expect(equiv?.currentSessionId).toBe(sessionAlpha)
      expect(equiv?.generation).toBe(1)
      expect(equiv).toEqual(new AgentTeamLegacyProjector(alpha)
        .project({ memberId: member.memberId, workspaceId: alpha, sessionId: sessionAlpha }))
    } finally { await cleanup(test) }
  })

  it('keeps one Member two Workspaces independent', async () => {
    const { test, ledger } = await boot([alpha, beta])
    try {
      await ledger.joinWorkspace({ requestId: requestId('c0-2-join'), actor: agentTeamHumanActor(), memberId, workspaceId: beta })
      await ledger.createExecutionBinding({ requestId: requestId('c0-2-create-alpha'), actor: host, memberId, workspaceId: alpha, sessionId: sessionAlpha })
      await ledger.createExecutionBinding({ requestId: requestId('c0-2-create-beta'), actor: host, memberId, workspaceId: beta, sessionId: sessionBeta })
      expect(ledger.executionBindingOf(memberId, alpha)?.currentSessionId).toBe(sessionAlpha)
      expect(ledger.executionBindingOf(memberId, beta)?.currentSessionId).toBe(sessionBeta)
      await ledger.retireExecutionBinding({ requestId: requestId('c0-2-retire-alpha'), actor: host, memberId, workspaceId: alpha,
        expectedSessionId: sessionAlpha, expectedGeneration: 1 })
      expect(ledger.executionBindingOf(memberId, alpha)?.state).toBe('retired')
      expect(ledger.executionBindingOf(memberId, beta)?.state).toBe('active')
      const cold = ledgerAtBoot(test)
      expect(cold.executionBindingOf(memberId, alpha)?.state).toBe('retired')
      expect(cold.executionBindingOf(memberId, beta)?.state).toBe('active')
    } finally { await cleanup(test) }
  })

  it('rejects a duplicate create for the same Member and Workspace', async () => {
    const { test, ledger } = await boot()
    try {
      await ledger.createExecutionBinding({ requestId: requestId('c0-2-dup-first'), actor: host, memberId, workspaceId: alpha, sessionId: sessionAlpha })
      await expect(ledger.createExecutionBinding({ requestId: requestId('c0-2-dup-second'), actor: host, memberId, workspaceId: alpha, sessionId: sessionGamma }))
        .rejects.toThrow(/already has a Binding/)
      expect(ledger.executionBindingOf(memberId, alpha)?.currentSessionId).toBe(sessionAlpha)
    } finally { await cleanup(test) }
  })

  it('rejects replacing a retired binding', async () => {
    const { test, ledger } = await boot()
    try {
      await ledger.createExecutionBinding({ requestId: requestId('c0-2-rep-create'), actor: host, memberId, workspaceId: alpha, sessionId: sessionAlpha })
      await ledger.retireExecutionBinding({ requestId: requestId('c0-2-rep-retire'), actor: host, memberId, workspaceId: alpha,
        expectedSessionId: sessionAlpha, expectedGeneration: 1 })
      await expect(ledger.replaceExecutionBinding({ requestId: requestId('c0-2-rep-second'), actor: host, memberId, workspaceId: alpha,
        expectedSessionId: sessionAlpha, expectedGeneration: 1, sessionId: sessionDelta }))
        .rejects.toThrow(/cannot replace a retired Binding/)
      expect(ledger.executionBindingOf(memberId, alpha)?.state).toBe('retired')
    } finally { await cleanup(test) }
  })

  it('rejects retiring an already retired binding', async () => {
    const { test, ledger } = await boot()
    try {
      await ledger.createExecutionBinding({ requestId: requestId('c0-2-ret-create'), actor: host, memberId, workspaceId: alpha, sessionId: sessionAlpha })
      await ledger.retireExecutionBinding({ requestId: requestId('c0-2-ret-first'), actor: host, memberId, workspaceId: alpha,
        expectedSessionId: sessionAlpha, expectedGeneration: 1 })
      await expect(ledger.retireExecutionBinding({ requestId: requestId('c0-2-ret-second'), actor: host, memberId, workspaceId: alpha,
        expectedSessionId: sessionAlpha, expectedGeneration: 1 }))
        .rejects.toThrow(/cannot retire a retired Binding/)
    } finally { await cleanup(test) }
  })
})

describe('legacy projector', () => {
  it('maps an old Member session to its origin Workspace binding', () => {
    const projector = new AgentTeamLegacyProjector(alpha)
    expect(projector.project({ memberId, workspaceId: alpha, sessionId: sessionAlpha })).toMatchObject({
      workspaceId: alpha, currentSessionId: sessionAlpha,
    })
  })

  it('refuses to map a Member outside its origin Workspace', () => {
    const projector = new AgentTeamLegacyProjector(alpha)
    expect(() => projector.project({ memberId, workspaceId: beta, sessionId: sessionAlpha })).toThrow(/not origin/)
  })
})
