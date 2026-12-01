/**
 * #104 cell ③ — the READ SURFACE of a retired address.
 *
 * `leave-ends-address-execution.spec.ts` already pins the execution face (the owners entry is gone,
 * the Binding is retired on disk, the sweep converges) and it carries the companion assertion that the
 * other address comes through untouched. What no cell asks is what a CLIENT is told about that address
 * afterwards — the projection `membersForClient` builds from the ledger and the owners index.
 *
 * The card's counter-example is explicit: "只断『这一址 retired』而不配另一址的正控 ⇒ 全局 retire 也会绿".
 * So this cell takes a BEFORE picture of both addresses (B listed with an active execution, A listed with
 * an active execution), leaves B, and then requires the transition to be visible in both directions:
 * B is no longer presented as an active execution, A still is.
 *
 * How this cell reds (written before it was run, per the card's rule): if the leave stops withdrawing
 * participation — or if the projection keeps answering `active` for a retired Binding — then the
 * after-leave read of B still lists the member with `execution.availability === 'active'`, and the
 * "no active execution for B" assertion fails. If the leave instead retires EVERY address, the A-side
 * control fails. Both are product failures, not test failures.
 */
import { afterEach, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import type { AgentTeamProjectRef } from '../src/types.ts'

const boots: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

const teamHumanActor = () => agentTeamHostActor()

/** The client projection of one address, read through the Host's own `membersForClient` entry. */
interface ClientExecution {
  readonly availability: string
  readonly started: boolean
  readonly presence: string
}
interface ClientMember {
  readonly member: { readonly memberId: string }
  readonly execution?: ClientExecution
}

async function clientProjection(team: unknown, workspaceId: WorkspaceId): Promise<readonly ClientMember[]> {
  const entry = (team as Record<string, unknown>)['membersForClient']
  if (entry === undefined) throw new Error('待入口: the Host does not expose membersForClient')
  return (entry as (request: { workspaceId: WorkspaceId }) => readonly ClientMember[]).call(team, { workspaceId })
}

/** One Member, a live origin address A and a real second address B in its own Workspace. */
async function world(tag: string) {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 16; index += 1) adapter.enqueue(textResponse('noted'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-alpha`), workspaceId: harness.workspaceId,
    name: `retired read ${tag}`, description: '',
  })
  const alphaRef = project.project.projectRef as AgentTeamProjectRef
  const added = await team.addMember({
    requestId: requestId(`${tag}-member`), workspaceId: harness.workspaceId,
    handle: 'retiree', description: '', presetId: 'team-member', projectRefs: [alphaRef],
  })
  const memberId = added.status.member.memberId
  const ledger = team['ledger'] as AgentTeamLedger
  const origin = originExecutionFixture(team, memberId)
  const originKey = origin.key
  await origin.read()!.agent.whenIdle()

  const beta = WorkspaceId(`workspace:retired-read-${tag}-B`)
  harness.workspaces.set(beta, { id: beta, path: harness.checkout, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId(`${tag}-join`), workspaceId: beta, memberId })
  const created = await harness.ctx.agents.create({ sessionId: SessionId(`session:retired-read-${tag}-B`) })
  installModelSelection(created.agent.ctx, { current: { provider: 'mock', model: 'mock' }, assembled: undefined })
  await harness.ctx.agentPresets.mount(created.agent.ctx, 'team-member')
  await ledger.createExecutionBinding({
    requestId: requestId(`${tag}-bind`), actor: teamHumanActor(), memberId,
    workspaceId: beta, sessionId: created.agent.session.id,
  })
  const keyB: WorkspaceExecutionKey = { memberId, workspaceId: beta }
  team['executionOwners'].install(keyB, created)
  await created.agent.whenIdle()
  return { harness, team, ledger, memberId, beta, originKey, keyB }
}

it('cell ③: a client sees B stop being an active execution, and A stay one', async () => {
  const w = await world('cell3')

  // BEFORE: the world really has two active executions, or "B stopped" would be a statement about a
  // world that never started. This is the baseline the after-picture is compared against.
  const beforeB = (await clientProjection(w.team, w.beta)).find(entry => entry.member.memberId === w.memberId)
  expect(beforeB, 'B is listed for this Member before the leave').toBeDefined()
  expect(beforeB?.execution?.availability, 'and B really is an active execution').toBe('active')
  const beforeA = (await clientProjection(w.team, w.harness.workspaceId)).find(entry => entry.member.memberId === w.memberId)
  expect(beforeA?.execution?.availability, 'and so is A').toBe('active')

  const left = await w.team.leaveWorkspace({
    requestId: requestId('cell3-leave'), workspaceId: w.beta, memberId: w.memberId,
  })
  expect(left.receipt.operationId, 'the leave committed').toBeDefined()

  // AFTER, the claim: nothing on the client surface still presents B as an active execution.
  // Two shapes are honest here — the address drops out of the list (participation withdrawn), or it
  // stays listed with a retired/suspended availability. What is NOT honest is `active`.
  const afterB = await clientProjection(w.team, w.beta)
  const stillActiveB = afterB
    .filter(entry => entry.member.memberId === w.memberId)
    .filter(entry => entry.execution?.availability === 'active')
  expect(stillActiveB, 'no read surface still calls B an active execution').toEqual([])

  // The paired execution face, read the same moment: the entry is gone.
  expect(w.team['executionOwners'].lookup(w.keyB) === undefined, 'and the owners entry is gone with it').toBe(true)
  expect(w.ledger.executionBindingOf(w.memberId, w.beta)?.state, 'while the Binding row reads retired')
    .toBe('retired')

  // AFTER, the positive control: A is untouched. Without this the cell above would pass in a world
  // where the leave retired every address — the card's own stated counter-example.
  const afterA = (await clientProjection(w.team, w.harness.workspaceId)).find(entry => entry.member.memberId === w.memberId)
  expect(afterA, 'A is still listed for this Member').toBeDefined()
  expect(afterA?.execution?.availability, 'and A is still an active execution').toBe('active')
  expect(w.team['executionOwners'].lookup(w.originKey) !== undefined, 'with its own owners entry intact')
    .toBe(true)
})