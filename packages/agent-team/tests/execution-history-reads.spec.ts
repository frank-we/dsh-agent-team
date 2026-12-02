/**
 * The execution-history read module on its own terms: both exported functions
 * are called with plain readonly domain facts, never through a ledger, a Host,
 * a table, or a Context. The two ledger-mediated specs keep their business
 * assertions unchanged and stay the wiring and real-medium oracle; this one
 * proves the module answers from the values it is handed.
 */

import { storedMember } from '../src/types/entities.ts'
import { describe, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionLogOffset } from '@deepseek-ai/dsh-session'
import { executionTransitionFrom, originBootstrapIntentFrom } from '../src/binding/execution-history-reads.ts'
import { agentTeamHumanActor, alpha, beta, harness, ledgerAtBoot, requestId } from './helpers/host-harness.ts'
import type { TeamHarness } from './helpers/host-harness.ts'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { agentTeamOperationSchema } from '../src/spec.ts'
import type {
  AgentTeamAgentMember,
  AgentTeamExecutionTransition,
  AgentTeamMemberBindingRecycledOperation,
  AgentTeamOperation,
  AgentTeamOperationId,
  AgentTeamRequestId,
  AgentTeamWorkspaceExecutionBinding,
  StoredAgentTeamMember,
} from '../src/types.ts'

const host = agentTeamHostActor()
const sessionOf = (value: string) => SessionId(value)

const cleanup = async (test: TeamHarness) => {
  await test.fiber.dispose()
  await test.facility.closeAll()
}

const operationTable = (test: TeamHarness) => test.facility.get('agent_team')!.table('operations')

type Recorded = [string, AgentTeamOperation]

const recordsOf = (test: TeamHarness): Recorded[] => [...operationTable(test).entries()]
  .map(([key, operation]) => [key, operation as AgentTeamOperation] as Recorded)
  .sort((left, right) => left[1].sequence - right[1].sequence)

type LegacyKind = 'team/member-session-renewed' | 'team/member-session-recycled' | 'team/member-session-rolled-over'

/** One enabled Member that already carries the Host's creation-time baseline. */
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

/**
 * Append one transition the retired writers used to commit, chained onto the
 * stored head. Those kinds reach a ledger only as old medium, so the records
 * this module is handed below are real validated shapes, not hand-built ones.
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

/** The offset the ledger's own recycled record carries; the brand is not constructible from a number. */
const offset = (value: number) => value as SessionLogOffset

/** One real recycled record and the Binding it moved to, as the ledger's own writer committed them. */
const recycleScene = async (test: TeamHarness) => {
  const ledger = ledgerAtBoot(test)
  const { member, sessionId: originSession } = await addUnifiedMember(ledger)
  const created = await ledger.createExecutionBinding({ requestId: requestId('module-adopt'), actor: host,
    memberId: member.memberId, workspaceId: alpha, sessionId: originSession })
  expect(created.value.binding.state, 'the origin Binding starts active').toBe('active')
  const target = sessionOf('session:module-recycle-target')
  const recycled = await ledger.recycleExecutionBinding({ requestId: requestId('module-recycle'),
    actor: host, memberId: member.memberId, workspaceId: alpha,
    expectedSessionId: created.value.binding.currentSessionId, expectedGeneration: created.value.binding.generation,
    sessionId: target, inputFromSeq: offset(0) })
  expect(recycled.committed, 'the ledger really committed the recycle').toBe(true)
  const binding = ledger.executionBindingOf(member.memberId, alpha)!
  const found = recordsOf(test).find(([, operation]) => operation.kind === 'team/member-binding-recycled')
  if (found === undefined) throw new Error('the recycled record must be on the medium')
  return { ledger, member, originSession, binding, recycle: found[1] as AgentTeamMemberBindingRecycledOperation, target }
}

describe('AgentTeam execution-history reads module', () => {
  it('answers the current recycle from the facts it is handed, and never falls back when the record diverges', async () => {
    const test = await harness()
    try {
      const { ledger, member, originSession, binding, recycle, target } = await recycleScene(test)
      expect(recycle.data.previousSessionId, 'the record names the Session it retired').toBe(originSession)
      const facts = { workspaceId: alpha, binding, recycle, member: ledger.getMember(member.memberId),
        legacy: undefined as AgentTeamExecutionTransition | undefined }
      const before = structuredClone(facts)
      const step = executionTransitionFrom(facts)
      expect(step).toEqual({
        previousSessionId: originSession, targetSessionId: target, inputFromSeq: 0,
      })
      expect(Object.isFrozen(step), 'the recycled answer is frozen, as the ledger always handed it out').toBe(true)
      expect(facts, 'the module mutates none of its inputs').toEqual(before)

      // A generation the record does not name cannot fall back to the stored
      // legacy step: the module answers undefined rather than an older move.
      expect(executionTransitionFrom({ ...facts, binding: { ...binding, generation: binding.generation + 1 } })).toBeUndefined()
      expect(executionTransitionFrom({ ...facts, binding: { ...binding, currentSessionId: originSession } })).toBeUndefined()
      expect(executionTransitionFrom({ ...facts, binding: { ...binding, state: 'retired' } }), 'no active Binding, no step').toBeUndefined()
      expect(executionTransitionFrom({ ...facts, binding: undefined })).toBeUndefined()

      // Control: without the record the same Binding answers through the stored
      // legacy step, which only the first adoption may still recover.
      const legacy = { previousSessionId: originSession, targetSessionId: target }
      const adopted = { ...binding, currentSessionId: target, generation: 1 }
      const legacyStep = executionTransitionFrom({ workspaceId: alpha, binding: adopted, recycle: undefined,
        member: ledger.getMember(member.memberId), legacy })
      expect(legacyStep).toEqual(legacy)
      expect(Object.isFrozen(legacyStep), 'and so is the legacy answer').toBe(true)
      expect(executionTransitionFrom({ workspaceId: beta, binding: adopted, recycle: undefined,
        member: ledger.getMember(member.memberId), legacy }), 'another Workspace is not this Member\'s origin').toBeUndefined()
      expect(executionTransitionFrom({ workspaceId: alpha, binding: { ...adopted, generation: 2 }, recycle: undefined,
        member: ledger.getMember(member.memberId), legacy }), 'a later generation drops the old cutoff').toBeUndefined()
    } finally { await cleanup(test) }
  })

  it('explains an unadopted origin from the supplied records, appending and rewriting nothing', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId: originSession } = await addUnifiedMember(ledger)
      const stored = recordsOf(test).map(([, operation]) => operation)
      const snapshot = structuredClone(stored)
      const creation = stored.find(operation => operation.kind === 'team/member-added'
        && operation.data.member.memberId === member.memberId)!
      expect(originBootstrapIntentFrom(member, undefined, stored), 'the creation record explains the intent').toEqual({
        kind: 'initial-member', memberId: member.memberId, workspaceId: alpha,
        sourceOperationId: creation.operationId, sessionId: originSession,
      })
      expect(stored, 'the records handed in are not rewritten').toEqual(snapshot)

      // The latest stored legacy transition wins over the creation record, and
      // its cutoff keeps the shape that record itself wrote.
      const { previous, target } = await appendLegacyTransition(test, member, originSession, 'team/member-session-recycled', { inputFromSeq: offset(0) })
      const withLegacy = recordsOf(test).map(([, operation]) => operation)
      const latest = withLegacy.find(operation => operation.kind === 'team/member-session-recycled')!
      const intent = originBootstrapIntentFrom(member, undefined, withLegacy)
      expect(intent).toEqual({
        kind: 'legacy-transition', memberId: member.memberId, workspaceId: alpha,
        sourceOperationId: latest.operationId, sessionId: target,
        previousSessionId: previous, inputFromSeq: 0,
      })
      expect(Object.isFrozen(intent), 'both answers are frozen').toBe(true)

      // Every refusal is the module's own gate, answered from its two inputs.
      expect(originBootstrapIntentFrom(undefined, undefined, withLegacy)).toBeUndefined()
      expect(originBootstrapIntentFrom({ ...member, state: 'suspended' }, undefined, withLegacy), 'a non-enabled Member').toBeUndefined()
      expect(originBootstrapIntentFrom(member, { ...ledger.executionBindingOf(member.memberId, alpha)! },
        withLegacy), 'any origin Binding in any state ends the intent').toBeUndefined()
      expect(originBootstrapIntentFrom({ ...member, memberId: `member:agent-${crypto.randomUUID()}` as AgentTeamAgentMember['memberId'] },
        undefined, withLegacy), 'another Member\'s records are not this Member\'s intent').toBeUndefined()
      const adopted = await ledger.executionBindingOf(member.memberId, alpha)!
      expect(originBootstrapIntentFrom(member, { ...adopted, state: 'retired' }, withLegacy),
        'a retired origin Binding still blocks the intent').toBeUndefined()
    } finally { await cleanup(test) }
  })
})