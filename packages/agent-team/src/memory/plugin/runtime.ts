import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import type { FileSystem } from '@deepseek-ai/dsh-fs'
import { installPrivateMemoryWriteProtection } from '../../private-memory-write-protection.ts'
import { MemberMemoryFiles } from '../member-memory-files.ts'
import type { MemoryFileOwner } from '../member-memory-files.ts'
import type { AgentTeamMemberId } from '../../types/entities.ts'
import type {
  TeamMemoryCaller,
  TeamMemoryInstallation,
  TeamMemoryQualificationPort,
  TeamMemoryRequest,
  TeamMemoryResult,
  TeamMemoryRuntime,
  TeamMemoryTarget,
} from './interface.ts'

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function rejected(reason: string): TeamMemoryResult {
  return { kind: 'rejected', reason }
}

function sameCapture(captured: TeamMemoryTarget, current: TeamMemoryTarget): boolean {
  return captured.memberId === current.memberId
    && captured.binding.workspaceId === current.binding.workspaceId
    && captured.binding.currentSessionId === current.binding.currentSessionId
    && captured.binding.generation === current.binding.generation
}

interface MemberState {
  readonly files: MemberMemoryFiles
  readonly canonicalRoot: string
  readonly copiesRoot: string
}

class Installation implements TeamMemoryInstallation {
  readonly memberId: AgentTeamMemberId
  readonly target: TeamMemoryTarget
  readonly cancelled: AbortSignal
  readonly #controller: AbortController
  readonly #stop: () => Promise<void>
  #stopped: Promise<void> | undefined

  constructor(target: TeamMemoryTarget, stop: () => Promise<void>) {
    this.memberId = target.memberId
    this.target = target
    this.#controller = new AbortController()
    this.cancelled = this.#controller.signal
    this.#stop = stop
  }

  cancel(): void {
    this.#controller.abort()
  }

  release(): Promise<void> {
    this.cancel()
    this.#stopped ??= this.#stop()
    return this.#stopped
  }
}

export class TeamMemoryRuntimeImplementation implements TeamMemoryRuntime {
  readonly #ctx: Context | undefined
  readonly #port: TeamMemoryQualificationPort | undefined
  readonly #members = new Map<string, MemberState>()
  readonly #installations = new Map<Agent, Installation>()
  readonly #released = new WeakSet<Agent>()
  #closed = false

  constructor(ctx: Context | undefined, port: TeamMemoryQualificationPort | undefined) {
    this.#ctx = ctx
    this.#port = port
  }

  #fsNow(): FileSystem {
    const fs = this.#ctx?.get('fs') as FileSystem | undefined
    if (fs === undefined) throw new Error('this memory plugin has no FileSystem in its context')
    return fs
  }

  async install(agent: Agent): Promise<TeamMemoryInstallation> {
    if (this.#closed) throw new Error('this memory plugin is closed')
    if (this.#released.has(agent)) throw new Error('this Agent was released from the memory plugin')
    const target = this.#capture(agent)
    const existing = this.#installations.get(agent)
    if (existing !== undefined) {
      existing.target.assertCurrent()
      if (!sameCapture(existing.target, target)) {
        throw new Error('the captured origin of this installation is no longer current')
      }
      return existing
    }
    this.#stateFor(target)
    const rules = {
      canonicalRoot: target.canonicalRoot,
      currentDirectory: target.currentDirectory,
      shellHome: target.shellHome,
      submissionTool: target.submissionTool,
    }
    agent.ctx.effect(() => installPrivateMemoryWriteProtection(agent, rules))
    agent.ctx.effect(() => () => this.release(agent))
    const installation = new Installation(target, () => this.#stopAgent(agent))
    this.#installations.set(agent, installation)
    return installation
  }

  async execute(caller: TeamMemoryCaller, request: TeamMemoryRequest): Promise<TeamMemoryResult> {
    if (this.#closed) return rejected('this memory plugin is closed')
    const installation = this.#installations.get(caller.agent)
    if (installation === undefined) return rejected('this Agent has no active memory installation')
    if (installation.cancelled.aborted) return rejected('this Agent installation was released')
    let current: TeamMemoryTarget
    try {
      current = this.#capture(caller.agent)
    } catch (error) {
      return rejected(describe(error))
    }
    if (!sameCapture(installation.target, current)) {
      return rejected('the captured origin of this installation is no longer current')
    }
    const target = installation.target
    let state: MemberState
    try {
      state = this.#stateFor(target)
    } catch (error) {
      return rejected(describe(error))
    }
    const owner: MemoryFileOwner = {
      agent: caller.agent,
      binding: target.binding,
      signal: AbortSignal.any([caller.signal, installation.cancelled, target.revoked]),
      assertCurrent: () => target.assertCurrent(),
    }
    try {
      switch (request.action) {
        case 'read': {
          const read = await state.files.read(request.filePath, owner)
          return read.content === undefined
            ? { kind: 'read', filePath: read.filePath, revision: read.revision }
            : { kind: 'read', filePath: read.filePath, revision: read.revision, content: read.content }
        }
        case 'commit':
          return await state.files.commit(
            { filePath: request.filePath, baseRevision: request.baseRevision, content: request.content },
            owner,
          )
        case 'checkout': {
          const copy = await state.files.checkout(request.filePath, owner)
          return {
            kind: 'checked-out',
            filePath: copy.filePath,
            copyRef: copy.copyRef,
            copyPath: copy.copyPath,
            baseRevision: copy.baseRevision,
          }
        }
        case 'publish':
          return await state.files.publish(request.copyRef, owner)
      }
    } catch (error) {
      return rejected(describe(error))
    }
  }

  async release(agent: Agent): Promise<void> {
    const installation = this.#installations.get(agent)
    if (installation === undefined) return
    await installation.release()
  }

  async close(): Promise<void> {
    this.#closed = true
    const installations = [...this.#installations.values()]
    this.#installations.clear()
    for (const installation of installations) installation.cancel()
    const states = [...this.#members.values()]
    this.#members.clear()
    await Promise.all(installations.map(installation => installation.release()))
    await Promise.all(states.map(state => state.files.dispose()))
  }

  async #stopAgent(agent: Agent): Promise<void> {
    this.#released.add(agent)
    this.#installations.delete(agent)
    const states = [...this.#members.values()]
    await Promise.all(states.map(state => state.files.release(agent)))
  }

  #capture(agent: Agent): TeamMemoryTarget {
    this.#fsNow()
    if (this.#port === undefined) throw new Error('this memory plugin has no qualification port')
    const target = this.#port.qualify(agent)
    if (target === undefined) throw new Error('this Agent is not qualified for private memory')
    return target
  }

  #stateFor(target: TeamMemoryTarget): MemberState {
    const fs = this.#fsNow()
    const key = String(target.memberId)
    const existing = this.#members.get(key)
    if (existing !== undefined) {
      if (existing.canonicalRoot !== target.canonicalRoot || existing.copiesRoot !== target.copiesRoot) {
        throw new Error(`member '${key}' memory roots changed after this plugin captured them`)
      }
      return existing
    }
    const created: MemberState = {
      files: new MemberMemoryFiles(fs, { canonicalRoot: target.canonicalRoot, copiesRoot: target.copiesRoot }),
      canonicalRoot: target.canonicalRoot,
      copiesRoot: target.copiesRoot,
    }
    this.#members.set(key, created)
    return created
  }
}
