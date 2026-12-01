/**
 * Card ③ test world for the memory sub-plugin (`memory-subplugin/interface@v1.0`).
 *
 * Real `FsLocal`, a Member created through the public `addMember`, and a test-owned qualification
 * port stub. The stub runtime is constructed directly and published under the test-only service
 * name `agentTeamMemoryTestWorld`: the product name belongs to the Host's own assembly (card ⑦),
 * so a second provider of it is a registration collision rather than a second assembly.
 *
 * The plugin-side types below mirror §2 of the frozen interface because
 * `src/memory/plugin/interface.ts` belongs to card ① and does not exist yet. When card ① lands,
 * replace the mirror with `import type` from that file — do not let two declarations drift.
 * Results and revisions are never mirrored: they come from the frozen `src/types/memory.ts`.
 */
import { mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import { SessionId } from '@deepseek-ai/dsh-session'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { FsInfo, FsTarget } from '@deepseek-ai/dsh-fs'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { bootMemberHarness, requestId, ScriptedAdapter } from './member-boot.ts'
import type { MemberBootResult } from './member-boot.ts'
import { installPrivateMemoryWriteProtection } from '../../src/private-memory-write-protection.ts'
import { TeamMemoryRuntimeImplementation } from '../../src/memory/plugin/runtime.ts'
import type { AgentTeamWorkspaceExecutionBinding } from '../../src/types.ts'
import type { AgentTeamMemberId } from '../../src/types/entities.ts'
import type {
  AgentTeamMemoryCommitResult as MemoryFileOutcome,
  AgentTeamMemoryFileRevision as MemoryFileRevision,
} from '../../src/types/memory.ts'

export type { MemoryFileOutcome, MemoryFileRevision }

// ---- mirror of interface@v1.0 §2 (see the header note) -------------------------------------

export interface TeamMemoryTarget {
  readonly memberId: AgentTeamMemberId
  readonly binding: AgentTeamWorkspaceExecutionBinding
  readonly canonicalRoot: string
  readonly copiesRoot: string
  /** A switchable function, not a constant: P4's held window and 37's target recognition both read it. */
  currentDirectory: () => string
  readonly shellHome: string
  /** Deliberately not the product name, so a hardcoded product name in a refusal shows up. */
  readonly submissionTool: string
  assertCurrent(): void
  readonly revoked: AbortSignal
}

export interface TeamMemoryQualificationPort {
  qualify(agent: Agent): TeamMemoryTarget | undefined
}

export interface TeamMemoryInstallation {
  readonly memberId: AgentTeamMemberId
  /** Aborts synchronously before `release()`'s first await, so the moment is observable. */
  readonly cancelled: AbortSignal
  release(): Promise<void>
}

export interface TeamMemoryCaller {
  readonly agent: Agent
  readonly signal: AbortSignal
}

export type TeamMemoryRequest =
  | { readonly action: 'read'; readonly filePath: string }
  | { readonly action: 'commit'; readonly filePath: string; readonly baseRevision: MemoryFileRevision; readonly content: string }
  | { readonly action: 'checkout'; readonly filePath: string }
  | { readonly action: 'publish'; readonly copyRef: string }

export type TeamMemoryResult =
  | { readonly kind: 'read'; readonly filePath: string; readonly revision: MemoryFileRevision; readonly content?: string }
  | { readonly kind: 'checked-out'; readonly filePath: string; readonly copyRef: string; readonly copyPath: string; readonly baseRevision: MemoryFileRevision }
  | MemoryFileOutcome

export interface TeamMemoryRuntime {
  install(agent: Agent): Promise<TeamMemoryInstallation>
  execute(caller: TeamMemoryCaller, request: TeamMemoryRequest): Promise<TeamMemoryResult>
  release(agent: Agent): Promise<void>
  close(): Promise<void>
}

// ---- the world -----------------------------------------------------------------------------

/** A real staging hold: the provider wrote its temp file and has not published yet. */
export interface PublicationHold {
  /** Resolves once a write really reached the provider's pre-publication await. */
  readonly entered: Promise<void>
  /** Resolves with the bytes the provider staged, for the cell's own accounting. */
  readonly staged: () => string | undefined
  release(): void
  restore(): Promise<void>
}

interface Qualifier {
  valid: boolean
  readonly controller: AbortController
}

/** Not the product name: a refusal that hardcodes `team_memory` must show up as a difference. */
const SUBMISSION_TOOL = 'team_memory_test'

export interface MemoryPluginWorld {
  readonly boot: MemberBootResult
  readonly memberId: AgentTeamMemberId
  readonly canonicalRoot: string
  /** The Member's origin execution Agent: the one the public `addMember` created. */
  readonly agentA: Agent
  /** A second Agent of the same Member — same private namespace, its own operation and copies. */
  readonly agentB: Agent
  /** An ordinary Agent the port refuses: same boot, never qualified. */
  readonly agentOut: Agent
  /** Construct the stub runtime and publish it under `stubServiceName`; never the product name. */
  runtime(): Promise<TeamMemoryRuntime>
  /** The test-only service name the stub runtime is published under. */
  readonly stubServiceName: string
  caller(agent: Agent, signal?: AbortSignal): TeamMemoryCaller
  /** The caller's own signal — never the revocation one: `withdraw` aborts only `target.revoked`. */
  readonly signalOf: (agent: Agent) => AbortSignal
  /** Form A: the caller cancels itself, which the provider refuses without any plugin forwarding. */
  cancelCaller(agent: Agent): void
  canonicalBytes(filePath: string): Promise<string | undefined>
  canonicalVersion(filePath: string): Promise<string>
  info(filePath: string): Promise<FsInfo | undefined>
  /** The Member's single staging namespace; every Agent of the Member shares it (S3/S4). */
  readonly copiesRoot: string
  /** One entry per staged copy directory, sorted — the observable a release must shrink by exactly its own. */
  copyDirectories(): Promise<string[]>
  /** The content of every staged copy, sorted: attribution without trusting a directory name. */
  copyContents(): Promise<string[]>
  /** Host-side withdrawal of one exact Agent: its `revoked` aborts and `assertCurrent` throws. */
  withdraw(agent: Agent): void
  /** Bump the Session generation the port reports; a captured older generation stops passing `assertCurrent`. */
  bumpGeneration(agent: Agent): void
  /** Switch what `currentDirectory()` answers, for target recognition and the held window. */
  setCurrentDirectory(path: string): void
  /**
   * Switch the ADDRESS the qualification port answers for every Agent from now on (#104 cell ②).
   *
   * The port is test-owned, so this is the only way to make the same Agent qualify to a second
   * address: `runtime.execute` compares the capture it took at `install` against a fresh one, and
   * `sameCapture` includes `binding.workspaceId`. Passing `undefined` restores the origin address.
   *
   * WHICH AXIS. This switches the **address axis** (`binding.workspaceId`), not the session axis:
   * `agentA`/`agentB` differ by `binding.currentSessionId` and stay one address, which is why #104
   * cell ⑦ (note vs index) can keep using them while cell ② has to switch the qualified address.
   * NOTE for later cards: the address axis is now switchable — anything that assumes `qualify()`
   * always answers the boot Workspace must leave it alone (the default `undefined` does that).
   */
  setQualifiedAddress(workspaceId: AgentTeamWorkspaceExecutionBinding['workspaceId'] | undefined): void
  /**
   * Make `processPathFromHostPath` answer `undefined` for exactly `hostPath`, delegating every other
   * path to the real `FsLocal`. A real provider maps an absolute host path identically, so this is the
   * only way to reach the plugin's "cannot map this root" branch; returns the restore function.
   */
  unmapHostPath(hostPath: string): () => void
  /** True when `path` resolves inside the Member's canonical root. */
  isInsideCanonical(path: string): boolean
  /** Install issue-37's protection on this exact Agent; returns the disposer the activation resource would hold. */
  installProtection(agent: Agent): () => void
  /** Issue-37's own decision for an ordinary write to `filePath`, without the declaration gate in the way. */
  writeDecision(agent: Agent, filePath: string): Promise<'deny' | 'allow'>
  /** Hold the next write at the provider's pre-publication checkpoint. */
  holdPublication(): Promise<PublicationHold>
  /** Hold the next write *after* the provider really published it, before the result returns. */
  holdAfterPublication(): Promise<PublicationHold>
  dispose(): Promise<void>
}


/**
 * The one service name this world owns. Never the product name: the Host provides
 * `agentTeamMemory` in its own scope, so a second provider of that name is a
 * registration collision, not a second assembly.
 */
export const TEST_WORLD_SERVICE = 'agentTeamMemoryTestWorld'

async function mountPlugin(ctx: Context, port: TeamMemoryQualificationPort): Promise<TeamMemoryRuntime> {
  const runtime = new TeamMemoryRuntimeImplementation(ctx, port)
  ;(ctx as unknown as { provide(name: string, value: unknown): void }).provide(TEST_WORLD_SERVICE, runtime)
  return runtime
}

export async function memoryPluginWorld(options: {
  readonly mountFs?: boolean
  /** Replace the Host-derived canonical root the port hands the plugin, to drive P8's unmappable target. */
  readonly canonicalRootOverride?: string
} = {}): Promise<MemoryPluginWorld> {
  const boot = await bootMemberHarness(new ScriptedAdapter(), 'jsonl', undefined, false, 'sqlite')
  const extra: Array<() => Promise<void> | void> = []
  const qualifiers = new Map<Agent, Qualifier>()
  const signals = new Map<Agent, AbortSignal>()
  const callerControllers = new Map<Agent, AbortController>()
  const generations = new Map<Agent, number>()
  let currentDirectory = boot.root
  // #104 cell ②: `undefined` means "the origin address", which is what every earlier card assumes.
  let qualifiedAddress: AgentTeamWorkspaceExecutionBinding['workspaceId'] | undefined
  let restored = false
  const restoreProvider = async (): Promise<void> => {
    if (restored) return
    restored = true
    // A world built without a FileSystem has nothing to restore.
    const provider = boot.ctx.fs as unknown as { internals?: { inspectTemp?: unknown } } | undefined
    if (provider?.internals !== undefined) delete provider.internals.inspectTemp
  }
  try {
    if (options.mountFs !== false) await boot.ctx.plugin(FsLocal, { cwd: boot.root })
    const team = boot.ctx.agentTeam
    const added = await team.addMember({
      requestId: requestId('memory-plugin-add'), workspaceId: boot.workspaceId,
      handle: 'memory-plugin', description: '', presetId: 'team-member', projectRefs: [],
    })
    const memberId = added.status.member.memberId
    const member = team['ledger']!.getMember(memberId)!
    const canonicalRoot = member.privateMemoryPath
    const fs = boot.ctx.fs
    // Without a FileSystem there is nothing to seed and no canonical file to read back.
    if (options.mountFs !== false) {
      await mkdir(join(canonicalRoot, 'notes'), { recursive: true })
      const target = await fs.resolve(join(canonicalRoot, 'memory.md'))
      await fs.writeText(target, 'before')
    }

    const binding = team['ledger']!.executionBindingOf(memberId, boot.workspaceId)!
    const agentA = boot.ctx.agents.get(binding.currentSessionId)!
    const handleB = await boot.ctx.agents.create({ sessionId: SessionId('session:memory-plugin-b') })
    extra.push(() => handleB.dispose())
    const handleOut = await boot.ctx.agents.create({ sessionId: SessionId('session:memory-plugin-out') })
    extra.push(() => handleOut.dispose())

    const stagingRoot = join(boot.root, 'memory-copies')
    // Two independent signals per Agent, because they answer two different questions: `signals` is what
    // the caller brings (its own cancellation), `qualifiers`' controller is the port revoking the captured
    // origin. A world that hands the caller the revocation signal cannot tell "the plugin forwarded the
    // withdrawal" from "the caller's own signal was aborted", so the plugin's wiring is invisible to it.
    for (const agent of [agentA, handleB.agent]) {
      qualifiers.set(agent, { valid: true, controller: new AbortController() })
      const callerController = new AbortController()
      callerControllers.set(agent, callerController)
      signals.set(agent, callerController.signal)
    }
    await mkdir(stagingRoot, { recursive: true })

    const qualifiedRoot = options.canonicalRootOverride ?? canonicalRoot
    const generationOf = (agent: Agent): number => generations.get(agent) ?? binding.generation
    const bindingOf = (agent: Agent): AgentTeamWorkspaceExecutionBinding => {
      // #104 cell ②: the port answers whatever address the switch names, so one Agent can be
      // qualified to a second address and the capture comparison has something to disagree about.
      const address = qualifiedAddress === undefined ? binding.workspaceId : qualifiedAddress
      return agent === agentA
        ? { ...binding, workspaceId: address, generation: generationOf(agent) }
        : { ...binding, workspaceId: address, currentSessionId: agent.session.id, generation: generationOf(agent) }
    }

    const targetOf = (agent: Agent): TeamMemoryTarget | undefined => {
      const qualifier = qualifiers.get(agent)
      if (qualifier === undefined) return undefined
      const capturedGeneration = generationOf(agent)
      return {
        memberId,
        binding: bindingOf(agent),
        canonicalRoot: qualifiedRoot,
        copiesRoot: stagingRoot,
        currentDirectory: () => currentDirectory,
        shellHome: boot.root,
        submissionTool: SUBMISSION_TOOL,
        assertCurrent() {
          agent.ctx.fiber.assertActive()
          if (!qualifier.valid) throw new Error('the captured owner changed')
          if (generationOf(agent) !== capturedGeneration) throw new Error('the captured binding generation changed')
        },
        revoked: qualifier.controller.signal,
      }
    }

    const port: TeamMemoryQualificationPort = { qualify: agent => targetOf(agent) }

    const canonicalTarget = async (filePath: string): Promise<FsTarget> => fs.resolve(join(canonicalRoot, filePath))
    let mounted: Promise<TeamMemoryRuntime> | undefined

    return {
      boot, memberId, canonicalRoot, agentA, agentB: handleB.agent, agentOut: handleOut.agent,
      runtime: () => {
        mounted ??= mountPlugin(boot.ctx, port)
        return mounted
      },
      stubServiceName: TEST_WORLD_SERVICE,
      caller: (agent, signal) => ({ agent, signal: signal ?? signals.get(agent) ?? new AbortController().signal }),
      signalOf: agent => signals.get(agent) ?? new AbortController().signal,
      cancelCaller: agent => { callerControllers.get(agent)?.abort(new Error('the caller cancelled')) },
      canonicalBytes: async filePath => {
        const fileTarget = await canonicalTarget(filePath)
        return (await fs.stat(fileTarget)) === undefined ? undefined : fs.readText(fileTarget)
      },
      canonicalVersion: async filePath => {
        const info = await fs.stat(await canonicalTarget(filePath))
        return info === undefined ? 'absent' : String(info.version)
      },
      info: async filePath => fs.stat(await canonicalTarget(filePath)),
      copiesRoot: stagingRoot,
      copyDirectories: async () => {
        try {
          return (await readdir(stagingRoot)).sort()
        } catch (error) {
          if ((error as { code?: string }).code === 'ENOENT') return []
          throw error
        }
      },
      copyContents: async () => {
        const directories = await (async () => {
          try {
            return (await readdir(stagingRoot)).sort()
          } catch (error) {
            if ((error as { code?: string }).code === 'ENOENT') return []
            throw error
          }
        })()
        const { readFile } = await import('node:fs/promises')
        const contents: string[] = []
        for (const directory of directories) {
          try {
            contents.push(await readFile(join(stagingRoot, directory, 'content'), 'utf8'))
          } catch (error) {
            if ((error as { code?: string }).code === 'ENOENT') continue
            throw error
          }
        }
        return contents.sort()
      },
      withdraw: agent => {
        const qualifier = qualifiers.get(agent)
        if (qualifier === undefined) return
        qualifier.valid = false
        qualifier.controller.abort(new Error('the captured owner changed'))
      },
      bumpGeneration: agent => {
        generations.set(agent, generationOf(agent) + 1)
      },
      setCurrentDirectory: path => {
        currentDirectory = path
      },
      setQualifiedAddress: workspaceId => {
        qualifiedAddress = workspaceId
      },
      unmapHostPath: hostPath => {
        const provider = fs as unknown as { processPathFromHostPath: (value: string) => string | undefined }
        const prior = provider.processPathFromHostPath.bind(provider)
        provider.processPathFromHostPath = (value: string) => value === hostPath ? undefined : prior(value)
        return () => {
          provider.processPathFromHostPath = prior
        }
      },
      isInsideCanonical: path => {
        const inside = (root: string): boolean => path === root || path.startsWith(`${root}/`)
        return inside(canonicalRoot) || inside(qualifiedRoot)
      },
      installProtection: agent => installPrivateMemoryWriteProtection(agent, {
        canonicalRoot,
        currentDirectory: () => currentDirectory,
        shellHome: boot.root,
        submissionTool: SUBMISSION_TOOL,
      }),
      writeDecision: async (agent, filePath) => {
        // A full execution shape: the waterfall's own type demands the registry identity fields.
        const callId = ToolCallId(`call:decision:${filePath}`)
        const execution = {
          callId, rootCallId: callId, token: {}, name: 'write',
          arguments: { file_path: join(canonicalRoot, filePath), content: 'direct' },
          agent, signal: new AbortController().signal,
        } as unknown as ToolExecution
        const decision = await agent.ctx.waterfall('tools/pre-execute', execution,
          async () => ({ kind: 'allow' as const })) as { kind?: string } | undefined
        return decision?.kind === 'deny' ? 'deny' : 'allow'
      },
      holdPublication: async () => {
        const provider = fs as unknown as { internals: { inspectTemp?: (paths: { tempPath: string }) => Promise<void> } }
        const prior = provider.internals.inspectTemp
        const entered = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        let staged: string | undefined
        const { readFile } = await import('node:fs/promises')
        provider.internals.inspectTemp = async paths => {
          await prior?.(paths)
          staged = await readFile(paths.tempPath, 'utf8')
          entered.resolve()
          await release.promise
        }
        restored = false
        return {
          entered: entered.promise,
          staged: () => staged,
          release: () => release.resolve(),
          restore: restoreProvider,
        }
      },
      holdAfterPublication: async () => {
        const provider = fs as unknown as {
          writeText: (target: FsTarget, content: string, options?: unknown) => Promise<unknown>
        }
        const prior = provider.writeText.bind(provider)
        const entered = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        let published: string | undefined
        provider.writeText = async (target, content, writeOptions) => {
          const outcome = await prior(target, content, writeOptions)
          published = await fs.readText(target)
          entered.resolve()
          await release.promise
          return outcome
        }
        restored = false
        return {
          entered: entered.promise,
          staged: () => published,
          release: () => release.resolve(),
          restore: async () => {
            if (restored) return
            restored = true
            provider.writeText = prior
          },
        }
      },
      dispose: async () => {
        await restoreProvider()
        for (const dispose of extra.splice(0).reverse()) await dispose()
        await rm(stagingRoot, { recursive: true, force: true })
        await boot.dispose()
      },
    }
  } catch (error) {
    await restoreProvider()
    for (const dispose of extra.splice(0).reverse()) await dispose()
    await boot.dispose()
    throw error
  }
}
