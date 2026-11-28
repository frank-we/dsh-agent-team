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
import { SessionId } from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { AgentTeamLedger, type AgentTeamLedgerCall } from '../src/ledger.ts'
import { isFactOnSurface, isMainEntryOnSurface, teamMessageSurface, visibleTeamSurface } from '../src/surface-visibility.ts'
import { AGENT_TEAM_PLUGIN_ID } from '../src/context-source.ts'
import { TEAM_INBOX_NOTICE_SUMMARY } from '../src/context-projection.ts'
import { Session } from '@deepseek-ai/dsh-session'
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
  // The opener Message's own ref, so a notice built over it names a real fact.
  const openerRef = started.value.message.messageRef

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
    ledger, memberId: member.memberId, handle, threadRef, openerRef, projectRef, reply, callAnswering,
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

  it('Q3/real-surface: a call that reads its own Session surface exempts the write, and still owes the read', async () => {
    // @ar (#257): the store limits one key to one handle and one Agent to one key,
    // NOT one Member to one execution — so a real Session surface is constructible
    // here without opening a production B. §5 forbids using a constant probe as both
    // the negative and the legal control; this branch is the legal control, and its
    // answer comes from `visibleTeamSurface` over a real Session log.
    const w = await surfaceWorld('q3-real')
    try {
      // Put the Thread's own opener on a real Session surface, so the product's own
      // renderer — not a literal — is what answers "is this fact visible".
      const session = Session.create(SessionId('session:q3-real-surface') as never)
      const body = `@${w.handle} q3-real opener`
      // The notice carries its own fact refs through the product's own surface
      // builder — the answer below is read off this, never asserted as a literal.
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: body }],
        source: {
          kind: AGENT_TEAM_PLUGIN_ID, form: 'notice', summary: TEAM_INBOX_NOTICE_SUMMARY,
          teamFacts: teamMessageSurface(body, [{ threadRef: w.threadRef, messageRef: w.openerRef, body }]),
        },
      }) as never, { surfaceOp: 'append' })
      const surface = visibleTeamSurface({ session } as never)
      expect(surface.length, 'the real Session really carries a rendered entry').toBeGreaterThan(0)

      // The call answers from that surface: it says "visible" only because the real
      // log shows the fact, never because the test asserted a constant.
      const fromSurface: AgentTeamLedgerCall = {
        assertCurrent: () => {},
        // Every fact this call is asked about must be answered from the real surface.
        factsVisible: unread => unread.every(fact => isFactOnSurface(surface, fact, w.threadRef)),
        mainEntriesVisible: entries => entries.every(entry => isMainEntryOnSurface(surface, entry, w.projectRef)),
      }
      const result = await w.reply('real-surface', fromSurface)
      expect(result.value.kind, 'a call whose own surface shows the fact exempts the write').toBe('committed')
      // …and the exemption is delivery-period only: the durable read is still owed.
      const inbox = w.ledger.inbox({ kind: 'member', memberId: w.memberId, handle: w.handle } as never,
        { workspaceId: alpha as WorkspaceId, limit: 100 })
      expect(inbox.totalUnreadCount, 'the fact stays unread until an explicit read').toBeGreaterThan(0)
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
