import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { FsInfo, FsTarget } from '@deepseek-ai/dsh-fs'
import { bootMemberHarness, requestId, ScriptedAdapter } from './member-boot.ts'
import type { MemberBootResult } from './member-boot.ts'
import { MemberMemoryFiles } from '../../src/memory/member-memory-files.ts'
import type { MemoryFileOwner } from '../../src/memory/member-memory-files.ts'

export interface MemoryFilesWorld {
  readonly boot: MemberBootResult
  readonly files: MemberMemoryFiles
  readonly canonicalRoot: string
  readonly copiesRoot: string
  readonly target: FsTarget
  readonly valid: { a: boolean; b: boolean }
  readonly useA: MemoryFileOwner
  readonly useB: MemoryFileOwner
  bytes(): Promise<string | undefined>
  info(): Promise<FsInfo | undefined>
  dispose(): Promise<void>
}

export async function memoryFilesWorld(): Promise<MemoryFilesWorld> {
  const boot = await bootMemberHarness(new ScriptedAdapter(), 'jsonl', undefined, false, 'sqlite')
  const extra: Array<() => Promise<void>> = []
  try {
    await boot.ctx.plugin(FsLocal, { cwd: boot.root })
    const canonicalRoot = join(boot.root, 'canonical')
    const copiesRoot = join(boot.root, 'copies')
    await mkdir(join(canonicalRoot, 'notes'), { recursive: true })
    const fs = boot.ctx.fs
    const target = await fs.resolve(join(canonicalRoot, 'memory.md'))
    await fs.writeText(target, 'base')
    const added = await boot.ctx.agentTeam.addMember({ requestId: requestId('memory-files-add'),
      workspaceId: boot.workspaceId, handle: 'memory-files', description: '', presetId: 'team-member', projectRefs: [] })
    const binding = boot.ctx.agentTeam['ledger']!.executionBindingOf(added.status.member.memberId, boot.workspaceId)!
    const agentA = boot.ctx.agents.get(binding.currentSessionId)!
    const handleB = await boot.ctx.agents.create({ sessionId: SessionId('session:memory-files-b') })
    extra.push(() => handleB.dispose())
    const valid = { a: true, b: true }
    const useA: MemoryFileOwner = {
      agent: agentA,
      binding,
      signal: new AbortController().signal,
      assertCurrent() {
        agentA.ctx.fiber.assertActive()
        if (!valid.a) throw new Error('the origin lease was withdrawn')
      },
    }
    const useB: MemoryFileOwner = {
      agent: handleB.agent,
      binding: { ...binding, currentSessionId: handleB.agent.session.id },
      signal: new AbortController().signal,
      assertCurrent() {
        handleB.agent.ctx.fiber.assertActive()
        if (!valid.b) throw new Error('the origin lease was withdrawn')
      },
    }
    const files = new MemberMemoryFiles(fs, { canonicalRoot, copiesRoot })
    extra.push(() => files.dispose())
    return {
      boot, files, canonicalRoot, copiesRoot, target, valid, useA, useB,
      bytes: async () => (await fs.stat(target)) === undefined ? undefined : fs.readText(target),
      info: async () => fs.stat(target),
      dispose: async () => {
        for (const dispose of extra.splice(0).reverse()) await dispose()
        await boot.dispose()
      },
    }
  } catch (error) {
    for (const dispose of extra.splice(0).reverse()) await dispose()
    await boot.dispose()
    throw error
  }
}
