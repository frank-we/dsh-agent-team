/**
 * Card 91 — replay stability for the desired-profile write-through.
 *
 * The fixture is an operation table captured on `5e67e35b`, before the fold changed: it holds one
 * `team/member-desired-profile-set` and one `team/member-model-target-submitted` written by a build
 * that did not project a Profile onto the Member row. Replaying it must keep producing that world,
 * so this cell pins the *old* operations' outcome and reds as soon as the fold starts projecting
 * from data those operations already carry. A projection that rides an optional field is invisible
 * here, which is the point: the cell measures history, not the new write path.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import { AgentTeamLedger } from '../src/ledger.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import type { AgentTeamMemberId, AgentTeamOperation, AgentTeamOperationId } from '../src/types.ts'
import { desiredProfileLedger } from './fixtures/desired-profile-ledger.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

type Table = KvTable<AgentTeamOperationId, AgentTeamOperation>

/** A ledger over the captured records, opened the way the replay of an existing Team opens it. */
async function replay(): Promise<AgentTeamLedger> {
  const pool = new MemoryMediaPool()
  pool.versions.set('agent_team', agentTeamDomainSpec.version)
  pool.media.set('agent_team', {
    tables: new Map([['operations', new Map(structuredClone(desiredProfileLedger.records))]]),
    global: null,
  })
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  cleanups.push(async () => { await facility.closeAll() })
  const domain = await ctx.storageDomain.open(agentTeamDomainSpec)
  const ledger = new AgentTeamLedger(domain.table('operations') as unknown as Table)
  await ledger.initialize()
  return ledger
}

describe('replaying a desired-profile ledger captured before the write-through', () => {
  it('keeps the Member row exactly as the capture left it', async () => {
    const ledger = await replay()
    const memberId = desiredProfileLedger.memberId as AgentTeamMemberId

    // The desired write survives replay: it is the Profile the capture recorded.
    expect(ledger.desiredProfileOf(memberId)?.revisionId).toBe(desiredProfileLedger.desiredRevisionId)

    // The model target survives with both halves of its identity: the version a route freezes and
    // the receipt naming the operation that accepted it.
    const target = ledger.modelTargetOf(memberId)
    expect(target.target).toMatchObject(desiredProfileLedger.modelTarget)
    expect(target.targetVersion).toBe(desiredProfileLedger.modelTargetVersion)
    expect(target.receipt).toBeDefined()

    // The Member row keeps what the capture wrote into it: the explicit model target, never the
    // Profile's own `profile-large`. A fold that projects the Profile from `revisionId` reds here.
    const member = ledger.getMember(memberId)
    expect(member).toBeDefined()
    expect(member?.model).toStrictEqual({ provider: 'captured', model: 'captured-large' })
    expect(member?.capabilities).toBeUndefined()
  })
})
