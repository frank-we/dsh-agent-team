import { storedMember } from '../src/types/entities.ts'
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
import type { AgentTeamAgentMember, AgentTeamHostActor, AgentTeamMemberAddedOperation, AgentTeamOperation, AgentTeamOperationId, AgentTeamRequestId, StoredAgentTeamMember } from '../src/types.ts'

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

/**
 * One enabled Member that already carries the Host's creation-time baseline.
 * A later Host startup adopting a pre-unified Member writes its own record,
 * which would make a reopened medium differ from the bytes this spec wrote.
 */
const addUnifiedMember = async (ledger: AgentTeamLedger): Promise<{ readonly member: AgentTeamAgentMember; readonly sessionId: SessionId }> => {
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

/** The one creation record this Member keeps: the intent's source identity, read off the medium rather than assumed. */
const creationOf = (test: TeamHarness, member: AgentTeamAgentMember): AgentTeamMemberAddedOperation => {
  const found = recordsOf(test).find(([, operation]) => operation.kind === 'team/member-added'
    && operation.data.member.memberId === member.memberId)
  expect(found, 'the Member has one creation record').toBeDefined()
  return found![1] as AgentTeamMemberAddedOperation
}

type LegacyKind = 'team/member-session-renewed' | 'team/member-session-recycled' | 'team/member-session-rolled-over'

/**
 * Append one transition the retired writers used to commit, chained onto the
 * stored head. Those writers are gone, so these kinds reach a ledger only as
 * old medium; every assertion below reads bytes that already exist.
 */
const appendLegacyTransition = async (
  test: TeamHarness,
  member: AgentTeamAgentMember,
  previous: SessionId,
  kind: LegacyKind,
  options: { readonly target?: SessionId; readonly inputFromSeq?: SessionLogOffset } = {},
): Promise<{ readonly previous: SessionId; readonly target: SessionId }> => {
  const head = recordsOf(test).at(-1)!
  const target = options.target ?? sessionOf(`session:legacy-${kind.slice('team/member-session-'.length)}-target`)
  const moved = storedMember(member, target)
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

describe('AgentTeam origin bootstrap-intent reader', () => {
  it('explains an unadopted Member by its creation record, and the read appends nothing', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member: member } = await addUnifiedMember(ledger)
      const creation = creationOf(test, member)
      const stored = structuredClone(recordsOf(test))
      const head = operationCount(ledger)

      const cold = ledgerAtBoot(test)
      expect(cold.originBootstrapIntentOf(member.memberId), 'the creation record is an explicit unadopted intent').toEqual({
        kind: 'initial-member', memberId: member.memberId, workspaceId: alpha,
        sourceOperationId: creation.operationId, sessionId: creation.data.member.sessionId,
      })
      expect(cold.originBootstrapIntentOf(member.memberId), 'a read does not depend on the call that triggered it').toEqual(
        ledgerAtBoot(test).originBootstrapIntentOf(member.memberId))
      expect(operationCount(cold), 'the read appends nothing').toBe(head)
      expect(recordsOf(test), 'a read never rewrites the stored records').toEqual(stored)
      expect(Object.isFrozen(cold.originBootstrapIntentOf(member.memberId)), 'the answer is a frozen value').toBe(true)
    } finally { await cleanup(test) }
  })

  it('answers the same durable intent across a suspension, and only while the Member is enabled', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member: member } = await addUnifiedMember(ledger)
      const creation = creationOf(test, member)
      const before = ledgerAtBoot(test).originBootstrapIntentOf(member.memberId)

      await ledger.suspendMember({ requestId: requestId('intent-suspend'), actor: agentTeamHumanActor(), memberId: member.memberId })
      expect(ledgerAtBoot(test).originBootstrapIntentOf(member.memberId),
        'a suspended Member is not a bootstrap candidate').toBeUndefined()

      await ledger.resumeMember({ requestId: requestId('intent-resume'), actor: agentTeamHumanActor(), memberId: member.memberId })
      expect(ledgerAtBoot(test).originBootstrapIntentOf(member.memberId),
        'resuming restores the recorded intent, not one held by the caller').toEqual({
          kind: 'initial-member', memberId: member.memberId, workspaceId: alpha,
          sourceOperationId: creation.operationId, sessionId: creation.data.member.sessionId,
        })
      expect(before).toEqual(ledgerAtBoot(test).originBootstrapIntentOf(member.memberId))
      expect(ledgerAtBoot(test).originBootstrapIntentOf('member:never-created' as never),
        'an unknown Member has no intent').toBeUndefined()

      const { member: other } = await addUnifiedMember(ledger)
      await ledger.archiveMember({ requestId: requestId('intent-archive'), actor: agentTeamHumanActor(), memberId: other.memberId })
      expect(ledgerAtBoot(test).originBootstrapIntentOf(other.memberId),
        'archiving is not a bootstrap state either').toBeUndefined()
    } finally { await cleanup(test) }
  })

  it('explains a stored legacy transition by its own target for each kind, cutoff absent, zero, or positive', async () => {
    for (const kind of ['team/member-session-renewed', 'team/member-session-rolled-over', 'team/member-session-recycled'] as const) {
      for (const inputFromSeq of [undefined, 0, 42]) {
        const test = await harness()
        try {
          const ledger = ledgerAtBoot(test)
          const { member: member, sessionId: memberSession } = await addUnifiedMember(ledger)
          const { previous, target } = await appendLegacyTransition(test, member, memberSession, kind,
            inputFromSeq === undefined ? {} : { inputFromSeq: inputFromSeq as SessionLogOffset })
          const stored = structuredClone(recordsOf(test))
          const source = recordsOf(test).at(-1)!

          const cold = ledgerAtBoot(test)
          const intent = cold.originBootstrapIntentOf(member.memberId)
          expect(intent, `${kind} with cutoff ${String(inputFromSeq)}: the record is the intent`).toEqual(inputFromSeq === undefined || kind !== 'team/member-session-recycled'
            ? { kind: 'legacy-transition', memberId: member.memberId, workspaceId: alpha,
              sourceOperationId: source[1].operationId, sessionId: target, previousSessionId: previous }
            : { kind: 'legacy-transition', memberId: member.memberId, workspaceId: alpha,
              sourceOperationId: source[1].operationId, sessionId: target, previousSessionId: previous, inputFromSeq })
          expect('inputFromSeq' in intent!, `${kind}: only a kind carrying a cutoff keeps the field`).toBe(
            kind === 'team/member-session-recycled' && inputFromSeq !== undefined)
          expect(Object.isFrozen(intent), `${kind}: this branch returns a frozen value too`).toBe(true)
          expect(recordsOf(test), `${kind}: the read appends nothing`).toEqual(stored)
        } finally { await cleanup(test) }
      }
    }
  })

  it('takes the last stored transition as the source instead of concatenating earlier records', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member: member, sessionId: memberSession } = await addUnifiedMember(ledger)
      const first = await appendLegacyTransition(test, member, memberSession, 'team/member-session-renewed', { target: sessionOf('session:legacy-first-target') })
      const chained = { ...member, sessionId: first.target as SessionId }
      const second = await appendLegacyTransition(test, chained, first.target, 'team/member-session-recycled', { inputFromSeq: 5 as SessionLogOffset })

      const intent = ledgerAtBoot(test).originBootstrapIntentOf(member.memberId)
      expect(intent).toEqual({
        kind: 'legacy-transition', memberId: member.memberId, workspaceId: alpha,
        sourceOperationId: recordsOf(test).at(-1)![1].operationId,
        sessionId: second.target, previousSessionId: first.target, inputFromSeq: 5,
      })
      expect(intent?.kind).toBe('legacy-transition')
      const legacy = intent as { readonly previousSessionId: SessionId; readonly sessionId: SessionId }
      expect(legacy.previousSessionId, 'the earlier transition is not folded into this one').toBe(first.target)
      expect(legacy.sessionId).not.toBe(first.target)
    } finally { await cleanup(test) }
  })

  it('answers from the recorded Member alone, never from another Member\'s newer record', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member: first } = await addUnifiedMember(ledger)
      const firstCreation = creationOf(test, first)
      const { member: second, sessionId: secondSessionId } = await addUnifiedMember(ledger)
      await appendLegacyTransition(test, second, secondSessionId, 'team/member-session-renewed', { target: sessionOf('session:third-target') })

      const cold = ledgerAtBoot(test)
      // The newest records on the medium all belong to the other Member: the
      // creation of the second and its transition. Neither describes this one.
      expect(cold.originBootstrapIntentOf(first.memberId), 'another Member\'s records are not this Member\'s intent').toEqual({
        kind: 'initial-member', memberId: first.memberId, workspaceId: alpha,
        sourceOperationId: firstCreation.operationId, sessionId: firstCreation.data.member.sessionId,
      })
      expect(cold.originBootstrapIntentOf(second.memberId)).toEqual({
        kind: 'legacy-transition', memberId: second.memberId, workspaceId: alpha,
        sourceOperationId: recordsOf(test).at(-1)![1].operationId,
        sessionId: sessionOf('session:third-target'), previousSessionId: secondSessionId,
      })
    } finally { await cleanup(test) }
  })

  it('refuses to bootstrap once any origin Binding exists, whatever its state or generation', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member: member } = await addUnifiedMember(ledger)
      const fresh = ledgerAtBoot(test)
      const bound = await adoptOrigin(fresh, member.memberId)
      expect(ledgerAtBoot(test).originBootstrapIntentOf(member.memberId),
        'an adopted origin Binding is not an unadopted intent').toBeUndefined()

      await fresh.replaceExecutionBinding({ requestId: requestId('intent-gen2'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: bound.currentSessionId, expectedGeneration: 1, sessionId: bound.currentSessionId })
      expect(ledgerAtBoot(test).executionBindingOf(member.memberId, alpha)?.generation,
        'a same-Session replacement is a new generation').toBe(2)
      expect(ledgerAtBoot(test).originBootstrapIntentOf(member.memberId),
        'a later generation is still an adopted origin').toBeUndefined()

      await fresh.retireExecutionBinding({ requestId: requestId('intent-retire'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: bound.currentSessionId, expectedGeneration: 2 })
      expect(ledgerAtBoot(test).originBootstrapIntentOf(member.memberId),
        'a retired origin Binding is history, not a fresh bootstrap').toBeUndefined()
    } finally { await cleanup(test) }
  })

  it('does not let a second Workspace Binding stand in for the origin adoption', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member: member } = await addUnifiedMember(ledger)
      await ledger.joinWorkspace({ requestId: requestId('intent-join-beta'), actor: agentTeamHumanActor(),
        workspaceId: beta, memberId: member.memberId })
      await ledger.createExecutionBinding({ requestId: requestId('intent-bind-beta'), actor: host,
        memberId: member.memberId, workspaceId: beta, sessionId: sessionOf('session:beta-run') })

      const cold = ledgerAtBoot(test)
      expect(cold.executionBindingOf(member.memberId, beta), 'the beta Binding exists').toBeDefined()
      expect(cold.originBootstrapIntentOf(member.memberId),
        'a non-origin Binding says nothing about the origin Workspace').toEqual({
          kind: 'initial-member', memberId: member.memberId, workspaceId: alpha,
          sourceOperationId: creationOf(test, member).operationId,
          sessionId: creationOf(test, member).data.member.sessionId,
        })
    } finally { await cleanup(test) }
  })

  it('keeps the intent, the Member, and the records consistent across a real SQLite close and reopen', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-team-origin-bootstrap-'))
    const path = join(root, 'team.sqlite')
    const opened: Array<Awaited<ReturnType<typeof sqliteHarness>>> = []
    try {
      const first = await sqliteHarness(path)
      opened.push(first)
      const { member: member, sessionId: memberSession } = await addUnifiedMember(ledgerAtBoot(first))
      const { previous, target } = await appendLegacyTransition(first, member, memberSession, 'team/member-session-recycled',
        { inputFromSeq: 3 as SessionLogOffset })
      const intent = ledgerAtBoot(first).originBootstrapIntentOf(member.memberId)
      const stored = structuredClone(recordsOf(first))
      await first.fiber.dispose(); await first.facility.closeAll(); await first.backend.close()

      const second = await sqliteHarness(path)
      opened.push(second)
      const replay = ledgerAtBoot(second)
      expect(replay.originBootstrapIntentOf(member.memberId),
        'the reopened medium answers from the record it kept').toEqual(intent)
      expect(replay.originBootstrapIntentOf(member.memberId)).toEqual({
        kind: 'legacy-transition', memberId: member.memberId, workspaceId: alpha,
        sourceOperationId: recordsOf(second).at(-1)![1].operationId,
        sessionId: target, previousSessionId: previous, inputFromSeq: 3,
      })
      expect(operationCount(replay), 'the read wrote nothing to the reopened medium').toBe(stored.length)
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