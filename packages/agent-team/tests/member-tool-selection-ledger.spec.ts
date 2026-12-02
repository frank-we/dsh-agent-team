import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import type { StoredAgentTeamMember,
  AgentTeamAgentMember,
  AgentTeamMemberId,
  AgentTeamRequestId,
  AgentTeamToolGrant,
  AgentTeamToolGrantRef,
  AgentTeamToolSelectionToken,
  AgentTeamToolSelectionVersion,
} from '../src/types.ts'
import { storedMember } from '../src/types/entities.ts'

const cleanups: Array<() => Promise<void>> = []
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId
const version = (value: number): AgentTeamToolSelectionVersion => value as AgentTeamToolSelectionVersion
const token = (value: string): AgentTeamToolSelectionToken => value as AgentTeamToolSelectionToken
const human = agentTeamHumanActor()

async function boot() {
  const ctx = new Context()
  await ctx.plugin(Storage)
  const pool = new MemoryMediaPool()
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  const domain = await facility.open(agentTeamDomainSpec)
  cleanups.push(async () => { await facility.closeAll(); await ctx.fiber.dispose() })
  const table = domain.table('operations')
  const ledger = new AgentTeamLedger(table)
  await ledger.initialize()
  const member: StoredAgentTeamMember = storedMember({
    memberId: 'member:tool-selection' as AgentTeamMemberId,
    workspaceId: WorkspaceId('tool-selection-workspace'),
    handle: 'tool-selection', description: 'A tool selection reader', presetId: 'team-member',
    privateMemoryPath: '/test/optional-tool-member', state: 'enabled',
    model: { provider: 'mock', model: 'unchanged-model' },
    capabilities: { tools: { allow: ['bash'] }, skills: { allow: ['codebase-design'] } },
  }, SessionId('tool-selection-session'))
  await ledger.addMember({ requestId: requestId('tools-add'), actor: human, member, sessionId: member.sessionId,
    workspaceId: member.workspaceId, handle: member.handle, description: member.description,
    presetId: member.presetId, projectRefs: [] })
  return { ledger, table, pool, member }
}

const grant: AgentTeamToolGrant = {
  grantRef: 'tool-grant:timer-1' as AgentTeamToolGrantRef,
  name: 'timer_agent', declarationDigest: 'a'.repeat(64),
}

const accept = (ledger: AgentTeamLedger, memberId: AgentTeamMemberId) => ledger.submitMemberToolSelection({
  requestId: requestId('tools-accept'), memberId, actor: human,
  expectedSelectionVersion: version(0), selected: [{ kind: 'grant', token: token('current-timer') }],
  resolve: () => ({ kind: 'resolved', grants: [grant] }),
})

afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

describe('saved Member optional-tool selection', () => {
  it('accepts one narrow durable grant and replays it without resolving expired credentials', async () => {
    const { ledger, table, member } = await boot()
    expect(ledger.toolSelectionOf(member.memberId)).toEqual({ saved: [], selectionVersion: 0 })
    const before = ledger.status()
    const accepted = await accept(ledger, member.memberId)
    expect(accepted.committed).toBe(true)
    expect(accepted.value.kind).toBe('accepted')
    expect(ledger.status().sequence).toBe(before.sequence + 1)
    const storedMember = ledger.getMember(member.memberId)!
    expect(storedMember.model).toEqual(member.model)
    expect(storedMember.capabilities).toEqual(member.capabilities)
    expect(ledger.durableMemberSessionOf(storedMember)).toBe(ledger.durableMemberSessionOf(member))
    expect(ledger.toolSelectionOf(member.memberId)).toEqual({ saved: [grant], selectionVersion: 1 })
    ledger.validate()
    const fresh = new AgentTeamLedger(table)
    expect(fresh.toolSelectionOf(member.memberId)).toEqual(ledger.toolSelectionOf(member.memberId))
    const replay = await fresh.submitMemberToolSelection({
      requestId: requestId('tools-accept'), memberId: member.memberId, actor: human,
      expectedSelectionVersion: version(0), selected: [{ kind: 'grant', token: token('current-timer') }],
      resolve: () => { throw new Error('expired runtime credentials must not be resolved for a durable retry') },
    })
    expect(replay.committed).toBe(false)
    expect(replay.value).toEqual(accepted.value)
  })

  it('fences concurrent pages before source resolution and reports reused request identities as conflicts', async () => {
    const { ledger, member } = await boot()
    await accept(ledger, member.memberId)
    const current = { saved: [grant], selectionVersion: 1 }
    const stale = await ledger.submitMemberToolSelection({ requestId: requestId('tools-stale'), memberId: member.memberId,
      actor: human, expectedSelectionVersion: version(0), selected: [],
      resolve: () => { throw new Error('stale pages must not resolve tool sources') } })
    expect(stale.value).toEqual({ kind: 'conflict', ...current })
    const reused = await ledger.submitMemberToolSelection({ requestId: requestId('tools-accept'), memberId: member.memberId,
      actor: human, expectedSelectionVersion: version(1), selected: [],
      resolve: () => { throw new Error('request identity conflicts must not resolve tool sources') } })
    expect(reused.value).toEqual({ kind: 'conflict', ...current })
    const retained = await ledger.submitMemberToolSelection({ requestId: requestId('tools-retain'), memberId: member.memberId,
      actor: human, expectedSelectionVersion: version(1), selected: [{ kind: 'retain', grantRef: grant.grantRef }],
      resolve: () => ({ kind: 'resolved', grants: [grant] }) })
    expect(retained.value).toEqual({ kind: 'unchanged', ...current })
    expect(retained.committed).toBe(false)
  })

  it('keeps saved grants through config edits and suspend/resume, and clears only optional tools', async () => {
    const { ledger, table, member } = await boot()
    await accept(ledger, member.memberId)
    await ledger.updateMember({ requestId: requestId('tools-config-clear'), memberId: member.memberId,
      actor: human, handle: member.handle, description: 'Changed description', capabilities: null })
    expect(ledger.toolSelectionOf(member.memberId).saved).toEqual([grant])
    await ledger.suspendMember({ requestId: requestId('tools-suspend'), memberId: member.memberId, actor: human })
    expect(ledger.toolSelectionOf(member.memberId).saved).toEqual([grant])
    await ledger.resumeMember({ requestId: requestId('tools-resume'), memberId: member.memberId, actor: human })
    const reset = await ledger.submitMemberToolSelection({ requestId: requestId('tools-default'), memberId: member.memberId,
      actor: human, expectedSelectionVersion: version(1), selected: [], resolve: () => ({ kind: 'resolved', grants: [] }) })
    expect(reset.value.kind).toBe('accepted')
    expect(ledger.toolSelectionOf(member.memberId)).toEqual({ saved: [], selectionVersion: 2 })
    expect(ledger.getMember(member.memberId)?.model).toEqual(member.model)
    expect(ledger.getMember(member.memberId)?.description).toBe('Changed description')
    expect(new AgentTeamLedger(table).toolSelectionOf(member.memberId)).toEqual({ saved: [], selectionVersion: 2 })
  })

  it('leaves intent and selection version unchanged when durable storage rejects', async () => {
    const { ledger, member, pool } = await boot()
    const before = ledger.status()
    pool.injectedWriteFailuresRemaining = 1
    await expect(accept(ledger, member.memberId)).rejects.toThrow('injected write failure')
    expect(ledger.status()).toEqual(before)
    expect(ledger.toolSelectionOf(member.memberId)).toEqual({ saved: [], selectionVersion: 0 })
    await accept(ledger, member.memberId)
    expect(ledger.toolSelectionOf(member.memberId).selectionVersion).toBe(1)
  })

  it('rejects duplicate tool names and unavailable source resolution without writing a grant', async () => {
    const { ledger, member } = await boot()
    const before = ledger.status()
    const unavailable = await ledger.submitMemberToolSelection({ requestId: requestId('tools-unavailable'), memberId: member.memberId,
      actor: human, expectedSelectionVersion: version(0), selected: [{ kind: 'grant', token: token('expired') }],
      resolve: () => ({ kind: 'rejected', reason: 'selection-expired' }) })
    expect(unavailable.value).toEqual({ kind: 'rejected', reason: 'selection-expired' })
    const duplicate = await ledger.submitMemberToolSelection({ requestId: requestId('tools-duplicate'), memberId: member.memberId,
      actor: human, expectedSelectionVersion: version(0), selected: [{ kind: 'grant', token: token('one') }, { kind: 'grant', token: token('two') }],
      resolve: () => ({ kind: 'resolved', grants: [grant, { ...grant, grantRef: 'tool-grant:timer-2' as AgentTeamToolGrantRef }] }) })
    expect(duplicate.value).toEqual({ kind: 'rejected', reason: 'invalid-request' })
    expect(ledger.status()).toEqual(before)
  })
})
