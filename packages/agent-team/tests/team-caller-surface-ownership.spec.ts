/**
 * #257 / issue 86 — the caller's own surface decides the unread exemption.
 *
 * §5 Q3: a write that would be exempt because *some* surface already shows the
 * unread facts must not borrow another execution site. The exemption has to
 * answer for the captured call, and when a call carries its own visibility the
 * ledger must use that answer instead of falling back to the Host-wide probe.
 *
 * The two states cannot be produced through the Host wiring, and that is a
 * property of the wiring rather than a gap: `executionOwners.install` keeps one
 * live handle per key and refuses an Agent under a second key, so the handle the
 * global probe resolves for a Member is always the captured Agent itself. The
 * discriminating pair therefore has to be built one layer down — the same
 * operations table, a second projection whose global probe answers "visible",
 * and a call that answers "not visible".
 *
 * Both halves of the control matter. A call that answers "not visible" must
 * refuse; a call that answers "visible" must let the write through, so the
 * mechanism cannot pass by always refusing. Each branch builds its own world:
 * replaying two replies into one Thread would answer `stale_revision` for the
 * second, which is an ordering artefact rather than a reading.
 */

import { describe, expect, it } from 'vitest'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { AgentTeamLedger, type AgentTeamLedgerCall } from '../src/ledger.ts'
import { addLedgerMember, agentTeamHumanActor, alpha, harness, ledgerAtBoot, requestId } from './helpers/host-harness.ts'
import type { TeamHarness } from './helpers/host-harness.ts'
import type {
  AgentTeamMemberId, AgentTeamOperation, AgentTeamOperationId, AgentTeamProjectRef,
} from '../src/types.ts'

/** The one answer the Host-wide probe gives in this file: these facts are visible. */
const probeSaysVisible = () => true

/**
 * One Member with an unread fact in one Thread, seen through a projection whose
 * global probe claims every fact is already visible. Nothing is mocked into
 * success: the Project, the Member and the Thread are the ledger's own records.
 */
async function surfaceWorld(tag: string) {
  const test = await harness(undefined, [alpha])
  const seed = ledgerAtBoot(test)
  const handle = `s-${tag}`
  const { member } = await addLedgerMember(seed, undefined, `member:${tag}` as AgentTeamMemberId, '', handle)
  const created = await seed.createProject({
    requestId: requestId(`${tag}-project`), actor: agentTeamHumanActor(),
    workspaceId: alpha as WorkspaceId, name: tag, description: tag,
  })
  const projectRef = created.value.project.projectRef as AgentTeamProjectRef
  const started = await seed.startThread({
    requestId: requestId(`${tag}-thread`), actor: agentTeamHumanActor(),
    workspaceId: alpha as WorkspaceId, projectRef, kind: 'discussion', body: `@${handle} ${tag} opener`,
  })
  const threadRef = started.value.thread.threadRef
  const baseRevision = started.value.thread.revision

  const table = test.facility.get('agent_team')!.table('operations') as unknown as KvTable<AgentTeamOperationId, AgentTeamOperation>
  const ledger = new AgentTeamLedger(table, { areFactsVisible: probeSaysVisible })

  const callAnswering = (visible: boolean): AgentTeamLedgerCall => ({
    assertCurrent: () => {},
    factsVisible: () => visible,
    mainEntriesVisible: () => visible,
  })

  const reply = (suffix: string, call?: AgentTeamLedgerCall) => ledger.reply({
    requestId: requestId(`${tag}-reply-${suffix}`), actor: member as never,
    workspaceId: alpha as WorkspaceId, threadRef, body: `${tag} ${suffix} body`, baseRevision,
    ...(call === undefined ? {} : { call }),
  } as never)

  return {
    ledger, memberId: member.memberId, threadRef, reply, callAnswering,
    dispose: async () => { await test.fiber.dispose(); await test.facility.closeAll() },
  }
}

describe('Team caller surface ownership', () => {
  it('Q3/negative: a call that answers "not visible" refuses even though the Host-wide probe answers "visible"', async () => {
    const w = await surfaceWorld('q3-no')
    try {
      const result = await w.reply('refused', w.callAnswering(false))
      expect(result.value.kind, 'the captured call answer decides, not the Host-wide probe').toBe('unread_required')
      expect(result.committed, 'and a refused exemption commits nothing').toBe(false)
    } finally {
      await w.dispose()
    }
  })

  it('Q3/control: the same world with a call that answers "visible" writes, so the mechanism cannot pass by always refusing', async () => {
    const w = await surfaceWorld('q3-yes')
    try {
      const result = await w.reply('allowed', w.callAnswering(true))
      expect(result.value.kind, 'the same request with a visible call answer commits').toBe('committed')
      expect(result.committed, 'and it really wrote the reply').toBe(true)
    } finally {
      await w.dispose()
    }
  })

  it('Q3/no-call: a standalone write keeps the Host-wide probe, so the call is an addition rather than a replacement', async () => {
    const w = await surfaceWorld('q3-plain')
    try {
      const result = await w.reply('standalone')
      expect(result.value.kind, 'without a call the existing probe still exempts the write').toBe('committed')
    } finally {
      await w.dispose()
    }
  })
})
