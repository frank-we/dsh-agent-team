import { describe, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { MemoryMediaPool } from './helpers/memory-backend.ts'
import { addLedgerMember, agentTeamHumanActor, alpha, harness, ledgerAtBoot, requestId } from './helpers/host-harness.ts'
import { carriesRuntimeSession, latestStoredSnapshotOf, originSessionOf } from './helpers/member-session.ts'
import { agentTeamOperationSchema } from '../src/spec.ts'

/**
 * The acceptance cells for `#113`: the runtime Member shape must not carry `sessionId`,
 * while the stored record keeps carrying it (the ledger's replay input).
 *
 * Both halves are needed. A cell that only checks the projection would pass if the field
 * were dropped from the storage schema too — which would stop every existing ledger from
 * opening. So the stored half is the control, not decoration.
 */
describe('#113 the runtime Member shape carries no Session; the stored snapshot still does', () => {
  it('drops the field from the projected Member read back through getMember', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha])
    try {
      const ledger = ledgerAtBoot(test)
      const { member } = await addLedgerMember(ledger, undefined)
      const projected = ledger.getMember(member.memberId)
      expect(projected).toBeDefined()
      expect(carriesRuntimeSession(projected!)).toBe(false)
      expect(Object.keys(projected!)).not.toContain('sessionId')
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('keeps the field out of every roster row the projection hands out', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha])
    try {
      const ledger = ledgerAtBoot(test)
      const { member } = await addLedgerMember(ledger, undefined)
      const roster = ledger.listMembers()
      const row = roster.find(entry => entry.memberId === member.memberId)
      expect(row).toBeDefined()
      expect(carriesRuntimeSession(row!)).toBe(false)
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('control: the stored snapshot still names the Session, and the helper reads it back', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha])
    try {
      const ledger = ledgerAtBoot(test)
      const { member } = await addLedgerMember(ledger, undefined)
      const created = SessionId(`session:${member.memberId}`)
      const stored = latestStoredSnapshotOf(ledger, member.memberId)
      expect(stored?.member.sessionId).toBe(created)
      expect(originSessionOf(ledger, member.memberId)).toBe(created)
      // The stored half is load-bearing, so bind it to the schema itself: a member
      // snapshot without `sessionId` must fail the operation schema, not merely
      // happen to be absent from this record (spec.ts memberSchema requires it).
      const withoutSession = { ...member } as Record<string, unknown>
      delete withoutSession.sessionId
      const parse = agentTeamOperationSchema.safeParse({
        sequence: 1, operationId: 'operation:probe-without-session', requestId: requestId('probe-without-session'),
        occurredAt: '2026-01-01T00:00:00.000Z', actor: { kind: 'human', handle: 'probe' }, previousOperationId: null,
        kind: 'team/member-added', data: { member: withoutSession, projectRefs: [] },
      })
      expect(parse.success).toBe(false)
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('keeps the field out of the projection after a non-created write path too (suspend)', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, actor } = await addLedgerMember(ledger, undefined)
      const suspended = await ledger.suspendMember({ requestId: requestId('suspend-probe'), actor: agentTeamHumanActor(), memberId: member.memberId })
      expect(suspended.committed).toBe(true)
      expect(carriesRuntimeSession(ledger.getMember(member.memberId)!)).toBe(false)
      const stored = latestStoredSnapshotOf(ledger, member.memberId)
      expect(stored?.member.sessionId).toBeDefined()
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('reconciliation: the origin read prefers the binding over the stored snapshot, in a world where they differ', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha])
    try {
      const ledger = ledgerAtBoot(test)
      const { member } = await addLedgerMember(ledger, undefined)
      const storedSession = SessionId(`session:${member.memberId}`)
      // A generation that the stored member snapshot never records: binding creation writes the
      // Binding only, so the newest snapshot still names the creation Session. That difference is
      // what gives this cell teeth — in an unswapped world both sources agree and the priority
      // order could be inverted without any cell noticing.
      const boundSession = SessionId(`session:${member.memberId}:second-generation`)
      const created = await ledger.createExecutionBinding({
        requestId: requestId('origin-reconcile-binding'), actor: { kind: 'host', handle: 'agent-team' } as const,
        memberId: member.memberId, workspaceId: alpha, sessionId: boundSession,
      })
      expect(created.committed).toBe(true)
      // Precondition control: the world really is one where the two sources disagree.
      expect(latestStoredSnapshotOf(ledger, member.memberId)?.member.sessionId).toBe(storedSession)
      expect(ledger.executionBindingOf(member.memberId, alpha)?.currentSessionId).toBe(boundSession)
      expect(storedSession).not.toBe(boundSession)
      // The claim under test: the origin read follows the Binding, not the last stored snapshot.
      expect(originSessionOf(ledger, member.memberId)).toBe(boundSession)
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })
})
