import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { agentEvents, type Agent, type PreStepDecision } from '@deepseek-ai/dsh-agent'
import { ToolCallId, createUserMessage, freezeMessage, type Message, type UserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionMessageProjection } from '@deepseek-ai/dsh-session/surface'
import * as memberContext from '../src/member-context.ts'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** Test-only projection that rewrites selected Member context messages without touching their raw events. */
    'test/prune-member-context': { readonly seqs: readonly number[] }
  }
}

const pruneMemberContext: SessionMessageProjection<'test/prune-member-context'> = {
  type: 'test/prune-member-context',
  project(event, context) {
    const updates = new Map<SessionSeq, Message>()
    for (const value of event.data.seqs) {
      const sequence = SessionSeq(value)
      const source = context.events[sequence - context.baseSeq]
      const message = context.messages.get(sequence) ?? (source?.type === 'user/message' ? source.data : undefined)
      if (message?.role !== 'user') continue
      updates.set(sequence, freezeMessage({ ...message, content: [{ type: 'text' as const, text: '[pruned by projection]' }] }))
    }
    return updates
  },
}

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

function fakeAgent(ctx: Context): Agent {
  return {
    id: SessionId('session:memory-test'), ctx, status: 'idle', options: { provider: 'mock', model: 'mock' },
    session: { surface: { nodes: [] }, events: [] } as never,
    inbox: {} as never,
    cancel() {}, whenIdle: async () => {}, runMaintenance: async task => task(new AbortController().signal),
    send() {}, followup() {}, steer() {}, inject() {},
  } as Agent
}

async function preStep(ctx: Context, agent: Agent): Promise<PreStepDecision> {
  return agentEvents(ctx, agent).waterfall('agent/pre-step', {
    messages: [], turn: 1, step: 1, signal: new AbortController().signal,
  }, async () => ({ kind: 'enter', messages: [] }))
}

/** An Agent over a real Session, so each step reads the surface it actually accumulated. */
function surfaceAgent(ctx: Context): Agent {
  return agentWithSession(ctx, Session.create(SessionId('session:member-context-surface')))
}

function agentWithSession(ctx: Context, session: Session): Agent {
  return {
    id: session.id, ctx, status: 'idle', options: { provider: 'mock', model: 'mock' },
    session,
    inbox: {} as never,
    cancel() {}, whenIdle: async () => {}, runMaintenance: async task => task(new AbortController().signal),
    send() {}, followup() {}, steer() {}, inject() {},
  } as Agent
}

/** Run one step and commit what the injection asked the Session to carry, as the loop would. */
async function step(ctx: Context, agent: Agent): Promise<readonly UserMessage[]> {
  const decision = await preStep(ctx, agent)
  const messages = decision.kind === 'enter' ? decision.messages : []
  for (const message of messages) agent.session.append('user/message', message, { surfaceOp: 'append' })
  return messages
}

/** Replace the whole surface with one compaction summary, as a successful compaction does. */
function compactSurface(agent: Agent, summary: string): void {
  const nodes = agent.session.surface.nodes
  if (nodes.length === 0) return
  agent.session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: summary }],
    source: { kind: memberContext.name, form: 'instructions' },
  }), {
    surfaceOp: { op: 'replace', startSeq: SessionSeq(nodes[0]!), endSeq: SessionSeq(nodes.at(-1)!) },
    sourceEventSeqs: nodes.map(sequence => SessionSeq(sequence)),
  })
}

function texts(messages: readonly UserMessage[]): string[] {
  return messages.map(message => message.content[0]?.type === 'text' ? message.content[0].text : '')
}

function digestOf(body: string): string {
  return createHash('sha256').update(Buffer.from(body)).digest('hex')
}

/** A stale-copy notice exactly as builds before the replacement-baseline contract wrote it. */
function legacyNotice(digest: string): UserMessage {
  const text = '<team-member-private-memory>\nPrivate memory update: the earlier private-memory context no longer represents the latest memory.md.\n</team-member-private-memory>'
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: memberContext.name,
      form: 'instructions',
      memberContext: { category: 'memory', variant: 'update', digest, textDigest: digestOf(text) },
    },
  })
}


/** Append one tool call and publish it the way the Session's owner does, so the window sees it. */
function toolCall(agent: Agent, name: string, request: string): void {
  const event = agent.session.append('tool/call', { turn: 1, step: 1, callId: ToolCallId(`call:${name}`), name, arguments: request })
  agent.ctx.emit('session/event', agent.session, event)
}

/** The fixed question an unattributable change asks, verbatim. */
const ATTRIBUTION_QUESTION = '记忆变了，你是否在编辑？如果不是，立即读取。'

async function mount(ctx: Context): Promise<void> {
  const loader = Object.create(Loader.prototype) as Loader
  const plugin = loader.unwrapExports(memberContext) as Parameters<Context['plugin']>[0]
  await ctx.plugin(plugin)
}

describe('Team Member private memory composition', () => {
  it('injects every current context category once, then nothing while the surface is unchanged', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    await writeFile(join(root, 'memory.md'), 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: 'tester' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)

    const first = await step(ctx, agent)
    expect(first).toHaveLength(4)
    const [identity, ownership, workspaces, memory] = texts(first)
    expect(identity).toBe('Team identity: you are @A — tester')
    expect(ownership).toContain('You own no Projects.')
    expect(workspaces).toContain('workspace:default (creation Workspace)')
    expect(workspaces).toContain(JSON.stringify(join(root, 'AGENTS.md')))
    expect(memory).toContain('index v1')
    expect(memory).toContain(`Memory index: ${root}/memory.md`)

    expect(await step(ctx, agent)).toEqual([])
    await ctx.fiber.dispose()
  })

  it('resolves the Host service lazily when loaded as a Cordis namespace plugin', () => {
    expect('default' in memberContext).toBe(false)
    const loader = Object.create(Loader.prototype) as Loader
    const plugin = loader.unwrapExports(memberContext) as Record<string, unknown>
    expect(plugin).toBe(memberContext)
    expect(plugin.name).toBe('contexera-agent-team-member-context')
    // No declared inject: the row mounts while the Host restores Members, so a
    // dependency on `agentTeam` would fail every startup preset mount.
    expect(plugin.inject).toBeUndefined()
  })

  it('appends the complete replacement index on the step after memory.md changes, then stays quiet', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    let owned: { projectRef: string; name: string; workspaceId: string }[] = []
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: 'tester' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => owned,
    } as never)
    await mount(ctx)
    const start = texts(await step(ctx, agent))
    expect(start).toHaveLength(4)
    expect(start[3]).toContain('index v1')

    await writeFile(memoryFile, 'index v2')
    const replacement = texts(await step(ctx, agent))
    expect(replacement).toHaveLength(1)
    expect(replacement[0]).toContain('index v2')
    expect(replacement[0]).toContain('complete replacement')
    expect(replacement[0]).toContain(`Memory index: ${root}/memory.md`)
    expect(replacement[0]).not.toContain('Private memory update')
    expect(replacement[0]).not.toContain('index v1')
    expect(await step(ctx, agent)).toEqual([])

    owned = [{ projectRef: 'project:alpha', name: 'alpha', workspaceId: 'workspace:default' }]
    const granted = await step(ctx, agent)
    expect(texts(granted)).toHaveLength(1)
    expect(texts(granted)[0]).toContain('You own these Projects:\n- alpha project:alpha (Workspace workspace:default)')
    expect(texts(granted)[0]).not.toContain('Private memory')
    await ctx.fiber.dispose()
  })

  it('gives a fresh generation the current complete index without copying the surface it replaced', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const members = new Set<Agent>()
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => members.has(subject)
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: 'tester' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)

    const retired = Session.create(SessionId('session:member-context-generation-1'))
    const predecessor = agentWithSession(ctx, retired)
    members.add(predecessor)
    expect(texts(await step(ctx, predecessor))).toHaveLength(4)
    await writeFile(memoryFile, 'index v2')
    expect(texts(await step(ctx, predecessor))).toHaveLength(1)

    const successorId = SessionId('session:member-context-generation-2')
    const successor = Session.create(successorId, undefined, {
      ...retired.header, id: successorId, parentSession: retired.id,
    })
    expect(successor.surface.nodes).toHaveLength(0)
    expect(successor.header.parentSession).toBe(retired.id)
    const generation = agentWithSession(ctx, successor)
    members.add(generation)

    const first = texts(await step(ctx, generation))
    expect(first).toHaveLength(4)
    expect(first[3]).toContain('index v2')
    expect(first[3]).toContain('complete replacement')
    expect(await step(ctx, generation)).toEqual([])
    await ctx.fiber.dispose()
  })

  it('replaces the whole Workspace list when participation grows, shrinks to one, or empties', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    await writeFile(join(root, 'memory.md'), 'index')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    const workspaces = [{ workspaceId: 'workspace:default', path: root, default: true }]
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: '' }
        : undefined,
      workspacesForAgent: () => workspaces,
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    await step(ctx, agent)

    workspaces.push({ workspaceId: 'workspace:other', path: join(root, 'other'), default: false })
    const joined = await step(ctx, agent)
    expect(texts(joined)).toHaveLength(1)
    expect(texts(joined)[0]).toContain('workspace:other')
    expect(texts(joined)[0]).toContain('working_directory({cd: <path>})')
    expect(texts(joined)[0]).not.toContain('Private memory')

    workspaces.pop()
    const left = await step(ctx, agent)
    expect(texts(left)).toHaveLength(1)
    expect(texts(left)[0]).toContain('workspace:default (creation Workspace)')
    expect(texts(left)[0]).not.toContain('workspace:other')

    workspaces.splice(0)
    const none = await step(ctx, agent)
    expect(texts(none)).toHaveLength(1)
    expect(texts(none)[0]).toContain('You participate in no Workspaces.')
    await ctx.fiber.dispose()
  })

  it('restores every category after a compaction, and the full current index when only a legacy notice survives', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: 'tester' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    await step(ctx, agent)
    await writeFile(memoryFile, 'index v2')
    await step(ctx, agent)

    // A log written by an older build carries a stale-copy notice for v2; compaction keeps
    // that notice and drops every complete baseline, so the notice is all that survives.
    agent.session.append('user/message', legacyNotice(digestOf('index v2')), { surfaceOp: 'append' })
    const nodes = agent.session.surface.nodes
    agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'compacted summary' }],
      source: { kind: memberContext.name, form: 'instructions' },
    }), {
      surfaceOp: { op: 'replace', startSeq: SessionSeq(nodes[0]!), endSeq: SessionSeq(nodes[4]!) },
      sourceEventSeqs: nodes.slice(0, 5).map(sequence => SessionSeq(sequence)),
    })
    const afterNoticeOnly = await step(ctx, agent)
    expect(afterNoticeOnly).toHaveLength(4)
    const [identity, ownership, workspaces, memory] = texts(afterNoticeOnly)
    expect(identity).toContain('@A')
    expect(ownership).toContain('You own no Projects.')
    expect(workspaces).toContain('workspace:default')
    expect(memory).toContain('index v2')
    expect(memory).toContain('complete replacement')
    expect(memory).not.toContain('Private memory update')

    compactSurface(agent, 'compacted summary again')
    const afterFullCompaction = await step(ctx, agent)
    expect(afterFullCompaction).toHaveLength(4)
    expect(texts(afterFullCompaction)[3]).toContain('index v2')
    expect(await step(ctx, agent)).toEqual([])
    await ctx.fiber.dispose()
  })

  it.each([
    ['absent', async (memoryFile: string) => { await rm(memoryFile) }, 'memory.md is absent'],
    ['unreadable', async (memoryFile: string) => { await rm(memoryFile); await mkdir(memoryFile) }, 'memory.md is currently unreadable'],
    ['over-budget', async (memoryFile: string) => { await writeFile(memoryFile, Buffer.alloc(16 * 1024 + 1, 'x')) }, 'exceeds the 16 KiB context budget'],
  ])('recovers the complete index after an unavailable notice when %s clears', async (_state, broken, marker) => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: '' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    expect(texts(await step(ctx, agent))[3]).toContain('index v1')

    await broken(memoryFile)
    expect(texts(await step(ctx, agent))[0]).toContain(marker)
    // The notice tells the Member none of its earlier memory may be used; restoring the very bytes
    // the last baseline carried must still hand the index back, not settle on that notice.
    await rm(memoryFile, { recursive: true, force: true })
    await writeFile(memoryFile, 'index v1')
    const recovered = texts(await step(ctx, agent))
    expect(recovered).toHaveLength(1)
    expect(recovered[0]).toContain('index v1')
    expect(recovered[0]).toContain('complete replacement')
    expect(await step(ctx, agent)).toEqual([])
    await ctx.fiber.dispose()
  })

  it('states absent, unreadable, and over-budget memory anomalies with their entry point', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: '' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    await step(ctx, agent)

    await writeFile(memoryFile, Buffer.alloc(16 * 1024 + 1, 'x'))
    const overBudget = texts(await step(ctx, agent))
    expect(overBudget).toHaveLength(1)
    expect(overBudget[0]).toContain('exceeds the 16 KiB context budget')
    expect(overBudget[0]).toContain('contents were not injected')
    expect(overBudget[0]).toContain(`Memory index: ${root}/memory.md`)

    await rm(memoryFile)
    const absent = texts(await step(ctx, agent))
    expect(absent).toHaveLength(1)
    expect(absent[0]).toContain('memory.md is absent')
    expect(absent[0]).toContain(`Memory index: ${root}/memory.md`)

    await mkdir(memoryFile)
    const unreadable = texts(await step(ctx, agent))
    expect(unreadable).toHaveLength(1)
    expect(unreadable[0]).toContain('memory.md is currently unreadable')
    expect(unreadable[0]).toContain(`Memory index: ${root}/memory.md`)
    await ctx.fiber.dispose()
  })

  it('keeps the fixed F1 scenario to classified injections and never resends an unchanged step', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    await writeFile(join(root, 'memory.md'), 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    let owned: { projectRef: string; name: string; workspaceId: string }[] = []
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: 'tester' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => owned,
    } as never)
    await mount(ctx)

    const start = await step(ctx, agent)
    const idle = await step(ctx, agent)
    await writeFile(join(root, 'memory.md'), 'index v2')
    const edited = await step(ctx, agent)
    owned = [{ projectRef: 'project:p', name: 'P', workspaceId: 'workspace:default' }]
    const granted = await step(ctx, agent)
    const idleAgain = await step(ctx, agent)
    compactSurface(agent, 'compaction summary')
    const recovered = await step(ctx, agent)

    expect([start, idle, edited, granted, idleAgain, recovered].map(messages => messages.length)).toEqual([4, 0, 1, 1, 0, 4])
    const injected = [start, edited, granted, recovered].flatMap(messages => texts(messages))
    // Identity, ownership, and participation are re-sent only by the compaction recovery; memory
    // carries its own replacement baseline, and the recovery replays the same current one.
    expect(injected).toHaveLength(10)
    expect(new Set(injected).size).toBe(6)
    await ctx.fiber.dispose()
  })

  it('sends only the identity block when the Member identity changes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    await writeFile(join(root, 'memory.md'), 'index')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    let description = 'tester'
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    await step(ctx, agent)

    description = 'reviewer'
    const changed = await step(ctx, agent)
    expect(texts(changed)).toHaveLength(1)
    expect(texts(changed)[0]).toBe('Team identity: you are @A — reviewer')
    await ctx.fiber.dispose()
  })

  it('states an empty ownership list when ownership is withdrawn', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    await writeFile(join(root, 'memory.md'), 'index')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    let owned: { projectRef: string; name: string; workspaceId: string }[] = [
      { projectRef: 'project:alpha', name: 'alpha', workspaceId: 'workspace:default' },
    ]
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: '' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => owned,
    } as never)
    await mount(ctx)
    await step(ctx, agent)

    owned = []
    const revoked = await step(ctx, agent)
    expect(texts(revoked)).toHaveLength(1)
    expect(texts(revoked)[0]).toContain('You own no Projects.')
    expect(texts(revoked)[0]).not.toContain('Private memory')
    await ctx.fiber.dispose()
  })

  it('replays a real Session seed without re-injecting unchanged blocks', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const session = Session.create(SessionId('session:member-context-reload-source'))
    const agent = agentWithSession(ctx, session)
    const members = new Set<Agent>([agent])
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => members.has(subject)
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: '' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    await step(ctx, agent)

    const restored = Session.fromRestore(
      session.id,
      [...session.snapshotEvents()],
      session.header,
      session.inheritedEventCount,
      'shared-frozen',
    )
    const reloaded = agentWithSession(ctx, restored)
    members.add(reloaded)
    expect(await step(ctx, reloaded)).toEqual([])

    await writeFile(memoryFile, 'index v2')
    const updated = texts(await step(ctx, reloaded))
    expect(updated).toHaveLength(1)
    expect(updated[0]).toContain('index v2')
    expect(updated[0]).toContain('complete replacement')
    await ctx.fiber.dispose()
  })

  it('compares the newest complete baseline when a file returns to an earlier state', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: '' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    await step(ctx, agent)

    await writeFile(memoryFile, 'index v2')
    expect(texts(await step(ctx, agent))).toHaveLength(1)
    await writeFile(memoryFile, 'index v1')
    const reverted = texts(await step(ctx, agent))
    expect(reverted).toHaveLength(1)
    expect(reverted[0]).toContain('index v1')
    expect(reverted[0]).toContain('complete replacement')
    expect(await step(ctx, agent)).toEqual([])
    await ctx.fiber.dispose()
  })

  it('treats a legacy stale-copy notice as no baseline and supplies the current complete index', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: '' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    await step(ctx, agent)

    // Builds before the replacement-baseline contract answered an edit with this notice, so the
    // newest memory row carries the current digest while the index bytes never reached the context.
    await writeFile(memoryFile, 'index v2')
    agent.session.append('user/message', legacyNotice(digestOf('index v2')), { surfaceOp: 'append' })
    const supplied = texts(await step(ctx, agent))
    expect(supplied).toHaveLength(1)
    expect(supplied[0]).toContain('index v2')
    expect(supplied[0]).toContain('complete replacement')
    expect(supplied[0]).not.toContain('Private memory update')
    expect(await step(ctx, agent)).toEqual([])
    await ctx.fiber.dispose()
  })

  it('keeps a legacy stale-copy notice from forcing or blocking a replacement', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: '' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    await step(ctx, agent)

    await writeFile(memoryFile, 'index v2')
    expect(texts(await step(ctx, agent))[0]).toContain('index v2')
    // An older build wrote this notice for the bytes that are already on the surface as a
    // complete baseline; the surviving baseline is what satisfies the step, not the notice.
    agent.session.append('user/message', legacyNotice(digestOf('index v2')), { surfaceOp: 'append' })
    expect(await step(ctx, agent)).toEqual([])

    await writeFile(memoryFile, 'index v3')
    const changed = texts(await step(ctx, agent))
    expect(changed).toHaveLength(1)
    expect(changed[0]).toContain('index v3')
    expect(changed[0]).not.toContain('Private memory update')
    await ctx.fiber.dispose()
  })

  it('reads projected text and rejects a pruned baseline as memory evidence', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const session = Session.create(SessionId('session:member-context-projected'), undefined, undefined, undefined, [pruneMemberContext])
    const agent = agentWithSession(ctx, session)
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: '' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    await step(ctx, agent)

    const baselineSeq = agent.session.surface.nodes[3]!
    agent.session.append('test/prune-member-context', { seqs: [baselineSeq] })
    const raw = agent.session.snapshotEvents().find(event => event.seq === baselineSeq)!
    expect(agent.session.deriveEventMessage(raw)).toMatchObject({ content: [{ text: '[pruned by projection]' }] })
    const recovered = texts(await step(ctx, agent))
    expect(recovered).toHaveLength(1)
    expect(recovered[0]).toContain('index v1')

    await writeFile(memoryFile, 'index v2')
    expect(texts(await step(ctx, agent))).toHaveLength(1)
    const replacementSeq = agent.session.surface.nodes.at(-1)!
    agent.session.append('test/prune-member-context', { seqs: [replacementSeq] })
    const resent = texts(await step(ctx, agent))
    expect(resent).toHaveLength(1)
    expect(resent[0]).toContain('index v2')
    expect(resent[0]).toContain('complete replacement')
    await ctx.fiber.dispose()
  })

  it('restores a baseline when a replacement keeps its source but removes its body', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    await writeFile(join(root, 'memory.md'), 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    ctx.provide('agentTeam', {
      memberForAgent: () => ({ memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: '' }),
      workspacesForAgent: () => [],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    const first = await step(ctx, agent)
    const baseline = first.at(-1)!
    const sequence = agent.session.surface.nodes.at(-1)!
    agent.session.append('user/message', createUserMessage({
      source: baseline.source,
      content: [{ type: 'text', text: '[memory summary]' }],
    }), {
      surfaceOp: { op: 'replace', startSeq: SessionSeq(sequence), endSeq: SessionSeq(sequence) },
      sourceEventSeqs: [SessionSeq(sequence)],
    })
    const recovered = texts(await step(ctx, agent))
    expect(recovered).toHaveLength(1)
    expect(recovered[0]).toContain('index v1')
    expect(await step(ctx, agent)).toEqual([])
    await ctx.fiber.dispose()
  })

  it('provides the first complete index when an unavailable startup index becomes readable', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    ctx.provide('agentTeam', {
      memberForAgent: () => ({ memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: '' }),
      workspacesForAgent: () => [],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    expect(texts(await step(ctx, agent)).at(-1)).toContain('memory.md is absent')
    expect(await step(ctx, agent)).toEqual([])
    await writeFile(join(root, 'memory.md'), 'first available index')
    const recovered = texts(await step(ctx, agent))
    expect(recovered).toHaveLength(1)
    expect(recovered[0]).toContain('first available index')
    expect(await step(ctx, agent)).toEqual([])
    await ctx.fiber.dispose()
  })

  it('does nothing while the Host service is absent', async () => {
    const ctx = new Context()
    const agent = fakeAgent(ctx)
    await mount(ctx)
    expect(await preStep(ctx, agent)).toEqual({ kind: 'enter', messages: [] })
    await ctx.fiber.dispose()
  })

  it('renders no ownership block on a ledger without Project owners, then replaces it once owners exist', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-memory-'))
    roots.push(root)
    await writeFile(join(root, 'memory.md'), 'own index')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    let owned: { projectRef: string; name: string; workspaceId: string }[] | undefined
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: '' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => owned,
    } as never)
    await mount(ctx)

    const first = texts(await step(ctx, agent))
    expect(first).toHaveLength(3)
    expect(first.some(text => text.includes('Team Project ownership'))).toBe(false)

    owned = []
    const unowned = texts(await step(ctx, agent))
    expect(unowned).toHaveLength(1)
    expect(unowned[0]).toContain('You own no Projects.')

    owned = [{ projectRef: 'project:alpha', name: 'alpha', workspaceId: 'workspace:default' }]
    const owning = texts(await step(ctx, agent))
    expect(owning).toHaveLength(1)
    expect(owning[0]).toContain('You own these Projects:\n- alpha project:alpha (Workspace workspace:default)')
    expect(await step(ctx, agent)).toEqual([])
    await ctx.fiber.dispose()
  })

  it('does nothing for an ordinary unbound Agent', async () => {
    const ctx = new Context()
    const agent = fakeAgent(ctx)
    ctx.provide('agentTeam', { memberForAgent: () => undefined } as never)
    await mount(ctx)
    expect(await preStep(ctx, agent)).toEqual({ kind: 'enter', messages: [] })
    await ctx.fiber.dispose()
  })
  it('stays silent when the Member wrote the new index through its own tool call', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: 'tester' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    expect(texts(await step(ctx, agent))).toHaveLength(4)

    // The Member wrote the index itself: the new bytes are already in its own
    // tool call, so repeating them as a baseline would only spend context.
    await writeFile(memoryFile, 'index v2')
    toolCall(agent, 'write', JSON.stringify({ file_path: memoryFile, content: 'index v2' }))
    expect(await step(ctx, agent)).toEqual([])
    expect(await step(ctx, agent)).toEqual([])
    await ctx.fiber.dispose()
  })

  it('injects the complete index when no writing tool call named the memory path', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: 'tester' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    expect(texts(await step(ctx, agent))).toHaveLength(4)

    // A read of the same path is not a write: the bytes the model needs are not in a
    // reading tool's request, so the change must arrive as a baseline.
    await writeFile(memoryFile, 'index v2')
    toolCall(agent, 'read', JSON.stringify({ file_path: memoryFile }))
    const replacement = texts(await step(ctx, agent))
    expect(replacement).toHaveLength(1)
    expect(replacement[0]).toContain('index v2')
    expect(replacement[0]).toContain('complete replacement')
    expect(replacement[0]).not.toContain(ATTRIBUTION_QUESTION)
    expect(await step(ctx, agent)).toEqual([])
    await ctx.fiber.dispose()
  })

  it('injects the complete index when a shell only read the path the Member named', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: 'tester' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    expect(texts(await step(ctx, agent))).toHaveLength(4)

    // A shell that only names the path — a `cat` or `ls` — is not proof of a write, so
    // an outside change in the same window still has to arrive as a baseline.
    await writeFile(memoryFile, 'index v2')
    toolCall(agent, 'bash', JSON.stringify({ command: `cat ${memoryFile}` }))
    const replacement = texts(await step(ctx, agent))
    expect(replacement).toHaveLength(1)
    expect(replacement[0]).toContain('index v2')
    expect(replacement[0]).toContain('complete replacement')
    expect(await step(ctx, agent)).toEqual([])
    await ctx.fiber.dispose()
  })

  it('stays silent when a shell redirect is the write that produced the new index', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: 'tester' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    expect(texts(await step(ctx, agent))).toHaveLength(4)

    await writeFile(memoryFile, 'index v2')
    toolCall(agent, 'bash', JSON.stringify({ command: `printf 'index v2' > ${memoryFile}` }))
    expect(await step(ctx, agent)).toEqual([])
    expect(await step(ctx, agent)).toEqual([])
    await ctx.fiber.dispose()
  })

  it('injects the complete index when a shell read the path but redirected the snapshot elsewhere', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: 'tester' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    expect(texts(await step(ctx, agent))).toHaveLength(4)

    // Snapshotting the index is a read: the redirect writes /tmp, not memory.md, so
    // the outside change must still reach the model as a baseline.
    await writeFile(memoryFile, 'index v2')
    toolCall(agent, 'bash', JSON.stringify({ command: `cat ${memoryFile} > /tmp/snapshot.txt` }))
    const replacement = texts(await step(ctx, agent))
    expect(replacement).toHaveLength(1)
    expect(replacement[0]).toContain('index v2')
    expect(replacement[0]).toContain('complete replacement')
    expect(await step(ctx, agent)).toEqual([])
    await ctx.fiber.dispose()
  })

  it('injects the complete index when a file write to another path only mentions it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: 'tester' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    expect(texts(await step(ctx, agent))).toHaveLength(4)

    // The written target decides, not the text: notes about the index are not an edit of it.
    await writeFile(memoryFile, 'index v2')
    toolCall(agent, 'write', JSON.stringify({ file_path: '/tmp/notes.md', content: `remember ${memoryFile}` }))
    const replacement = texts(await step(ctx, agent))
    expect(replacement).toHaveLength(1)
    expect(replacement[0]).toContain('index v2')
    expect(await step(ctx, agent)).toEqual([])
    await ctx.fiber.dispose()
  })

  it('injects the complete index when a shell writes a same-named file outside the memory directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: 'tester' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    expect(texts(await step(ctx, agent))).toHaveLength(4)

    // The same filename elsewhere is another file: only this Member's own index can
    // prove the Member wrote the index.
    await writeFile(memoryFile, 'index v2')
    toolCall(agent, 'bash', JSON.stringify({ command: 'printf x > /tmp/other/memory.md' }))
    const replacement = texts(await step(ctx, agent))
    expect(replacement).toHaveLength(1)
    expect(replacement[0]).toContain('index v2')
    expect(await step(ctx, agent)).toEqual([])
    await ctx.fiber.dispose()
  })

  it('injects the complete index when a file write lands in the memory directory but not on the index', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: 'tester' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    expect(texts(await step(ctx, agent))).toHaveLength(4)

    // A note next to the index is not the index: the directory alone proves nothing.
    await writeFile(memoryFile, 'index v2')
    toolCall(agent, 'write', JSON.stringify({ file_path: join(root, 'notes', 'x.md'), content: 'note' }))
    const replacement = texts(await step(ctx, agent))
    expect(replacement).toHaveLength(1)
    expect(replacement[0]).toContain('index v2')
    expect(await step(ctx, agent)).toEqual([])
    await ctx.fiber.dispose()
  })

  it('asks the fixed question when a shell named the path but its write destination is unreadable', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: 'tester' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    expect(texts(await step(ctx, agent))).toHaveLength(4)

    // The redirect lands in a variable, so neither the writing tool nor the target can
    // vouch for the edit: the conservative answer is the question, not a guess.
    await writeFile(memoryFile, 'index v2')
    toolCall(agent, 'bash', JSON.stringify({ command: `grep -c index ${memoryFile} > "$OUT"` }))
    expect(texts(await step(ctx, agent))).toEqual([ATTRIBUTION_QUESTION])
    expect(await step(ctx, agent)).toEqual([])
    await ctx.fiber.dispose()
  })

  it('asks the fixed question once when a restarted Host cannot attribute the change', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const session = Session.create(SessionId('session:member-context-restarted'))
    const before = new Context()
    const first = agentWithSession(before, session)
    before.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === first
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: 'tester' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(before)
    expect(texts(await step(before, first))).toHaveLength(4)
    await before.fiber.dispose()

    // A fresh process has no window over the write that happened while it was gone.
    const after = new Context()
    const restarted = agentWithSession(after, session)
    after.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === restarted
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: 'tester' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(after)
    await writeFile(memoryFile, 'index v2')
    const asked = texts(await step(after, restarted))
    expect(asked).toEqual([ATTRIBUTION_QUESTION])
    expect(await step(after, restarted)).toEqual([])
    await after.fiber.dispose()
  })

  it('restores the complete index after a self edit when compaction removes the baseline', async () => {
    const root = await mkdtemp(join(tmpdir(), 'team-member-context-'))
    roots.push(root)
    const memoryFile = join(root, 'memory.md')
    await writeFile(memoryFile, 'index v1')
    const ctx = new Context()
    const agent = surfaceAgent(ctx)
    ctx.provide('agentTeam', {
      memberForAgent: (subject: Agent) => subject === agent
        ? { memberId: 'member:a', privateMemoryPath: root, handle: 'A', description: 'tester' }
        : undefined,
      workspacesForAgent: () => [{ workspaceId: 'workspace:default', path: root, default: true }],
      ownedProjectsForAgent: () => [],
    } as never)
    await mount(ctx)
    expect(texts(await step(ctx, agent))).toHaveLength(4)

    // Attribution excuses only the change notice; it never stands in for an index
    // the surface no longer carries.
    await writeFile(memoryFile, 'index v2')
    toolCall(agent, 'edit', JSON.stringify({ file_path: memoryFile, old_string: 'v1', new_string: 'v2' }))
    expect(await step(ctx, agent)).toEqual([])
    compactSurface(agent, 'compaction summary')
    const restored = texts(await step(ctx, agent)).filter(text => text.includes('team-member-private-memory'))
    expect(restored).toHaveLength(1)
    expect(restored[0]).toContain('index v2')
    expect(restored[0]).toContain('complete replacement')
    await ctx.fiber.dispose()
  })
})
