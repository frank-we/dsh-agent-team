/**
 * Card 91 — an explicit Profile selection changes the Member's execution target.
 *
 * These cells are the positive control for the fold change: the same operation that used to write
 * only `desiredProfiles` now settles `member.model`, `member.capabilities`, and the target version
 * pointer, so a later turn boundary has something to apply. `desired-profile-replay.spec.ts` guards
 * the other direction — operations written before the change must keep replaying to their old world.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { AgentTeamAgentMember, AgentTeamOperation, AgentTeamOperationId } from '../src/types.ts'
import type { AgentTeamAgentProfileConfigInput } from '../src/types/profile.ts'
import { AgentTeamLedger } from '../src/ledger.ts'
import { addLedgerMember, agentTeamHumanActor, harness, ledgerAtBoot, requestId, alpha } from './helpers/host-harness.ts'
import type { TeamHarness } from './helpers/host-harness.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

async function boot(): Promise<{ readonly test: TeamHarness; readonly ledger: AgentTeamLedger }> {
  const test = await harness(undefined, [])
  cleanups.push(async () => {
    await test.fiber.dispose()
    await test.facility.closeAll()
  })
  return { test, ledger: ledgerAtBoot(test) }
}

/** One Profile whose model and skill allow-list differ from any Member's own target. */
function config(overrides: Partial<AgentTeamAgentProfileConfigInput> = {}): AgentTeamAgentProfileConfigInput {
  return {
    persona: 'written-through',
    preset: 'team-member',
    model: { provider: 'profile', model: 'profile-large' },
    skills: ['alpha'],
    permissions: {
      shell: { kind: 'unset' },
      fileWrite: { kind: 'unset' },
      network: { kind: 'unset' },
    },
    delegation: { kind: 'unset' },
    concurrency: { maxParallelAttempts: { kind: 'unset' } },
    budget: { maxTokensPerAttempt: { kind: 'unset' }, maxAttemptsPerTask: { kind: 'unset' } },
    memoryPolicy: { autoPublish: { kind: 'unset' }, requireConfirmation: { kind: 'unset' } },
    ...overrides,
  }
}

/**
 * A Member whose personal Profile branch exists, so the selection is a real one: the Profile id has
 * to carry a uuid, and only a uuid Member ever gets that branch.
 */
async function memberWithPersonalProfile(ledger: AgentTeamLedger): Promise<AgentTeamAgentMember> {
  const { member } = await addLedgerMember(ledger, undefined, `member:${crypto.randomUUID()}` as never, 'Written', 'written')
  const created = await ledger.submitAgentProfile({
    requestId: requestId('p91-created'), actor: agentTeamHumanActor(), expectedVersion: 0, name: 'Written', config: config(),
  })
  if (created.value.kind !== 'accepted') throw new Error(`the profile write was not accepted: ${created.value.kind}`)
  return member
}

/** A Profile that keeps no model and no skill allow-list: the Host default and every skill. */
function unstrictedConfig(): AgentTeamAgentProfileConfigInput {
  const { model: _model, skills: _skills, ...rest } = config()
  return rest
}

/** One revision the Member can select, minted through the same human-authored path a Host edit uses. */
async function revisionOf(ledger: AgentTeamLedger, name: string, input: AgentTeamAgentProfileConfigInput = config()): Promise<string> {
  const created = await ledger.submitAgentProfile({
    requestId: requestId(`p91-rev-${name}`), actor: agentTeamHumanActor(), expectedVersion: 0, name, config: input,
  })
  if (created.value.kind !== 'accepted') throw new Error(`the profile write was not accepted: ${created.value.kind}`)
  return created.value.revision.revisionId
}

/**
 * The projection the last desired-profile write recorded on its operation. It is durable data rather
 * than a live read: these cells check what the ledger stores about the selection, which is what an
 * auditor or a replay sees.
 */
function lastProjection(test: TeamHarness): { readonly tools: string } {
  const table = test.facility.get('agent_team')!.table('operations') as unknown as {
    entries(): IterableIterator<[AgentTeamOperationId, AgentTeamOperation]>
  }
  const last = [...table.entries()].map(([, record]) => record).filter(record => record.kind === 'team/member-desired-profile-set').at(-1)
  if (last === undefined || last.kind !== 'team/member-desired-profile-set' || last.data.projection === undefined) {
    throw new Error('the ledger holds no projected desired-profile write')
  }
  return last.data.projection
}

describe('selecting a Profile revision writes it through to the Member row', () => {
  it('settles the revision model, its skill allow-list, and a version that names the accepting write', async () => {
    const { ledger } = await boot()
    const member = await memberWithPersonalProfile(ledger)
    const revisionId = await revisionOf(ledger, 'selected')

    const selected = await ledger.setMemberDesiredProfile({
      requestId: requestId('p91-select'), actor: agentTeamHumanActor(), memberId: member.memberId,
      revisionId: revisionId as never, expectedDesiredVersion: 0,
    })
    expect(selected.value.kind).toBe('accepted')
    if (selected.value.kind !== 'accepted') return

    // The model target is the revision's, and it is the Member row that carries it: `member.model`
    // stays the one authority the route fence and the turn boundary both read.
    const target = ledger.modelTargetOf(member.memberId)
    expect(target.target).toStrictEqual({ provider: 'profile', model: 'profile-large' })
    expect(ledger.getMember(member.memberId)?.model).toStrictEqual({ provider: 'profile', model: 'profile-large' })

    // The version advanced past the capture's zero, and the receipt names the write that accepted
    // it — a version without one is the dangling pointer `assertRouteAttemptMember` refuses.
    expect(target.targetVersion).toBe(1)
    expect(target.receipt).toBe(`receipt:${selected.value.receipt.operationId.slice('operation:'.length)}`)

    // Skills ride with the model: `appliedCapabilitiesMatch` reads this overlay, so a write that
    // skipped it would leave the next turn boundary reporting `pending` forever.
    expect(ledger.getMember(member.memberId)?.capabilities).toStrictEqual({ skills: { allow: ['alpha'] } })
  })

  it('leaves the target version alone when the revision names the model the Member already holds', async () => {
    const { ledger } = await boot()
    const member = await memberWithPersonalProfile(ledger)
    const first = await ledger.setMemberDesiredProfile({
      requestId: requestId('p91-first'), actor: agentTeamHumanActor(), memberId: member.memberId,
      revisionId: (await revisionOf(ledger, 'first')) as never, expectedDesiredVersion: 0,
    })
    expect(first.value.kind).toBe('accepted')

    // A second selection of a different revision that pins the same model: the desired fact moves,
    // the model target does not, so no new acceptance is recorded — the rule `team/member-updated`
    // already follows, where an identical target is not a new version.
    const second = await ledger.setMemberDesiredProfile({
      requestId: requestId('p91-second'), actor: agentTeamHumanActor(), memberId: member.memberId,
      revisionId: (await revisionOf(ledger, 'second', config({ skills: ['beta'] }))) as never, expectedDesiredVersion: 1,
    })
    expect(second.value.kind).toBe('accepted')
    const target = ledger.modelTargetOf(member.memberId)
    expect(target.targetVersion).toBe(1)
    expect(ledger.getMember(member.memberId)?.capabilities).toStrictEqual({ skills: { allow: ['beta'] } })
  })

  it('clears both overlays when the revision inherits the Host default and loads every skill', async () => {
    const { ledger } = await boot()
    const member = await memberWithPersonalProfile(ledger)
    await ledger.setMemberDesiredProfile({
      requestId: requestId('p91-pinned'), actor: agentTeamHumanActor(), memberId: member.memberId,
      revisionId: (await revisionOf(ledger, 'pinned')) as never, expectedDesiredVersion: 0,
    })

    // `inherit-host-default` is `null`, not "leave whatever was there": the projection states the
    // result, so a cleared field cannot survive in the row it was spread from.
    const selected = await ledger.setMemberDesiredProfile({
      requestId: requestId('p91-inherit'), actor: agentTeamHumanActor(), memberId: member.memberId,
      revisionId: (await revisionOf(ledger, 'inherit', unstrictedConfig())) as never,
      expectedDesiredVersion: 1,
    })
    expect(selected.value.kind).toBe('accepted')
    expect(ledger.modelTargetOf(member.memberId).target).toBeNull()
    expect(ledger.getMember(member.memberId)?.model).toBeUndefined()
    expect(ledger.getMember(member.memberId)?.capabilities).toBeUndefined()
    expect(ledger.modelTargetOf(member.memberId).targetVersion).toBe(2)
  })

  it('keeps the tool grants the Member holds when the revision names a tool allow-list', async () => {
    const { test, ledger } = await boot()
    const { member } = await addLedgerMember(ledger, undefined, `member:${crypto.randomUUID()}` as never, 'Tooled', 'tooled')
    const granted = await ledger.updateMember({
      requestId: requestId('p91-grant'), actor: agentTeamHumanActor(), memberId: member.memberId,
      handle: member.handle, description: member.description,
      capabilities: { tools: { allow: ['bash'] }, skills: { allow: ['kept'] } },
    })
    expect(granted.value.member.capabilities).toStrictEqual({
      tools: { allow: ['bash'] },
      skills: { allow: ['kept'] },
    })

    // A revision's tool allow-list is not projected: a write that changes `capabilities.tools` is
    // refused once tool selection is unified, so those grants stay with that surface. What the
    // projection does own — the skills — moves.
    const selected = await ledger.setMemberDesiredProfile({
      requestId: requestId('p91-tools'), actor: agentTeamHumanActor(), memberId: member.memberId,
      revisionId: (await revisionOf(ledger, 'tooled', config({ tools: ['pwsh'] }))) as never, expectedDesiredVersion: 0,
    })
    expect(selected.value.kind).toBe('accepted')
    expect(ledger.getMember(member.memberId)?.capabilities).toStrictEqual({
      tools: { allow: ['bash'] },
      skills: { allow: ['alpha'] },
    })
    // The divergence is recorded, not silently dropped: a reader of the projection sees that the
    // revision named `pwsh` and the Member kept `bash`, which is where the tool-selection surface
    // has to pick it up.
    expect(lastProjection(test).tools).toBe('held-by-tool-selection')
  })

  it('marks the grants unchanged when the revision names the ones the Member already holds', async () => {
    const { test, ledger } = await boot()
    const { member } = await addLedgerMember(ledger, undefined, `member:${crypto.randomUUID()}` as never, 'Agreed', 'agreed')
    await ledger.updateMember({
      requestId: requestId('p91-agree-grant'), actor: agentTeamHumanActor(), memberId: member.memberId,
      handle: member.handle, description: member.description,
      capabilities: { tools: { allow: ['bash'] } },
    })

    const selected = await ledger.setMemberDesiredProfile({
      requestId: requestId('p91-agree'), actor: agentTeamHumanActor(), memberId: member.memberId,
      revisionId: (await revisionOf(ledger, 'agreed', config({ tools: ['bash'] }))) as never, expectedDesiredVersion: 0,
    })
    expect(selected.value.kind).toBe('accepted')
    expect(lastProjection(test).tools).toBe('unchanged')
  })

  it('names the workspace Session of the Member it projects, never a second Member', async () => {
    const { ledger } = await boot()
    const member = await memberWithPersonalProfile(ledger)
    const { member: other } = await addLedgerMember(ledger, undefined, `member:${crypto.randomUUID()}` as never, 'Other', 'other')

    await ledger.setMemberDesiredProfile({
      requestId: requestId('p91-one'), actor: agentTeamHumanActor(), memberId: member.memberId,
      revisionId: (await revisionOf(ledger, 'one')) as never, expectedDesiredVersion: 0,
    })

    // The projection lands on the selecting Member only: a fold that wrote the row it found first,
    // or that shared the version map across Members, would show up here.
    expect(ledger.modelTargetOf(other.memberId).targetVersion).toBe(0)
    expect(ledger.getMember(other.memberId)?.model).toBeUndefined()
  })
})
