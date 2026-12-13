/**
 * Card 414 — one Profile name, one shared Profile.
 *
 * The rule has exactly one write to live at: `submitAgentProfile`, the enqueue
 * that mints a shared Profile head. A create and a rename read it; a same-name
 * config edit does not, so the duplicates that predate the rule stay editable.
 * The Remote entry is the same method, so the cells below reach it both through
 * the ledger and through the shipped gateway an authenticated Client uses.
 *
 * Cells, one predicate each:
 *   N1  a second shared Profile under a name the first already carries is refused
 *       with `name-conflict`, and the ledger gains no Profile head and no operation;
 *   N2  the comparison trims and lower-cases but keeps full/half-width apart;
 *   N3  a rename onto another shared Profile's name is refused and leaves its head
 *       and its revision count exactly where the read reported them;
 *   N4  a same-name config edit is not a name conflict: it is a new revision;
 *   N5  two same-named Profiles written before the rule both stay, each stays
 *       editable under its own name, and a third of that name is refused;
 *   N6  a Member-local copy carries its source's name without occupying it, so a
 *       shared Profile may still be created under that name;
 *   N7  the same refusal reaches a Client that never touched the form: the gateway
 *       answers `name-conflict` and writes nothing.
 *
 * Not proved here: the Client's own copy and disabled save (its own spec), the
 * exact refusal of a name only reachable through a race between two Hosts, and
 * any migration of the duplicates written before the rule.
 */
import { afterEach, expect, it } from 'vitest'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import AgentTeam from '../src/index.ts'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import { provideAgentPresetStub, provideQuietTokenMeter } from './helpers/team-host-fixture.ts'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as agentTeamInvariant from '../src/invariant.ts'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { addLedgerMember, agentTeamHumanActor, harness, ledgerAtBoot, requestId } from './helpers/host-harness.ts'
import type { TeamHarness } from './helpers/host-harness.ts'
import type { AgentTeamOperation } from '../src/types.ts'
import type { AgentTeamAgentProfileConfigInput } from '../src/types/profile.ts'
import type { AgentTeamSubmitAgentProfileResult } from '../src/types/profile.ts'

const configA: AgentTeamAgentProfileConfigInput = {
  persona: '',
  preset: 'team-member',
  permissions: { shell: { kind: 'unset' }, fileWrite: { kind: 'unset' }, network: { kind: 'unset' } },
  delegation: { kind: 'unset' },
  concurrency: { maxParallelAttempts: { kind: 'unset' } },
  budget: { maxTokensPerAttempt: { kind: 'unset' }, maxAttemptsPerTask: { kind: 'unset' } },
  memoryPolicy: { autoPublish: { kind: 'unset' }, requireConfirmation: { kind: 'unset' } },
}

const boots: TeamHarness[] = []
const hosts: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const test of boots.splice(0).reverse()) {
    await test.fiber.dispose()
    await test.facility.closeAll()
  }
  await Promise.all(hosts.splice(0).reverse().map(dispose => dispose()))
})

async function boot(): Promise<{ test: TeamHarness; ledger: ReturnType<typeof ledgerAtBoot> }> {
  const test = await harness(undefined, [])
  boots.push(test)
  return { test, ledger: ledgerAtBoot(test) }
}

/** A whole Host over memory, plus the owner gateway a real Client's Remote call travels. */
async function hostWithGateway(): Promise<{ readonly ctx: Context; readonly dispose: () => Promise<void> }> {
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL('./').href
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  const workspace = WorkspaceId('workspace:alpha')
  ctx.provide('workspaceRegistry', {
    get: (id: WorkspaceId) => id === workspace ? { id, path: process.cwd(), attachSession: async () => {}, archiveSession: async () => {} } : undefined,
    list: () => [{ id: workspace, path: process.cwd() }],
    archiveSession: async () => {},
  })
  ctx.provide('agents', { create: async () => { throw new Error('unused') }, resume: async () => { throw new Error('unused') }, currentInitiator: () => undefined })
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'mock', model: 'mock' }) })
  provideAgentPresetStub(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  ctx.provide('sessionPersistence', { list: async () => [] })
  provideQuietTokenMeter(ctx)
  await ctx.plugin(agentTeamInvariant)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(Loader)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccess)
  const fiber = await ctx.plugin(AgentTeam)
  await ctx.plugin(TypertGateway)
  ctx.provide('connection', { browserPeer: new Peer(ctx.root, { principal: { kind: 'owner' } }) } as never)
  return {
    ctx,
    dispose: async () => {
      await fiber.dispose()
      await facility.closeAll()
    },
  }
}

let requestCounter = 0
const nextRequest = (): ReturnType<typeof requestId> => requestId(`name-${requestCounter += 1}`)

const create = (ledger: ReturnType<typeof ledgerAtBoot>, name: string, config = configA) =>
  ledger.submitAgentProfile({ requestId: nextRequest(), actor: agentTeamHumanActor(), expectedVersion: 0, name, config })

const rename = (ledger: ReturnType<typeof ledgerAtBoot>, profileId: string, expectedVersion: number, name: string) =>
  ledger.submitAgentProfile({
    requestId: nextRequest(), actor: agentTeamHumanActor(), profileId: profileId as never, expectedVersion, name, config: configA,
  })

const writes = (ledger: ReturnType<typeof ledgerAtBoot>): number => ledger.status().operationCount

it('N1: a create under a taken name is refused and writes nothing', async () => {
  const { ledger } = await boot()
  const first = await create(ledger, 'worker')
  expect(first.value.kind, 'the first Profile is accepted').toBe('accepted')
  const before = writes(ledger)

  const second = await create(ledger, 'worker')

  expect(second.value, 'the second create answers the typed refusal').toStrictEqual({ kind: 'rejected', reason: 'name-conflict' })
  expect(ledger.agentProfiles(), 'and the ledger gains no Profile head').toHaveLength(1)
  expect(writes(ledger), 'and no operation at all').toBe(before)
})

it('N2: trimmed, lower-cased, and still full/half-width apart', async () => {
  const { ledger } = await boot()
  expect((await create(ledger, 'worker')).value.kind).toBe('accepted')

  for (const taken of ['worker', ' worker ', 'Worker', 'WORKER', 'worker\t']) {
    expect((await create(ledger, taken)).value, `${JSON.stringify(taken)} is the same name`).toStrictEqual({ kind: 'rejected', reason: 'name-conflict' })
  }
  for (const free of ['ｗｏｒｋｅｒ', 'worker 2', 'worker-2']) {
    expect((await create(ledger, free)).value, `${JSON.stringify(free)} is a different name`).toMatchObject({ kind: 'accepted' })
  }
  expect((await create(ledger, '   ')).value, 'an empty name keeps its own refusal').toStrictEqual({ kind: 'rejected', reason: 'invalid-request' })
})

it('N3: a rename onto another shared name is refused and moves nothing', async () => {
  const { ledger } = await boot()
  const authored = await create(ledger, 'worker')
  if (authored.value.kind !== 'accepted') throw new Error('the first Profile was refused')
  const other = await create(ledger, 'other')
  if (other.value.kind !== 'accepted') throw new Error('the second Profile was refused')
  const profileId = other.value.profile.profileId
  const before = writes(ledger)

  const refused = await rename(ledger, profileId, 1, 'WORKER')

  expect(refused.value, 'the rename answers the typed refusal').toStrictEqual({ kind: 'rejected', reason: 'name-conflict' })
  const head = ledger.agentProfiles().find(profile => profile.profileId === profileId)
  expect(head?.headVersion, 'the refused Profile keeps its head version').toBe(1)
  expect(ledger.agentProfileRevisionsOf(profileId), 'and gains no revision').toHaveLength(1)
  expect(writes(ledger), 'and the ledger gains no operation').toBe(before)
})

it('N4: a same-name config edit is a new revision, not a name conflict', async () => {
  const { ledger } = await boot()
  const authored = await create(ledger, 'worker')
  if (authored.value.kind !== 'accepted') throw new Error('the Profile was refused')

  const edited = await ledger.submitAgentProfile({
    requestId: nextRequest(), actor: agentTeamHumanActor(), profileId: authored.value.profile.profileId,
    expectedVersion: 1, name: 'worker', config: { ...configA, persona: 'edited in place' },
  })

  expect(edited.value.kind, 'the edit is accepted').toBe('accepted')
  if (edited.value.kind !== 'accepted') return
  expect(edited.value.revision.version, 'as its second revision').toBe(2)
})

it('N5: duplicates written before the rule stay, stay editable, and still take no third', async () => {
  const { test, ledger } = await boot()
  const first = await create(ledger, 'worker')
  if (first.value.kind !== 'accepted') throw new Error('the first Profile was refused')
  const firstId = first.value.profile.profileId
  const second = await create(ledger, 'other')
  if (second.value.kind !== 'accepted') throw new Error('the second Profile was refused')

  // A ledger written before the rule: the second create carries the same name, which today's save would refuse.
  const table = test.facility.get('agent_team')!.table('operations') as unknown as {
    entries(): IterableIterator<[string, unknown]>
    put(key: string, value: unknown): Promise<void>
  }
  const creation = [...table.entries()].find(([, operation]) =>
    (operation as AgentTeamOperation).kind === 'team/agent-profile-created'
    && (operation as Extract<AgentTeamOperation, { kind: 'team/agent-profile-created' }>).data.profile.name === 'other')
  if (creation === undefined) throw new Error('the second creation operation is not in the table')
  const [key, stored] = creation as [string, Extract<AgentTeamOperation, { kind: 'team/agent-profile-created' }>]
  await table.put(key, {
    ...stored,
    data: {
      ...stored.data,
      profile: { ...stored.data.profile, name: 'worker' },
      revision: { ...stored.data.revision, name: 'worker' },
    },
  })

  const cold = ledgerAtBoot(test)
  expect(cold.agentProfiles().filter(profile => profile.name === 'worker'), 'both duplicates are still there').toHaveLength(2)

  const firstHead = cold.agentProfiles().find(profile => profile.profileId === firstId)!
  const edited = await cold.submitAgentProfile({
    requestId: nextRequest(), actor: agentTeamHumanActor(), profileId: firstHead.profileId,
    expectedVersion: firstHead.headVersion, name: 'worker', config: { ...configA, persona: 'still editable' },
  })
  expect(edited.value.kind, 'a same-name edit of one duplicate is accepted').toBe('accepted')

  const third = await create(cold, 'worker')
  expect(third.value, 'a third of that name is refused').toStrictEqual({ kind: 'rejected', reason: 'name-conflict' })
})

it('N6: a Member-local copy does not occupy the shared name', async () => {
  const { ledger } = await boot()
  const { member } = await addLedgerMember(ledger, undefined, 'member:n6' as never)
  const source = await create(ledger, 'other')
  if (source.value.kind !== 'accepted') throw new Error('the source Profile was refused')

  const copied = await ledger.submitMemberProfile({
    requestId: nextRequest(), actor: agentTeamHumanActor(), memberId: member.memberId, expectedVersion: 0,
    sourceRevisionId: source.value.revision.revisionId, name: 'worker', diff: { persona: 'local' },
  })
  expect(copied.value.kind, 'the Member-local copy is written under the same name').toBe('accepted')
  expect(copied.value.kind === 'accepted' && copied.value.profile.profileId.startsWith('profile:member:')).toBe(true)

  const shared = await create(ledger, 'worker')
  expect(shared.value.kind, 'the shared name is still free').toBe('accepted')
})

it('N7: the same refusal reaches the Client through the Remote gateway', async () => {
  const host = await hostWithGateway()
  hosts.push(host.dispose)
  const test = { ctx: host.ctx }
  const invoke = <T>(method: string, request: unknown): Promise<T> =>
    test.ctx.typertGateway.invoke({ peer: test.ctx.connection.browserPeer, namespace: 'agentTeam', method, args: { request } }) as Promise<T>
  const submit = (name: string) => invoke<AgentTeamSubmitAgentProfileResult>('submitAgentProfile', {
    requestId: nextRequest(), expectedVersion: 0, name, config: configA,
  })

  const first = await submit('worker')
  expect(first.kind, 'the first Remote create is accepted').toBe('accepted')
  const ledger = test.ctx.agentTeam['ledger'] as ReturnType<typeof ledgerAtBoot>
  const before = ledger.agentProfiles().length

  const second = await submit(' worker ')

  expect(second, 'the Remote create answers the typed refusal').toStrictEqual({ kind: 'rejected', reason: 'name-conflict' })
  expect(ledger.agentProfiles(), 'and writes no Profile head').toHaveLength(before)
})
