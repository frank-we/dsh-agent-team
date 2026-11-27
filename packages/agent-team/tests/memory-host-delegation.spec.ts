/**
 * Card ② cells (D1–D5) for the memory-host delegation over a real Host, a real `FsLocal` world and the
 * real sub-plugin. The delegate's whole value is that it adds nothing, so D4 is read off the
 * implementation rather than driven: there is no second snapshot to compare, and pretending otherwise
 * would put a behavioural cell on a shape question.
 *
 * Card ⑦ cells (M7-2a–e) follow: the same Host, but no test world at all. They read the assembly the
 * product actually ships, so a delegate that finds the Host's own sub-plugin is the subject, not the
 * world's stub.
 */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import { dirname, join } from 'node:path'
import { mkdir, readdir } from 'node:fs/promises'
import { memoryPluginWorld } from './helpers/memory-plugin-world.ts'
import { bootMemberHarness, requestId, ScriptedAdapter } from './helpers/member-boot.ts'
import { HostMemoryDelegation } from '../src/memory-host/delegation.ts'
import type { TeamMemoryRuntime } from '../src/memory/plugin/interface.ts'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'

function signal(): AbortSignal {
  return new AbortController().signal
}

describe('memory-host delegation: memoryForAgent and the activation lifecycle', () => {
  it('D1: an Agent with no installation is rejected and writes nothing', async () => {
    const world = await memoryPluginWorld()
    try {
      await world.runtime()
      const delegate = new HostMemoryDelegation(world.boot.ctx, { serviceName: world.stubServiceName })
      const result = await delegate.execute(world.agentOut, { action: 'read', filePath: 'memory.md' }, signal())
      expect(result.kind, 'D1: the refusal is a result, never a throw').toBe('rejected')
      expect(await world.canonicalBytes('memory.md'), 'D1: no file effect').toBe('before')
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('D2: all four actions work through the delegate and publish really reaches canonical', async () => {
    const world = await memoryPluginWorld()
    try {
      await world.runtime()
      const delegate = new HostMemoryDelegation(world.boot.ctx, { serviceName: world.stubServiceName })
      await delegate.install(world.agentA)

      const read = await delegate.execute(world.agentA, { action: 'read', filePath: 'memory.md' }, signal())
      expect(read.kind).toBe('read')
      const revision = read.kind === 'read' ? read.revision : undefined
      expect(read.kind === 'read' ? read.content : undefined).toBe('before')

      const commit = await delegate.execute(world.agentA,
        { action: 'commit', filePath: 'memory.md', baseRevision: revision!, content: 'through the delegate' }, signal())
      expect(commit.kind, 'D2: commit reports committed').toBe('committed')
      expect(await world.canonicalBytes('memory.md'), 'D2: the bytes really moved').toBe('through the delegate')

      const checkout = await delegate.execute(world.agentA, { action: 'checkout', filePath: 'memory.md' }, signal())
      expect(checkout.kind).toBe('checked-out')
      const copyRef = checkout.kind === 'checked-out' ? checkout.copyRef : ''
      expect(copyRef.length).toBeGreaterThan(0)
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('D3: release refuses its own Agent, spares the other Agent and never rewrites canonical', async () => {
    const world = await memoryPluginWorld()
    try {
      await world.runtime()
      const delegate = new HostMemoryDelegation(world.boot.ctx, { serviceName: world.stubServiceName })
      await delegate.install(world.agentA)
      await delegate.install(world.agentB)
      const seeded = await delegate.execute(world.agentA, { action: 'read', filePath: 'memory.md' }, signal())
      const seededRevision = seeded.kind === 'read' ? seeded.revision : undefined
      expect(seededRevision, 'D3: the seed read reports a revision').toBeDefined()
      await delegate.execute(world.agentA,
        { action: 'commit', filePath: 'memory.md', baseRevision: seededRevision!, content: 'kept' }, signal())

      await delegate.release(world.agentA)
      expect((await delegate.execute(world.agentA, { action: 'read', filePath: 'memory.md' }, signal())).kind,
        'D3: the released Agent is refused').toBe('rejected')
      expect((await delegate.execute(world.agentB, { action: 'read', filePath: 'memory.md' }, signal())).kind,
        'D3: the other Agent of the same Member is untouched').toBe('read')
      expect(await world.canonicalBytes('memory.md'), 'D3: release never rewrites canonical').toBe('kept')
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('D4: the delegate stays thin — no file IO, no reshaping, no cached target, no throw when unmounted', async () => {
    const world = await memoryPluginWorld()
    try {
      // Unmounted Host: the delegate answers with a refusal instead of throwing.
      const unmounted = new HostMemoryDelegation(world.boot.ctx, { serviceName: 'agentTeamMemoryAbsent' })
      expect(unmounted.runtime(), 'D4: an absent service resolves to undefined').toBeUndefined()
      const refused = await unmounted.execute(world.agentA, { action: 'read', filePath: 'memory.md' }, signal())
      expect(refused.kind).toBe('rejected')
      await unmounted.install(world.agentA)
      await unmounted.release(world.agentA)

      // Mounted Host: the result is the plugin's own object, not a copy the delegate assembled.
      const mounted = new HostMemoryDelegation(world.boot.ctx, { serviceName: world.stubServiceName })
      await mounted.install(world.agentA)
      const direct = await world.runtime()
      const viaDelegate = await mounted.execute(world.agentA, { action: 'read', filePath: 'memory.md' }, signal())
      const viaPlugin = await direct.execute(world.caller(world.agentA),
        { action: 'read', filePath: 'memory.md' })
      expect(viaDelegate, 'D4: the delegate forwards the result unchanged').toEqual(viaPlugin)
    } finally {
      await world.dispose()
    }
  }, 60_000)

  it('D5: a concurrent release and scope exit clear the Agent once and leave the other Agent alone', async () => {
    const world = await memoryPluginWorld()
    try {
      await world.runtime()
      const delegate = new HostMemoryDelegation(world.boot.ctx, { serviceName: world.stubServiceName })
      await delegate.install(world.agentA)
      await delegate.install(world.agentB)
      await delegate.execute(world.agentA, { action: 'checkout', filePath: 'memory.md' }, signal())
      await delegate.execute(world.agentB, { action: 'checkout', filePath: 'memory.md' }, signal())
      expect((await world.copyDirectories()).length, 'D5: both Agents staged a copy').toBe(2)
      const before = await world.copyDirectories()

      const releasing = delegate.release(world.agentA).then(() => 'ok', error => `threw: ${(error as Error).message}`)
      const disposing = (world.agentA as unknown as { ctx: { fiber: { dispose(): Promise<void> } } })
        .ctx.fiber.dispose().then(() => 'ok', error => `threw: ${(error as Error).message}`)
      expect(await Promise.all([releasing, disposing]), 'D5: neither path throws').toEqual(['ok', 'ok'])

      const after = await world.copyDirectories()
      expect(after.length, 'D5: exactly the released Agent copy is gone').toBe(before.length - 1)
      expect((await delegate.execute(world.agentB, { action: 'read', filePath: 'memory.md' }, signal())).kind,
        'D5: the other Agent still reads').toBe('read')
      expect(await world.canonicalBytes('memory.md'), 'D5: canonical is untouched').toBe('before')
      // A third release after both paths must be a no-op, not a second drain.
      await expect(delegate.release(world.agentA), 'D5: releasing twice more is harmless').resolves.toBeUndefined()
      expect(await world.copyDirectories()).toEqual(after)
    } finally {
      await world.dispose()
    }
  }, 60_000)
})

/**
 * The shipped assembly, with no test world in the way: the Host mounts its own sub-plugin, and every
 * cell below reads the product service name. A world that mounted the same name would collide, so
 * "these cells pass" is itself the statement that the product name has one provider.
 */
async function productAssembly() {
  const boot = await bootMemberHarness(new ScriptedAdapter(), 'jsonl', undefined, false, 'sqlite')
  await boot.ctx.plugin(FsLocal, { cwd: boot.root })
  const team = boot.ctx.agentTeam
  const added = await team.addMember({
    requestId: requestId('m7-assembly-add'), workspaceId: boot.workspaceId,
    handle: 'm7-assembly', description: '', presetId: 'team-member', projectRefs: [],
  })
  const memberId = added.status.member.memberId
  const member = team['ledger']!.getMember(memberId)!
  const binding = team['ledger']!.executionBindingOf(memberId, boot.workspaceId)!
  const agent = boot.ctx.agents.get(binding.currentSessionId)!
  const canonicalRoot = member.privateMemoryPath
  await mkdir(join(canonicalRoot, 'notes'), { recursive: true })
  await boot.ctx.fs.writeText(await boot.ctx.fs.resolve(join(canonicalRoot, 'memory.md')), 'before')
  return { boot, team, member, agent, canonicalRoot, dispose: () => boot.dispose() }
}

describe('memory-host assembly: the Host mounts the sub-plugin itself', () => {
  it('M7-2a: a real Member reads its own memory.md through memoryForAgent, content equal to disk', async () => {
    const assembly = await productAssembly()
    try {
      const result = await assembly.team.memoryForAgent(
        assembly.agent, { action: 'read', filePath: 'memory.md' }, signal())
      expect(result.kind, 'M7-2a: the delegation found the Host-mounted runtime').toBe('read')
      const onDisk = await assembly.boot.ctx.fs.readText(
        await assembly.boot.ctx.fs.resolve(join(assembly.canonicalRoot, 'memory.md')))
      expect(result.kind === 'read' ? result.content : undefined, 'M7-2a: the bytes are the disk bytes').toBe(onDisk)
      expect(onDisk).toBe('before')
    } finally {
      await assembly.dispose()
    }
  }, 60_000)

  it('M7-2b: availability and protection are coupled — the same assembly denies a direct canonical write', async () => {
    const assembly = await productAssembly()
    try {
      const callId = ToolCallId('call:m7-2b:direct-write')
      const execution = {
        callId, rootCallId: callId, token: {}, name: 'write',
        arguments: { file_path: join(assembly.canonicalRoot, 'memory.md'), content: 'direct' },
        agent: assembly.agent, signal: signal(),
      } as unknown as ToolExecution
      const decision = await assembly.agent.ctx.waterfall('tools/pre-execute', execution,
        async () => ({ kind: 'allow' as const })) as { kind?: string } | undefined
      expect(decision?.kind, 'M7-2b: issue-37 protection is installed by the same activation').toBe('deny')
      expect(await assembly.boot.ctx.fs.readText(
        await assembly.boot.ctx.fs.resolve(join(assembly.canonicalRoot, 'memory.md'))),
        'M7-2b: the refusal did not write').toBe('before')
    } finally {
      await assembly.dispose()
    }
  }, 60_000)

  it('M7-2c: S12 still holds under D — disposing the Agent fiber drains its own staged copy', async () => {
    const assembly = await productAssembly()
    try {
      const checkout = await assembly.team.memoryForAgent(
        assembly.agent, { action: 'checkout', filePath: 'memory.md' }, signal())
      expect(checkout.kind, 'M7-2c: the checkout staged a copy').toBe('checked-out')
      const copyDirectory = dirname(checkout.kind === 'checked-out' ? checkout.copyPath : '')
      expect((await readdir(copyDirectory)).length, 'M7-2c: the copy is on disk before the disposal').toBeGreaterThan(0)
      await (assembly.agent as unknown as { ctx: { fiber: { dispose(): Promise<void> } } }).ctx.fiber.dispose()
      await expect(readdir(copyDirectory), 'M7-2c: the drained copy directory is gone').rejects
        .toMatchObject({ code: 'ENOENT' })
    } finally {
      await assembly.dispose()
    }
  }, 60_000)

  it('M7-2d: the unmounted branch still answers a refusal, not a throw', async () => {
    const bare = new Context()
    const delegate = new HostMemoryDelegation(bare)
    expect(delegate.runtime(), 'M7-2d: nothing provides the product name here').toBeUndefined()
    const refused = await delegate.execute({} as Agent, { action: 'read', filePath: 'memory.md' }, signal())
    expect(refused.kind, 'M7-2d: the refusal is a result').toBe('rejected')
    expect(refused.kind === 'rejected' ? refused.reason : '',
      'M7-2d: the reason names the absent assembly').toContain('is not mounted on this Host')
    await delegate.install({} as Agent)
    await delegate.release({} as Agent)
    await delegate.close()
  })

  it('M7-2e: the product name and the test world are two assemblies, told apart by what they accept', async () => {
    const world = await memoryPluginWorld()
    try {
      const product = world.boot.ctx.get('agentTeamMemory') as TeamMemoryRuntime | undefined
      const stub = await world.runtime()
      expect(product, 'M7-2e: the Host provided the product name').toBeDefined()
      expect(world.boot.ctx.get(world.stubServiceName), 'M7-2e: the world published its own name').toBeDefined()
      // Reference identity is not available (ctx.get returns a fresh proxy per call), so the two are
      // told apart by acceptance: the real port only ever qualifies Members.
      await expect(product!.install(world.agentB), 'M7-2e: the product refuses a non-Member Agent')
        .rejects.toThrow('not qualified for private memory')
      await expect(stub.install(world.agentB), 'M7-2e: the stub accepts it').resolves.toBeDefined()
    } finally {
      await world.dispose()
    }
  }, 60_000)
})
