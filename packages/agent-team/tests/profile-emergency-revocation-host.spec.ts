/**
 * Card 159 / Story 22: one real Host journey for an emergency `shell` revocation.
 *
 * The Member is activated by the shipped path (`addMemberFromProfile`), so the
 * production ceiling is the one installed by activation itself — this file never
 * imports or calls `installProfileDispatchCeiling`. The `bash` body is a preset
 * fixture registered BEFORE activation: a tool registered after the Member tool
 * policy installed is outside that address's surface (see ② first stop), so the
 * fixture row is what puts `bash` on the address's allow/binding face.
 *
 * Cells (issue 159 §4), one predicate each:
 *   P  one real Member row, its Binding and the exact Agent behind it;
 *   R1 r1 runs a real `bash` dispatch and its body completes;
 *   D  the Human writes a second revision r2 (shell=revoked) and selects it as
 *      the durable Desired through the real Host; the cold ledger read shows it;
 *   F  a body entered before that write is released after it and still settles
 *      as its one real effect;
 *   N  the same exact Agent's next real `bash` dispatch is refused by the
 *      production ceiling, names `shell`, and its body never entered;
 *   X  an axis-undefined Team tool is still answered by its own Host path.
 *
 * Not proved here: `fileWrite`/`network` axes, the Profile page, install-state
 * browser, current GUI deployment, or any lifecycle card (#157/#158).
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, expect, it } from 'vitest'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import { mountTeamMemberHost, provideQuietTokenMeter } from './helpers/team-host-fixture.ts'
import type { TeamMemberHost } from './helpers/team-host-fixture.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { EmptyAdapter, requestId } from './helpers/member-boot.ts'
import type {
  AgentTeamAddMemberFromProfileResult,
  AgentTeamAgentProfileConfigInput,
  AgentTeamMemberDesiredProfileResult,
  AgentTeamProfilePermissionValue,
  AgentTeamSetMemberDesiredProfileWireResult,
  AgentTeamSubmitAgentProfileResult,
} from '../src/types.ts'

const cleanups: Array<() => Promise<void>> = []
const fixtureDir = await mkdtemp(join(tmpdir(), 'dsh-159-bash-'))

/**
 * The preset fixture module: a real `bash` tool whose body can be held. It is
 * written into a throwaway directory and mounted as a preset row, so the tool
 * is on the address's surface before activation; the gate rides `globalThis`
 * because the row loads in this same process.
 */
await writeFile(join(fixtureDir, 'bash-fixture.mjs'), [
  "export const name = 'test-159-bash'",
  "export const inject = ['tools']",
  'export function apply(scope) {',
  '  scope.tools.register({',
  "    name: 'bash',",
  "    description: 'shell fixture whose body can be held',",
  "    parameters: { type: 'object', properties: {} },",
  "    output: { schema: { type: 'array', items: {} }, render: (_args, value) => value },",
  '    async execute() {',
  '      const gate = globalThis.__dsh159Bash',
  "      if (gate === undefined) throw new Error('159: bash gate is not installed')",
  '      gate.entered += 1',
  '      gate.enteredResolve?.(gate.entered)',
  "      if (gate.mode === 'hold') await gate.hold",
  '      gate.completed += 1',
  "      return [{ type: 'text', text: 'bash fixture body completed' }]",
  '    },',
  '  })',
  '}',
  '',
].join('\n'))

afterAll(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
  await rm(fixtureDir, { recursive: true, force: true })
})

interface BashGate {
  mode: 'pass' | 'hold'
  entered: number
  completed: number
  hold: Promise<void>
  release: () => void
  enteredResolve: ((count: number) => void) | undefined
}

const bashGate = (): BashGate => {
  const hold = Promise.withResolvers<void>()
  return { mode: 'pass', entered: 0, completed: 0, hold: hold.promise, release: hold.resolve, enteredResolve: undefined }
}

const unset = { kind: 'unset' } as const

const profileConfig = (shell: AgentTeamProfilePermissionValue): AgentTeamAgentProfileConfigInput => ({
  persona: '',
  preset: 'team-member',
  // The profile names the one extra tool this journey needs: a birth otherwise
  // mints the declared defaults, which no longer include `bash` (AC09).
  tools: ['bash'],
  model: { provider: 'mock', model: 'mock' },
  permissions: { shell, fileWrite: unset, network: unset },
  delegation: unset,
  concurrency: { maxParallelAttempts: unset },
  budget: { maxTokensPerAttempt: unset, maxAttemptsPerTask: unset },
  memoryPolicy: { autoPublish: unset, requireConfirmation: unset },
})

it('159: r1 bash completes, durable r2 revokes shell, the held body settles, the next bash is refused', async () => {
  const gate = bashGate()
  ;(globalThis as { __dsh159Bash?: BashGate }).__dsh159Bash = gate

  const host = await mountTeamMemberHost({
    cleanups,
    prepare: ctx => { provideQuietTokenMeter(ctx) },
    presetPlugins: [
      { id: 'member-context', name: '@contexera/dsh-agent-team/member-context' },
      { id: 'team-tools', name: pathToFileURL(join(import.meta.dirname, 'helpers', 'team-tools-fixture.mjs')).href },
      { id: 'bash-fixture', name: pathToFileURL(join(fixtureDir, 'bash-fixture.mjs')).href },
    ],
  })
  host.ctx.llm.registerAdapter(['mock'], new EmptyAdapter())
  await host.ctx.plugin(TypertRegistry)
  await host.ctx.plugin(RemoteAccess)
  await host.ctx.plugin(TypertGateway)
  const peer = new Peer(host.ctx.root, { principal: { kind: 'owner' } })
  host.ctx.provide('connection', { browserPeer: peer } as never)
  const invoke = <T>(method: string, request: unknown): Promise<T> =>
    host.ctx.typertGateway.invoke({ peer, namespace: 'agentTeam', method, args: { request } }) as Promise<T>
  const ledger = host.ctx.agentTeam['ledger'] as AgentTeamLedger
  const workspaceId = host.workspaceId

  const r1 = await invoke<AgentTeamSubmitAgentProfileResult>('submitAgentProfile', {
    requestId: requestId('159-r1'), expectedVersion: 0, name: 'Emergency 159', config: profileConfig(unset),
  })
  if (r1.kind !== 'accepted') throw new Error(`r1 submit refused: ${JSON.stringify(r1)}`)
  const added = await invoke<AgentTeamAddMemberFromProfileResult>('addMemberFromProfile', {
    requestId: requestId('159-member'), workspaceId, handle: 'emergency-159',
    description: 'card 159', projectRefs: [], profileRevisionId: r1.revision.revisionId,
  })
  if (added.kind !== 'accepted') throw new Error(`Member creation refused: ${JSON.stringify(added)}`)
  const memberId = added.value.status.member.memberId

  // P — one real Member row, A Binding, and the exact Agent behind it.
  expect(ledger.getMember(memberId)?.state, 'the Member row is enabled').toBe('enabled')
  expect(ledger.participatesIn(memberId, workspaceId), 'the Member participates in this address').toBe(true)
  const binding = host.ctx.agentTeam.executionBinding(memberId, workspaceId)
  expect(binding, 'the address holds a durable Binding').toBeDefined()
  if (binding === undefined) throw new Error('159: no execution binding')
  const agent = host.ctx.agents.get(binding.currentSessionId)
  expect(agent, 'the Binding names a live Agent').toBeDefined()
  if (agent === undefined) throw new Error('159: no live Agent behind the Binding')
  expect(agent.session.id, 'the live Agent is the one the Binding names').toBe(binding.currentSessionId)
  expect(ledger.executionBindingOf(memberId, workspaceId)?.currentSessionId,
    'the ledger Binding is the one read').toBe(binding.currentSessionId)
  expect(host.ctx.tools.schemas(agent).map(schema => schema.name),
    'the address surface carries the preset bash fixture').toContain('bash')

  const dispatched: string[] = []
  const offDispatch = host.ctx.on('tools/execute', async (exec, next) => {
    if (exec.agent === agent) dispatched.push(String(exec.callId))
    return next()
  })
  const call = (callId: string) => ({
    agent, name: 'bash', arguments: {}, callId: ToolCallId(callId), signal: new AbortController().signal,
  })

  try {
    // R1 — a real dispatch on the unrevoked r1 address runs its body.
    const first = await host.ctx.tools.execute(call('159-r1-bash'))
    expect(first.isError, 'R1 bash is admitted').not.toBe(true)
    expect(gate.entered, 'R1 entered the fixture body').toBe(1)
    expect(gate.completed, 'and the body completed').toBe(1)
    expect(dispatched, 'tools/execute recorded the admitted call').toContain('159-r1-bash')

    // F — a body entered BEFORE the Desired write, released after it.
    gate.mode = 'hold'
    const entered = Promise.withResolvers<void>()
    gate.enteredResolve = () => { entered.resolve() }
    const inflight = host.ctx.tools.execute(call('159-inflight-bash'))
    await entered.promise
    expect(gate.entered, 'the in-flight body entered before the write').toBe(2)
    expect(gate.completed, 'the in-flight body is still open').toBe(1)

    // D — the Host accepts r2 (shell=revoked) and selects it as durable Desired.
    const r2 = await invoke<AgentTeamSubmitAgentProfileResult>('submitAgentProfile', {
      requestId: requestId('159-r2'), profileId: r1.profile.profileId, expectedVersion: r1.profile.headVersion,
      name: r1.profile.name, config: profileConfig({ kind: 'set', value: 'revoked' }),
    })
    if (r2.kind !== 'accepted') throw new Error(`r2 submit refused: ${r2.kind}`)
    const desiredBefore = await invoke<AgentTeamMemberDesiredProfileResult>('memberDesiredProfile', { memberId })
    if (desiredBefore.version === undefined) throw new Error('159: durable Desired has no version')
    const selected = await invoke<AgentTeamSetMemberDesiredProfileWireResult>('setMemberDesiredProfile', {
      requestId: requestId('159-select-r2'), memberId, revisionId: r2.revision.revisionId,
      expectedDesiredVersion: desiredBefore.version,
    })
    expect(selected.kind, 'the Host accepted the new Desired').toBe('accepted')
    const desired = ledger.desiredProfileOf(memberId)
    expect(desired?.revisionId, 'the cold Desired read names r2').toBe(r2.revision.revisionId)
    const revision = ledger.profileRevisionOf(desired!.revisionId)
    expect(revision?.config.permissions.shell, 'the durable revision revokes shell').toEqual({ kind: 'set', value: 'revoked' })

    // F — release the body that entered before r2: it still settles as its one effect.
    gate.release()
    const inflightResult = await inflight
    expect(inflightResult.isError, 'the in-flight body settles legally').not.toBe(true)
    expect(gate.completed, 'the held body completed exactly once').toBe(2)
    expect(JSON.stringify(inflightResult), 'its real effect is reported').toContain('bash fixture body completed')

    // N — the same exact Agent's next real dispatch is refused by the ceiling.
    const refused = await host.ctx.tools.execute(call('159-after-bash'))
    expect(refused.isError, 'the post-revocation bash is refused').toBe(true)
    const refusalText = JSON.stringify(refused)
    expect(refusalText, 'the refusal names the revoked shell axis').toContain("'shell' is revoked")
    expect(gate.entered, 'the refused call never entered the body').toBe(2)
    expect(dispatched, 'tools/execute holds only the two admitted calls').toEqual(['159-r1-bash', '159-inflight-bash'])

    // X — an axis-undefined Team tool is still answered by its own Host path.
    const view = await host.ctx.tools.execute({
      agent, name: 'team_view', arguments: {}, callId: ToolCallId('159-view'), signal: new AbortController().signal,
    })
    expect(view.isError, 'team_view is not refused by the shell revocation').not.toBe(true)
    expect(JSON.stringify(view), 'and it is not the shell refusal').not.toContain("'shell' is revoked")
    expect(dispatched, 'team_view reached dispatch').toContain('159-view')

    // I — the refusal belongs to the activated address, not a global scan: an
    // ordinary Agent created outside activation runs the same fixture freely.
    const ordinary = await host.ctx.agents.create({ sessionId: 'session:159-ordinary' as never })
    ordinary.agent.ctx.tools.register({
      name: 'bash', description: 'shell fixture', parameters: {},
      output: { schema: { type: 'array', items: {} }, render: (_args: unknown, value: unknown) => value as never },
      execute: async () => [{ type: 'text', text: 'ordinary bash' }],
    })
    const ordinaryCall = await host.ctx.tools.execute({
      agent: ordinary.agent, name: 'bash', arguments: {}, callId: ToolCallId('159-ordinary-bash'), signal: new AbortController().signal,
    })
    expect(ordinaryCall.isError, 'an address without the production ceiling is not refused').not.toBe(true)

    console.log('159 readings', JSON.stringify({
      memberId, binding, dispatched, refusalText,
      body: { entered: gate.entered, completed: gate.completed },
      desired: { revisionId: desired!.revisionId, version: desired!.version },
      view: JSON.stringify(view).slice(0, 400),
    }))
  } finally {
    offDispatch()
  }
})
