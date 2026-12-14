/**
 * `memberAdoptedPersona`: the read-only five-tuple the persona caption compares against. The found branch is
 * exercised end-to-end from the Client spec with a stubbed answer; here the Remote's contract and its guard are
 * pinned, because a fresh Member carries no Profile fact at all and that is a legitimate answer, not an error.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanups, realHarness, requestId } from './helpers/member-harness.ts'

afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

describe('memberAdoptedPersona Remote: the adopted Profile revision or an honest unavailable', () => {
  it('answers unavailable for a Member with no Profile fact and for a Member that does not exist', async () => {
    const { ctx, workspaceId } = await realHarness()
    const project = await ctx.agentTeam.createProject({
      requestId: requestId('project'), workspaceId, name: 'Persona', description: '',
    })
    const member = await ctx.agentTeam.addMember({
      requestId: requestId('member'), workspaceId, handle: 'author', description: '写身份说明',
      presetId: 'team-member', projectRefs: [project.project.projectRef],
    })
    const memberId = member.status.member.memberId
    // A fresh Member has no desired revision and no personal revision: the caption must therefore render nothing.
    expect(await ctx.agentTeam.memberAdoptedPersona({ workspaceId, memberId })).toStrictEqual({ kind: 'unavailable' })
    expect(await ctx.agentTeam.memberAdoptedPersona({ workspaceId, memberId: 'member:missing' as never })).toStrictEqual({ kind: 'unavailable' })
  })
})
