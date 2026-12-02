import { originSessionFor } from './helpers/member-session.ts'
import { afterEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { EmptyAdapter, bootMemberHarness, requestId } from './helpers/member-harness.ts'

describe('the Client roster projects one Session per Workspace', () => {
  const boots: Array<() => Promise<void>> = []
  afterEach(async () => {
    for (const dispose of boots.splice(0).reverse()) await dispose()
  })

  it('carries every Binding the Member holds and invents none it does not', async () => {
    const boot = await bootMemberHarness(new EmptyAdapter())
    boots.push(() => boot.dispose())
    const origin = boot.workspaceId
    const beta = WorkspaceId('workspace:cross-beta')
    boot.workspaces.set(beta, { id: beta, path: join(boot.root, 'beta-checkout'), attachSession: async () => {} })
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('cross-add'), workspaceId: origin,
      handle: 'crosser', description: 'Runs in two Workspaces', presetId: 'team-member', projectRefs: [],
    })
    const memberId = added.status.member.memberId
    const originSessionId = originSessionFor(boot.ctx.agentTeam, added.status.member)
    // Creation attaches the same projection the roster reads, because the Client inserts the returned row directly.
    expect(added.sessions).toEqual([{ workspaceId: origin, sessionId: originSessionId, state: 'active', started: true }])

    await boot.ctx.agentTeam.joinWorkspace({ requestId: requestId('cross-join'), workspaceId: beta, memberId })
    const joined = boot.ctx.agentTeam.membersForClient({ workspaceId: beta })
      .find(status => status.member.memberId === memberId)
    expect(joined, 'the Member is on the roster of the Workspace it joined').toBeDefined()
    // Participation is not a Session: until something binds one here, the projection says nothing rather than "started".
    expect(joined!.sessions.map(session => session.workspaceId)).toEqual([origin])

    const betaSessionId = SessionId('session:cross-beta')
    const ledger = boot.ctx.agentTeam['ledger'] as AgentTeamLedger
    await ledger.createExecutionBinding({
      requestId: requestId('cross-bind'), actor: agentTeamHostActor(),
      memberId, workspaceId: beta, sessionId: betaSessionId,
    })

    const both = boot.ctx.agentTeam.membersForClient({}).find(status => status.member.memberId === memberId)!
    expect(both.sessions, 'one row carries both Workspaces so each can be shown its own state').toEqual([
      { workspaceId: origin, sessionId: originSessionId, state: 'active', started: true },
      { workspaceId: beta, sessionId: betaSessionId, state: 'active', started: true },
    ])
    // The Workspace the Member belongs to does not change with the Workspace being browsed.
    expect(both.member).toMatchObject({ memberId, handle: 'crosser', workspaceId: origin, state: 'enabled' })
    // The origin Session field keeps naming the origin Session; this card moves no other reader off it.
    expect(originSessionFor(boot.ctx.agentTeam, both.member)).toBe(originSessionId)
    expect(both.workspaceIds).toEqual([origin, beta])
  })
})