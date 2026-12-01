/**
 * One Member-level capability edit reaches every address that executes that Member.
 *
 * The stored intent stays one row per Member and the actual record is one per address: an edit that only
 * repaired the origin address left the joined address running the previous policy with no reader to notice.
 * Each cell names one address shape the loop must get right — two live addresses, only the joined one live,
 * a candidate that holds no handle at all — and the origin-only cell pins the unchanged behaviour.
 */
import { afterEach, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamAgentMember, AgentTeamMemberCapabilities } from '../src/types.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

/** The per-address readings this card turns on, taken from the stores that own them. */
interface Readings {
  appliedCapabilitiesMatch(key: WorkspaceExecutionKey, capabilities: AgentTeamMemberCapabilities | undefined): boolean
  appliedRecordPresence(key: WorkspaceExecutionKey): 'absent' | 'present'
}

/** The model selection a live execution carries: what that address's next step assembles with. */
interface LiveSelections {
  read(key: WorkspaceExecutionKey, agent: Agent): { readonly selection?: { current: { model?: string } | undefined } } | undefined
}

const BETA_SESSION = SessionId('session:capability-edit-beta')
const NARROW: AgentTeamMemberCapabilities = { skills: { allow: ['kept'] } }
const EDITED = { provider: 'mock', model: 'edited-at-every-address' }

async function world(tag: string) {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 12; index += 1) adapter.enqueue(textResponse('noted'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId,
    name: `capability edit ${tag}`, description: 'one Member, two addresses',
  })
  const added = await team.addMember({
    requestId: requestId(`${tag}-add`), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const ledger = team['ledger'] as AgentTeamLedger
  const originHandle = originExecutionFixture(team, memberId).read()!
  await originHandle.agent.whenIdle()

  const beta = WorkspaceId(`workspace:capability-${tag}`)
  harness.workspaces.set(beta, { id: beta, path: `${harness.root}/capability-${tag}`, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId(`${tag}-join`), workspaceId: beta, memberId })
  if (originHandle.agent.status !== 'idle') await originHandle.agent.whenIdle()
  const binding = await ledger.createExecutionBinding({
    requestId: requestId(`${tag}-bind`), actor: agentTeamHostActor(), memberId,
    workspaceId: beta, sessionId: BETA_SESSION,
  })
  if (!binding.committed) throw new Error('the joined address holds no committed Binding')

  const readings = team['memberRuntime'] as unknown as Readings
  const selections = team['executionModels'] as unknown as LiveSelections
  const originKey: WorkspaceExecutionKey = { memberId, workspaceId: harness.workspaceId }
  const betaKey: WorkspaceExecutionKey = { memberId, workspaceId: beta }
  const betaBinding = () => ledger.executionBindingOf(memberId, beta)!
  /** Activate the joined address on its own, through the shipped recovery entry addressed there. */
  const activateBeta = async (suffix: string) => {
    await team.recoverMember({ requestId: requestId(`${tag}-recover-${suffix}`), memberId, workspaceId: beta })
    return team['executionOwners'].lookup(betaKey)?.handle
  }
  const suspendBeta = async (suffix: string) => {
    const current = betaBinding()
    await team.suspendMemberAt({
      requestId: requestId(`${tag}-suspend-${suffix}`), memberId, workspaceId: beta,
      expectedSessionId: current.currentSessionId, expectedGeneration: current.generation,
    })
  }
  const currentMember = (): AgentTeamAgentMember => ledger.getMember(memberId)!
  const edit = (suffix: string, capabilities: AgentTeamMemberCapabilities) =>
    team.updateMember({
      requestId: requestId(`${tag}-edit-${suffix}`), memberId, handle: tag, description: '', capabilities,
    })
  return {
    adapter, harness, team, ledger, memberId, originHandle, readings, selections,
    originKey, betaKey, beta, activateBeta, suspendBeta, currentMember, edit,
  }
}

it('① re-applies the edit at both live addresses, each to its own record and its own live selection', async () => {
  const w = await world('two-live')
  const beta = await w.activateBeta('first')
  expect(beta, 'the joined address really is live before the edit').toBeDefined()
  // The control the red below needs: before the edit neither address reflects the narrower intent, so a green
  // afterwards is this edit landing, not a record that was already there.
  expect(w.readings.appliedCapabilitiesMatch(w.originKey, NARROW), 'the origin starts out on the wider policy').toBe(false)
  expect(w.readings.appliedCapabilitiesMatch(w.betaKey, NARROW), 'and so does the joined address').toBe(false)

  const result = await w.team.updateMember({
    requestId: requestId('two-live-edit'), memberId: w.memberId, handle: 'two-live', description: '',
    capabilities: NARROW, model: EDITED,
  })
  expect(result.effect, 'an edit that lands at both addresses reports applied').toBe('applied')

  expect(w.readings.appliedRecordPresence(w.originKey), 'the origin holds an applied record').toBe('present')
  expect(w.readings.appliedRecordPresence(w.betaKey), 'and the joined address holds its own').toBe('present')
  expect(w.readings.appliedCapabilitiesMatch(w.originKey, NARROW), 'the origin record is the edited intent').toBe(true)
  expect(w.readings.appliedCapabilitiesMatch(w.betaKey, NARROW), 'and so is the joined record').toBe(true)

  // The live surfaces, not just the records: each address's own selection is what its next step assembles with,
  // so this reads the apply landing on that address's execution rather than a shared member-level value.
  expect(w.selections.read(w.originKey, w.originHandle.agent)?.selection?.current?.model,
    'the origin execution carries the edited model').toBe(EDITED.model)
  expect(w.selections.read(w.betaKey, beta!.agent)?.selection?.current?.model,
    'and so does the joined execution').toBe(EDITED.model)
})

it('② repairs the joined address when it is the only live one, and never calls that "no live handle"', async () => {
  const w = await world('joined-only')
  const beta = await w.activateBeta('only')
  expect(beta, 'the joined address is live').toBeDefined()
  const originBinding = w.ledger.executionBindingOf(w.memberId, w.originKey.workspaceId)!
  // Take the origin address's handle away: from here on the joined address is the only live surface, which is
  // the shape the old code could not see — it asked "is there a surface?" of the origin handle alone.
  await w.team.suspendMemberAt({
    requestId: requestId('joined-only-suspend-origin'), memberId: w.memberId,
    workspaceId: w.originKey.workspaceId,
    expectedSessionId: originBinding.currentSessionId, expectedGeneration: originBinding.generation,
  })
  expect(w.team['executionOwners'].lookup(w.originKey)?.handle, 'the origin address holds no live Agent now').toBeUndefined()
  // The snapshot has to be the intent as it stood BEFORE the edit: read after it, this would compare the address's
  // untouched record with the new intent and call an unedited address a rewritten one.
  const intentBefore = w.currentMember().capabilities
  const originRecordBefore = w.readings.appliedCapabilitiesMatch(w.originKey, intentBefore)

  const result = await w.edit('joined-only', NARROW)
  expect(result.effect, 'a live joined address is a live surface, so the edit is not deferred').not.toBe('deferred:no-live-handle')
  expect(result.effect, 'and it really landed').toBe('applied')
  expect(w.readings.appliedCapabilitiesMatch(w.betaKey, NARROW), 'the joined address was repaired').toBe(true)
  expect(w.selections.read(w.betaKey, beta!.agent)?.selection?.current?.model,
    'its own execution kept the model it already had, which the capability half did not touch').toBe('mock')
  // The suspended address is not an editor target: its record is exactly what it was, neither repaired nor
  // rewritten to the new intent behind its back.
  expect(w.readings.appliedCapabilitiesMatch(w.originKey, intentBefore),
    'the address with no handle kept the record it already had').toBe(originRecordBefore)
})

it('③a writes no record at a candidate address that never held a handle', async () => {
  const w = await world('absent')
  // Joined but never activated, so no record exists to be compared with anything: only the absence reading can
  // tell "was never written" from "was written with something else".
  expect(w.readings.appliedRecordPresence(w.betaKey), 'the joined address starts with no applied record').toBe('absent')
  const first = await w.edit('absent', NARROW)
  expect(first.effect, 'the origin address is live, so the edit lands there').toBe('applied')
  // The positive control for the absence below: the same edit DID write the live address's record, so
  // "absent" at the joined address is this loop declining to write, not the edit doing nothing at all.
  expect(w.readings.appliedRecordPresence(w.originKey), 'the live address holds a record').toBe('present')
  expect(w.readings.appliedCapabilitiesMatch(w.originKey, NARROW), 'carrying the edited intent').toBe(true)
  expect(w.readings.appliedRecordPresence(w.betaKey),
    'and the handle-less candidate holds none: recording ahead of its next activation would collide with that write').toBe('absent')
})

it('③b does not advance the surviving record of an address whose handle was taken away', async () => {
  // An address that was activated once and then lost its handle. Its record survives that removal, so
  // "nothing was written" has to be read as "the value did not move" — presence alone cannot tell them apart.
  const w = await world('absent-after-suspend')
  const beta = await w.activateBeta('once')
  expect(beta, 'the joined address was live once').toBeDefined()
  const before = w.currentMember().capabilities
  expect(w.readings.appliedRecordPresence(w.betaKey), 'activating it left an applied record behind').toBe('present')
  await w.suspendBeta('gone')
  expect(w.team['executionOwners'].lookup(w.betaKey)?.handle, 'and its handle is gone now').toBeUndefined()
  expect(w.readings.appliedCapabilitiesMatch(w.betaKey, before), 'the record still holds what was applied').toBe(true)

  await w.edit('after-suspend', NARROW)
  expect(w.readings.appliedCapabilitiesMatch(w.betaKey, before), 'the edit did not advance that record').toBe(true)
  // The other side of the same pair: the edited intent is genuinely different, so "still holds the old value"
  // is a refusal to write and not an edit that changed nothing.
  expect(w.readings.appliedCapabilitiesMatch(w.betaKey, NARROW), 'and the edited intent is not what it holds').toBe(false)
})

it('④ keeps the origin-only Member on exactly the outcomes it had before', async () => {
  const w = await world('origin-only')
  // Nothing was ever activated at the joined address, so this Member has exactly one live surface.
  expect(w.team['executionOwners'].lookup(w.betaKey)?.handle, 'the joined address holds no live Agent').toBeUndefined()

  const applied = await w.edit('first', NARROW)
  expect(applied.effect, 'a first edit at the live origin address is applied').toBe('applied')
  expect(w.readings.appliedCapabilitiesMatch(w.originKey, NARROW), 'and its record carries the intent').toBe(true)

  // Re-submitting the same intent reaches no change: the same already-applied outcome, not a second apply.
  const again = await w.edit('repeat', NARROW)
  expect(again.effect, 'a re-submitted edit is already applied').toBe('already-applied')

  // A Member with no live surface at all still defers with the same reason it always reported.
  await w.team.suspendMember({ requestId: requestId('origin-only-suspend'), memberId: w.memberId })
  const deferred = await w.edit('deferred', { skills: { allow: [] } })
  expect(deferred.effect, 'a Member with no live address keeps the deferred reason').toBe('deferred:no-live-handle')
})

it('⑥ leaves a stale handle alone when its address already names a replaced Binding', async () => {
  const w = await world('rollover')
  const beta = await w.activateBeta('stale')
  expect(beta, 'the joined address is live').toBeDefined()
  const before = w.currentMember().capabilities
  expect(w.readings.appliedRecordPresence(w.betaKey), 'its activation left a record of its own').toBe('present')
  const held = w.ledger.executionBindingOf(w.memberId, w.beta)!
  // Roll this address's Binding onto a new Session while the old handle stays installed: the "rollover in progress"
  // state the Host reports, and the only shape the Binding guard exists for.
  const replaced = await w.ledger.replaceExecutionBinding({
    requestId: requestId('rollover-replace'), actor: agentTeamHostActor(), memberId: w.memberId,
    workspaceId: w.beta, expectedSessionId: held.currentSessionId, expectedGeneration: held.generation,
    sessionId: SessionId('session:capability-edit-rolled'),
  })
  if (!replaced.committed) throw new Error('the rollover did not commit')
  expect(w.team['executionOwners'].lookup(w.betaKey)?.handle, 'the previous handle is still installed').toBe(beta)

  const result = await w.edit('rollover', NARROW)
  expect(result.effect, 'the origin address still takes the edit').toBe('applied')
  expect(w.readings.appliedCapabilitiesMatch(w.originKey, NARROW), 'origin carries the edited intent').toBe(true)
  // Presence first: the value face reads "no record" exactly as it reads "another value".
  expect(w.readings.appliedRecordPresence(w.betaKey), 'the stale address kept its record').toBe('present')
  expect(w.readings.appliedCapabilitiesMatch(w.betaKey, before), 'and the edit did not advance it').toBe(true)
  expect(w.readings.appliedCapabilitiesMatch(w.betaKey, NARROW), 'the edited intent is not what it holds').toBe(false)
})
