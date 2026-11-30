/**
 * The Client still recognises a retired Member on the two surfaces it resolves from the roster.
 *
 * These two cells belong to the retirement card but live here because they read the Client's own resolvers: the
 * mention chip (`mentionNamesOf`) and the member reference (`rosterMember`). Both are pure functions over the rows the
 * Host returns, so the cells feed them the *real* roster read after archival rather than a hand-built fixture — a
 * fixture would prove the resolver depends on some row while leaving the cell blind to the roster filter this card
 * forbids, and a cell no change can turn red is decoration.
 *
 * `openable` is deliberately pinned false after retirement and true before: retirement closes the Session, so the chip
 * correctly stays plain text (`memberExecution.ts:33-36` returns `openable: false` for any state but `enabled`).
 * Identity is what must survive; the handle is what the two cells guard.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamClientMemberStatus, AgentTeamMemberId } from '@contexera/dsh-agent-team/types'
import { mentionNamesOf } from '../src/client/team-formatters.ts'
import { rosterMember } from '../src/client/refs.ts'
import { EmptyAdapter, cleanups, realHarness, requestId } from '../../agent-team/tests/helpers/member-harness.ts'

afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

const handlesOf = (rows: readonly AgentTeamClientMemberStatus[]): ReadonlyMap<AgentTeamMemberId, string> =>
  new Map(rows.map(row => [row.member.memberId, row.member.handle.replace(/^@/, '')]))

/** One live Member in one Project, its roster read, and the archival that retires it. */
async function world() {
  const { ctx, workspaceId } = await realHarness(new EmptyAdapter())
  const project = await ctx.agentTeam.createProject({
    requestId: requestId('resolver-project'), workspaceId, name: 'Resolvers', description: 'Resolver roster',
  })
  const handle = 'retiring'
  const added = await ctx.agentTeam.addMember({
    requestId: requestId('resolver-member'), workspaceId, handle,
    description: 'Leaves the roster surface', presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const rows = () => ctx.agentTeam.membersForClient({ workspaceId })
  const retire = () => ctx.agentTeam.archiveMember({ requestId: requestId('resolver-archive'), memberId })
  const without = () => rows().filter(row => row.member.memberId !== memberId)
  return { workspaceId: workspaceId as WorkspaceId, memberId, handle, rows, retire, without }
}

describe('a retired Member stays resolvable from the real roster read', () => {
  it('still renders a retired handle as a mention chip', async () => {
    const { memberId, handle, rows, retire, without } = await world()
    expect(mentionNamesOf([memberId], handlesOf(rows()), 'Human')).toEqual([handle])
    await retire()
    expect(mentionNamesOf([memberId], handlesOf(rows()), 'Human')).toEqual([handle])
    // The control: the chip is the roster row's doing, not a formatter that would have produced it anyway.
    expect(mentionNamesOf([memberId], handlesOf(without()), 'Human')).toEqual([])
  })

  it('still resolves a retired Member reference to its handle, leaving openability to the lifecycle', async () => {
    const { workspaceId, memberId, handle, rows, retire, without } = await world()
    const before = rosterMember(rows(), undefined, 'Human', memberId, workspaceId)
    expect(before?.handle).toBe(handle)
    expect(before?.openable).toBe(true)
    await retire()
    const after = rosterMember(rows(), undefined, 'Human', memberId, workspaceId)
    expect(after?.handle).toBe(handle)
    expect(after?.openable).toBe(false)
    // The control: without the row the reference resolves to nothing at all — the failure this card forbids.
    expect(rosterMember(without(), undefined, 'Human', memberId, workspaceId)).toBeUndefined()
  })
})
