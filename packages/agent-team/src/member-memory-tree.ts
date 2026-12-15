import { lstat, readdir, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentTeamMemberMemoryNode, AgentTeamMemberMemoryUnreadable, AgentTeamMemberMemoryUnreadableKind } from './types.ts'

/**
 * The three top-level categories a Member's private memory publishes. Anything else under the root stays
 * invisible: the tree states what the Member's memory holds, not everything the Host keeps beside it.
 */
export const MEMBER_MEMORY_TOP_LEVEL = ['memory.md', 'notes', 'skills'] as const

/** One snapshot answers a whole panel row, so the count is a hard ceiling rather than a pagination hint. */
export const MEMBER_MEMORY_NODE_LIMIT = 1_000

/**
 * Read-only listing of one Member's private memory: node names, kinds, sizes, mtimes, and what could not be
 * read. Three constraints are why this exists instead of a generic directory reader (see the card and the
 * README's reasoning about `workspaceFiles` and `directoryPicker`):
 *
 * 1. Every path stays relative to the member root; no host home prefix crosses the wire.
 * 2. A symlink is never resolved or expanded — it carries its `target` and no `children`, so a link out of the
 *    root cannot pull the outside tree in. This is the card's only security reading.
 * 3. File content is not read: this answers "what is there", not "what it says".
 *
 * Each filesystem name is one path segment, so `.`/`..` never survive and no listing walks above the root.
 */
export async function readMemberMemoryTree(root: string): Promise<{
  readonly entries: readonly AgentTeamMemberMemoryNode[]
  readonly truncated: boolean
  readonly unreadable: readonly AgentTeamMemberMemoryUnreadable[]
}> {
  const state: WalkState = { remaining: MEMBER_MEMORY_NODE_LIMIT, dropped: false, unreadable: [] }
  const entries: AgentTeamMemberMemoryNode[] = []
  for (const listed of await listedEntries(root, '.', 'dir', state)) {
    if (!isSegment(listed.name) || !(MEMBER_MEMORY_TOP_LEVEL as readonly string[]).includes(listed.name)) continue
    const node = await nodeUnder(root, listed.name, listed.name, kindOf(listed), state)
    if (node !== undefined) entries.push(node)
  }
  entries.sort((left, right) => left.name.localeCompare(right.name, 'en'))
  state.unreadable.sort((left, right) => left.path.localeCompare(right.path, 'en'))
  return { entries: Object.freeze(entries), truncated: state.dropped, unreadable: Object.freeze(state.unreadable) }
}

interface WalkState {
  remaining: number
  dropped: boolean
  unreadable: AgentTeamMemberMemoryUnreadable[]
}

function isSegment(name: string): boolean {
  return name !== '' && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\\')
}

interface ListedEntry {
  readonly name: string
  isSymbolicLink(): boolean
  isDirectory(): boolean
}

function kindOf(entry: ListedEntry): AgentTeamMemberMemoryUnreadableKind {
  return entry.isSymbolicLink() ? 'symlink' : entry.isDirectory() ? 'dir' : 'file'
}

function unreadableAt(path: string, kind: AgentTeamMemberMemoryUnreadableKind, error: unknown): AgentTeamMemberMemoryUnreadable {
  const code = (error as { code?: string } | undefined)?.code
  const reason = code === 'EACCES' || code === 'EPERM' ? 'permission' as const
    : code === 'ENOENT' ? 'not-found' as const
      : code === 'ENOTDIR' ? 'not-directory' as const : 'other' as const
  return Object.freeze({ path, kind, reason, ...(code === undefined ? {} : { code }) })
}

async function listedEntries(directory: string, relativePath: string, kind: AgentTeamMemberMemoryUnreadableKind,
  state: WalkState): Promise<readonly ListedEntry[]> {
  try {
    return await readdir(directory, { withFileTypes: true })
  } catch (error) {
    state.unreadable.push(unreadableAt(relativePath, kind, error))
    return []
  }
}

async function nodeUnder(
  directory: string,
  name: string,
  relativePath: string,
  kind: AgentTeamMemberMemoryUnreadableKind,
  state: WalkState,
): Promise<AgentTeamMemberMemoryNode | undefined> {
  if (!isSegment(name)) return undefined
  const absolute = join(directory, name)
  const stat = await lstat(absolute).catch((error: unknown) => {
    state.unreadable.push(unreadableAt(relativePath, kind, error))
    return undefined
  })
  if (stat === undefined) return undefined
  if (state.remaining <= 0) {
    state.dropped = true
    return undefined
  }
  state.remaining -= 1
  const mtime = stat.mtime.toISOString()
  if (stat.isSymbolicLink()) {
    const target = await readlink(absolute).catch((error: unknown) => {
      state.unreadable.push(unreadableAt(relativePath, 'symlink', error))
      return undefined
    })
    return target === undefined
      ? undefined
      : Object.freeze({ name, path: relativePath, kind: 'symlink' as const, size: stat.size, mtime, target })
  }
  if (stat.isDirectory()) {
    const listed = await listedEntries(absolute, relativePath, 'dir', state)
    const children: AgentTeamMemberMemoryNode[] = []
    for (const child of [...listed].sort((left, right) => left.name.localeCompare(right.name, 'en'))) {
      const node = await nodeUnder(absolute, child.name, `${relativePath}/${child.name}`, kindOf(child), state)
      if (node !== undefined) children.push(node)
    }
    return Object.freeze({ name, path: relativePath, kind: 'dir' as const, size: stat.size, mtime, children: Object.freeze(children) })
  }
  if (!stat.isFile()) return undefined
  return Object.freeze({ name, path: relativePath, kind: 'file' as const, size: stat.size, mtime })
}
