import { afterEach, expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { memoryFilesWorld } from './helpers/private-memory-files-world.ts'
import type { MemoryFilesWorld } from './helpers/private-memory-files-world.ts'
import type { MemoryFileOwner } from '../src/memory/member-memory-files.ts'
import { requestId } from './helpers/member-boot.ts'

// I4 preflight: a real cancellation has to reach the real LocalFileSystem before it
// publishes, and a write that already published must still be reported honestly.

const worlds: MemoryFilesWorld[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const w of worlds.splice(0).reverse()) await w.dispose()
})

/**
 * The operation-local lease 39 would install: the captured Agent and Binding decide
 * whether the operation may continue, and only a real Host event aborts it.
 */
function operationLease(w: MemoryFilesWorld) {
  const team = w.boot.ctx.agentTeam as unknown as Record<string, unknown> & {
    memberForAgent(agent: unknown): { memberId: string } | undefined
    suspendMember(request: unknown): Promise<unknown>
    ctx: { on(event: string, listener: () => void): () => void }
  }
  const agent = w.useA.agent
  const binding = w.useA.binding
  const controller = new AbortController()
  const aborted = Promise.withResolvers<void>()
  controller.signal.addEventListener('abort', () => aborted.resolve(), { once: true })
  const current = (): boolean =>
    (team['accepting'] as boolean)
    && !(team['retiringAgents'] as { has(value: object): boolean }).has(agent)
    && team.memberForAgent(agent)?.memberId === binding.memberId
    && (team['currentWorkspaceBindingFor'] as (...args: unknown[]) => unknown)(
      binding.memberId, binding.workspaceId, agent.session.id, binding) !== undefined
  const owner: MemoryFileOwner = {
    agent,
    binding,
    signal: controller.signal,
    assertCurrent() {
      agent.ctx.fiber.assertActive()
      if (!current()) throw new Error('the captured owner changed')
    },
  }
  const offCommit = team.ctx.on('agent-team/committed', () => {
    if (!current()) controller.abort('the captured owner changed at commit')
  })
  // 39's exit guarantee: the exact Agent's scope going away cancels its own operation,
  // without any lifecycle commit telling us first.
  const offScope = agent.ctx.effect(() => () => controller.abort('the exact Agent scope exited'))
  return {
    owner,
    abortedByActualCommit: aborted.promise,
    dispose() { offScope(); offCommit(); controller.abort('the test-owned operation ended') },
  }
}

function providerOf(w: MemoryFilesWorld): LocalFileSystem {
  const fs = w.boot.ctx.fs
  if (!(fs instanceof LocalFileSystem)) throw new Error('I4 requires the actual local provider')
  return fs
}

async function statOf(w: MemoryFilesWorld, filePath: string) {
  const fs = providerOf(w)
  const target = await fs.resolve(join(w.canonicalRoot, filePath))
  return await fs.stat(target)
}

async function world() {
  const w = await memoryFilesWorld()
  worlds.push(w)
  return w
}

it('P1: a real suspension during staging keeps the unpublished content out', async () => {
  const w = await world()
  const base = await w.files.read('memory.md', w.useA)
  const before = await w.info()
  const lease = operationLease(w)
  const fs = providerOf(w)
  const prior = fs.internals.inspectTemp
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let staged: string | undefined
  fs.internals.inspectTemp = async paths => {
    await prior?.(paths)
    staged = await readFile(paths.tempPath, 'utf8')
    entered.resolve()
    await release.promise
  }
  try {
    const writing = w.files.commit({ filePath: 'memory.md', baseRevision: base.revision,
      content: 'controlled staging' }, lease.owner)
    await entered.promise
    // The real Host withdrawal, not a hand-flipped flag: durable commit then event.
    const suspension = w.boot.ctx.agentTeam.suspendMember({ requestId: requestId('i4-withdraw'), memberId: lease.owner.binding.memberId })
    await lease.abortedByActualCommit
    release.resolve()
    const result = await writing
    await suspension
    console.log('P1', JSON.stringify({ staged, outcome: result.kind, bytes: await w.bytes(),
      version: String((await w.info())?.version), baseVersion: String(before?.version) }))
    expect(staged, 'the temp file really held the staged content').toBe('controlled staging')
    expect(result.kind, 'an unpublished staging is cancelled, not committed').toBe('rejected')
    expect(await w.bytes()).toBe('base')
    expect(String((await w.info())?.version)).toBe(String(before?.version))
  } finally {
    release.resolve()
    lease.dispose()
    delete fs.internals.inspectTemp
  }
}, 60_000)

it('P1 control: the same hold without a withdrawal publishes', async () => {
  const w = await world()
  const base = await w.files.read('memory.md', w.useA)
  const before = await w.info()
  const lease = operationLease(w)
  const fs = providerOf(w)
  const prior = fs.internals.inspectTemp
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  fs.internals.inspectTemp = async paths => {
    await prior?.(paths)
    entered.resolve()
    await release.promise
  }
  try {
    const writing = w.files.commit({ filePath: 'memory.md', baseRevision: base.revision,
      content: 'legal staging' }, lease.owner)
    await entered.promise
    release.resolve()
    const result = await writing
    console.log('P1c', JSON.stringify({ outcome: result.kind, bytes: await w.bytes(),
      version: String((await w.info())?.version) }))
    expect(result.kind).toBe('committed')
    expect(await w.bytes()).toBe('legal staging')
    expect(String((await w.info())?.version)).not.toBe(String(before?.version))
  } finally {
    release.resolve()
    lease.dispose()
    delete fs.internals.inspectTemp
  }
}, 60_000)

it('P5: the exact Agent scope going away alone cancels the staged write', async () => {
  const w = await world()
  const base = await w.files.read('memory.md', w.useA)
  const before = await w.info()
  const lease = operationLease(w)
  const fs = providerOf(w)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let staged: string | undefined
  fs.internals.inspectTemp = async paths => {
    staged = await readFile(paths.tempPath, 'utf8')
    entered.resolve()
    await release.promise
  }
  try {
    const writing = w.files.commit({ filePath: 'memory.md', baseRevision: base.revision,
      content: 'scope staging' }, lease.owner)
    await entered.promise
    // No lifecycle commit at all: only the exact Agent's scope goes away.
    await Promise.resolve(lease.owner.agent.ctx.fiber.dispose())
    await lease.abortedByActualCommit
    release.resolve()
    const result = await writing
    console.log('P5', JSON.stringify({ staged, outcome: result.kind, bytes: await w.bytes(),
      version: String((await w.info())?.version), baseVersion: String(before?.version) }))
    expect(staged, 'the temp file really held the staged content').toBe('scope staging')
    expect(result.kind, 'a pure scope exit cancels the unpublished staging').toBe('rejected')
    expect(await w.bytes()).toBe('base')
    expect(String((await w.info())?.version)).toBe(String(before?.version))
  } finally {
    release.resolve()
    lease.dispose()
    delete fs.internals.inspectTemp
  }
}, 60_000)

it('P5 control: without the scope exit the same staging publishes', async () => {
  const w = await world()
  const base = await w.files.read('memory.md', w.useA)
  const lease = operationLease(w)
  const fs = providerOf(w)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  fs.internals.inspectTemp = async () => {
    entered.resolve()
    await release.promise
  }
  try {
    const writing = w.files.commit({ filePath: 'memory.md', baseRevision: base.revision,
      content: 'scope legal' }, lease.owner)
    await entered.promise
    release.resolve()
    const result = await writing
    console.log('P5c', JSON.stringify({ outcome: result.kind, bytes: await w.bytes() }))
    expect(result.kind).toBe('committed')
    expect(await w.bytes()).toBe('scope legal')
  } finally {
    release.resolve()
    lease.dispose()
    delete fs.internals.inspectTemp
  }
}, 60_000)

it('P1 absent: a withdrawal during staging creates no file at all', async () => {
  const w = await world()
  const base = await w.files.read('notes/new.md', w.useA)
  const lease = operationLease(w)
  const fs = providerOf(w)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  fs.internals.inspectTemp = async () => {
    entered.resolve()
    await release.promise
  }
  try {
    expect(base.revision.kind, 'the authoritative read says absent').toBe('absent')
    const writing = w.files.commit({ filePath: 'notes/new.md', baseRevision: base.revision,
      content: 'absent staging' }, lease.owner)
    await entered.promise
    const suspension = w.boot.ctx.agentTeam.suspendMember({ requestId: requestId('i4-absent'), memberId: lease.owner.binding.memberId })
    await lease.abortedByActualCommit
    release.resolve()
    const result = await writing
    await suspension
    const after = await statOf(w, 'notes/new.md')
    console.log('P1a', JSON.stringify({ outcome: result.kind, stillAbsent: after === undefined }))
    expect(result.kind).toBe('rejected')
    expect(after, 'a cancelled absent write leaves no file').toBeUndefined()
  } finally {
    release.resolve()
    lease.dispose()
    delete fs.internals.inspectTemp
  }
}, 60_000)

it('P1 absent control: the same hold without a withdrawal creates the file', async () => {
  const w = await world()
  const base = await w.files.read('notes/new.md', w.useA)
  const lease = operationLease(w)
  const fs = providerOf(w)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  fs.internals.inspectTemp = async () => {
    entered.resolve()
    await release.promise
  }
  try {
    const writing = w.files.commit({ filePath: 'notes/new.md', baseRevision: base.revision,
      content: 'absent legal' }, lease.owner)
    await entered.promise
    release.resolve()
    const result = await writing
    console.log('P1ac', JSON.stringify({ outcome: result.kind }))
    expect(result.kind).toBe('committed')
    const info = await statOf(w, 'notes/new.md')
    expect(info, 'the legal absent write published through link no-replace').toBeDefined()
    expect(String(info!.version)).toBe(result.kind === 'committed' ? result.newRevision : '')
  } finally {
    release.resolve()
    lease.dispose()
    delete fs.internals.inspectTemp
  }
}, 60_000)

it('P3: a write that already published is still reported committed', async () => {
  const w = await world()
  const base = await w.files.read('memory.md', w.useA)
  const lease = operationLease(w)
  const fs = providerOf(w)
  const realWrite = fs.writeText.bind(fs)
  const published = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let publishedVersion: string | undefined
  vi.spyOn(fs, 'writeText').mockImplementation(async (...args: Parameters<typeof realWrite>) => {
    const outcome = await realWrite(...args)
    publishedVersion = String(outcome.version)
    published.resolve()
    await release.promise
    return outcome
  })
  try {
    const writing = w.files.commit({ filePath: 'memory.md', baseRevision: base.revision,
      content: 'already published' }, lease.owner)
    await published.promise
    const suspension = w.boot.ctx.agentTeam.suspendMember({ requestId: requestId('i4-after'), memberId: lease.owner.binding.memberId })
    await lease.abortedByActualCommit
    release.resolve()
    const result = await writing
    await suspension
    console.log('P3', JSON.stringify({ outcome: result.kind,
      newRevision: result.kind === 'committed' ? result.newRevision : undefined,
      publishedVersion, bytes: await w.bytes() }))
    expect(await w.bytes(), 'the file really was published before the withdrawal').toBe('already published')
    expect(result.kind, 'a published write is never rewritten as rejected or zero-change').toBe('committed')
    expect(result.kind === 'committed' ? result.newRevision : '').toBe(publishedVersion)
  } finally {
    release.resolve()
    lease.dispose()
  }
}, 60_000)

it('P2: a withdrawal after the controlled write entered the provider and waits on its lock', async () => {
  const w = await world()
  const base = await w.files.read('memory.md', w.useA)
  const before = await w.info()
  const lease = operationLease(w)
  const fs = providerOf(w)
  const prior = fs.internals.inspectTemp
  const holderEntered = Promise.withResolvers<void>()
  const holderRelease = Promise.withResolvers<void>()
  const holderController = new AbortController()
  const controlledEntered = Promise.withResolvers<void>()
  const realWriteText = fs.writeText.bind(fs)
  let controlledCalls = 0
  vi.spyOn(fs, 'writeText').mockImplementation(async (...args: Parameters<typeof realWriteText>) => {
    // Only the controlled operation's own call counts: the holder's write is a different caller.
    if (args[1] === 'controlled staging') {
      controlledCalls += 1
      controlledEntered.resolve()
    }
    return await realWriteText(...args)
  })
  let calls = 0
  fs.internals.inspectTemp = async paths => {
    await prior?.(paths)
    calls += 1
    if (calls === 1) {
      holderEntered.resolve()
      await holderRelease.promise
    }
  }
  try {
    // The holder owns the provider lock first; it never publishes because we abort it.
    const holder = fs.writeText(w.target, 'holder content', undefined, holderController.signal)
      .then(() => 'committed' as const, () => 'rejected' as const)
    await holderEntered.promise
    const writing = w.files.commit({ filePath: 'memory.md', baseRevision: base.revision,
      content: 'controlled staging' }, lease.owner)
    // The controlled write really reached the provider and is now waiting on its lock.
    await controlledEntered.promise
    const suspension = w.boot.ctx.agentTeam.suspendMember({ requestId: requestId('i4-lock'), memberId: lease.owner.binding.memberId })
    await lease.abortedByActualCommit
    holderController.abort('the test-owned holder ends')
    holderRelease.resolve()
    const result = await writing
    const holderOutcome = await holder
    await suspension
    console.log('P2', JSON.stringify({ controlledCalls, holderOutcome, outcome: result.kind, inspectCalls: calls,
      bytes: await w.bytes(), version: String((await w.info())?.version), baseVersion: String(before?.version) }))
    expect(controlledCalls, 'the controlled write really entered the provider').toBe(1)
    expect(holderOutcome, 'the holder never published').toBe('rejected')
    expect(result.kind, 'a withdrawn owner writes nothing after waiting on the lock').toBe('rejected')
    expect(await w.bytes()).toBe('base')
    expect(String((await w.info())?.version)).toBe(String(before?.version))
  } finally {
    holderRelease.resolve()
    lease.dispose()
    delete fs.internals.inspectTemp
  }
}, 60_000)

it('P2 control: the same lock window publishes when the owner stays current', async () => {
  const w = await world()
  const base = await w.files.read('memory.md', w.useA)
  const lease = operationLease(w)
  const fs = providerOf(w)
  const prior = fs.internals.inspectTemp
  const holderEntered = Promise.withResolvers<void>()
  const holderRelease = Promise.withResolvers<void>()
  const holderController = new AbortController()
  let calls = 0
  fs.internals.inspectTemp = async paths => {
    await prior?.(paths)
    calls += 1
    if (calls === 1) {
      holderEntered.resolve()
      await holderRelease.promise
    }
  }
  try {
    const controlledEntered = Promise.withResolvers<void>()
    const realWriteText = fs.writeText.bind(fs)
    let controlledCalls = 0
    vi.spyOn(fs, 'writeText').mockImplementation(async (...args: Parameters<typeof realWriteText>) => {
      // Same rule as the reject cell: only the controlled write's own call counts.
      if (args[1] === 'legal staging') { controlledCalls += 1; controlledEntered.resolve() }
      return await realWriteText(...args)
    })
    const holder = fs.writeText(w.target, 'holder content', undefined, holderController.signal)
      .then(() => 'committed' as const, () => 'rejected' as const)
    await holderEntered.promise
    const writing = w.files.commit({ filePath: 'memory.md', baseRevision: base.revision,
      content: 'legal staging' }, lease.owner)
    await controlledEntered.promise
    expect(controlledCalls, 'the call that entered the provider is the controlled one, not the holder').toBe(1)
    holderController.abort('the test-owned holder ends')
    holderRelease.resolve()
    const result = await writing
    console.log('P2c', JSON.stringify({ outcome: result.kind, calls, bytes: await w.bytes() }))
    expect(await holder).toBe('rejected')
    expect(result.kind, 'the current owner publishes after the holder leaves').toBe('committed')
    expect(await w.bytes()).toBe('legal staging')
  } finally {
    holderRelease.resolve()
    lease.dispose()
    delete fs.internals.inspectTemp
  }
}, 60_000)

it('P4: another Member withdrawal leaves this lease and its reads intact', async () => {
  const w = await world()
  const lease = operationLease(w)
  try {
    const team = w.boot.ctx.agentTeam
    const before = await w.files.read('memory.md', lease.owner)
    expect(before.revision.kind, 'the captured owner reads before anything moves').toBe('present')

    // A real second Member, suspended for real: its withdrawal must not reach this lease.
    await team.addMember({ requestId: requestId('i4-second'), workspaceId: w.boot.workspaceId,
      handle: 'second-owner', description: '', presetId: 'team-member', projectRefs: [] })
    const second = team.members().find(member => member.member.handle === 'second-owner')
    expect(second, 'the second Member exists').toBeDefined()
    await team.suspendMember({ requestId: requestId('i4-second-suspend'), memberId: second!.member.memberId })

    const ledger = team['ledger'] as { getMember(id: string): { state: string } | undefined }
    console.log('P4', JSON.stringify({ secondState: ledger.getMember(second!.member.memberId)?.state,
      thisLeaseAborted: lease.owner.signal.aborted }))
    expect(ledger.getMember(second!.member.memberId)?.state, 'the second Member really was suspended')
      .toBe('suspended')
    expect(lease.owner.signal.aborted, "another Member's withdrawal does not abort this lease").toBe(false)

    // The captured owner still executes: a real read comes back with the same version.
    const after = await w.files.read('memory.md', lease.owner)
    expect(after.revision.kind, 'the captured owner still reads after the other withdrawal').toBe('present')
    expect(String(after.revision.kind === 'present' ? after.revision.version : ''))
      .toBe(String(before.revision.kind === 'present' ? before.revision.version : ''))
  } finally {
    lease.dispose()
  }
}, 60_000)
