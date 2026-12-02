import { afterEach, describe, expect, it, vi } from 'vitest'
// Every test here boots a Host over a throwaway tree, and the windows lane has
// stretched one cold replay to 2.7s against vitest's 5s default (worst of 11 CI
// runs, 2026-09-17..21). The SQLite case below keeps its own 30s argument.
vi.setConfig({ testTimeout: 30_000 })
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionLogOffset } from '@deepseek-ai/dsh-session'
import { addLedgerMember, alpha, agentTeamHumanActor, harness, ledgerAtBoot, requestId, sqliteHarness } from './helpers/host-harness.ts'
import type { TeamHarness } from './helpers/host-harness.ts'
import { agentTeamHostActor } from '../src/ledger.ts'
import { agentTeamOperationSchema } from '../src/spec.ts'
import type { StoredAgentTeamMember, AgentTeamAgentMember, AgentTeamOperation, AgentTeamOperationId, AgentTeamRequestId } from '../src/types.ts'
import { storedMember } from '../src/types/entities.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

const operationTable = (test: TeamHarness) => test.facility.get('agent_team')!.table('operations')

/**
 * One enabled Member that already carries the Host's creation-time baseline.
 * The mount-time adoption a later Host performs for a pre-unified Member is a
 * different writer; starting unified keeps the reopened medium a pure replay of
 * the records this spec wrote.
 */
const addUnifiedMember = async (ledger: ReturnType<typeof ledgerAtBoot>): Promise<{ readonly member: AgentTeamAgentMember; readonly sessionId: SessionId }> => {
  const memberId = `member:agent-${crypto.randomUUID()}`
  const sessionId = SessionId(`session:${memberId}`)
  const member = storedMember({
    memberId: memberId as never, workspaceId: alpha, handle: memberId.slice('member:'.length),
    description: 'Test Agent', presetId: 'team-member', privateMemoryPath: `/tmp/${memberId}`, state: 'enabled',
  }, sessionId)
  await ledger.addMember({
    requestId: requestId(`add:${memberId}`), actor: agentTeamHumanActor(), member, sessionId, handle: member.handle,
    description: member.description, presetId: member.presetId, workspaceId: alpha, projectRefs: [],
    baseline: { outcome: 'complete', grants: [] },
  })
  return { member: ledger.getMember(member.memberId)!, sessionId }
}

/** The stored records, ordered the way replay reads them. */
const recordsOf = (test: TeamHarness): Array<[string, AgentTeamOperation]> => [...operationTable(test).entries()]
  .map(([key, operation]) => [key, operation as AgentTeamOperation] as [string, AgentTeamOperation])
  .sort((left, right) => left[1].sequence - right[1].sequence)

/**
 * The record the retired Host writer used to commit, chained onto the stored
 * head. That writer is gone — origin Binding replacement owns the Session
 * transition now — so this kind reaches a ledger only as old medium, and every
 * assertion below is a cold read over bytes that already exist.
 */
const legacyRecycle = (
  head: [string, AgentTeamOperation],
  member: AgentTeamAgentMember & { readonly sessionId: SessionId },
  overrides: {
    readonly actor?: AgentTeamOperation['actor']
    readonly member?: AgentTeamAgentMember
    readonly previousSessionId?: SessionId
    readonly newSessionId?: SessionId
    readonly inputFromSeq?: SessionLogOffset
  } = {},
): AgentTeamOperation => {
  const newSessionId = overrides.newSessionId ?? SessionId('session:legacy-replay-target')
  return {
    operationId: `operation:legacy-recycle-${head[1].sequence + 1}` as AgentTeamOperationId,
    requestId: `request:legacy-recycle-${head[1].sequence + 1}` as AgentTeamRequestId,
    sequence: head[1].sequence + 1,
    previousOperationId: head[0] as AgentTeamOperationId,
    occurredAt: head[1].occurredAt,
    actor: overrides.actor ?? agentTeamHostActor(),
    kind: 'team/member-session-recycled',
    data: {
      member: overrides.member ?? storedMember(member, newSessionId),
      previousSessionId: overrides.previousSessionId ?? member.sessionId,
      newSessionId,
      inputFromSeq: overrides.inputFromSeq ?? 17 as SessionLogOffset,
    },
  } as AgentTeamOperation
}

describe('AgentTeam legacy Session recycling replay', () => {
  it('reads the retired Host record back as a Member move with its previous Session and input cutoff', async () => {
    const test = await harness()
    cleanups.push(async () => { await test.fiber.dispose(); await test.facility.closeAll() })
    const ledger = ledgerAtBoot(test)
    const { member, sessionId } = await addLedgerMember(ledger, undefined)
    const target = SessionId('session:legacy-replay-target')
    const record = legacyRecycle(recordsOf(test).at(-1)!, { ...member, sessionId }, { newSessionId: target })
    expect(agentTeamOperationSchema.safeParse(record).success, 'the fixture is a durable shape; only a cold reader proves it is history').toBe(true)
    await operationTable(test).put(record.operationId, record)
    const stored = structuredClone([...operationTable(test).entries()])

    const cold = ledgerAtBoot(test)
    // The full Member snapshot survives the move: only the sessionId changed.
    expect(cold.getMember(member.memberId), 'the projection carries no Session field').toEqual(member)
    expect(cold.storedSessionOf(member.memberId), 'the record carries the moved Session').toBe(target)
    expect(cold.previousSessionForMember(member.memberId)).toBe(sessionId)
    expect(cold.lastTransitionForMember(member.memberId)).toEqual({
      previousSessionId: sessionId, targetSessionId: target, inputFromSeq: 17,
    })
    cold.validate()
    expect([...operationTable(test).entries()], 'a cold read never rewrites the stored bytes').toEqual(stored)
  })

  it('refuses a shape-valid recycling history that disagrees with the ledger it lands on', async () => {
    const cases: ReadonlyArray<{
      readonly name: string
      readonly forge: (member: AgentTeamAgentMember, head: [string, AgentTeamOperation], sessionId: SessionId) => AgentTeamOperation
      readonly reason: RegExp
      readonly before?: (ledger: ReturnType<typeof ledgerAtBoot>, member: AgentTeamAgentMember) => Promise<unknown>
    }> = [
      {
        // A Human or Member actor is a legal shape; only the Host's own history
        // authorizes a recycle, and the parser cannot know that.
        name: 'an actor that is not the Host',
        forge: (member, head, sessionId) => legacyRecycle(head, { ...member, sessionId }, { actor: agentTeamHumanActor() }),
        reason: /invalid Member session recycling authority/,
      },
      {
        // The Member is bound to another Session: a recorded move from a
        // Session it never ran on is not this ledger's history.
        name: 'a previous Session the Member never ran on',
        forge: (member, head, sessionId) => legacyRecycle(head, { ...member, sessionId }, { previousSessionId: SessionId('session:legacy-stale') }),
        reason: /invalid Member session recycling/,
      },
      {
        // The snapshot moves more than the sessionId — identity facts are not
        // this record's to rewrite.
        name: 'a snapshot that rewrites Member facts',
        forge: (member, head, sessionId) => legacyRecycle(head, { ...member, sessionId }, {
          member: storedMember({ ...member, handle: 'impostor' }, SessionId('session:legacy-replay-target')),
        }),
        reason: /invalid Member session recycling/,
      },
      {
        name: 'a Member that lands on a Session other than the recorded target',
        forge: (member, head, sessionId) => legacyRecycle(head, { ...member, sessionId }, {
          member: storedMember(member, sessionId),
        }),
        reason: /invalid Member session recycling/,
      },
      {
        // The prior generation must still be enabled: recycling a suspended
        // Member is not a history this ledger can have recorded.
        name: 'a prior Member that is not enabled',
        before: async (ledger, member) => {
          await ledger.suspendMember({ requestId: requestId('legacy-suspend'), memberId: member.memberId, actor: agentTeamHumanActor() })
        },
        forge: (member, head, sessionId) => legacyRecycle(head, { ...member, sessionId }),
        reason: /invalid Member session recycling/,
      },
      {
        // "Move" has to move: a record naming one Session as both the retired
        // and the target states no transition at all, and this is the only
        // clause that says so — the snapshot and target checks both pass there.
        name: 'a move that leaves the Member on the same Session',
        forge: (member, head, sessionId) => legacyRecycle(head, { ...member, sessionId }, {
          previousSessionId: sessionId, newSessionId: sessionId,
        }),
        reason: /invalid Member session recycling/,
      },
    ]

    for (const scenario of cases) {
      const test = await harness()
      cleanups.push(async () => { await test.fiber.dispose(); await test.facility.closeAll() })
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      if (scenario.before !== undefined) await scenario.before(ledger, member)
      const record = scenario.forge(member, recordsOf(test).at(-1)!, sessionId)
      expect(agentTeamOperationSchema.safeParse(record).success,
        `${scenario.name}: the forged history must parse, so the refusal comes from replay validation rather than the parser`).toBe(true)
      await operationTable(test).put(record.operationId, record)
      expect(() => ledgerAtBoot(test), `${scenario.name}: a cold read must refuse this history`).toThrow(scenario.reason)
    }
  })

  it('replays the same Member move from a real SQLite file after the medium is closed and reopened', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-team-session-recycling-'))
    const path = join(root, 'team.sqlite')
    const harnesses: Array<Awaited<ReturnType<typeof sqliteHarness>>> = []
    try {
      const first = await sqliteHarness(path)
      harnesses.push(first)
      const ledger = ledgerAtBoot(first)
      const { member, sessionId } = await addUnifiedMember(ledger)
      const target = SessionId('session:sqlite-replay-target')
      const record = legacyRecycle(recordsOf(first).at(-1)!, { ...member, sessionId }, { newSessionId: target })
      await operationTable(first).put(record.operationId, record)
      const stored = structuredClone(recordsOf(first))
      await first.fiber.dispose(); await first.facility.closeAll(); await first.backend.close()

      const second = await sqliteHarness(path)
      harnesses.push(second)
      const replay = ledgerAtBoot(second)
      expect(replay.getMember(member.memberId)).toEqual(member)
      expect(replay.storedSessionOf(member.memberId)).toBe(target)
      expect(replay.previousSessionForMember(member.memberId)).toBe(sessionId)
      expect(replay.lastTransitionForMember(member.memberId)).toEqual({
        previousSessionId: sessionId, targetSessionId: target, inputFromSeq: 17,
      })
      replay.validate()
      expect(recordsOf(second), 'the reopened medium holds exactly the stored records').toEqual(stored)
    } finally {
      for (const test of harnesses) {
        try { await test.fiber.dispose(); await test.facility.closeAll(); await test.backend.close() } catch { /* already closed by the case */ }
      }
      await rm(root, { recursive: true, force: true })
    }
  })
})
