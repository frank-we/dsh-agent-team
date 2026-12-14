/**
 * Task 125: one creation request that selects an existing shared Profile revision
 * lands the Member, its personal Profile revision copy and its Desired in the same
 * `member-added` operation, then the existing activation starts the first address.
 *
 * Every cell reaches the shipped entries through the real owner gateway (Typert
 * plugins plus an authenticated `owner` browser Peer), which is how the Client
 * calls them; a direct `ctx.agentTeam` call carries no invocation peer.
 *
 * Cells, one predicate each:
 *   C1      two Members created from one shared revision each own a personal copy;
 *           the copy is deep-equal to the source, keeps the source revision as its
 *           provenance and its Desired points at itself, all in one operation.
 *   C1a/C1b limited maps to the allow-list and unrestricted is omitted — both axes,
 *           both directions; a reversed mapping would still satisfy "from revision".
 *   C2      a later revision on the source Profile moves neither Member.
 *   C3/C4   a missing revision, or another Member's personal revision, is refused
 *           through the business union and the ledger gains nothing.
 *   C5      creation without a revision still writes no Profile, and the read back
 *           stays on legacy synthesis.
 *   C7      repeating the same request returns the committed Member and writes no
 *           second operation.
 *
 * Not proved here: that the Client form offers the choice (task 126), and the
 * per-field executor status for axes that stay `not-enforced/failed`.
 */
import { afterEach, expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import { AgentTeamLedger, AgentTeamProfileRevisionUnavailableError, agentTeamHumanActor } from '../src/ledger.ts'
import { storedMember } from '../src/types/entities.ts'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { AgentTeamOperationId } from '../src/types.ts'
import type {
  AgentTeamAddMemberFromProfileRequest,
  AgentTeamAddMemberFromProfileResult,
  AgentTeamAddMemberResult,
  AgentTeamProfileRevisionId,
  AgentTeamSubmitAgentProfileResult,
} from '../src/types.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

const unset = { kind: 'unset' } as const

const templateConfig = (tools: readonly string[] | undefined, skills: readonly string[] | undefined) => ({
  persona: '',
  preset: 'team-member',
  model: { provider: 'mock', model: 'from-template' },
  ...(tools === undefined ? {} : { tools }),
  ...(skills === undefined ? {} : { skills }),
  permissions: { shell: unset, fileWrite: unset, network: unset },
  delegation: unset,
  concurrency: { maxParallelAttempts: unset },
  budget: { maxTokensPerAttempt: unset, maxAttemptsPerTask: unset },
  memoryPolicy: { autoPublish: unset, requireConfirmation: unset },
})

async function boot() {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 24; index += 1) adapter.enqueue(textResponse('noted'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  await harness.ctx.plugin(TypertRegistry)
  await harness.ctx.plugin(RemoteAccess)
  await harness.ctx.plugin(TypertGateway)
  const peer = new Peer(harness.ctx.root, { principal: { kind: 'owner' } })
  harness.ctx.provide('connection', { browserPeer: peer } as never)
  const invoke = <T>(method: string, request: unknown): Promise<T> =>
    harness.ctx.typertGateway.invoke({ peer, namespace: 'agentTeam', method, args: { request } }) as Promise<T>
  const team = harness.ctx.agentTeam
  const ledger = team['ledger'] as AgentTeamLedger
  let templates = 0
  const template = async (config: ReturnType<typeof templateConfig>) =>
    invoke<AgentTeamSubmitAgentProfileResult>('submitAgentProfile', {
      requestId: requestId(`template-${Math.random()}`), expectedVersion: 0, name: `Template ${templates += 1}`, config,
    })
  const add = (request: AgentTeamAddMemberFromProfileRequest) =>
    invoke<AgentTeamAddMemberFromProfileResult>('addMemberFromProfile', request)
  const request = (handle: string, revisionId: AgentTeamProfileRevisionId): AgentTeamAddMemberFromProfileRequest => ({
    requestId: requestId(handle), workspaceId: harness.workspaceId, handle, description: '',
    projectRefs: [], profileRevisionId: revisionId,
  })
  return { adapter, harness, team, ledger, invoke, template, add, request }
}

it('U2a: an explicit concurrency budget on the source revision survives into the Member Desired chain', async () => {
  // Story 15's budget source is the Member's own Desired -> revision -> effective policy. This cell stops at the
  // Durable half: it proves the value authored on the shared revision is what the Member's personal revision and
  // Desired carry, so a later runtime admission reads a real fact rather than a synthesised placeholder.
  const w = await boot()
  const budgeted = { ...templateConfig(['team_task'], undefined), concurrency: { maxParallelAttempts: { kind: 'set' as const, value: 1 } } }
  const authored = await w.template(budgeted as unknown as ReturnType<typeof templateConfig>)
  expect(authored.kind, 'the shared template was created').toBe('accepted')
  if (authored.kind !== 'accepted') throw new Error('template was not created')
  const created = await w.add(w.request('budgeted', authored.revision.revisionId))
  expect(created.kind, 'the Member was created from that revision').toBe('accepted')
  if (created.kind !== 'accepted') throw new Error('creation refused')
  const memberId = created.value.status.member.memberId
  const desired = w.ledger.desiredProfileOf(memberId)
  expect(desired, 'the Member carries a Desired').toBeDefined()
  const revision = w.ledger.profileRevisionOf(desired!.revisionId)
  expect(revision, 'and the Desired names its personal revision').toBeDefined()
  // The explicit integer is what the runtime reads; a synthesis placeholder or a dropped field would show here.
  expect(revision!.config.concurrency.maxParallelAttempts).toStrictEqual({ kind: 'set', value: 1 })
  // The unset case stays unset — no budget gate is invented from absence.
  const plain = await w.template(templateConfig(['team_task'], undefined))
  if (plain.kind !== 'accepted') throw new Error('the second template was not created')
  const openMember = await w.add(w.request('unbudgeted', plain.revision.revisionId))
  if (openMember.kind !== 'accepted') throw new Error('the second creation was refused')
  const openDesired = w.ledger.desiredProfileOf(openMember.value.status.member.memberId)
  const openRevision = w.ledger.profileRevisionOf(openDesired!.revisionId)
  expect(openRevision!.config.concurrency.maxParallelAttempts).toStrictEqual({ kind: 'unset' })
})

it('C1: one shared revision creates two Members that each own a personal copy, origins and Desired', async () => {
  const w = await boot()
  const authored = await w.template(templateConfig(['team_task'], undefined))
  expect(authored.kind, 'the shared template was created').toBe('accepted')
  if (authored.kind !== 'accepted') throw new Error('template was not created')

  const first = await w.add(w.request('first', authored.revision.revisionId))
  const second = await w.add(w.request('second', authored.revision.revisionId))
  expect(first.kind, 'the first creation was accepted').toBe('accepted')
  expect(second.kind, 'the second creation was accepted').toBe('accepted')
  if (first.kind !== 'accepted' || second.kind !== 'accepted') throw new Error('creation refused')

  const personal = []
  for (const result of [first, second]) {
    const memberId = result.value.status.member.memberId
    const desired = w.ledger.desiredProfileOf(memberId)
    expect(desired, 'the Member has a Desired').toBeDefined()
    const revision = w.ledger.profileRevisionOf(desired!.revisionId)
    expect(revision, 'and its Desired names a stored revision').toBeDefined()
    expect(revision!.profileId, 'the revision is the Member’s own personal copy').toBe(`profile:${memberId}`)
    expect(revision!.config, 'the copy carries the source configuration field for field').toStrictEqual(authored.revision.config)
    expect(revision!.origin, 'and names the source revision as its provenance').toStrictEqual({
      kind: 'member-local', memberId, sourceRevisionId: authored.revision.revisionId, diff: {},
    })
    expect(revision!.version, 'the personal revision starts at version one').toBe(1)
    expect(desired!.version, 'and so does the Desired').toBe(1)
    expect(result.value.status.member.presetId, 'the Member takes its preset from the revision').toBe('team-member')
    expect(result.value.status.member.model, 'and its model').toStrictEqual({ provider: 'mock', model: 'from-template' })
    const operation = w.ledger.getOperation(result.value.receipt.operationId)
    expect(operation?.kind, 'the creation is one member-added operation').toBe('team/member-added')
    if (operation?.kind !== 'team/member-added') throw new Error('creation operation missing')
    expect(operation.data.initialProfile?.desired, 'and it carries the same Desired in the same operation').toStrictEqual(desired)
    personal.push(revision!.revisionId)
  }
  expect(personal[0] === personal[1], 'the two personal revisions are different objects').toBe(false)

  for (const result of [first, second]) {
    const memberId = result.value.status.member.memberId
    const binding = w.ledger.executionBindingOf(memberId, w.harness.workspaceId)
    expect(binding, 'creation started the first execution address').toBeDefined()
    const agent = w.harness.ctx.agents.get(binding!.currentSessionId)
    expect(agent, 'and its Agent is live').toBeDefined()
    if (agent !== undefined && agent.status !== 'idle') await agent.whenIdle()
    await w.team.drainRouteWriters()
    const start = w.adapter.requests.length
    w.adapter.enqueue(textResponse('from configured Member'))
    agent!.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'work' }] }))
    await agent!.whenIdle()
    await w.team.drainRouteWriters()
    const sent = w.adapter.requests.slice(start)
    expect(sent.length, 'the Member really ran a turn').toBeGreaterThan(0)
    expect(sent.every(request => request.model === 'from-template'), 'and every request used the revision model').toBe(true)
    expect(w.team.memberProfileActualForClient({ memberId, workspaceId: w.harness.workspaceId }).application.kind,
      'the address reports the profile applied').toBe('applied')
  }
})

it('C1-description: an empty creation description seeds the trimmed Profile persona, while an explicit description wins', async () => {
  const w = await boot()
  const authored = await w.template({ ...templateConfig(undefined, undefined), persona: '  profile persona  \n' })
  if (authored.kind !== 'accepted') throw new Error('template was not created')

  const seeded = await w.add(w.request('seeded-description', authored.revision.revisionId))
  const explicit = await w.add({ ...w.request('explicit-description', authored.revision.revisionId), description: 'member description\nwith line' })
  expect(seeded.kind, 'empty description creation was accepted').toBe('accepted')
  expect(explicit.kind, 'explicit description creation was accepted').toBe('accepted')
  if (seeded.kind !== 'accepted' || explicit.kind !== 'accepted') throw new Error('creation refused')
  expect(seeded.value.status.member.description, 'empty description uses the trimmed Profile persona').toBe('profile persona')
  expect(explicit.value.status.member.description, 'an explicit description is preserved with its internal newline').toBe('member description\nwith line')
})

it('C1a/C1b: limited maps to the allow-list and unrestricted is omitted, on both axes', async () => {
  const w = await boot()
  const limited = await w.template(templateConfig(['team_task', 'working_directory'], ['plain-skill']))
  if (limited.kind !== 'accepted') throw new Error('template was not created')
  const made = await w.add(w.request('mapped', limited.revision.revisionId))
  if (made.kind !== 'accepted') throw new Error('creation refused')

  const member = made.value.status.member
  expect(member.capabilities?.tools?.allow, 'limited tools become the allow-list').toStrictEqual(['team_task', 'working_directory'])
  expect(member.capabilities?.skills?.allow, 'limited skills become the allow-list').toStrictEqual(['plain-skill'])

  const open = await w.template(templateConfig(undefined, undefined))
  if (open.kind !== 'accepted') throw new Error('template was not created')
  const unrestricted = await w.add(w.request('unrestricted', open.revision.revisionId))
  if (unrestricted.kind !== 'accepted') throw new Error('creation refused')
  const wild = unrestricted.value.status.member
  expect(wild.capabilities?.tools, 'unrestricted tools leave the axis absent, not empty').toBeUndefined()
  expect(wild.capabilities?.skills, 'and so do unrestricted skills').toBeUndefined()
})

it('C1-honest: a configured axis the address cannot install stays an honest failure', async () => {
  const w = await boot()
  const authored = await w.template(templateConfig(['team_task', 'not-visible-tool'], undefined))
  if (authored.kind !== 'accepted') throw new Error('template was not created')
  const made = await w.add(w.request('honest', authored.revision.revisionId))
  if (made.kind !== 'accepted') throw new Error('creation refused')
  const memberId = made.value.status.member.memberId
  const binding = w.ledger.executionBindingOf(memberId, w.harness.workspaceId)!
  const agent = w.harness.ctx.agents.get(binding.currentSessionId)
  if (agent !== undefined && agent.status !== 'idle') await agent.whenIdle()
  await w.team.drainRouteWriters()
  w.adapter.enqueue(textResponse('noted'))
  agent!.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'work' }] }))
  await agent!.whenIdle()
  await w.team.drainRouteWriters()
  const actual = w.team.memberProfileActualForClient({ memberId, workspaceId: w.harness.workspaceId })
  expect(actual.application.kind, 'the address does not claim an axis it cannot install').toBe('failed')
  expect(JSON.stringify(actual.fields.find(field => field.field === 'tools')),
    'and names the tool it could not install').toContain('not-visible-tool')
})

it('C2: a later source revision and an edit of A move neither B’s config nor either actual', async () => {
  const w = await boot()
  const authored = await w.template(templateConfig(['team_task'], undefined))
  if (authored.kind !== 'accepted') throw new Error('template was not created')
  const madeA = await w.add(w.request('edit-a', authored.revision.revisionId))
  const madeB = await w.add(w.request('edit-b', authored.revision.revisionId))
  if (madeA.kind !== 'accepted' || madeB.kind !== 'accepted') throw new Error('creation refused')
  const idA = madeA.value.status.member.memberId
  const idB = madeB.value.status.member.memberId

  const turn = async (memberId: string, reply: string) => {
    const binding = w.ledger.executionBindingOf(memberId as never, w.harness.workspaceId)!
    const agent = w.harness.ctx.agents.get(binding.currentSessionId)
    if (agent !== undefined && agent.status !== 'idle') await agent.whenIdle()
    await w.team.drainRouteWriters()
    const start = w.adapter.requests.length
    w.adapter.enqueue(textResponse(reply))
    agent!.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'work' }] }))
    await agent!.whenIdle()
    await w.team.drainRouteWriters()
    return w.adapter.requests.slice(start)
  }

  const firstA = await turn(idA, 'settle A')
  const firstB = await turn(idB, 'settle B')
  expect(firstA.length, 'A really ran a turn').toBeGreaterThan(0)
  expect(firstB.length, 'B really ran a turn').toBeGreaterThan(0)
  expect(firstA.every(request => request.model === 'from-template'), 'A used the copied revision').toBe(true)
  expect(firstB.every(request => request.model === 'from-template'), 'B used the copied revision').toBe(true)
  const actualB = w.team.memberProfileActualForClient({ memberId: idB as never, workspaceId: w.harness.workspaceId })
  const desiredB = w.ledger.desiredProfileOf(idB as never)
  const revisionB = w.ledger.profileRevisionOf(desiredB!.revisionId)

  const revised = await w.invoke<AgentTeamSubmitAgentProfileResult>('submitAgentProfile', {
    requestId: requestId('template-revised'), profileId: authored.profile.profileId, expectedVersion: 1,
    name: 'Template explicit', config: templateConfig(['team_task', 'working_directory'], undefined),
  })
  expect(revised.kind, 'the source Profile gained a revision').toBe('accepted')

  const editedA = await w.invoke<{ kind: string }>('submitMemberProfile', {
    requestId: requestId('edit-a-profile'), memberId: idA, expectedVersion: 1,
    sourceRevisionId: authored.revision.revisionId, name: '', persona: 'edited persona',
  })
  expect(editedA.kind, 'A’s own configuration was edited').toBe('accepted')

  const afterB = await turn(idB, 'B after the source and A moved')
  expect(afterB.length, 'B really ran a turn after both moves').toBeGreaterThan(0)
  expect(afterB.every(request => request.model === 'from-template'), 'B still used the copied model').toBe(true)
  expect(w.ledger.desiredProfileOf(idB as never), 'B’s Desired did not move').toStrictEqual(desiredB)
  expect(w.ledger.profileRevisionOf(desiredB!.revisionId), 'and B’s personal copy is still the same').toStrictEqual(revisionB)
  expect(w.team.memberProfileActualForClient({ memberId: idB as never, workspaceId: w.harness.workspaceId }).fields,
    'and B’s per-address actual did not move').toStrictEqual(actualB.fields)
  expect(w.ledger.profileRevisionOf(w.ledger.desiredProfileOf(idA as never)!.revisionId)!.config.persona,
    'while A carries its own edit').toBe('edited persona')
})

it('C3/C4: a missing or personal revision is refused through the union and writes nothing', async () => {
  const w = await boot()
  const authored = await w.template(templateConfig(['team_task'], undefined))
  if (authored.kind !== 'accepted') throw new Error('template was not created')
  const owner = await w.add(w.request('owner', authored.revision.revisionId))
  if (owner.kind !== 'accepted') throw new Error('creation refused')
  const ownerId = owner.value.status.member.memberId
  const personalRevisionId = w.ledger.desiredProfileOf(ownerId)!.revisionId

  const before = w.team.status()
  const membersBefore = w.team.membersForClient({ workspaceId: w.harness.workspaceId }).map(row => row.member.memberId)
  const profilesBefore = w.ledger.agentProfiles()

  const missing = await w.add(w.request('missing', 'profile-revision:missing' as AgentTeamProfileRevisionId))
  expect(missing, 'a missing revision is refused by name').toStrictEqual({ kind: 'rejected', reason: 'revision-unavailable' })
  const personal = await w.add(w.request('personal', personalRevisionId))
  expect(personal, 'another Member’s personal revision is refused the same way').toStrictEqual({ kind: 'rejected', reason: 'revision-unavailable' })

  expect(w.team.status().sequence, 'no operation was appended').toBe(before.sequence)
  expect(w.team.status().agentMemberCount, 'and no Member was created').toBe(before.agentMemberCount)
  expect(w.team.membersForClient({ workspaceId: w.harness.workspaceId }).map(row => row.member.memberId),
    'the roster is unchanged').toStrictEqual(membersBefore)
  expect(w.ledger.agentProfiles(), 'and no Profile was minted').toStrictEqual(profilesBefore)
})

it('C4-ledger: the ledger guard alone refuses another Member’s personal revision and writes nothing', async () => {
  const w = await boot()
  const authored = await w.template(templateConfig(['team_task'], undefined))
  if (authored.kind !== 'accepted') throw new Error('template was not created')
  const owner = await w.add(w.request('guard-owner', authored.revision.revisionId))
  if (owner.kind !== 'accepted') throw new Error('creation refused')
  const personalRevisionId = w.ledger.desiredProfileOf(owner.value.status.member.memberId)!.revisionId

  const before = w.team.status()
  const rosterBefore = w.team.membersForClient({ workspaceId: w.harness.workspaceId }).map(row => row.member.memberId)
  const profilesBefore = w.ledger.agentProfiles()
  const memberId = `member:${crypto.randomUUID()}` as never
  const stored = storedMember({
    memberId, workspaceId: w.harness.workspaceId, handle: 'guarded', description: '',
    presetId: 'team-member', privateMemoryPath: `/tmp/${memberId}`, state: 'enabled',
  }, SessionId(`session:${memberId}`))
  const refused = await w.ledger.addMember({
    requestId: requestId('guarded'), actor: agentTeamHumanActor(), member: stored, sessionId: stored.sessionId,
    workspaceId: w.harness.workspaceId, handle: 'guarded', description: '', presetId: 'team-member', projectRefs: [],
    initialProfile: { sourceRevisionId: personalRevisionId },
  }).then(() => undefined, (error: unknown) => error)

  expect(refused instanceof AgentTeamProfileRevisionUnavailableError,
    'the ledger itself refuses it, not only the Host precheck').toBe(true)
  expect(w.team.status().sequence, 'and it appends no operation').toBe(before.sequence)
  expect(w.team.status().agentMemberCount, 'and creates no Member').toBe(before.agentMemberCount)
  expect(w.team.membersForClient({ workspaceId: w.harness.workspaceId }).map(row => row.member.memberId),
    'the roster is unchanged').toStrictEqual(rosterBefore)
  expect(w.ledger.agentProfiles(), 'and no Profile was minted').toStrictEqual(profilesBefore)
})

it('C5: creation without a revision still writes no Profile and reads back as legacy synthesis', async () => {
  const w = await boot()
  const added = await w.invoke<AgentTeamAddMemberResult>('addMember', {
    requestId: requestId('legacy'), workspaceId: w.harness.workspaceId, handle: 'legacy', description: '',
    presetId: 'team-member', projectRefs: [],
  })
  const memberId = added.status.member.memberId
  expect(w.ledger.desiredProfileOf(memberId), 'creation wrote no Desired').toBeUndefined()
  const desired = await w.invoke<{ readonly source: string }>('memberDesiredProfile', { memberId })
  expect(desired.source, 'the read back stays legacy synthesis').toBe('legacy-synthesis')
})

it('C7: repeating the same request returns the committed Member and writes no second operation', async () => {
  const w = await boot()
  const authored = await w.template(templateConfig(['team_task'], undefined))
  if (authored.kind !== 'accepted') throw new Error('template was not created')
  const request = w.request('replayed', authored.revision.revisionId)
  const first = await w.add(request)
  if (first.kind !== 'accepted') throw new Error('creation refused')
  const sequenceAfterFirst = w.team.status().sequence

  const again = await w.add(request)
  expect(again.kind, 'the replay is accepted').toBe('accepted')
  if (again.kind !== 'accepted') throw new Error('replay refused')
  expect(again.value.status.member.memberId, 'with the same Member').toBe(first.value.status.member.memberId)
  expect(again.value.receipt.operationId, 'and the same operation').toBe(first.value.receipt.operationId)
  expect(w.team.status().sequence, 'no second operation was appended').toBe(sequenceAfterFirst)
})

it('C6: one-step creation and “create then select the same revision” apply the same effective configuration', async () => {
  const w = await boot()
  const authored = await w.template(templateConfig(['team_task'], undefined))
  if (authored.kind !== 'accepted') throw new Error('template was not created')

  const oneStep = await w.add(w.request('one-step', authored.revision.revisionId))
  if (oneStep.kind !== 'accepted') throw new Error('one-step creation refused')
  const twoStep = await w.invoke<AgentTeamAddMemberResult>('addMember', {
    requestId: requestId('two-step'), workspaceId: w.harness.workspaceId, handle: 'two-step', description: '',
    presetId: 'team-member', model: { provider: 'mock', model: 'from-template' },
    capabilities: { tools: { allow: ['team_task'] } }, projectRefs: [],
  })
  const selected = await w.invoke<{ kind: string }>('setMemberDesiredProfile', {
    requestId: requestId('two-step-select'), memberId: twoStep.status.member.memberId,
    revisionId: authored.revision.revisionId, expectedDesiredVersion: 0,
  })
  expect(selected.kind, 'the two-step Member selected the same revision').toBe('accepted')

  const readings = []
  for (const memberId of [oneStep.value.status.member.memberId, twoStep.status.member.memberId]) {
    const binding = w.ledger.executionBindingOf(memberId, w.harness.workspaceId)!
    const agent = w.harness.ctx.agents.get(binding.currentSessionId)
    if (agent !== undefined && agent.status !== 'idle') await agent.whenIdle()
    await w.team.drainRouteWriters()
    const start = w.adapter.requests.length
    w.adapter.enqueue(textResponse('same effective configuration'))
    agent!.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'work' }] }))
    await agent!.whenIdle()
    await w.team.drainRouteWriters()
    const fields = w.team.memberProfileActualForClient({ memberId, workspaceId: w.harness.workspaceId }).fields
      .filter(field => ['model', 'preset', 'tools', 'skills'].includes(field.field))
    readings.push({ fields, models: w.adapter.requests.slice(start).map(request => request.model) })
  }
  const [oneRead, twoRead] = readings
  expect(oneRead!.models.length, 'the one-step Member really ran a turn').toBeGreaterThan(0)
  expect(twoRead!.models.length, 'and so did the two-step Member').toBeGreaterThan(0)
  expect(oneRead!.fields.length, 'the one-step address reports its fields').toBeGreaterThan(0)
  expect(twoRead!.fields.length, 'and so does the two-step address').toBeGreaterThan(0)
  expect(oneRead!.fields, 'the two user actions apply the same effective fields').toStrictEqual(twoRead!.fields)
  expect(oneRead!.models, 'and their turns used the same model').toStrictEqual(twoRead!.models)
  expect(oneRead!.models.every(model => model === 'from-template'), 'which is the revision model').toBe(true)
})

it('C7-cold: a legal record cold-reads back the same three facts, and an old Member stays legacy', async () => {
  const w = await boot()
  const authored = await w.template(templateConfig(['team_task'], undefined))
  if (authored.kind !== 'accepted') throw new Error('template was not created')
  const made = await w.add(w.request('cold-legal', authored.revision.revisionId))
  if (made.kind !== 'accepted') throw new Error('creation refused')
  const memberId = made.value.status.member.memberId
  const desired = w.ledger.desiredProfileOf(memberId)!
  const revision = w.ledger.profileRevisionOf(desired.revisionId)!
  const legacy = await w.invoke<AgentTeamAddMemberResult>('addMember', {
    requestId: requestId('cold-legacy'), workspaceId: w.harness.workspaceId, handle: 'cold-legacy',
    description: '', presetId: 'team-member', projectRefs: [],
  })

  const table = w.harness.storageDomain.get('agent_team')!.table('operations')
  const cold = new AgentTeamLedger(table as never)
  expect(cold.desiredProfileOf(memberId), 'the cold ledger reads the same Desired').toStrictEqual(desired)
  expect(cold.profileRevisionOf(desired.revisionId), 'and the same personal revision').toStrictEqual(revision)
  expect(cold.agentProfiles().some(profile => profile.profileId === `profile:${memberId}`),
    'and the personal Profile is a durable row').toBe(true)
  expect(cold.desiredProfileOf(legacy.status.member.memberId),
    'while the Member created without a revision still has no Desired').toBeUndefined()
})

it('C8-cold: a corrupted initialProfile is refused by the unconditional validator', async () => {
  const w = await boot()
  const authored = await w.template(templateConfig(['team_task'], undefined))
  if (authored.kind !== 'accepted') throw new Error('template was not created')
  const made = await w.add(w.request('corrupted', authored.revision.revisionId))
  if (made.kind !== 'accepted') throw new Error('creation refused')

  const table = w.harness.storageDomain.get('agent_team')!.table('operations') as unknown as {
    get(key: string): unknown
    put(key: string, value: unknown): Promise<void>
  }
  const key = String(made.value.receipt.operationId)
  const committed = table.get(key) as { kind: string; data: { initialProfile?: { revision: { version: number } } } }
  const corrupted = {
    ...committed,
    data: {
      ...committed.data,
      initialProfile: { ...committed.data.initialProfile!, revision: { ...committed.data.initialProfile!.revision, version: 2 } },
    },
  }
  await table.put(key, corrupted)

  expect(() => w.team.validateLedger(), 'the unconditional validator refuses the inconsistent payload')
    .toThrow(/invalid initial Member Profile/)
  expect(w.ledger.desiredProfileOf(made.value.status.member.memberId),
    'the live projection keeps its committed facts').toBeDefined()
})

it('S2a: an explicit model overrides the revision, is recorded, and reads back', async () => {
  const w = await boot()
  const authored = await w.template(templateConfig(undefined, undefined))
  if (authored.kind !== 'accepted') throw new Error('template was not created')
  const chosen = { kind: 'pinned', provider: 'mock', model: 'chosen-by-human' } as const
  const created = await w.add({ ...w.request('override', authored.revision.revisionId), model: chosen })
  if (created.kind !== 'accepted') throw new Error('creation refused')
  expect(created.value.status.member.model, 'the Member starts on the chosen model').toStrictEqual({ provider: 'mock', model: 'chosen-by-human' })
  const operation = w.ledger.getOperation(created.value.receipt.operationId)
  if (operation?.kind !== 'team/member-added') throw new Error('creation operation missing')
  expect(operation.data.initialProfile?.modelOverride, 'and the creation fact records it').toStrictEqual(chosen)
})

it('S2b: no model keeps today rule, so nothing is overridden', async () => {
  const w = await boot()
  const authored = await w.template(templateConfig(undefined, undefined))
  if (authored.kind !== 'accepted') throw new Error('template was not created')
  const created = await w.add(w.request('derived', authored.revision.revisionId))
  if (created.kind !== 'accepted') throw new Error('creation refused')
  expect(created.value.status.member.model, 'the revision still decides').toStrictEqual({ provider: 'mock', model: 'from-template' })
  const operation = w.ledger.getOperation(created.value.receipt.operationId)
  if (operation?.kind !== 'team/member-added') throw new Error('creation operation missing')
  expect(operation.data.initialProfile?.modelOverride, 'and no override was recorded').toBeUndefined()
})

it('S2c: choosing another revision later keeps the model the Human chose', async () => {
  const w = await boot()
  const authored = await w.template(templateConfig(undefined, undefined))
  if (authored.kind !== 'accepted') throw new Error('template was not created')
  const chosen = { kind: 'pinned', provider: 'mock', model: 'chosen-by-human' } as const
  const created = await w.add({ ...w.request('later', authored.revision.revisionId), model: chosen })
  if (created.kind !== 'accepted') throw new Error('creation refused')
  const memberId = created.value.status.member.memberId
  const second = await w.template({ ...templateConfig(undefined, undefined), persona: 'second version' })
  if (second.kind !== 'accepted') throw new Error('second revision was not created')
  const desiredNow = w.ledger.desiredProfileOf(memberId)!
  const moved = await w.invoke<{ kind: string }>('setMemberDesiredProfile', {
    requestId: requestId('move'), memberId, revisionId: second.revision.revisionId, expectedDesiredVersion: desiredNow.version,
  })
  expect(moved.kind, 'the selection was accepted').toBe('accepted')
  const after = w.ledger.listMembers().find(member => member.memberId === memberId)!
  expect(after.model, 'the chosen model survives a later revision selection').toStrictEqual({ provider: 'mock', model: 'chosen-by-human' })
})


it('S2d: an explicit model target outranks the creation override across a later revision choice', async () => {
  const w = await boot()
  const authored = await w.template(templateConfig(undefined, undefined))
  if (authored.kind !== 'accepted') throw new Error('template was not created')
  const chosen = { kind: 'pinned', provider: 'mock', model: 'chosen-at-creation' } as const
  const created = await w.add({ ...w.request('explicit', authored.revision.revisionId), model: chosen })
  if (created.kind !== 'accepted') throw new Error('creation refused')
  const memberId = created.value.status.member.memberId

  // The Human then edits the Member's model in the editor: an accepted target, version 1.
  const target = await w.invoke<{ kind: string }>('submitMemberModelTarget', {
    requestId: requestId('target'), memberId,
    model: { provider: 'mock', model: 'edited-later' }, expectedTargetVersion: 0,
  })
  expect(target.kind, 'the explicit target was accepted').toBe('accepted')
  expect(w.ledger.listMembers().find(member => member.memberId === memberId)!.model)
    .toStrictEqual({ provider: 'mock', model: 'edited-later' })

  // Choosing another Profile revision re-runs the projection; the explicit target must survive it.
  const second = await w.template({ ...templateConfig(undefined, undefined), persona: 'another version' })
  if (second.kind !== 'accepted') throw new Error('second revision was not created')
  const desiredNow = w.ledger.desiredProfileOf(memberId)!
  const moved = await w.invoke<{ kind: string }>('setMemberDesiredProfile', {
    requestId: requestId('move-explicit'), memberId, revisionId: second.revision.revisionId, expectedDesiredVersion: desiredNow.version,
  })
  expect(moved.kind, 'the selection was accepted').toBe('accepted')
  expect(w.ledger.listMembers().find(member => member.memberId === memberId)!.model,
    'the model the Human set in the editor still wins').toStrictEqual({ provider: 'mock', model: 'edited-later' })
})

it('S2e: without an explicit target, a later revision choice keeps the creation override', async () => {
  const w = await boot()
  const authored = await w.template(templateConfig(undefined, undefined))
  if (authored.kind !== 'accepted') throw new Error('template was not created')
  const chosen = { kind: 'pinned', provider: 'mock', model: 'chosen-at-creation' } as const
  const created = await w.add({ ...w.request('override-kept', authored.revision.revisionId), model: chosen })
  if (created.kind !== 'accepted') throw new Error('creation refused')
  const memberId = created.value.status.member.memberId
  const second = await w.template({ ...templateConfig(undefined, undefined), persona: 'another version' })
  if (second.kind !== 'accepted') throw new Error('second revision was not created')
  const desiredNow = w.ledger.desiredProfileOf(memberId)!
  const moved = await w.invoke<{ kind: string }>('setMemberDesiredProfile', {
    requestId: requestId('move-override'), memberId, revisionId: second.revision.revisionId, expectedDesiredVersion: desiredNow.version,
  })
  expect(moved.kind, 'the selection was accepted').toBe('accepted')
  expect(w.ledger.listMembers().find(member => member.memberId === memberId)!.model,
    'the creation override still outranks the revision').toStrictEqual({ provider: 'mock', model: 'chosen-at-creation' })
})

it('S2f: a cold replay rebuilds the explicit target, so a third revision choice still keeps it', async () => {
  const w = await boot()
  const authored = await w.template(templateConfig(undefined, undefined))
  if (authored.kind !== 'accepted') throw new Error('template was not created')
  const chosen = { kind: 'pinned', provider: 'mock', model: 'chosen-at-creation' } as const
  const created = await w.add({ ...w.request('restart', authored.revision.revisionId), model: chosen })
  if (created.kind !== 'accepted') throw new Error('creation refused')
  const memberId = created.value.status.member.memberId
  const target = await w.invoke<{ kind: string }>('submitMemberModelTarget', {
    requestId: requestId('restart-target'), memberId,
    model: { provider: 'mock', model: 'edited-later' }, expectedTargetVersion: 0,
  })
  expect(target.kind, 'the explicit target was accepted').toBe('accepted')
  const second = await w.template({ ...templateConfig(undefined, undefined), persona: 'second version' })
  if (second.kind !== 'accepted') throw new Error('second revision was not created')
  const moved = await w.invoke<{ kind: string }>('setMemberDesiredProfile', {
    requestId: requestId('restart-move'), memberId, revisionId: second.revision.revisionId,
    expectedDesiredVersion: w.ledger.desiredProfileOf(memberId)!.version,
  })
  expect(moved.kind, 'the selection was accepted').toBe('accepted')

  const third = await w.template({ ...templateConfig(undefined, undefined), persona: 'a third version' })
  if (third.kind !== 'accepted') throw new Error('third revision was not created')
  const table = w.harness.storageDomain.get('agent_team')!.table('operations')
  const cold = new AgentTeamLedger(table as never)
  expect(cold.listMembers().find(member => member.memberId === memberId)!.model,
    'the cold replay reads the model the Human set').toStrictEqual({ provider: 'mock', model: 'edited-later' })
  const coldMoved = await cold.setMemberDesiredProfile({
    requestId: requestId('cold-third'), actor: agentTeamHumanActor(), memberId,
    revisionId: third.revision.revisionId as never, expectedDesiredVersion: cold.desiredProfileOf(memberId)!.version,
  })
  expect(coldMoved.value.kind, 'the cold ledger accepts the third selection').toBe('accepted')
  expect(cold.listMembers().find(member => member.memberId === memberId)!.model,
    'and the rebuilt explicit target still outranks the revision').toStrictEqual({ provider: 'mock', model: 'edited-later' })
})
