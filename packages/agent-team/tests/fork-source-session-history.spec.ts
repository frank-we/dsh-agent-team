/**
 * #177 — the ledger answers whether a Session was retired from a Member's
 * origin Binding by a recorded recycle, from the operation history rather
 * than the latest transition alone.
 *
 * The gate needs this as a third source route: a recycle moves the stored
 * snapshot and the Binding onto the successor, so a retired Session survives
 * only as the `previousSessionId` of recycle records. The predicate scans
 * those records with three equalities — the Member, that Member's origin
 * Workspace, and the retired Session id — so another Member's retired
 * Session, or a recycle committed in another Workspace, is never attributed
 * to the queried Member. Two recycles make two sources: S1→S2→S3 keeps both
 * S1 and S2, and the current Session S3 stays with the current route.
 *
 * The durability cell copies the durable medium byte for byte, closes the
 * harness, and reopens the copy through a fresh storage assembly, rebuilding
 * the ledger from the operations on disk: the history is derived from the
 * recorded operations, never from a hot cache, so a cold ledger answers
 * exactly what the live one answered, and answering writes nothing. The
 * copy exists because the test helper deletes its whole root on dispose —
 * the reopened bytes are the ones the live harness committed.
 */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bootMemberHarness, requestId } from './helpers/member-boot.ts'
import { SqliteStorageBackend } from '../src/vendor/storage-sqlite/index.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamMemberId } from '../src/types.ts'

interface TeamFacade {
  addMember(request: Record<string, unknown>): Promise<{ status: { member: { memberId: string } }; sessions: ReadonlyArray<{ sessionId: string }> }>
  ledger: AgentTeamLedger
}

const host = { kind: 'host', handle: 'agent-team' } as const

/**
 * One harness with two Members in the boot Workspace and one Member whose
 * origin is a second registered Workspace: holder recycles S1→S2→S3 (two
 * committed recycles), bystander recycles its own Session once, and crosser
 * recycles once in the Workspace it originates in. No Task is recorded — the
 * predicate reads Bindings only.
 */
async function bootHistoryWorld() {
  const harness = await bootMemberHarness(undefined, 'jsonl', undefined, false, 'sqlite')
  try {
    const team = harness.ctx.agentTeam as unknown as TeamFacade
    const ledger = team.ledger
    const workspaceId = harness.workspaceId
    const beta = WorkspaceId('workspace:history-beta')
    harness.workspaces.set(beta, { id: beta, path: join(harness.root, 'history-beta-checkout'), attachSession: async () => {} })
    const addMember = (name: string, memberWorkspaceId: WorkspaceId = workspaceId) => team.addMember({
      requestId: requestId(`history-${name}`), workspaceId: memberWorkspaceId, handle: name, description: '', presetId: 'team-member', projectRefs: [] })
    const holder = await addMember('holder')
    const holderMemberId = holder.status.member.memberId as AgentTeamMemberId
    const bystander = await addMember('bystander')
    const bystanderMemberId = bystander.status.member.memberId as AgentTeamMemberId
    const crosser = await addMember('crosser', beta)
    const crosserMemberId = crosser.status.member.memberId as AgentTeamMemberId
    const plain = await addMember('plain')
    const plainMemberId = plain.status.member.memberId as AgentTeamMemberId
    const recycle = async (memberId: AgentTeamMemberId, memberWorkspaceId: WorkspaceId, name: string, target: SessionId) => {
      const binding = ledger.executionBindingOf(memberId, memberWorkspaceId)!
      const committed = await ledger.recycleExecutionBinding({ requestId: requestId(`history-recycle-${name}`), actor: host,
        memberId, workspaceId: memberWorkspaceId, expectedSessionId: binding.currentSessionId, expectedGeneration: binding.generation, sessionId: target })
      expect(committed.committed, `the ${name} recycle committed`).toBe(true)
      return committed
    }
    const holderSession = SessionId(holder.sessions[0]!.sessionId)
    const bystanderSession = SessionId(bystander.sessions[0]!.sessionId)
    const crosserSession = SessionId(crosser.sessions[0]!.sessionId)
    const plainSession = SessionId(plain.sessions[0]!.sessionId)
    const holderSecond = SessionId('session:history-holder-second')
    const holderThird = SessionId('session:history-holder-third')
    const bystanderSecond = SessionId('session:history-bystander-second')
    const crosserSecond = SessionId('session:history-crosser-second')
    await recycle(holderMemberId, workspaceId, 'holder-first', holderSecond)
    await recycle(holderMemberId, workspaceId, 'holder-second', holderThird)
    await recycle(bystanderMemberId, workspaceId, 'bystander', bystanderSecond)
    await recycle(crosserMemberId, beta, 'crosser', crosserSecond)
    return { harness, ledger, holderMemberId, bystanderMemberId, crosserMemberId, plainMemberId,
      holderSession, holderSecond, holderThird, bystanderSession, bystanderSecond, crosserSession, crosserSecond, plainSession }
  } catch (error) {
    await harness.dispose()
    throw error
  }
}

/**
 * Reopen the durable SQLite medium through a fresh storage assembly and
 * rebuild the ledger from the operations on disk. The count functions read
 * the table itself, so the same medium can be counted again after the
 * predicate answered.
 */
async function coldLedger(sqlitePath: string): Promise<{ ledger: AgentTeamLedger; count: () => number; dispose: () => Promise<void> }> {
  const ctx = new Context()
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('sqlite', new SqliteStorageBackend({ path: sqlitePath, journalMode: 'wal' }))
    const facility = new DomainFacility(ctx, { backend: 'sqlite', routes: {} })
    ctx.storage.mount('domain', facility)
    const domain = await facility.open(agentTeamDomainSpec)
    const table = domain.table('operations')
    return { ledger: new AgentTeamLedger(table), count: () => [...table.entries()].length, dispose: () => ctx.fiber.dispose() }
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}

describe('the ledger names every Session a Member left through a recycle, and only those', () => {
  it('resolves both retired generations of a Member and isolates every other Member and Workspace', async () => {
    const world = await bootHistoryWorld()
    const { harness, ledger, holderMemberId, bystanderMemberId, crosserMemberId, plainMemberId,
      holderSession, holderSecond, holderThird, bystanderSession, bystanderSecond, crosserSession, crosserSecond, plainSession } = world
    try {
      expect(ledger.wasRecycledOriginSessionOf(holderMemberId, holderSession), 'the first retired generation is a source').toBe(true)
      expect(ledger.wasRecycledOriginSessionOf(holderMemberId, holderSecond), 'the second retired generation is a source too').toBe(true)
      expect(ledger.wasRecycledOriginSessionOf(holderMemberId, holderThird), 'the current Session stays with the current route').toBe(false)

      expect(ledger.wasRecycledOriginSessionOf(holderMemberId, bystanderSession), 'a retired Session of another Member is not attributed to the holder').toBe(false)
      expect(ledger.wasRecycledOriginSessionOf(holderMemberId, bystanderSecond), 'and not its successor either').toBe(false)
      expect(ledger.wasRecycledOriginSessionOf(bystanderMemberId, holderSession), 'the history of the holder is not attributed to the bystander').toBe(false)

      expect(ledger.wasRecycledOriginSessionOf(crosserMemberId, crosserSession), 'the other-Workspace recycle is real for its own Member').toBe(true)
      expect(ledger.wasRecycledOriginSessionOf(holderMemberId, crosserSession), 'yet its retired Session is not attributed to the holder').toBe(false)

      expect(ledger.wasRecycledOriginSessionOf(plainMemberId, plainSession), 'a Member that never recycled resolves no source, not even its own Session').toBe(false)

      expect(ledger.wasRecycledOriginSessionOf(holderMemberId, SessionId('session:history-never-bound')), 'an unknown Session is no source').toBe(false)
      expect(ledger.wasRecycledOriginSessionOf('member:history-unknown' as AgentTeamMemberId, holderSession), 'an unknown Member resolves nothing').toBe(false)
    } finally {
      await harness.dispose()
    }
  })

  it('answers the same on a cold rebuild of the same medium and writes nothing by answering', async () => {
    const world = await bootHistoryWorld()
    const { harness, ledger, holderMemberId, bystanderMemberId, crosserMemberId, plainMemberId,
      holderSession, holderSecond, holderThird, bystanderSession, bystanderSecond, crosserSession, crosserSecond, plainSession } = world
    const sqlitePath = harness.ledgerSqlitePath!
    const liveCount = ledger.status().operationCount
    const hot = {
      holderFirst: ledger.wasRecycledOriginSessionOf(holderMemberId, holderSession),
      holderSecond: ledger.wasRecycledOriginSessionOf(holderMemberId, holderSecond),
      holderThird: ledger.wasRecycledOriginSessionOf(holderMemberId, holderThird),
      bystander: ledger.wasRecycledOriginSessionOf(holderMemberId, bystanderSession),
      bystanderSecond: ledger.wasRecycledOriginSessionOf(holderMemberId, bystanderSecond),
      crosser: ledger.wasRecycledOriginSessionOf(crosserMemberId, crosserSession),
      crosserOnHolder: ledger.wasRecycledOriginSessionOf(holderMemberId, crosserSession),
      plain: ledger.wasRecycledOriginSessionOf(plainMemberId, plainSession),
    }
    // Byte-copy the durable medium (main file plus WAL sidecars) before the
    // helper deletes its root, then reopen the copy cold.
    const mediumDir = await mkdtemp(join(tmpdir(), 'dsh-fork-history-'))
    const mediumCopy = join(mediumDir, 'ledger-copy.sqlite')
    for (const suffix of ['', '-wal', '-shm']) {
      await copyFile(`${sqlitePath}${suffix}`, `${mediumCopy}${suffix}`).catch(() => {})
    }
    await harness.dispose()

    const cold = await coldLedger(mediumCopy)
    try {
      expect(cold.count(), 'the cold rebuild reads exactly the operations the live ledger committed').toBe(liveCount)
      const answers = {
        holderFirst: cold.ledger.wasRecycledOriginSessionOf(holderMemberId, holderSession),
        holderSecond: cold.ledger.wasRecycledOriginSessionOf(holderMemberId, holderSecond),
        holderThird: cold.ledger.wasRecycledOriginSessionOf(holderMemberId, holderThird),
        bystander: cold.ledger.wasRecycledOriginSessionOf(holderMemberId, bystanderSession),
        bystanderSecond: cold.ledger.wasRecycledOriginSessionOf(holderMemberId, bystanderSecond),
        crosser: cold.ledger.wasRecycledOriginSessionOf(crosserMemberId, crosserSession),
        crosserOnHolder: cold.ledger.wasRecycledOriginSessionOf(holderMemberId, crosserSession),
        plain: cold.ledger.wasRecycledOriginSessionOf(plainMemberId, plainSession),
      }
      expect(answers, 'every answer survives the reopen').toEqual(hot)
      expect(answers.holderFirst, 'the cold ledger still resolves the retired generations').toBe(true)
      expect(answers.holderSecond).toBe(true)
      expect(answers.holderThird, 'and still leaves the current Session to the current route').toBe(false)
      expect(answers.bystander, 'the isolation answers survive the reopen too').toBe(false)
      expect(answers.crosserOnHolder).toBe(false)
      expect(cold.count(), 'answering wrote nothing to the medium').toBe(liveCount)
    } finally {
      await cold.dispose()
      await rm(mediumDir, { recursive: true, force: true })
    }
  })
})
