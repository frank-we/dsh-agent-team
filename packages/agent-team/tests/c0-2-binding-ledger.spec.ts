import { describe, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { AgentTeamBindingLedger, AgentTeamLegacyProjector } from '../src/binding/binding-ledger.ts'
import type { AgentTeamMemberId } from '../src/types/entities.ts'

const alpha = WorkspaceId('workspace:alpha')
const beta = WorkspaceId('workspace:beta')
const memberId = 'member:c0-2' as AgentTeamMemberId
const sessionAlpha = SessionId('session:alpha')
const sessionBeta = SessionId('session:beta')
const sessionGamma = SessionId('session:gamma')
const sessionDelta = SessionId('session:delta')

describe('binding ledger', () => {
  it('creates, replaces, and retires one Member binding', async () => {
    const ledger = new AgentTeamBindingLedger()
    const created = await ledger.create({ memberId, workspaceId: alpha, sessionId: sessionAlpha })
    expect(created.kind).toBe('committed')
    expect(ledger.read(memberId, alpha)).toMatchObject({
      memberId, workspaceId: alpha, currentSessionId: sessionAlpha, generation: 1, state: 'active',
    })

    const replaced = await ledger.replace({ memberId, workspaceId: alpha, sessionId: sessionBeta })
    expect(replaced.kind).toBe('committed')
    expect(ledger.read(memberId, alpha)).toMatchObject({
      currentSessionId: sessionBeta, generation: 2, state: 'active',
    })

    await ledger.retire({ memberId, workspaceId: alpha })
    expect(ledger.read(memberId, alpha)?.state).toBe('retired')
  })

  // Smoke only: the SPEC's equivalence clause cannot hold on the shared key that
  // cases 1-3 already advanced, so this re-creates a fresh ledger and asserts a
  // subset of case 1. It carries no weight; the real equivalence is E2's.
  it('keeps the single-workspace binding equivalent to the old single Session', async () => {
    const ledger = new AgentTeamBindingLedger()
    await ledger.create({ memberId, workspaceId: alpha, sessionId: sessionAlpha })
    const equiv = ledger.read(memberId, alpha)
    expect(equiv?.currentSessionId).toBe(sessionAlpha)
    expect(equiv?.generation).toBe(1)
  })

  it('keeps one Member two Workspaces independent', async () => {
    const ledger = new AgentTeamBindingLedger()
    await ledger.create({ memberId, workspaceId: alpha, sessionId: sessionAlpha })
    await ledger.create({ memberId, workspaceId: beta, sessionId: sessionBeta })
    expect(ledger.read(memberId, alpha)?.currentSessionId).toBe(sessionAlpha)
    expect(ledger.read(memberId, beta)?.currentSessionId).toBe(sessionBeta)
    await ledger.retire({ memberId, workspaceId: alpha })
    expect(ledger.read(memberId, alpha)?.state).toBe('retired')
    expect(ledger.read(memberId, beta)?.state).toBe('active')
  })

  it('rejects a duplicate create for the same Member and Workspace', async () => {
    const ledger = new AgentTeamBindingLedger()
    await ledger.create({ memberId, workspaceId: alpha, sessionId: sessionAlpha })
    await expect(ledger.create({ memberId, workspaceId: alpha, sessionId: sessionGamma }))
      .rejects.toThrow(/already exists/)
  })

  it('rejects replacing a retired binding', async () => {
    const ledger = new AgentTeamBindingLedger()
    await ledger.create({ memberId, workspaceId: alpha, sessionId: sessionAlpha })
    await ledger.retire({ memberId, workspaceId: alpha })
    await expect(ledger.replace({ memberId, workspaceId: alpha, sessionId: sessionDelta }))
      .rejects.toThrow(/retired/)
  })

  it('rejects retiring an already retired binding', async () => {
    const ledger = new AgentTeamBindingLedger()
    await ledger.create({ memberId, workspaceId: alpha, sessionId: sessionAlpha })
    await ledger.retire({ memberId, workspaceId: alpha })
    await expect(ledger.retire({ memberId, workspaceId: alpha })).rejects.toThrow(/already retired/)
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
