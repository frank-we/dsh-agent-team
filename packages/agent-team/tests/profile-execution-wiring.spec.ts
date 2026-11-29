import { afterAll, describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import type { PreToolDecision } from '@deepseek-ai/dsh-tools'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { mountTeamMemberHost } from './helpers/team-host-fixture.ts'
import {
  installProfileDispatchCeiling,
  profileCeilingFacts,
  profileDispatchAxisOf,
  type AgentTeamProfileCeilingSources,
} from '../src/profile/profile-execution-wiring.ts'
import type { AgentTeamProfileCeilingFacts } from '../src/profile/profile-application.ts'
import type { AgentTeamAgentProfileConfig, AgentTeamProfileRevision } from '../src/types/profile.ts'
import type { AgentTeamMemberId, AgentTeamProfileRevisionId } from '../src/types.ts'

interface Exec {
  readonly name: string
  readonly arguments: unknown
  readonly agent?: Agent
}

type PreHandler = (execution: Exec, next: () => Promise<PreToolDecision>) => Promise<PreToolDecision>

/** A stub Agent scope that only records `tools/pre-execute` listeners, so a cell can drive one. */
function stubAgent(): { agent: Agent; pre: PreHandler[] } {
  const pre: PreHandler[] = []
  const agent = {
    id: 'stub-agent',
    ctx: {
      on: (event: string, handler: PreHandler) => {
        if (event !== 'tools/pre-execute') throw new Error(`unexpected event ${event}`)
        pre.push(handler)
        return () => {
          const index = pre.indexOf(handler)
          if (index >= 0) pre.splice(index, 1)
        }
      },
    },
  } as unknown as Agent
  return { agent, pre }
}

const revisionId = 'profile-revision:r2' as AgentTeamProfileRevisionId
const memberId = 'member-1' as AgentTeamMemberId

const baseConfig = (overrides: Partial<AgentTeamAgentProfileConfig> = {}): AgentTeamAgentProfileConfig => ({
  persona: '',
  preset: 'team-member',
  model: { kind: 'pinned', provider: 'p', model: 'm' },
  skills: { kind: 'unrestricted' },
  tools: { kind: 'unrestricted' },
  permissions: {
    shell: { kind: 'unset' }, fileWrite: { kind: 'unset' }, network: { kind: 'unset' },
  },
  delegation: { kind: 'unset' },
  concurrency: { maxParallelAttempts: { kind: 'unset' } },
  budget: { maxTokensPerAttempt: { kind: 'unset' }, maxAttemptsPerTask: { kind: 'unset' } },
  memoryPolicy: { autoPublish: { kind: 'unset' }, requireConfirmation: { kind: 'unset' } },
  ...overrides,
})

const revisionOf = (config: AgentTeamAgentProfileConfig): AgentTeamProfileRevision => ({
  revisionId,
  profileId: 'profile-1' as never,
  version: 2,
  name: 'r2',
  config,
  origin: 'human' as never,
  createdAt: '2026-11-29T00:00:00.000Z',
  createdBy: 'human',
})

const sources = (overrides: Partial<AgentTeamProfileCeilingSources> = {}): AgentTeamProfileCeilingSources => ({
  memberEnabled: () => true,
  participating: () => true,
  bindingCurrent: () => true,
  revision: () => undefined,
  ...overrides,
})

const ceilingOf = (overrides: Partial<AgentTeamProfileCeilingFacts> = {}): AgentTeamProfileCeilingFacts => ({
  memberEnabled: true,
  participating: true,
  bindingCurrent: true,
  revoked: { shell: false, fileWrite: false, network: false },
  enforceable: { shell: true, fileWrite: true, network: true },
  ...overrides,
})

const allow = async (): Promise<PreToolDecision> => ({ kind: 'allow' })

describe('profile ceiling facts', () => {
  it('revokes the axis a resolved Effective Profile marks revoked', () => {
    const config = baseConfig({
      permissions: { shell: { kind: 'set', value: 'revoked' }, fileWrite: { kind: 'unset' }, network: { kind: 'unset' } },
    })
    const facts = profileCeilingFacts(sources({ revision: () => revisionOf(config) }))
    expect(facts.revoked).toStrictEqual({ shell: true, fileWrite: false, network: false })
    expect(facts.enforceable).toStrictEqual({ shell: true, fileWrite: true, network: true })
  })

  it('revokes nothing for a Member whose desired Profile points at no revision', () => {
    const facts = profileCeilingFacts(sources())
    expect(facts.revoked).toStrictEqual({ shell: false, fileWrite: false, network: false })
  })

  it('denies as unenforceable instead of admitting when the Effective Profile cannot be resolved', () => {
    const broken = baseConfig({ permissions: { shell: { kind: 'bogus' } as never, fileWrite: { kind: 'unset' }, network: { kind: 'unset' } } })
    const facts = profileCeilingFacts(sources({ revision: () => revisionOf(broken) }))
    expect(facts.revoked).toStrictEqual({ shell: true, fileWrite: true, network: true })
    expect(facts.enforceable).toStrictEqual({ shell: false, fileWrite: false, network: false })
  })

  it('carries the live qualification facts instead of assuming them', () => {
    const facts = profileCeilingFacts(sources({
      memberEnabled: () => false,
      participating: () => false,
      bindingCurrent: () => false,
    }))
    expect(facts).toMatchObject({ memberEnabled: false, participating: false, bindingCurrent: false })
  })
})

describe('profile dispatch axis', () => {
  it('maps the declared tool names and leaves anything else without an axis', () => {
    expect(profileDispatchAxisOf('bash')).toBe('shell')
    expect(profileDispatchAxisOf('pwsh')).toBe('shell')
    expect(profileDispatchAxisOf('run_code')).toBe('shell')
    expect(profileDispatchAxisOf('write')).toBe('fileWrite')
    expect(profileDispatchAxisOf('edit')).toBe('fileWrite')
    expect(profileDispatchAxisOf('web_fetch')).toBe('network')
    expect(profileDispatchAxisOf('web_search')).toBe('network')
    expect(profileDispatchAxisOf('team_dm')).toBeUndefined()
    expect(profileDispatchAxisOf('terminal')).toBeUndefined()
    expect(profileDispatchAxisOf('working_directory')).toBeUndefined()
  })
})

describe('profile dispatch ceiling installation', () => {
  it('denies the next dispatch on a revoked axis and names that axis', async () => {
    const { agent, pre } = stubAgent()
    installProfileDispatchCeiling(agent, { ceiling: () => ceilingOf({ revoked: { shell: true, fileWrite: false, network: false } }) })
    const decision = await (pre[0] as PreHandler)({ name: 'bash', arguments: {} }, allow)
    expect(decision).toStrictEqual({ kind: 'deny', reason: "'shell' is revoked for this address" })
  })

  it('lets another address on the same axis keep dispatching', async () => {
    const first = stubAgent()
    const second = stubAgent()
    installProfileDispatchCeiling(first.agent, { ceiling: () => ceilingOf({ revoked: { shell: true, fileWrite: false, network: false } }) })
    installProfileDispatchCeiling(second.agent, { ceiling: () => ceilingOf() })
    expect(await (first.pre[0] as PreHandler)({ name: 'bash', arguments: {} }, allow)).toMatchObject({ kind: 'deny' })
    expect(await (second.pre[0] as PreHandler)({ name: 'bash', arguments: {} }, allow)).toMatchObject({ kind: 'allow' })
  })

  it('leaves an axis the Profile never revoked alone, including tools it never named', async () => {
    const { agent, pre } = stubAgent()
    installProfileDispatchCeiling(agent, { ceiling: () => ceilingOf({ revoked: { shell: true, fileWrite: false, network: false } }) })
    expect(await (pre[0] as PreHandler)({ name: 'write', arguments: {} }, allow)).toMatchObject({ kind: 'allow' })
    expect(await (pre[0] as PreHandler)({ name: 'team_dm', arguments: {} }, allow)).toMatchObject({ kind: 'allow' })
  })

  it('delegates an admitted dispatch instead of answering for other guards', async () => {
    const { agent, pre } = stubAgent()
    installProfileDispatchCeiling(agent, { ceiling: () => ceilingOf() })
    let delegated = 0
    const downstream = async (): Promise<PreToolDecision> => { delegated += 1; return { kind: 'cancel' } }
    const decision = await (pre[0] as PreHandler)({ name: 'bash', arguments: {} }, downstream)
    expect(delegated).toBe(1)
    expect(decision).toStrictEqual({ kind: 'cancel' })
  })

  it('stops answering once disposed, and disposing twice is harmless', async () => {
    const { agent, pre } = stubAgent()
    const dispose = installProfileDispatchCeiling(agent, { ceiling: () => ceilingOf({ revoked: { shell: true, fileWrite: false, network: false } }) })
    expect(pre).toHaveLength(1)
    dispose()
    dispose()
    expect(pre).toHaveLength(0)
  })

  it('raises instead of reporting a ceiling it could not install', () => {
    const agent = { ctx: { on: () => { throw new Error('scope already closed') } } } as unknown as Agent
    expect(() => installProfileDispatchCeiling(agent, { ceiling: () => ceilingOf() })).toThrow('scope already closed')
  })

  it('reads the ceiling on every dispatch, so a revocation recorded later still denies', async () => {
    const { agent, pre } = stubAgent()
    let revoked = false
    installProfileDispatchCeiling(agent, {
      ceiling: () => ceilingOf({ revoked: { shell: revoked, fileWrite: false, network: false } }),
    })
    expect(await (pre[0] as PreHandler)({ name: 'bash', arguments: {} }, allow)).toMatchObject({ kind: 'allow' })
    revoked = true
    expect(await (pre[0] as PreHandler)({ name: 'bash', arguments: {} }, allow)).toMatchObject({ kind: 'deny' })
  })
})

describe('profile dispatch ceiling on a real tools runtime', () => {
  const cleanups: Array<() => Promise<void>> = []
  afterAll(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

  it('denies a real dispatch on a revoked axis and admits the other address', async () => {
    const host = await mountTeamMemberHost({ cleanups, presetPlugins: [] })
    const first = await host.ctx.agents.create({ sessionId: SessionId('s3-ceiling-first') })
    const second = await host.ctx.agents.create({ sessionId: SessionId('s3-ceiling-second') })
    for (const created of [first, second]) {
      created.agent.ctx.tools.register(defineContentToolFixture({
        name: 'bash', description: 'shell fixture', parameters: {}, execute: async () => [],
      }))
    }
    let revoked = false
    installProfileDispatchCeiling(first.agent, { ceiling: () => ceilingOf({ revoked: { shell: revoked, fileWrite: false, network: false } }) })
    installProfileDispatchCeiling(second.agent, { ceiling: () => ceilingOf() })
    const call = (agent: Agent, callId: string) => ({
      signal: new AbortController().signal, agent, name: 'bash', arguments: {}, callId: ToolCallId(callId),
    })
    expect((await host.ctx.tools.execute(call(first.agent, 's3-allowed'))).isError).not.toBe(true)
    revoked = true
    const denied = await host.ctx.tools.execute(call(first.agent, 's3-revoked'))
    expect(denied.isError).toBe(true)
    expect(JSON.stringify(denied)).toContain("'shell' is revoked")
    expect((await host.ctx.tools.execute(call(second.agent, 's3-other'))).isError).not.toBe(true)
  })

  it('denies a real pwsh dispatch on the shell axis it shares with bash', async () => {
    const host = await mountTeamMemberHost({ cleanups, presetPlugins: [] })
    const created = await host.ctx.agents.create({ sessionId: SessionId('s3-ceiling-pwsh') })
    created.agent.ctx.tools.register(defineContentToolFixture({
      name: 'pwsh', description: 'pwsh fixture', parameters: {}, execute: async () => [],
    }))
    let revoked = false
    installProfileDispatchCeiling(created.agent, { ceiling: () => ceilingOf({ revoked: { shell: revoked, fileWrite: false, network: false } }) })
    const call = (callId: string) => ({
      signal: new AbortController().signal, agent: created.agent, name: 'pwsh', arguments: {}, callId: ToolCallId(callId),
    })
    expect((await host.ctx.tools.execute(call('s3-pwsh-allowed'))).isError).not.toBe(true)
    revoked = true
    const denied = await host.ctx.tools.execute(call('s3-pwsh-revoked'))
    expect(denied.isError).toBe(true)
    expect(JSON.stringify(denied)).toContain("'shell' is revoked")
  })
})
