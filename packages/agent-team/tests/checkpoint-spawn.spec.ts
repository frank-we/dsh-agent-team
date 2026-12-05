/**
 * A Member born from a Checkpoint receives material, not a transcript.
 *
 * Five promises, each read from the product face: the spawn's Session inherits no events (①), what it was handed
 * corresponds entry-for-entry to the recorded manifest (②), the two ways of being born stay distinguishable (③), the
 * two shipped creation points stay named (④), and the manifest reaches nobody but the spawn (⑤).
 *
 * The manifest's marker strings are the only ones in this fixture, and each is long enough that a substring match
 * cannot occur by accident: `spawn-marker-97-fact`, `spawn-marker-97-artifact`, `spawn-marker-97-policy`.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { AgentTeamAgentMember } from '../src/types.ts'
import { originSessionFor } from './helpers/member-session.ts'
import { ScriptedAdapter, bootMemberHarness, requestId, textResponse, waitFor, waitForIdle, type MemberBootResult } from './helpers/member-boot.ts'

const FACT_MARKER = 'spawn-marker-97-fact'
const ARTIFACT_MARKER = 'spawn-marker-97-artifact'
const POLICY_MARKER = 'spawn-marker-97-policy'

const boots: MemberBootResult[] = []
afterEach(async () => { for (const boot of boots.splice(0)) await boot.dispose() })

/** The assembly a real turn reads: `scope` is the Agent object, not its context (`dispatch.ts:174-176`). */
const assembleFor = async (boot: MemberBootResult, sessionId: string) => {
  const agent = boot.ctx.agents.get(sessionId as never)!
  return (agent.ctx as unknown as { systemPrompt: { assemble(context?: unknown): Promise<{ contexts: readonly { name: string; text: string }[] }> } })
    .systemPrompt.assemble({ agent, scope: agent })
}

async function world() {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 8; index++) adapter.enqueue(textResponse('done'))
  const boot = await bootMemberHarness(adapter)
  boots.push(boot)
  const team = boot.ctx.agentTeam as unknown as {
    createProject(request: unknown): Promise<{ project: { projectRef: string } }>
    startThread(request: unknown): Promise<{ task?: { taskRef: unknown }; thread: { threadRef: string } }>
    addMember(request: unknown): Promise<{ status: { member: AgentTeamAgentMember }; sessions: ReadonlyArray<{ sessionId: string }> }>
    checkpointSpawn(request: unknown): Promise<{ status: { member: AgentTeamAgentMember } }>
    ledger: {
      recordTaskCheckpoint(request: unknown): Promise<unknown>; recordTaskManifest(request: unknown): Promise<unknown>
      recordTaskAttempt(request: unknown): Promise<unknown>; recordTaskArtifact(request: unknown): Promise<unknown>
    }
  }
  const project = await team.createProject({ requestId: requestId('spawn-project'), workspaceId: boot.workspaceId, name: 'Spawn', description: 'Spawn' })
  const projectRef = project.project.projectRef
  const started = await team.startThread({ kind: 'task', requestId: requestId('spawn-task'), workspaceId: boot.workspaceId, projectRef, body: 'Spawn' })
  const taskRef = started.task?.taskRef as never
  if (taskRef === undefined) throw new Error('startThread produced no Task')
  const manifest = {
    manifestId: 'manifest:spawn-1',
    entries: [
      { kind: 'fact', checkpointId: 'checkpoint:spawn-1', statement: FACT_MARKER },
      { kind: 'artifact', artifactId: 'artifact:spawn-1', ref: ARTIFACT_MARKER },
      { kind: 'policy', statement: POLICY_MARKER },
    ],
  }
  return { adapter, boot, team, projectRef, taskRef, manifest }
}

type SpawnTeam = Awaited<ReturnType<typeof world>>['team']

const spawnAttempt = (boot: MemberBootResult, taskRef: unknown) => ({
  requestId: requestId('spawn-attempt'), workspaceId: boot.workspaceId, taskRef,
  actor: { kind: 'host', handle: 'agent-team' },
  attempt: {
    attemptId: 'attempt:spawn-1', checkpointId: 'checkpoint:spawn-1', profileRevisionId: 'profile-revision:spawn-1',
    memberId: 'member:spawn-1', kind: 'implementation', candidateRevision: 1,
    inheritedPrefix: { fromSeq: 0, throughSeq: 4 }, status: 'completed',
  },
})

const spawnArtifact = (boot: MemberBootResult, taskRef: unknown) => ({
  requestId: requestId('spawn-artifact'), workspaceId: boot.workspaceId, taskRef,
  actor: { kind: 'host', handle: 'agent-team' },
  artifact: { artifactId: 'artifact:spawn-1', attemptId: 'attempt:spawn-1', candidateRevision: 1, kind: 'code', ref: ARTIFACT_MARKER },
})

/** A manifest may only name what this Task holds, so the Attempt and its Artifact land before the spawn names them. */
const seedArtifact = async (team: SpawnTeam, boot: MemberBootResult, taskRef: unknown): Promise<void> => {
  await team.ledger.recordTaskAttempt(spawnAttempt(boot, taskRef))
  await team.ledger.recordTaskArtifact(spawnArtifact(boot, taskRef))
}

const checkpointOf = (boot: MemberBootResult, taskRef: unknown) => ({
  requestId: requestId('spawn-checkpoint'), workspaceId: boot.workspaceId, taskRef,
  actor: { kind: 'host', handle: 'agent-team' },
  checkpoint: { checkpointId: 'checkpoint:spawn-1', revision: 1, goal: 'spawn one Member', acceptanceContract: 'no transcript', facts: [] },
})

describe('a Checkpoint spawn inherits no transcript and receives its manifest', () => {
  it('① starts the spawned Session with no inherited events, after proving the parent has some', async () => {
    const { boot, team, projectRef, taskRef, manifest } = await world()
    // The denominator: a spawn that inherits nothing is only meaningful when there is something to inherit.
    const parent = await team.addMember({ requestId: requestId('spawn-parent'), workspaceId: boot.workspaceId, handle: 'spawn-parent', description: '', presetId: 'team-member', projectRefs: [projectRef] })
    await waitForIdle(boot.ctx, boot.ctx.agents.get(originSessionFor(team, parent.status.member) as never)!)
    const parentEvents = boot.ctx.agents.get(originSessionFor(team, parent.status.member) as never)!.session.ownEvents().length
    expect(parentEvents).toBeGreaterThan(0)
    await team.ledger.recordTaskCheckpoint(checkpointOf(boot, taskRef))
    await seedArtifact(team, boot, taskRef)
    const spawned = await team.checkpointSpawn({ requestId: requestId('spawn-one'), workspaceId: boot.workspaceId, taskRef, manifest,
      handle: 'spawned', description: '', presetId: 'team-member', projectRefs: [projectRef] })
    const session = boot.ctx.agents.get(originSessionFor(team, spawned.status.member) as never)!.session
    expect(Number(session.inheritedEventCount)).toBe(0)
    expect(session.ownEvents().some(event => event.type === 'session/end-seed')).toBe(false)
  })

  it('② hands over exactly the recorded entries, one context snapshot carrying each once', async () => {
    const { boot, team, projectRef, taskRef, manifest } = await world()
    await team.ledger.recordTaskCheckpoint(checkpointOf(boot, taskRef))
    await seedArtifact(team, boot, taskRef)
    const spawned = await team.checkpointSpawn({ requestId: requestId('spawn-two'), workspaceId: boot.workspaceId, taskRef, manifest,
      handle: 'spawned', description: '', presetId: 'team-member', projectRefs: [projectRef] })
    const assembly = await assembleFor(boot, originSessionFor(team, spawned.status.member))
    const context = assembly.contexts.find(entry => entry.name === 'team:inclusion-manifest')
    expect(context).toBeDefined()
    const text = context!.text
    for (const marker of [FACT_MARKER, ARTIFACT_MARKER, POLICY_MARKER]) {
      expect(text.split(marker).length - 1).toBe(1)
    }
    // Nothing beyond the manifest: the snapshot is the manifest's own three lines and no fourth.
    expect(text.split('\n')).toHaveLength(manifest.entries.length)
  })

  it('③ keeps the two ways of being born apart on one Task', async () => {
    const { boot, team, projectRef, taskRef, manifest } = await world()
    await team.ledger.recordTaskCheckpoint(checkpointOf(boot, taskRef))
    await seedArtifact(team, boot, taskRef)
    const source = await team.addMember({ requestId: requestId('spawn-source'), workspaceId: boot.workspaceId, handle: 'spawn-source', description: '', presetId: 'team-member', projectRefs: [projectRef] })
    await waitForIdle(boot.ctx, boot.ctx.agents.get(originSessionFor(team, source.status.member) as never)!)
    const forked = await team.addMember({ requestId: requestId('spawn-forked'), workspaceId: boot.workspaceId, handle: 'spawn-forked', description: '', presetId: 'team-member', projectRefs: [projectRef],
      fork: { sourceSessionId: source.sessions[0]!.sessionId, throughSeq: 0 } })
    const spawned = await team.checkpointSpawn({ requestId: requestId('spawn-three'), workspaceId: boot.workspaceId, taskRef, manifest,
      handle: 'spawned', description: '', presetId: 'team-member', projectRefs: [projectRef] })
    const forkInherited = Number(boot.ctx.agents.get(originSessionFor(team, forked.status.member) as never)!.session.inheritedEventCount)
    const spawnInherited = Number(boot.ctx.agents.get(originSessionFor(team, spawned.status.member) as never)!.session.inheritedEventCount)
    // The fork inherits the bounded prefix it asked for; the spawn inherits nothing. Different by construction.
    expect(forkInherited).toBeGreaterThan(0)
    expect(spawnInherited).toBe(0)
  })

  it('④ keeps the two creation call sites apart, one per responsibility', () => {
    const grep = (pattern: string, paths: readonly string[]): number => {
      try {
        const out = execFileSync('git', ['grep', '-c', '-E', pattern, '--', ...paths], { encoding: 'utf8' })
        return out.trim().split('\n').filter(line => line.length > 0).reduce((sum, line) => sum + Number(line.slice(line.lastIndexOf(':') + 1)), 0)
      } catch (error) {
        if ((error as { status?: number }).status === 1) return 0
        throw error
      }
    }
    const sources = ['packages/agent-team/src', 'packages/tool-agent-team/src', 'packages/client-agent-team/src']
    // The scope the card names is `packages/*/src`. Pinning the three names keeps today's reading honest, and this
    // control makes a fourth package red here instead of letting the denominator quietly narrow.
    expect([...sources].sort()).toEqual(readdirSync('packages', { withFileTypes: true })
      .filter(entry => entry.isDirectory() && existsSync(join('packages', entry.name, 'src')))
      .map(entry => `packages/${entry.name}/src`).sort())
    // Anchors measure line shape, not responsibility; the total answers how many. The bootstrap point mints the
    // Session at that address and stamps the header a later attach validates, the activation point creates and
    // mounts an Agent. The bootstrap anchor carries that cwd because a bare header leaves the address unable to
    // open the Session it bound.
    expect(grep('agents\\.create\\(\\{ sessionId, meta: \\{ cwd:', sources),
      'the bootstrap point that mints that address Session and stamps its cwd').toBe(1)
    expect(grep('^ *: await this\\.ctx\\.agents\\.create\\(\\{$', sources),
      'the activation point that creates and mounts an Agent').toBe(1)
    // A third point turns the total red; an anchor reds only when its own shape is duplicated or changed.
    expect(grep('agents\\.create\\(\\{', sources)).toBe(2)
    // The control must be able to come out different: the same ruler counts the three touch points on
    // `this.ctx.agents` — the bootstrap create, and activation's resume and create.
    expect(grep('this\\.ctx\\.agents\\.', sources)).toBe(3)
    // And it does not simply match every package.
    expect(grep('agents\\.create\\(', ['packages/client-agent-team/src', 'packages/tool-agent-team/src'])).toBe(0)
  })

  it('④ counts the real creation call too, so an alias cannot hide a second path', async () => {
    const { boot, team, projectRef, taskRef, manifest } = await world()
    await team.ledger.recordTaskCheckpoint(checkpointOf(boot, taskRef))
    await seedArtifact(team, boot, taskRef)
    const agents = (boot.ctx as unknown as { agents: { create: (options: Record<string, unknown>) => Promise<unknown> } }).agents
    const real = agents.create.bind(agents)
    const seen: Record<string, unknown>[] = []
    agents.create = async (options: Record<string, unknown>) => { seen.push(options); return real(options) }
    try {
      await team.checkpointSpawn({ requestId: requestId('spawn-counted'), workspaceId: boot.workspaceId, taskRef, manifest,
        handle: 'spawned', description: '', presetId: 'team-member', projectRefs: [projectRef] })
    } finally {
      agents.create = real
    }
    // The literal ruler proves the scope; this one proves the shape, and no alias or destructuring hides from it.
    expect(seen).toHaveLength(1)
    const options = seen[0]!
    expect(Object.keys(options).sort()).toEqual(['agentOptions', 'meta', 'sessionId', 'setup'])
    // The spawn composes through setup and inherits nothing: no seed, no inherited count, and no seeded meta.
    expect(options['setup']).toBeTypeOf('function')
    expect('seed' in options).toBe(false)
    expect('inheritedEventCount' in options).toBe(false)
    expect((options['meta'] as Record<string, unknown>)['isSeeded']).toBeUndefined()
  })

  it('⑤ hands the manifest to the spawn alone — no context, and no request text, on an ordinary Member', async () => {
    const { adapter, boot, team, projectRef, taskRef, manifest } = await world()
    await team.ledger.recordTaskCheckpoint(checkpointOf(boot, taskRef))
    await seedArtifact(team, boot, taskRef)
    const spawned = await team.checkpointSpawn({ requestId: requestId('spawn-five'), workspaceId: boot.workspaceId, taskRef, manifest,
      handle: 'spawned', description: '', presetId: 'team-member', projectRefs: [projectRef] })
    const ordinary = await team.addMember({ requestId: requestId('spawn-ordinary'), workspaceId: boot.workspaceId, handle: 'spawn-ordinary', description: '', presetId: 'team-member', projectRefs: [projectRef] })
    // Control: the spawn's own assembly does carry it, so "the ordinary Member has none" is not an empty set.
    const spawnContexts = (await assembleFor(boot, originSessionFor(team, spawned.status.member))).contexts.map(entry => entry.name)
    expect(spawnContexts).toContain('team:inclusion-manifest')
    // (a) the ordinary Member's assembly names no manifest context.
    const ordinaryContexts = (await assembleFor(boot, originSessionFor(team, ordinary.status.member))).contexts.map(entry => entry.name)
    expect(ordinaryContexts).not.toContain('team:inclusion-manifest')
    // (b) and a real turn for that Member carries no marker, which is the only reading that sees a pre-step injection.
    const agent = boot.ctx.agents.get(originSessionFor(team, ordinary.status.member) as never)!
    const before = adapter.requests.length
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Say done.' }], source: { kind: 'user' } }))
    await waitFor(() => adapter.requests.length > before ? true : undefined)
    await waitForIdle(boot.ctx, agent)
    const request = JSON.stringify(adapter.requests.at(-1)!.messages)
    for (const marker of [FACT_MARKER, ARTIFACT_MARKER, POLICY_MARKER]) expect(request).not.toContain(marker)
  })
})
