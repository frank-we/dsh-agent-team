import { originSessionFor } from './helpers/member-session.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteInvocation, PeerId, Principal } from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap { 'roster-diagnostic-guest': { readonly kind: 'roster-diagnostic-guest' } }
}
import { defineTool } from '@deepseek-ai/dsh-tools'
import { pathToFileURL } from 'node:url'
import { bootMemberHarness, ScriptedAdapter, textResponse, requestId, type MemberBootResult } from './helpers/member-boot.ts'
import { state as rowState } from './helpers/optional-row-state.mjs'
import type { AgentTeamMemberId, AgentTeamToolChoice, AgentTeamToolSelectionVersion } from '../src/types.ts'

const harnesses: MemberBootResult[] = []
afterEach(async () => { for (const harness of harnesses.splice(0)) await harness.dispose() })
const selectionVersion = (value: number): AgentTeamToolSelectionVersion => value as AgentTeamToolSelectionVersion

function invocation(ctx: Context, principal: Principal): RemoteInvocation {
  const signal = new AbortController().signal
  return {
    request: { namespace: 'agentTeam', method: 'submitMemberToolSelection', args: {} }, service: 'agentTeam', signal,
    peer: { id: 'roster-diagnostic-peer' as PeerId, ctx, principal, signal, interactions: 'none', dispose: async () => {} },
    async * uplink<In>() { yield* [] as In[] },
  }
}
const owner = (ctx: Context) => ctx.extend({ invocation: invocation(ctx, { kind: 'owner' }) }).agentTeam

/** Boot one Member with the optional row mounted as a real Loader row, exactly like a bundle tool. */
async function boot() {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 6; index++) adapter.enqueue(textResponse('done'))
  const harness = await bootMemberHarness(adapter)
  harnesses.push(harness)
  const added = await harness.ctx.agentTeam.addMember({ requestId: requestId('diagnostic-member'), workspaceId: harness.workspaceId,
    handle: 'diagnostic-member', description: '', presetId: 'team-member', projectRefs: [] })
  expect(added.status.availability).toBe('active')
  const agent = harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, added.status.member))!
  const memberId = added.status.member.memberId
  rowState.calls.length = 0
  rowState.replacementCalls.length = 0
  rowState.probeMode = 'done'
  await harness.ctx.loader.create({ id: 'diagnostic-row', name: pathToFileURL(
    new URL('./helpers/optional-row-fixture.mjs', import.meta.url).pathname).href } as never)
  await harness.ctx.loader.await()
  const off = () => { harness.ctx.loader.remove('diagnostic-row') }
  return { harness, agent, memberId, off, team: owner(harness.ctx) }
}

async function chooseProbe(team: ReturnType<typeof owner>, memberId: AgentTeamMemberId): Promise<AgentTeamToolChoice[]> {
  const options = await team.memberToolOptions({ memberId })
  const offered = options.options.find(option => option.name === 'optional_probe' && option.kind === 'selectable')
  expect(offered?.kind).toBe('selectable')
  if (offered?.kind !== 'selectable') throw new Error('fixture is not offered')
  return [{ kind: 'grant', token: offered.token }]
}

describe('unified roster diagnostic', () => {
  it('projects a routable diagnostic on an apply failure and clears it on recovery', async () => {
    const { harness, agent, memberId, team } = await boot()
    const read = await team.memberToolOptions({ memberId })
    // A same-name definition inside the Agent scope makes the install fail for real,
    // so the durable intent is accepted while its effect cannot land.
    const shadow = agent.ctx.tools.register(defineTool({ name: 'optional_probe', description: 'Roster diagnostic shadow',
      parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute: async () => 'shadow' }))

    const accepted = await team.submitMemberToolSelection({ requestId: requestId('diagnostic-fail'), memberId,
      expectedSelectionVersion: selectionVersion(read.saved.version), intent: { kind: 'replace', selected: await chooseProbe(team, memberId) } })
    expect(accepted.kind).toBe('accepted')
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('failed') })

    const failedRow = harness.ctx.agentTeam.membersForClient({ workspaceId: harness.workspaceId })
      .find(row => row.member.memberId === memberId)!
    expect(failedRow.diagnostic).toBeDefined()
    expect(failedRow.diagnostic!.class).toBe('optional-tools-apply')
    expect(failedRow.diagnostic!.detail ?? '').toMatch(/requestId=\S+/)
    expect(failedRow.diagnostic!.detail ?? '').toMatch(/operationId=\S+/)

    shadow()
    const failed = await team.memberToolOptions({ memberId })
    const savedChoices = failed.saved.grants.map(grant => ({ kind: 'retain' as const, grantRef: grant.grantRef }))
    await team.submitMemberToolSelection({ requestId: requestId('diagnostic-retry'), memberId,
      expectedSelectionVersion: failed.saved.version, intent: { kind: 'replace', selected: savedChoices } })
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })

    const recovered = harness.ctx.agentTeam.membersForClient({ workspaceId: harness.workspaceId })
      .find(row => row.member.memberId === memberId)!
    expect(recovered.diagnostic).toBeUndefined()
  })

  it('does not project a diagnostic when no tool effect failed', async () => {
    const { harness, memberId, team } = await boot()
    expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied')
    await harness.ctx.agentTeam.suspendMember({ requestId: requestId('diagnostic-suspend'), memberId })
    const suspended = harness.ctx.agentTeam.membersForClient({ workspaceId: harness.workspaceId })
      .find(row => row.member.memberId === memberId)!
    expect(suspended.diagnostic).toBeUndefined()
  })

  it('does NOT project diagnostic when enabled and no tool effect failed', async () => {
    const { harness, memberId, team } = await boot()
    // Enabled and never failed: this row reaches the projection block, so the guard
    // itself decides. The suspend case above returns earlier and cannot witness it.
    // No submit, no shadow, no lifecycle transition.
    const row = harness.ctx.agentTeam.membersForClient({ workspaceId: harness.workspaceId })
      .find(candidate => candidate.member.memberId === memberId)!
    expect(row.availability).toBe('active')
    expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied')
    expect(row.diagnostic).toBeUndefined()
  })
})
