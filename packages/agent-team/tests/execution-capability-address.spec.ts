import { originSessionFor } from './helpers/member-session.ts'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import { MemberRuntime } from '../src/member-runtime.ts'
import type { AgentTeamAgentMember, AgentTeamMemberCapabilities } from '../src/types.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'
import { mountTeamMemberHost, provideQuietTokenMeter } from './helpers/team-host-fixture.ts'
import { EmptyAdapter, requestId } from './helpers/member-boot.ts'

/**
 * The interface this slice is meant to freeze, declared here so the target reads as a contract and the base
 * commit answers with a *reading* instead of a `TypeError`: the old implementation ignores the trailing key
 * and keys its maps by the first argument, so every cell below fails on what it observed, never on a missing
 * method. The port is test-owned; it is not a product compatibility entry point.
 */
interface Port {
  applyMemberToolPolicy(c: Context, m: AgentTeamAgentMember, k: WorkspaceExecutionKey): ScopeKey | undefined
  mountMemberSkillProvider(m: AgentTeamAgentMember, c: Context, a: readonly string[] | undefined, k: WorkspaceExecutionKey): void
  swapSkillSelection(k: WorkspaceExecutionKey, a: readonly string[] | undefined): void
  recordAppliedCapabilities(k: WorkspaceExecutionKey, c: AgentTeamMemberCapabilities | undefined): void
  appliedCapabilitiesMatch(k: WorkspaceExecutionKey, c: AgentTeamMemberCapabilities | undefined): boolean
  forgetToolPolicyInstalledIn(k: WorkspaceExecutionKey, s: ScopeKey | undefined): void
  forgetMember(m: WorkspaceExecutionKey['memberId']): void
  disposeAll(): void
}

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function world() {
  const h = await mountTeamMemberHost({
    cleanups,
    prepare: ctx => {
      provideQuietTokenMeter(ctx)
      ctx.llm.registerAdapter(['mock'], new EmptyAdapter())
    },
    presetPlugins: [
      { id: 'member-context', name: '@contexera/dsh-agent-team/member-context' },
      { id: 'team-tools', name: pathToFileURL(join(import.meta.dirname, 'helpers', 'team-tools-fixture.mjs')).href },
      { id: 'tool-skill', name: '@deepseek-ai/dsh-tool-skill' },
    ],
  })
  const team = h.ctx.agentTeam
  const added = await team.addMember({
    requestId: requestId('capability-member'), workspaceId: h.workspaceId,
    handle: 'holder', description: '', presetId: 'team-member', projectRefs: [],
  })
  const member = team['ledger']!.getMember(added.status.member.memberId)!
  const origin = h.ctx.agents.get(originSessionFor(h.ctx.agentTeam, member))!
  const a: WorkspaceExecutionKey = { memberId: member.memberId, workspaceId: member.workspaceId }
  const b: WorkspaceExecutionKey = { memberId: member.memberId, workspaceId: WorkspaceId('workspace:capability-B') }
  const directory = join(member.privateMemoryPath, 'skills')
  await mkdir(directory, { recursive: true })
  for (const name of ['alpha', 'beta']) {
    await writeFile(join(directory, `${name}.md`), `---\nname: ${name}\ndescription: ${name}\n---\n\n${name} body.\n`)
  }
  const first = await h.ctx.agents.create({ sessionId: SessionId('session:capability-policy-A') })
  const second = await h.ctx.agents.create({ sessionId: SessionId('session:capability-policy-B') })
  await h.ctx.agentPresets.mount(first.agent.ctx, 'team-member')
  await h.ctx.agentPresets.mount(second.agent.ctx, 'team-member')
  // No Member-only live-context resolver: the target removed the dependency and `reapply` eats the context its
  // caller captured. `origin` stays in the fixture because the Host failure cell reads the real diagnostic session.
  const runtime = new MemberRuntime({ ctx: h.ctx, runningAgents: new Set<SessionId>() })
  const p = runtime as unknown as Port
  cleanups.push(async () => {
    p.disposeAll()
    await first.dispose()
    await second.dispose()
  })
  const policy = (names: readonly string[]): AgentTeamAgentMember => {
    const { toolSelection: _unified, ...facts } = member
    return { ...facts, capabilities: { tools: { allow: names } } }
  }
  const catalog = async (agent: Agent) => (await h.ctx.skills.list({ scope: agent as never })).map(s => s.name).sort()
  let next = 0
  const execute = (agent: Agent, name: string) => h.ctx.tools.execute({
    signal: new AbortController().signal, agent, name, arguments: {}, callId: ToolCallId(`capability-call-${++next}`),
  })
  return { h, team, member, origin, a, b, first, second, runtime, p, policy, catalog, execute }
}

it('matches applied intent by both address values and owns the recorded input', async () => {
  const w = await world()
  const cap: AgentTeamMemberCapabilities = { skills: { allow: ['alpha'] } }
  w.p.recordAppliedCapabilities(w.a, cap)
  // The record owns its input: a caller that keeps its own array and edits it afterwards must not rewrite
  // what the Host believes the live surface reflects.
  ;(cap.skills!.allow as string[]).push('caller-mutated')
  expect(w.p.appliedCapabilitiesMatch({ ...w.a }, { skills: { allow: ['alpha'] } }),
    'the actual record is addressed by Member and Workspace values').toBe(true)
  expect(w.p.appliedCapabilitiesMatch(w.b, { skills: { allow: ['alpha'] } })).toBe(false)
})

it('keeps real tool policies and applied state on their own addresses', async () => {
  const w = await world()
  w.p.applyMemberToolPolicy(w.first.agent.ctx, w.policy(['ordinary_tool', 'test-owned-unknown-name']), w.a)
  // The positive control for the red below: this address's own surface works before a second address exists,
  // so a failure afterwards is the second install reaching into the first, not a tool the fixture never served.
  const solo = await w.execute(w.first.agent, 'ordinary_tool')
  expect(solo.isError, 'the first address serves its own policy before any second address is installed').not.toBe(true)
  w.p.applyMemberToolPolicy(w.second.agent.ctx, w.policy(['spare_tool']), w.b)
  w.p.recordAppliedCapabilities(w.a, { skills: { allow: ['alpha'] } })
  w.p.recordAppliedCapabilities(w.b, { skills: { allow: ['beta'] } })
  const a = await w.execute(w.first.agent, 'ordinary_tool')
  const b = await w.execute(w.second.agent, 'spare_tool')
  expect(a.isError).not.toBe(true)
  expect(JSON.stringify(a)).toContain('ordinary ok')
  expect(b.isError).not.toBe(true)
  expect(JSON.stringify(b)).toContain('spare ok')
  expect((await w.execute(w.first.agent, 'spare_tool')).isError).toBe(true)
  expect((await w.execute(w.second.agent, 'ordinary_tool')).isError).toBe(true)
  const promptA = await w.h.ctx.systemPrompt.assemble({ scope: w.first.agent })
  const promptB = await w.h.ctx.systemPrompt.assemble({ scope: w.second.agent })
  expect(promptA.tools.map(t => t.name)).toContain('ordinary_tool')
  expect(promptA.tools.map(t => t.name)).not.toContain('spare_tool')
  expect(promptB.tools.map(t => t.name)).toContain('spare_tool')
  expect(promptB.tools.map(t => t.name)).not.toContain('ordinary_tool')
  // Last, so a red here cannot mask the real-scope readings above: this half is the record, not the surface.
  expect(w.p.appliedCapabilitiesMatch({ ...w.a }, { skills: { allow: ['alpha'] } })).toBe(true)
  expect(w.p.appliedCapabilitiesMatch(w.b, { skills: { allow: ['alpha'] } })).toBe(false)
})

it('keeps policy warnings on the address that actually dropped the unknown name', async () => {
  const w = await world()
  w.p.applyMemberToolPolicy(w.first.agent.ctx, w.policy(['ordinary_tool', 'test-owned-unknown-name']), w.a)
  w.p.applyMemberToolPolicy(w.second.agent.ctx, w.policy(['spare_tool']), w.b)
  const warnings = w.runtime as unknown as { capabilityWarningsFor(k: WorkspaceExecutionKey): readonly { name: string }[] | undefined }
  expect(warnings.capabilityWarningsFor(w.a)?.map(v => v.name)).toEqual(['test-owned-unknown-name'])
  expect(warnings.capabilityWarningsFor(w.b)).toBeUndefined()
})

it('keeps skill selection and exact cleanup local to each real policy scope', async () => {
  const w = await world()
  const scopeA = w.p.applyMemberToolPolicy(w.first.agent.ctx, w.policy(['ordinary_tool']), w.a)
  w.p.applyMemberToolPolicy(w.second.agent.ctx, w.policy(['spare_tool']), w.b)
  w.p.mountMemberSkillProvider(w.member, w.first.agent.ctx, ['alpha'], w.a)
  w.p.mountMemberSkillProvider(w.member, w.second.agent.ctx, ['beta'], w.b)
  await vi.waitFor(async () => {
    expect(await w.catalog(w.first.agent)).toEqual(['alpha'])
    expect(await w.catalog(w.second.agent)).toEqual(['beta'])
  })
  expect((await w.h.ctx.skills.get('alpha', { scope: w.first.agent as never }))?.content).toContain('alpha body')
  expect(await w.h.ctx.skills.get('alpha', { scope: w.second.agent as never })).toBeUndefined()
  w.p.swapSkillSelection(w.a, ['alpha', 'beta'])
  await vi.waitFor(async () => {
    expect(await w.catalog(w.first.agent)).toEqual(['alpha', 'beta'])
    expect(await w.catalog(w.second.agent)).toEqual(['beta'])
  })
  w.p.forgetToolPolicyInstalledIn(w.a, scopeA)
  expect(await w.catalog(w.second.agent)).toEqual(['beta'])
  expect((await w.execute(w.second.agent, 'spare_tool')).isError).not.toBe(true)
  // The other direction of the same cleanup: the address that was cleaned up must really lose its provider, or
  // "the successor survived" also holds for a cleanup that only forgot bookkeeping and revoked nothing.
  expect(await w.catalog(w.first.agent), 'the cleaned-up address no longer serves its own provider').not.toContain('alpha')
})

it('an old same-address scope cleanup cannot erase its successor', async () => {
  const w = await world()
  const old = w.p.applyMemberToolPolicy(w.first.agent.ctx, w.policy(['ordinary_tool']), w.a)
  const current = w.p.applyMemberToolPolicy(w.second.agent.ctx, w.policy(['spare_tool']), w.a)
  expect(current).not.toBe(old)
  w.p.recordAppliedCapabilities(w.a, { skills: { allow: ['beta'] } })
  w.p.forgetToolPolicyInstalledIn(w.a, old)
  expect(w.p.appliedCapabilitiesMatch(w.a, { skills: { allow: ['beta'] } }),
    'the cleanup of a replaced scope spares the record its successor owns').toBe(true)
  expect((await w.execute(w.second.agent, 'spare_tool')).isError).not.toBe(true)
  expect((await w.execute(w.second.agent, 'ordinary_tool')).isError).toBe(true)
  // The positive half. Sparing the successor also "passes" when the cleanup does nothing at all, so the same
  // address must release its own record when the installed scope is the one being cleaned up.
  w.p.forgetToolPolicyInstalledIn(w.a, current)
  expect(w.p.appliedCapabilitiesMatch(w.a, { skills: { allow: ['beta'] } }),
    'the cleanup of the installed scope releases the record at that address').toBe(false)
})

it('a real failed apply rejects, reports its own address and can finish on retry', async () => {
  const w = await world()
  const runtime = w.team['memberRuntime']
  const p = runtime as unknown as Port
  p.recordAppliedCapabilities(w.b, { skills: { allow: ['beta'] } })
  const real = runtime.reapplyMemberToolPolicy.bind(runtime)
  runtime.reapplyMemberToolPolicy = (() => { throw new Error('test-owned apply failure') }) as typeof real
  try {
    await expect(w.team.updateMember({
      requestId: requestId('apply-fails'), memberId: w.member.memberId,
      handle: w.member.handle, description: w.member.description, capabilities: { skills: { allow: ['alpha'] } },
    })).rejects.toThrow('test-owned apply failure')
    expect(w.team['diagnostics'].read(w.a)?.capabilityApply).toMatchObject({
      class: 'capability-apply', sessionId: w.origin.session.id, detail: expect.stringContaining('test-owned apply failure'),
    })
    expect(w.team.members().find(r => r.member.memberId === w.member.memberId)?.diagnostic?.class).toBe('capability-apply')
    expect(p.appliedCapabilitiesMatch(w.b, { skills: { allow: ['beta'] } })).toBe(true)
  } finally {
    runtime.reapplyMemberToolPolicy = real
  }
  const out = await w.team.updateMember({
    requestId: requestId('apply-retries'), memberId: w.member.memberId,
    handle: w.member.handle, description: w.member.description, capabilities: { skills: { allow: ['alpha'] } },
  })
  expect(out.effect).toBe('applied')
  expect(w.team['diagnostics'].read(w.a)?.capabilityApply).toBeUndefined()
  await vi.waitFor(async () => expect(await w.catalog(w.origin)).toEqual(['alpha']))
  // The retry above took the same-scope reapply path, which reuses the address's record instead of installing a
  // new one: the guard has to still be there. A tool registered after the policy is the instrument, because the
  // restriction alone would hide a missing guard — the execution either reaches the body or it is denied.
  const foreign = vi.fn(async () => [{ type: 'text' as const, text: 'capability foreign ran' }])
  const disposeForeign = w.origin.ctx.tools.register(defineContentToolFixture({
    name: 'capability_foreign', description: 'foreign', parameters: {}, execute: foreign,
  }))
  try {
    const denied = await w.execute(w.origin, 'capability_foreign')
    expect(denied.isError, 'the guard survives the reapply that recorded the retry').toBe(true)
    expect(foreign, 'a tool outside the applied allow never runs').not.toHaveBeenCalled()
  } finally {
    disposeForeign()
  }
})

it('Member-global and Host exits clear their actual addresses and real Agents', async () => {
  const w = await world()
  const p = w.team['memberRuntime'] as unknown as Port
  const other = await w.team.addMember({
    requestId: requestId('capability-other'), workspaceId: w.h.workspaceId,
    handle: 'other', description: '', presetId: 'team-member', projectRefs: [],
  })
  const c: WorkspaceExecutionKey = { memberId: other.status.member.memberId, workspaceId: w.h.workspaceId }
  // Read the address Session while the service is alive: the fiber is disposed below.
  const otherSession = originSessionFor(w.h.ctx.agentTeam, other.status.member)
  const cap: AgentTeamMemberCapabilities = { skills: { allow: ['alpha'] } }
  for (const key of [w.a, w.b, c]) p.recordAppliedCapabilities(key, cap)
  expect(p.appliedCapabilitiesMatch({ ...w.a }, cap), 'the Host owns a keyed actual record').toBe(true)
  await w.team.suspendMember({ requestId: requestId('capability-suspend'), memberId: w.member.memberId })
  expect(p.appliedCapabilitiesMatch(w.a, cap)).toBe(false)
  expect(p.appliedCapabilitiesMatch(w.b, cap)).toBe(false)
  expect(p.appliedCapabilitiesMatch(c, cap)).toBe(true)
  expect(w.h.ctx.agents.get(w.origin.session.id)).toBeUndefined()
  await w.h.teamFiber.dispose()
  expect(p.appliedCapabilitiesMatch(c, cap)).toBe(false)
  expect(w.h.ctx.agents.get(otherSession)).toBeUndefined()
})
