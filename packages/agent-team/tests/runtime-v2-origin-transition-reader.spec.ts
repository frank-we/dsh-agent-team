import { originSessionFor } from './helpers/member-session.ts'
import { describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionLogOffset } from '@deepseek-ai/dsh-session'
import { AgentTeamLegacyProjector } from '../src/binding/binding-ledger.ts'
import { agentTeamHumanActor, alpha, beta, harness, ledgerAtBoot, requestId, sqliteHarness } from './helpers/host-harness.ts'
import type { TeamHarness } from './helpers/host-harness.ts'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { agentTeamOperationSchema } from '../src/spec.ts'
import type { AgentTeamAgentMember, AgentTeamHostActor, AgentTeamOperation, AgentTeamOperationId, AgentTeamRequestId, StoredAgentTeamMember } from '../src/types.ts'

const host: AgentTeamHostActor = agentTeamHostActor()
const sessionOf = (value: string) => SessionId(value)

const cleanup = async (test: TeamHarness) => {
  await test.fiber.dispose()
  await test.facility.closeAll()
}

const operationTable = (test: TeamHarness) => test.facility.get('agent_team')!.table('operations')
const operationCount = (ledger: AgentTeamLedger) => ledger.status().operationCount

type Recorded = [string, AgentTeamOperation]

const recordsOf = (test: TeamHarness): Recorded[] => [...operationTable(test).entries()]
  .map(([key, operation]) => [key, operation as AgentTeamOperation] as Recorded)
  .sort((left, right) => left[1].sequence - right[1].sequence)

type LegacyKind = 'team/member-session-renewed' | 'team/member-session-recycled' | 'team/member-session-rolled-over'

const kinds: readonly LegacyKind[] = ['team/member-session-renewed', 'team/member-session-rolled-over', 'team/member-session-recycled']

/**
 * One enabled Member that already carries the Host's creation-time baseline.
 * A later Host startup adopts a pre-unified Member with its own record, which
 * would make a reopened medium differ from the bytes this spec wrote; starting
 * unified keeps that comparison about the transition records alone.
 */
const addUnifiedMember = async (ledger: AgentTeamLedger): Promise<AgentTeamAgentMember> => {
  const memberId = `member:agent-${crypto.randomUUID()}`
  const sessionId = SessionId(`session:${memberId}`)
    const member = {
    memberId, workspaceId: alpha, handle: memberId.slice('member:'.length),
    description: 'Test Agent', presetId: 'team-member', privateMemoryPath: `/tmp/${memberId}`, state: 'enabled',
  } as unknown as StoredAgentTeamMember
  await ledger.addMember({
    requestId: requestId(`add:${memberId}`), actor: agentTeamHumanActor(), member, sessionId, handle: member.handle,
    description: member.description, presetId: member.presetId, workspaceId: alpha, projectRefs: [],
    baseline: { outcome: 'complete', grants: [] },
  })
  return ledger.getMember(member.memberId)!
}

/**
 * Append one transition the retired writers used to commit, chained onto the
 * stored head. Those writers are gone — origin Binding replacement owns the
 * Session transition now — so these kinds reach a ledger only as old medium,
 * and every assertion below is a cold read over bytes that already exist.
 */
const appendLegacyTransition = async (
  test: TeamHarness,
  member: AgentTeamAgentMember,
  kind: LegacyKind,
  options: { readonly target?: SessionId; readonly inputFromSeq?: SessionLogOffset } = {},
): Promise<{ readonly previous: SessionId; readonly target: SessionId }> => {
  const head = recordsOf(test).at(-1)!
  const previous = originSessionFor(ledgerAtBoot(test), member)
  const target = options.target ?? sessionOf(`session:legacy-${kind.slice('team/member-session-'.length)}-target`)
  const moved = { ...member, sessionId: target }
  const data = kind === 'team/member-session-renewed'
    ? { member: moved, previousSessionId: previous }
    : kind === 'team/member-session-recycled'
      ? { member: moved, previousSessionId: previous, newSessionId: target, ...(options.inputFromSeq === undefined ? {} : { inputFromSeq: options.inputFromSeq }) }
      : { member: moved, previousSessionId: previous, newSessionId: target, handoffEventSeq: 7 as never, trigger: 'model' as const }
  const operation = {
    operationId: `operation:legacy-${head[1].sequence + 1}` as AgentTeamOperationId,
    requestId: `request:legacy-${head[1].sequence + 1}` as AgentTeamRequestId,
    sequence: head[1].sequence + 1,
    previousOperationId: head[0] as AgentTeamOperationId,
    occurredAt: head[1].occurredAt,
    actor: kind === 'team/member-session-rolled-over'
      ? { kind: 'member' as const, memberId: member.memberId, handle: member.handle }
      : kind === 'team/member-session-recycled' ? host : agentTeamHumanActor(),
    kind,
    data,
  } as AgentTeamOperation
  expect(agentTeamOperationSchema.safeParse(operation).success,
    'the fixture is a durable shape; only a cold reader proves it is history').toBe(true)
  await operationTable(test).put(operation.operationId, operation)
  return { previous, target }
}

/** Adopt the origin Binding the way the Host does on first startup over an older medium. */
const adoptOrigin = async (ledger: AgentTeamLedger, memberId: AgentTeamAgentMember['memberId']) => {
  const adopted = await new AgentTeamLegacyProjector(alpha).adopt(ledger, memberId)
  expect(adopted.committed, 'the first adoption over an older medium commits').toBe(true)
  return adopted.binding
}

describe('AgentTeam origin execution-transition reader', () => {
  it('keeps the legacy recovery step for each stored transition once the origin Binding is adopted', async () => {
    for (const kind of kinds) {
      const test = await harness()
      try {
        const ledger = ledgerAtBoot(test)
        const member = await addUnifiedMember(ledger)
        const { previous, target } = await appendLegacyTransition(test, member, kind)

        // Before adoption there is no Binding, so there is no step to hand out — and
        // reading must not invent one by appending a record.
        const unbound = ledgerAtBoot(test)
        const head = operationCount(unbound)
        expect(unbound.executionTransitionOf(member.memberId, alpha), `${kind}: no Binding, no recovery step`).toBeUndefined()
        expect(operationCount(unbound), `${kind}: the read appends nothing`).toBe(head)

        await adoptOrigin(unbound, member.memberId)
        const stored = structuredClone([...operationTable(test).entries()])
        const cold = ledgerAtBoot(test)
        const step = cold.executionTransitionOf(member.memberId, alpha)
        expect(step, `${kind}: the adopted origin Binding recovers the stored move`).toEqual({ previousSessionId: previous, targetSessionId: target })
        expect('inputFromSeq' in step!, `${kind}: a kind without a cutoff keeps the field absent`).toBe(false)
        expect([...operationTable(test).entries()], `${kind}: a cold read never rewrites the stored bytes`).toEqual(stored)
        // The projection keeps every recorded fact but no Session field; the stored snapshot still names the target.
        expect(cold.getMember(member.memberId), `${kind}: the replay keeps the recorded Member facts`).toEqual({ ...member })
        expect(Object.hasOwn(cold.getMember(member.memberId)!, 'sessionId'), `${kind}: the projection carries no Session field`).toBe(false)
        expect(cold.storedSessionOf(member.memberId), `${kind}: the stored snapshot names the target`).toBe(target)
      } finally { await cleanup(test) }
    }
  })

  it('keeps the cutoff exactly as the stored record shaped it: absent, zero, or positive', async () => {
    for (const inputFromSeq of [undefined, 0, 42]) {
      const test = await harness()
      try {
        const ledger = ledgerAtBoot(test)
        const member = await addUnifiedMember(ledger)
        const { previous, target } = await appendLegacyTransition(test, member, 'team/member-session-recycled',
          inputFromSeq === undefined ? {} : { inputFromSeq: inputFromSeq as SessionLogOffset })
        const fresh = ledgerAtBoot(test)
        await adoptOrigin(fresh, member.memberId)
        const step = ledgerAtBoot(test).executionTransitionOf(member.memberId, alpha)
        expect(step, `cutoff ${String(inputFromSeq)}`).toEqual(inputFromSeq === undefined
          ? { previousSessionId: previous, targetSessionId: target }
          : { previousSessionId: previous, targetSessionId: target, inputFromSeq })
        expect('inputFromSeq' in step!, `cutoff ${String(inputFromSeq)} keeps that shape`).toBe(inputFromSeq !== undefined)
      } finally { await cleanup(test) }
    }
  })

  it('gates the stored step on the target the record names, not on the Member row', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const member = await addUnifiedMember(ledger)
      const { target } = await appendLegacyTransition(test, member, 'team/member-session-recycled', { inputFromSeq: 9 as SessionLogOffset })
      // A first adoption that names a different Session is not a history this
      // record explains: the record's own target must gate the answer.
      const fresh = ledgerAtBoot(test)
      await fresh.createExecutionBinding({ requestId: requestId('reader-elsewhere'), actor: host, memberId: member.memberId,
        workspaceId: alpha, sessionId: sessionOf('session:reader-elsewhere') })
      const elsewhere = ledgerAtBoot(test)
      expect(elsewhere.executionTransitionOf(member.memberId, alpha),
        'the record names another target, so it does not explain this Binding').toBeUndefined()
      expect(elsewhere.lastTransitionForMember(member.memberId)?.targetSessionId,
        'the legacy reader keeps naming the Member row it always named, not the Binding').toBe(target)
      expect(elsewhere.storedSessionOf(member.memberId),
        'the Member row still carries the recorded move').toBe(target)
    } finally { await cleanup(test) }
  })

  it('drops the legacy step once the Binding leaves its first generation, even on the same Session', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const member = await addUnifiedMember(ledger)
      const { target } = await appendLegacyTransition(test, member, 'team/member-session-renewed')
      const fresh = ledgerAtBoot(test)
      const bound = await adoptOrigin(fresh, member.memberId)
      expect(ledgerAtBoot(test).executionTransitionOf(member.memberId, alpha)).toBeDefined()

      // A same-Session replacement is legal: the Session still matches the record's
      // target while the generation does not, so comparing the Session alone would
      // hand the old boundary to a generation it never belonged to.
      const moved = await fresh.replaceExecutionBinding({ requestId: requestId('reader-gen2'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: bound.currentSessionId, expectedGeneration: 1, sessionId: target })
      expect(moved.committed).toBe(true)
      expect(ledgerAtBoot(test).executionBindingOf(member.memberId, alpha)?.generation).toBe(2)
      expect(ledgerAtBoot(test).executionTransitionOf(member.memberId, alpha),
        'generation 2 is not the generation this record described').toBeUndefined()
    } finally { await cleanup(test) }
  })

  it('drops the legacy step for another Workspace, a different Session, and a retired Binding', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const member = await addUnifiedMember(ledger)
      await appendLegacyTransition(test, member, 'team/member-session-rolled-over')
      const fresh = ledgerAtBoot(test)
      const bound = await adoptOrigin(fresh, member.memberId)

      await fresh.joinWorkspace({ requestId: requestId('reader-join-beta'), actor: agentTeamHumanActor(), workspaceId: beta, memberId: member.memberId })
      await fresh.createExecutionBinding({ requestId: requestId('reader-bind-beta'), actor: host, memberId: member.memberId,
        workspaceId: beta, sessionId: bound.currentSessionId })
      const crossWorkspace = ledgerAtBoot(test)
      expect(crossWorkspace.executionTransitionOf(member.memberId, alpha), 'the origin Workspace keeps its step').toBeDefined()
      expect(crossWorkspace.executionTransitionOf(member.memberId, beta),
        'a second Workspace never borrows the origin Workspace Session').toBeUndefined()

      await fresh.replaceExecutionBinding({ requestId: requestId('reader-replace-other'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: bound.currentSessionId, expectedGeneration: 1, sessionId: sessionOf('session:reader-other') })
      expect(ledgerAtBoot(test).executionTransitionOf(member.memberId, alpha),
        'an ordinary replacement moves off the recorded target').toBeUndefined()

      await fresh.retireExecutionBinding({ requestId: requestId('reader-retire'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: sessionOf('session:reader-other'), expectedGeneration: 2 })
      expect(ledgerAtBoot(test).executionTransitionOf(member.memberId, alpha), 'a retired Binding carries no live step').toBeUndefined()
    } finally { await cleanup(test) }
  })

  it('never falls back to the stored transition once a new-style recycle exists', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const member = await addUnifiedMember(ledger)
      const { target: recorded } = await appendLegacyTransition(test, member, 'team/member-session-renewed')
      const fresh = ledgerAtBoot(test)
      const bound = await adoptOrigin(fresh, member.memberId)

      // The recycle moves off the recorded target, then an ordinary replacement
      // lands the Binding back on it: the stored transition then names exactly
      // the Session this Binding runs, while a new-style record exists whose
      // generation the Binding has passed. Both rules reject here, so this case
      // reports the combined guard rather than a red point of its own.
      const successor = sessionOf('session:reader-successor')
      await fresh.recycleExecutionBinding({ requestId: requestId('reader-recycle'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: bound.currentSessionId, expectedGeneration: 1, sessionId: successor, inputFromSeq: 5 as SessionLogOffset })
      const current = ledgerAtBoot(test)
      expect(current.executionTransitionOf(member.memberId, alpha),
        'the current recycle owns the step while the Binding still matches it').toEqual({
          previousSessionId: bound.currentSessionId, targetSessionId: successor, inputFromSeq: 5,
        })

      const moved = await fresh.replaceExecutionBinding({ requestId: requestId('reader-supersede'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: successor, expectedGeneration: 2, sessionId: recorded })
      expect(moved.value.binding).toEqual({ memberId: member.memberId, workspaceId: alpha, currentSessionId: recorded, generation: 3, state: 'active' })
      const superseded = ledgerAtBoot(test)
      expect(superseded.executionTransitionOf(member.memberId, alpha),
        'the stored transition names this Session, yet a superseded new-style record forbids falling back to it').toBeUndefined()
      expect(superseded.previousSessionForMember(member.memberId),
        'the legacy index itself is untouched; only this read refuses to use it').toBe(bound.currentSessionId)
    } finally { await cleanup(test) }
  })

  it('recovers the stored transition from a real SQLite medium after closing and reopening it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-team-origin-transition-'))
    const path = join(root, 'team.sqlite')
    const opened: Array<Awaited<ReturnType<typeof sqliteHarness>>> = []
    try {
      const first = await sqliteHarness(path)
      opened.push(first)
      const ledger = ledgerAtBoot(first)
      const member = await addUnifiedMember(ledger)
      const { previous, target } = await appendLegacyTransition(first, member, 'team/member-session-recycled', { inputFromSeq: 3 as SessionLogOffset })
      await adoptOrigin(ledgerAtBoot(first), member.memberId)
      const stored = structuredClone(recordsOf(first))
      await first.fiber.dispose(); await first.facility.closeAll(); await first.backend.close()

      const second = await sqliteHarness(path)
      opened.push(second)
      const replay = ledgerAtBoot(second)
      const step = replay.executionTransitionOf(member.memberId, alpha)
      expect(step, 'the reopened medium still answers with the recorded move').toEqual({
        previousSessionId: previous, targetSessionId: target, inputFromSeq: 3,
      })
      replay.validate()
      expect(recordsOf(second), 'the reopened medium holds exactly the stored records').toEqual(stored)
    } finally {
      for (const test of opened) {
        try { await test.fiber.dispose(); await test.facility.closeAll(); await test.backend.close() } catch { /* already closed by the case */ }
      }
      await rm(root, { recursive: true, force: true })
    }
  })
})