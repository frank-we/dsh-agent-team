import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import AgentTeam from '../src/index.ts'
import * as agentTeamInvariant from '../src/invariant.ts'
import { provideAgentPresetStub, provideLoaderStub, provideQuietTokenMeter } from './helpers/team-host-fixture.ts'
import { bootMemberHarness, type MemberBootResult } from './helpers/member-boot.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { ProfileApplications, admitDispatch, captureFrom, profileInstallerFrom } from '../src/profile/profile-application.ts'
import type {
  AgentTeamProfileCeilingFacts, AgentTeamProfileDispatchRequest,
  AgentTeamProfileDesiredPort, AgentTeamProfileInstaller, AgentTeamProfileInstallOutcome,
  AgentTeamProfileInstallReadings,
} from '../src/profile/profile-application.ts'
import type { AgentTeamProfileExecutionCapture } from '../src/types/profile-application.ts'
import type { AgentTeamAgentProfileConfig } from '../src/types/profile.ts'
import type { AgentTeamEffectiveProfile } from '../src/types/effective-profile.ts'
import type { AgentTeamMemberId, AgentTeamProfileRevisionId } from '../src/types.ts'

/**
 * Application is a per-address fact, so the fixture is two addresses of one Member and one revision
 * they both desire. Every cell here asks what one address measured, never what the revision said:
 * a checker that only ever returned `applied` would look identical to one that works.
 */
const booted: MemberBootResult[] = []
afterEach(async () => { for (const harness of booted.splice(0).reverse()) await harness.dispose() })

const memberId = 'member-1' as AgentTeamMemberId
const alpha = 'workspace-alpha' as WorkspaceId
const beta = 'workspace-beta' as WorkspaceId
const revisionId = 'profile-revision:r2' as AgentTeamProfileRevisionId

const baseConfig: AgentTeamAgentProfileConfig = {
  persona: '',
  preset: 'team-member',
  model: { kind: 'pinned', provider: 'p', model: 'm' },
  skills: { kind: 'limited', allow: ['memory'] },
  tools: { kind: 'limited', allow: ['team_task'] },
  permissions: {
    shell: { kind: 'unset' }, fileWrite: { kind: 'unset' }, network: { kind: 'unset' },
  },
  delegation: { kind: 'unset' },
  concurrency: { maxParallelAttempts: { kind: 'unset' } },
  budget: { maxTokensPerAttempt: { kind: 'unset' }, maxAttemptsPerTask: { kind: 'unset' } },
  memoryPolicy: { autoPublish: { kind: 'unset' }, requireConfirmation: { kind: 'unset' } },
}

const effectiveOf = (config: AgentTeamAgentProfileConfig): AgentTeamEffectiveProfile => ({
  kind: 'resolved', revisionId, config, narrowing: [],
})

const applied = (): AgentTeamProfileInstallOutcome => ({ state: 'applied' })

const installer = (overrides: Partial<AgentTeamProfileInstaller> = {}): AgentTeamProfileInstaller => ({
  model: () => applied(),
  skills: () => applied(),
  tools: () => applied(),
  preset: () => applied(),
  ...overrides,
})

const desiredPort = (source: 'durable' | 'legacy-synthesis' = 'durable'): AgentTeamProfileDesiredPort => ({
  desiredFor: () => ({ revisionId, source }),
})

const agentOf = (name: string): Agent => ({ session: { id: `${name}-session` } }) as unknown as Agent

const captureOf = (
  workspaceId: WorkspaceId,
  agent: Agent,
  live = true,
): AgentTeamProfileExecutionCapture => ({
  key: { memberId, workspaceId },
  agent,
  binding: {
    memberId, workspaceId, currentSessionId: `${String(workspaceId)}-session` as never,
    generation: 1, state: 'active',
  },
  accepting: true,
  participation: true,
  current: () => live,
})

const boot = (overrides: Partial<AgentTeamProfileInstaller> = {}) => {
  const applications = new ProfileApplications(desiredPort(), installer(overrides))
  return { applications, alphaAgent: agentOf('alpha'), betaAgent: agentOf('beta') }
}

describe('profile application', () => {
  it('answers pending for an address with no live execution and never borrows another', async () => {
    const { applications, alphaAgent } = boot()
    await applications.apply(captureOf(alpha, alphaAgent), effectiveOf(baseConfig))
    expect(applications.read({ memberId, workspaceId: alpha }, alphaAgent).application.kind).toBe('applied')

    const betaActual = applications.read({ memberId, workspaceId: beta }, undefined)
    expect(betaActual.application.kind).toBe('pending')
    expect(betaActual.application).toMatchObject({ reason: 'no-live-execution' })
    expect(betaActual.key).toStrictEqual({ memberId, workspaceId: beta })
    expect(betaActual.fields.every(field => field.state !== 'applied')).toBe(true)
  })

  it('keeps the working address applied when the other address fails to install', async () => {
    // The failure must be the second address's own: an installer that refuses for every caller
    // would make this cell agree with its name by refusing both, which proves no isolation at all.
    const alphaAgent = agentOf('alpha')
    const betaAgent = agentOf('beta')
    const applications = new ProfileApplications(desiredPort(), installer({
      tools: context => (context.agent === betaAgent
        ? { state: 'failed', detail: 'registry refused the wrapper' }
        : { state: 'applied' }),
    }))
    await applications.apply(captureOf(alpha, alphaAgent), effectiveOf(baseConfig))
    const betaActual = await applications.apply(captureOf(beta, betaAgent), effectiveOf(baseConfig))

    expect(betaActual.application).toMatchObject({ kind: 'failed' })
    expect(applications.read({ memberId, workspaceId: alpha }, alphaAgent).application.kind).toBe('applied')
    expect(applications.read({ memberId, workspaceId: beta }, betaAgent).application.kind).toBe('failed')
  })

  it('lets a configured field with no executor keep the whole address from applied', async () => {
    const { applications, alphaAgent } = boot()
    const config: AgentTeamAgentProfileConfig = {
      ...baseConfig,
      budget: { maxTokensPerAttempt: { kind: 'set', value: 1000 }, maxAttemptsPerTask: { kind: 'unset' } },
    }
    const actual = await applications.apply(captureOf(alpha, alphaAgent), effectiveOf(config))
    expect(actual.application).toMatchObject({ kind: 'failed', code: 'field-not-enforced' })
    expect(actual.application.kind === 'failed' ? actual.application.detail : '').toContain('budget')
    expect(actual.fields.find(field => field.field === 'budget')?.state).toBe('not-enforced')
  })

  it('answers pending when a reader names the address but no Agent', async () => {
    const { applications, alphaAgent } = boot()
    await applications.apply(captureOf(alpha, alphaAgent), effectiveOf(baseConfig))
    expect(applications.read({ memberId, workspaceId: alpha }, alphaAgent).application.kind).toBe('applied')
    const unnamed = applications.read({ memberId, workspaceId: alpha }, undefined)
    expect(unnamed.application).toMatchObject({ kind: 'pending', reason: 'no-live-execution' })
    expect(unnamed.fields).toStrictEqual([])
  })

  it('carries the reason an address is waiting for instead of a generic retry', async () => {
    const { applications, alphaAgent } = boot({
      preset: () => ({ state: 'pending', pendingReason: 'requires-generation-replacement' }),
    })
    const actual = await applications.apply(captureOf(alpha, alphaAgent), effectiveOf(baseConfig))
    expect(actual.application).toMatchObject({ kind: 'pending', reason: 'requires-generation-replacement' })
    expect(actual.fields.find(field => field.field === 'preset')?.state).toBe('pending')
  })

  it('treats a model the revision left on the host default as unconfigured', async () => {
    const { applications, alphaAgent } = boot()
    const config: AgentTeamAgentProfileConfig = { ...baseConfig, model: { kind: 'inherit-host-default' } }
    const actual = await applications.apply(captureOf(alpha, alphaAgent), effectiveOf(config))
    expect(actual.fields.find(field => field.field === 'model')?.state).toBe('unconfigured')
    expect(actual.application.kind).toBe('applied')
  })

  it('reports a field the revision never configured as unconfigured rather than failed', async () => {
    const { applications, alphaAgent } = boot()
    const actual = await applications.apply(captureOf(alpha, alphaAgent), effectiveOf(baseConfig))
    expect(actual.application.kind).toBe('applied')
    const unconfigured = actual.fields.filter(field => field.state === 'unconfigured').map(field => field.field)
    expect(unconfigured).toEqual(expect.arrayContaining(['permissions', 'budget', 'concurrency', 'memoryPolicy', 'persona', 'delegation']))
  })

  it('installs nothing when the capture no longer answers for the address', async () => {
    const { applications, alphaAgent } = boot()
    const stale = captureOf(alpha, alphaAgent, false)
    const actual = await applications.apply(stale, effectiveOf(baseConfig))
    expect(actual.application).toMatchObject({ kind: 'failed' })
    expect(actual.fields).toStrictEqual([])
  })

  it('keeps the record of one generation away from the next one at the same address', async () => {
    const { applications, alphaAgent } = boot()
    await applications.apply(captureOf(alpha, alphaAgent), effectiveOf(baseConfig))
    const successor = agentOf('alpha-successor')
    const actual = applications.read({ memberId, workspaceId: alpha }, successor)
    expect(actual.application).toMatchObject({ kind: 'pending', reason: 'no-live-execution' })
    expect(actual.fields).toStrictEqual([])
  })

  it('releases only the generation that filed the record', async () => {
    const { applications, alphaAgent } = boot()
    const capture = captureOf(alpha, alphaAgent)
    await applications.apply(capture, effectiveOf(baseConfig))
    applications.releaseExact(captureOf(alpha, agentOf('someone-else')))
    expect(applications.read({ memberId, workspaceId: alpha }, alphaAgent).application.kind).toBe('applied')
    applications.releaseExact(capture)
    expect(applications.read({ memberId, workspaceId: alpha }, alphaAgent).application.kind).toBe('pending')
  })

  it('records a throwing installer as this address own failed application, not as its previous revision', async () => {
    const applications = new ProfileApplications(desiredPort(), installer({
      model: () => { throw new Error('model executor refused') },
    }))
    const alphaAgent = agentOf('alpha')
    const actual = await applications.apply(captureOf(alpha, alphaAgent), effectiveOf(baseConfig))
    expect(actual.application).toStrictEqual({
      kind: 'failed', revisionId, code: 'capability-apply-failed',
      detail: "'model' threw while installing: model executor refused",
    })
    // The failed record is what a settled read returns: a page must never fall back to the older revision.
    const settled = applications.read({ memberId, workspaceId: alpha }, alphaAgent).application
    expect(settled.kind).toBe('failed')
    if (settled.kind !== 'failed') throw new Error('a settled read must return the failure, not an older revision')
    expect(settled.code).toBe('capability-apply-failed')
  })

  it('reports a rejected effective profile as failed without installing anything', async () => {
    const { applications, alphaAgent } = boot()
    const actual = await applications.apply(captureOf(alpha, alphaAgent), { kind: 'rejected', reason: 'invalid-config' })
    expect(actual.application).toMatchObject({ kind: 'failed' })
    expect(actual.fields).toStrictEqual([])
  })
})

describe('profile execution capture', () => {
  const sources = (overrides: Partial<Parameters<typeof captureFrom>[0]> = {}) => {
    const facts = {
      accepting: true,
      participation: true,
      liveAgent: undefined as Agent | undefined,
      bindingStillCurrent: true,
      retiring: false,
      scopeActive: true,
    }
    const agent = agentOf('capture')
    facts.liveAgent = agent
    return {
      facts,
      agent,
      sources: {
        key: { memberId, workspaceId: alpha },
        agent,
        binding: {
          memberId, workspaceId: alpha, currentSessionId: 'capture-session' as never,
          generation: 1, state: 'active' as const,
        },
        accepting: () => facts.accepting,
        participation: () => facts.participation,
        liveAgent: () => facts.liveAgent,
        bindingStillCurrent: () => facts.bindingStillCurrent,
        retiring: () => facts.retiring,
        scopeActive: () => facts.scopeActive,
        ...overrides,
      },
    }
  }

  it('answers current while all six conditions still hold', () => {
    const { sources: built } = sources()
    expect(captureFrom(built).current()).toBe(true)
  })

  const failures: ReadonlyArray<readonly [string, Partial<Record<'accepting' | 'participation' | 'liveAgent' | 'bindingStillCurrent' | 'retiring' | 'scopeActive', unknown>>]> = [
    ['accepting', { accepting: false }],
    ['participation', { participation: false }],
    ['the exact Agent', { liveAgent: undefined }],
    ['the binding', { bindingStillCurrent: false }],
    ['retirement', { retiring: true }],
    ['the scope', { scopeActive: false }],
  ]
  for (const [condition, broken] of failures) {
    it(`stops answering when ${condition} no longer holds`, () => {
      const { sources: built, facts } = sources()
      const capture = captureFrom(built)
      expect(capture.current()).toBe(true)
      Object.assign(facts, broken)
      expect(capture.current()).toBe(false)
    })
  }

  it('re-reads on every use instead of answering from the moment it was captured', () => {
    const { sources: built, facts } = sources()
    const capture = captureFrom(built)
    expect(capture.current()).toBe(true)
    expect(capture.current()).toBe(true)
    facts.scopeActive = false
    expect(capture.current()).toBe(false)
    facts.scopeActive = true
    expect(capture.current()).toBe(true)
  })

  it('installs nothing and leaves the input unchanged when the capture stopped answering', async () => {
    const { sources: built, facts } = sources()
    const capture = captureFrom(built)
    let calls = 0
    const applications = new ProfileApplications(desiredPort(), installer({
      model: () => { calls += 1; return { state: 'applied' } },
      skills: () => { calls += 1; return { state: 'applied' } },
      tools: () => { calls += 1; return { state: 'applied' } },
      preset: () => { calls += 1; return { state: 'applied' } },
    }))
    const effective = effectiveOf(baseConfig)
    const before = structuredClone(effective)
    facts.retiring = true
    const actual = await applications.apply(capture, effective)
    expect(actual.application).toMatchObject({ kind: 'failed' })
    expect(actual.fields).toStrictEqual([])
    expect(calls).toBe(0)
    expect(effective).toStrictEqual(before)
  })
})

describe('profile dispatch ceiling', () => {
  const ceiling = (overrides: Partial<AgentTeamProfileCeilingFacts> = {}): AgentTeamProfileCeilingFacts => ({
    memberEnabled: true,
    participating: true,
    bindingCurrent: true,
    revoked: { shell: false, fileWrite: false, network: false },
    enforceable: { shell: true, fileWrite: true, network: true },
    ...overrides,
  })
  const request = (overrides: Partial<AgentTeamProfileDispatchRequest> = {}): AgentTeamProfileDispatchRequest => ({
    axis: 'shell',
    startedBeforeCeiling: false,
    ...overrides,
  })

  it('admits a dispatch the live ceiling still allows', () => {
    expect(admitDispatch(ceiling(), request())).toStrictEqual({ kind: 'admitted' })
  })

  it('denies a new dispatch on an axis the ceiling revoked', () => {
    const verdict = admitDispatch(ceiling({ revoked: { shell: true, fileWrite: false, network: false } }), request())
    expect(verdict).toMatchObject({ kind: 'denied', reason: 'revoked' })
  })

  it('says revocation is unenforceable instead of pretending the axis is closed', () => {
    const verdict = admitDispatch(ceiling({
      revoked: { shell: true, fileWrite: false, network: false },
      enforceable: { shell: false, fileWrite: true, network: true },
    }), request())
    expect(verdict).toMatchObject({ kind: 'denied', reason: 'revocation-unenforceable' })
  })

  it('stops a new dispatch once the authority behind the address is gone', () => {
    for (const gone of [{ memberEnabled: false }, { participating: false }, { bindingCurrent: false }]) {
      const verdict = admitDispatch(ceiling(gone), request())
      expect(verdict).toMatchObject({ kind: 'denied', reason: 'authority-gone' })
    }
  })

  it('lets an effect that started before the ceiling settle instead of reporting it as zero', () => {
    const verdict = admitDispatch(ceiling({
      memberEnabled: false,
      revoked: { shell: true, fileWrite: true, network: true },
      enforceable: { shell: false, fileWrite: false, network: false },
    }), request({ startedBeforeCeiling: true }))
    expect(verdict).toStrictEqual({ kind: 'admitted' })
  })

  it('admits a dispatch on an axis the revision said nothing about', () => {
    const noAxis: AgentTeamProfileDispatchRequest = { startedBeforeCeiling: false }
    expect(admitDispatch(ceiling({ revoked: { shell: true, fileWrite: false, network: false } }), noAxis))
      .toStrictEqual({ kind: 'admitted' })
  })
})

describe('profile install readings', () => {
  const context = { key: { memberId, workspaceId: alpha }, agent: agentOf('install') }
  const pinned = { kind: 'pinned' as const, provider: 'p', model: 'm' }
  const readings = (overrides: Partial<AgentTeamProfileInstallReadings> = {}): AgentTeamProfileInstallReadings => ({
    modelSelection: () => ({ current: { provider: 'p', model: 'm' } }),
    visibleToolNames: () => ['team_task', 'team_message'],
    memberPresetId: () => 'team-member',
    ...overrides,
  })

  it('installs a pinned model onto the live selection instead of only comparing it', () => {
    const live = { current: { provider: 'p', model: 'other' } as { provider: string; model: string } | undefined }
    const writes = {
      install: (_context: unknown, model: { provider: string; model: string }) => {
        live.current = { provider: model.provider, model: model.model }
      },
    }
    const installer = profileInstallerFrom(readings({ modelSelection: () => live }), writes)
    expect(installer.model(context, pinned)).toStrictEqual({ state: 'applied' })
    expect(live.current, 'the configure model is what the live selection now holds').toStrictEqual({ provider: 'p', model: 'm' })

    // A vintage installer built without the port must not fall back to comparing:
    // "no write port" and "cannot install" would read the same otherwise.
    expect(profileInstallerFrom(readings()).model(context, pinned)).toMatchObject({ state: 'failed' })
  })

  it('refuses to call an inherited model installed, and says that is what it is', () => {
    const outcome = profileInstallerFrom(readings()).model(context, { kind: 'inherit-host-default' })
    expect(outcome).toMatchObject({ state: 'failed' })
    expect(outcome.detail).toContain('inherited model')
  })

  it('reports an address that carries no live selection as failed instead of applied', () => {
    const writes = { install: () => { throw new Error('the port must not be reached without a live selection') } }
    const outcome = profileInstallerFrom(readings({ modelSelection: () => undefined }), writes).model(context, pinned)
    expect(outcome).toMatchObject({ state: 'failed' })
    expect(outcome.detail).toContain('no live model selection to read')
  })

  it('reports tools applied only when every configured name is visible at this address', () => {
    const tools = { kind: 'limited' as const, allow: ['team_task'] }
    expect(profileInstallerFrom(readings()).tools(context, tools)).toStrictEqual({ state: 'applied' })
    const hidden = profileInstallerFrom(readings({ visibleToolNames: () => ['team_message'] }))
    const outcome = hidden.tools(context, tools)
    expect(outcome).toMatchObject({ state: 'failed' })
    expect(outcome.detail).toContain('team_task')
  })

  it('reports a preset this generation does not carry as awaiting a replaced generation', () => {
    const outcome = profileInstallerFrom(readings({ memberPresetId: () => 'another-preset' }))
      .preset(context, 'team-member')
    expect(outcome).toMatchObject({ state: 'pending', pendingReason: 'requires-generation-replacement' })
  })

  it('names the missing read surface instead of pretending a skill selection is installed', () => {
    const outcome = profileInstallerFrom(readings())
      .skills(context, { kind: 'limited', allow: ['memory'] })
    expect(outcome).toMatchObject({ state: 'failed' })
    expect(outcome.detail).toContain('no read surface')
  })

  it('compares the mounted skill selection once a read surface exists', () => {
    const skills = { kind: 'limited' as const, allow: ['memory', 'office'] }
    const matching = profileInstallerFrom(readings({ skillSelection: () => ['office', 'memory'] }))
    expect(matching.skills(context, skills)).toStrictEqual({ state: 'applied' })
    const drifted = profileInstallerFrom(readings({ skillSelection: () => ['memory'] }))
    expect(drifted.skills(context, skills)).toMatchObject({ state: 'failed' })
  })

  it('reports the desired that is current now while keeping the revision actually applied', async () => {
    // The port moves after the apply: desired must follow it, while the application still names the
    // revision the address really installed. One value cannot answer both questions.
    let current: AgentTeamProfileRevisionId = revisionId
    const moving: AgentTeamProfileDesiredPort = {
      desiredFor: () => ({ revisionId: current, source: 'durable' as const }),
    }
    const applications = new ProfileApplications(moving, installer())
    const agent = agentOf('mover')
    const applied = await applications.apply(captureOf(alpha, agent), effectiveOf(baseConfig))
    expect(applied.desired.revisionId).toBe(revisionId)
    expect(applied.application).toMatchObject({ kind: 'applied', revisionId })

    const moved = 'profile-revision:r3' as AgentTeamProfileRevisionId
    current = moved
    const after = applications.read({ memberId, workspaceId: alpha }, agent)
    expect(after.desired.revisionId).toBe(moved)
    // The address still runs the revision it installed; saying otherwise would claim an effect
    // this address never had.
    expect(after.application).toMatchObject({ kind: 'applied', revisionId })
  })

  it('names the one field that failed and still reports the fields that did install', async () => {
    const applications = new ProfileApplications(desiredPort(), installer({
      tools: () => ({ state: 'failed', detail: 'registry refused the wrapper' }),
    }))
    const actual = await applications.apply(captureOf(alpha, agentOf('partial')), effectiveOf(baseConfig))
    expect(actual.application).toMatchObject({ kind: 'failed', code: 'capability-apply-failed' })
    const states = Object.fromEntries(actual.fields.map(field => [field.field, field.state]))
    expect(states.tools).toBe('failed')
    // A blanket failure would hide which field is the problem and would also deny the ones that
    // did install: both are things the reader needs in order to act.
    for (const installed of ['model', 'skills', 'preset']) expect(states[installed]).toBe('applied')
    expect(actual.application.kind === 'failed' ? actual.application.detail : '').toContain('tools')
  })
})

describe('profile actual over the typed boundary', () => {
  // The Remote answers about one address, so its authorization is part of the answer. These cells
  // need a harness that really activates the Member: a plain Context whose `agents.create` throws
  // leaves the Member created but never activated, and then a throw here would describe the stub
  // rather than the product.
  const beta = 'workspace:beta' as WorkspaceId

  it('answers for a real Member and refuses a Workspace that Member has no address in', async () => {
    const harness = await bootMemberHarness()
    booted.push(harness)
    const workspaceId = harness.workspaceId
    await harness.ctx.agentTeam.addMember({
      requestId: 'boundary-member' as never, workspaceId,
      handle: 'boundary', description: '', presetId: 'team-member', projectRefs: [],
    })
    const rows = await harness.ctx.agentTeam.membersForClient({ workspaceId })
    const real = rows[0]!.member.memberId

    // Activation is what makes the legacy projection readable, so this also pins that the Remote
    // can actually answer: without it the cell would only prove the fixture refused to activate.
    const answered = harness.ctx.agentTeam.memberProfileActualForClient({ memberId: real, workspaceId })
    expect(answered.key).toStrictEqual({ memberId: real, workspaceId })
    expect(answered.desired.source).toBe('legacy-synthesis')
    expect(answered.application).toMatchObject({ kind: 'pending', reason: 'no-live-execution' })

    // The gate answers before the domain does: a Workspace this Member has no address in is
    // refused outright, so its absence cannot be read as "this address has nothing to report".
    expect(() => harness.ctx.agentTeam.memberProfileActualForClient({ memberId: real, workspaceId: beta }))
      .toThrow(/unknown Workspace/i)
  })

  it('refuses an id this ledger never held, which is not the same as an unactivated Member', async () => {
    const harness = await bootMemberHarness()
    booted.push(harness)
    // No row at all: the read has nothing to project from. This is the only case that throws, and
    // it is a different fact from "the Member exists but this process never activated it".
    expect(() => harness.ctx.agentTeam.memberProfileActualForClient({
      memberId: 'member:never-existed' as AgentTeamMemberId, workspaceId: harness.workspaceId,
    })).toThrow(/Profile fact/i)
  })
})
