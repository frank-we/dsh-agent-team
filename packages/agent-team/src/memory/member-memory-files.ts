import { randomUUID } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { isAbsolute, join, normalize, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { FsError, FsVersion } from '@deepseek-ai/dsh-fs'
import type { FileSystem, FsTarget } from '@deepseek-ai/dsh-fs'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AgentTeamWorkspaceExecutionBinding } from '../types.ts'
import type {
  AgentTeamMemoryCommitResult as MemoryFileOutcome,
  AgentTeamMemoryFileRevision as MemoryFileRevision,
} from '../types/memory.ts'

export type { MemoryFileOutcome, MemoryFileRevision }

export interface MemoryFileOwner {
  readonly agent: Agent
  readonly binding: AgentTeamWorkspaceExecutionBinding
  readonly signal: AbortSignal
  assertCurrent(): void
}

export interface MemoryFileRead {
  readonly filePath: string
  readonly revision: MemoryFileRevision
  readonly content: string | undefined
}

export interface MemoryWorkingCopy {
  readonly copyRef: string
  readonly filePath: string
  readonly copyPath: string
  readonly baseRevision: MemoryFileRevision
}

interface WorkingCopyRecord {
  readonly copyRef: string
  readonly agent: Agent
  readonly binding: AgentTeamWorkspaceExecutionBinding
  readonly filePath: string
  readonly baseRevision: MemoryFileRevision
  readonly copyPath: string
  readonly copyTarget: FsTarget
  readonly directory: string
}

interface Roots {
  readonly canonical: FsTarget
  readonly copies: FsTarget
}

class MemoryOperationRevoked extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'MemoryOperationRevoked'
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function normalizeFilePath(filePath: string): string {
  if (filePath.trim().length === 0) throw new Error('a memory file path must not be empty')
  if (isAbsolute(filePath)) throw new Error(`memory file path '${filePath}' must be relative to the canonical root`)
  const normalized = normalize(filePath).split(sep).join('/')
  if (normalized === 'memory.md') return normalized
  const segments = normalized.split('/')
  if (segments[0] !== 'notes' || segments.length < 2
    || segments.some(segment => segment.length === 0 || segment === '.' || segment === '..')) {
    throw new Error(`memory file path '${filePath}' is neither memory.md nor a notes descendant`)
  }
  return normalized
}

function revisionOf(info: { readonly version: unknown } | undefined): MemoryFileRevision {
  return info === undefined ? { kind: 'absent' } : { kind: 'present', version: String(info.version) }
}

export class MemberMemoryFiles {
  readonly #fs: FileSystem
  readonly #canonicalRoot: string
  readonly #copiesRoot: string
  readonly #copies = new Map<string, WorkingCopyRecord>()
  readonly #owned = new Map<string, Agent>()
  readonly #released = new WeakSet<Agent>()
  #roots: Promise<Roots> | undefined
  #queue: Promise<unknown> = Promise.resolve()
  #closed = false

  constructor(fs: FileSystem, paths: { readonly canonicalRoot: string; readonly copiesRoot: string }) {
    this.#fs = fs
    this.#canonicalRoot = paths.canonicalRoot
    this.#copiesRoot = paths.copiesRoot
  }

  async read(filePath: string, owner: MemoryFileOwner): Promise<MemoryFileRead> {
    return await this.#serial(async () => {
      this.#fence(owner)
      const target = await this.#fileTarget(filePath, owner)
      const read = await this.#consistentRead(filePath, target, owner)
      this.#fence(owner)
      return { filePath, revision: read.revision, content: read.content }
    })
  }

  async commit(
    request: { readonly filePath: string; readonly baseRevision: MemoryFileRevision; readonly content: string },
    owner: MemoryFileOwner,
  ): Promise<MemoryFileOutcome> {
    return await this.#serial(async () => {
      if (this.#closed) return { kind: 'rejected' as const, reason: 'this memory files module is closed' }
      if (!this.#live(owner)) return { kind: 'rejected' as const, reason: 'the caller is no longer current' }
      let target: FsTarget
      try {
        target = await this.#fileTarget(request.filePath, owner)
      } catch (error) {
        return { kind: 'rejected' as const, reason: describe(error) }
      }
      return await this.#write(target, request.baseRevision, request.content, owner)
    })
  }

  async checkout(filePath: string, owner: MemoryFileOwner): Promise<MemoryWorkingCopy> {
    return await this.#serial(async () => {
      this.#fence(owner)
      const target = await this.#fileTarget(filePath, owner)
      const read = await this.#consistentRead(filePath, target, owner)
      const directory = join(this.#copiesRoot, `copy-${randomUUID()}`)
      const copyPath = join(directory, 'content')
      await this.#step(owner, () => {
        this.#owned.set(directory, owner.agent)
        return mkdir(directory, { recursive: true })
      })
      const copyTarget = await this.#step(owner, () => this.#fs.resolve(copyPath))
      await this.#step(owner, () => this.#fs.writeText(copyTarget, read.content ?? ''))
      this.#fence(owner)
      const copyRef = `copy:${randomUUID()}`
      this.#copies.set(copyRef, { copyRef, agent: owner.agent, binding: owner.binding,
        filePath, baseRevision: read.revision, copyPath, copyTarget, directory })
      return { copyRef, filePath, copyPath, baseRevision: read.revision }
    })
  }

  async publish(copyRef: string, owner: MemoryFileOwner): Promise<MemoryFileOutcome> {
    return await this.#serial(async () => {
      if (this.#closed) return { kind: 'rejected' as const, reason: 'this memory files module is closed' }
      const record = this.#copies.get(copyRef)
      if (record === undefined) return { kind: 'rejected' as const, reason: `unknown working copy '${copyRef}'` }
      if (record.agent !== owner.agent || !isDeepStrictEqual(record.binding, owner.binding)) {
        return { kind: 'rejected' as const, reason: 'this working copy belongs to another origin Agent' }
      }
      if (!this.#live(owner)) return { kind: 'rejected' as const, reason: 'the caller is no longer current' }
      let target: FsTarget
      try {
        target = await this.#fileTarget(record.filePath, owner)
      } catch (error) {
        return { kind: 'rejected' as const, reason: describe(error) }
      }
      if (!this.#usable(copyRef, record, owner)) {
        return { kind: 'rejected' as const, reason: 'the caller is no longer current' }
      }
      let content: string
      try {
        content = await this.#step(owner, () => this.#fs.readText(record.copyTarget, owner.signal))
      } catch (error) {
        if (error instanceof MemoryOperationRevoked) {
          return { kind: 'rejected' as const, reason: error.message }
        }
        if (error instanceof FsError && error.code === 'FS_ABORTED') {
          return { kind: 'rejected' as const, reason: error.message }
        }
        return { kind: 'failed' as const, code: error instanceof FsError ? error.code : 'UNKNOWN',
          effect: 'unknown' as const, reason: describe(error) }
      }
      if (!this.#usable(copyRef, record, owner)) {
        return { kind: 'rejected' as const, reason: 'the caller is no longer current' }
      }
      return await this.#write(target, record.baseRevision, content, owner)
    })
  }

  async release(agent: Agent): Promise<void> {
    this.#released.add(agent)
    for (const [copyRef, record] of this.#copies) {
      if (record.agent === agent) this.#copies.delete(copyRef)
    }
    await this.#queue
    await this.#discard(directory => this.#owned.get(directory) === agent)
  }

  async dispose(): Promise<void> {
    this.#closed = true
    this.#copies.clear()
    await this.#queue
    await this.#discard(() => true)
  }

  async #discard(owned: (directory: string) => boolean): Promise<void> {
    for (const directory of [...this.#owned.keys()]) {
      if (!owned(directory)) continue
      this.#owned.delete(directory)
      await rm(directory, { recursive: true, force: true })
    }
  }

  #fence(owner: MemoryFileOwner): void {
    if (this.#closed) throw new MemoryOperationRevoked('this memory files module is closed')
    if (this.#released.has(owner.agent)) throw new MemoryOperationRevoked('this Agent was released from the memory files module')
    if (owner.signal.aborted) throw new MemoryOperationRevoked('the caller was aborted')
    try {
      owner.assertCurrent()
    } catch (error) {
      throw new MemoryOperationRevoked('the caller is no longer current', { cause: error })
    }
  }

  /**
   * The one way an owner-sensitive effect may start: the permission is read
   * synchronously, the thunk then starts exactly that effect, and a recovered
   * effect is re-checked before the caller may act on it. A step that awaited
   * outside this shape would let a withdrawn owner start the next effect, so
   * `scripts/check-memory-operation-steps.mjs` rejects any other spelling.
   */
  async #step<T>(owner: MemoryFileOwner, start: () => Promise<T>): Promise<T> {
    this.#fence(owner)
    const value = await start()
    this.#fence(owner)
    return value
  }

  #live(owner: MemoryFileOwner): boolean {
    try {
      this.#fence(owner)
      return true
    } catch {
      return false
    }
  }

  #usable(copyRef: string, record: WorkingCopyRecord, owner: MemoryFileOwner): boolean {
    return this.#copies.get(copyRef) === record && this.#live(owner)
  }

  async #serial<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(operation, operation)
    this.#queue = run.then(() => undefined, () => undefined)
    return await run
  }

  async #rootsFor(): Promise<Roots> {
    this.#roots ??= (async () => {
      const canonicalPath = this.#fs.processPathFromHostPath(this.#canonicalRoot)
      if (canonicalPath === undefined) {
        throw new Error(`this FileSystem cannot map the canonical root '${this.#canonicalRoot}' into its execution world`)
      }
      const canonical = await this.#fs.resolve(canonicalPath)
      const info = await this.#fs.stat(canonical)
      if (info === undefined || info.type !== 'directory') {
        throw new Error(`the canonical root '${this.#canonicalRoot}' is not a directory`)
      }
      const copiesPath = this.#fs.processPathFromHostPath(this.#copiesRoot)
      if (copiesPath === undefined) {
        throw new Error(`this FileSystem cannot map the copies root '${this.#copiesRoot}' into its execution world`)
      }
      await mkdir(this.#copiesRoot, { recursive: true })
      return { canonical, copies: await this.#fs.resolve(copiesPath) }
    })()
    return await this.#roots
  }

  async #fileTarget(filePath: string, owner: MemoryFileOwner): Promise<FsTarget> {
    const normalized = normalizeFilePath(filePath)
    const roots = await this.#step(owner, () => this.#rootsFor())
    const absolute = join(this.#canonicalRoot, normalized)
    const mapped = this.#fs.processPathFromHostPath(absolute)
    if (mapped === undefined) {
      throw new Error(`this FileSystem cannot map '${absolute}' into its execution world`)
    }
    const target = await this.#step(owner, () => this.#fs.resolve(mapped))
    if (!this.#fs.contains(roots.canonical, target)) {
      throw new Error(`memory file path '${filePath}' resolves outside the canonical root`)
    }
    return target
  }

  async #consistentRead(
    filePath: string,
    target: FsTarget,
    owner: MemoryFileOwner,
  ): Promise<{ readonly revision: MemoryFileRevision; readonly content: string | undefined }> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const before = await this.#step(owner, () => this.#fs.stat(target, owner.signal))
      const content = before === undefined
        ? undefined
        : await this.#step(owner, () => this.#fs.readText(target, owner.signal))
      const after = await this.#step(owner, () => this.#fs.stat(target, owner.signal))
      const revision = revisionOf(before)
      if (isDeepStrictEqual(revision, revisionOf(after))) return { revision, content }
    }
    throw new Error(`memory file '${filePath}' changed while it was being read`)
  }

  async #write(
    target: FsTarget,
    baseRevision: MemoryFileRevision,
    content: string,
    owner: MemoryFileOwner,
  ): Promise<MemoryFileOutcome> {
    if (!this.#live(owner)) return { kind: 'rejected', reason: 'the caller is no longer current' }
    const expected = baseRevision.kind === 'present'
      ? { kind: 'replaceIfVersion' as const, version: FsVersion(baseRevision.version) }
      : { kind: 'createIfAbsent' as const }
    try {
      const outcome = await this.#fs.writeText(target, content, expected, owner.signal)
      return { kind: 'committed', newRevision: String(outcome.version) }
    } catch (error) {
      if (error instanceof FsError && (error.code === 'FS_STALE_VERSION' || error.code === 'FS_NOT_OBSERVED')) {
        return { kind: 'conflict', code: error.code }
      }
      if (error instanceof FsError && error.code === 'FS_ABORTED') {
        return { kind: 'rejected', reason: error.message }
      }
      return { kind: 'failed', code: error instanceof FsError ? error.code : 'UNKNOWN',
        effect: 'unknown', reason: describe(error) }
    }
  }
}
