import { lstat, readdir, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentTeamMemberMemoryNode } from '../types.ts'

/**
 * The three top-level categories a Member's private memory publishes. Anything else under the root stays
 * invisible: the tree states what the Member's memory holds, not everything the Host keeps beside it.
 */
export const MEMBER_MEMORY_TOP_LEVEL = ['memory.md', 'notes', 'skills'] as const

/** One snapshot answers a whole panel row, so the count is a hard ceiling rather than a pagination hint. */
export const MEMBER_MEMORY_NODE_LIMIT = 1_000

/**
 * Read-only listing of one Member's private memory, answering with node names, kinds, sizes and mtimes.
 *
 * Three non-obvious constraints hold here, and they are why this port exists instead of a generic directory
 * reader (see the card and the README's reasoning about `workspaceFiles` and `directoryPicker`):
 *
 * 1. Every path stays relative to the member root — the caller never learns where the Host home lives, and no
 *    absolute host path (no host home prefix) crosses the wire. The absolute root is the Host's own fact.
 * 2. A symlink is never resolved or expanded: the node carries the recorded `target` string and no `children`,
 *    so a link pointing outside the member root cannot pull the outside tree in. This is the card's only
 *    security reading, and it is why `children` exists on directory nodes alone.
 * 3. File content is not read. This port answers "what is there", not "what it says"; content reads belong to
 *    the Member's own on-demand filesystem tools.
 *
 * Names arriving from the filesystem are used only as one path segment each, so `.` and `..` never survive
 * normalization and no listing can walk above the root.
 */
export async function readMemberMemoryTree(root: string): Promise<{
  readonly entries: readonly AgentTeamMemberMemoryNode[]
  readonly truncated: boolean
}> {
  const state: WalkState = { remaining: MEMBER_MEMORY_NODE_LIMIT, dropped: false }
  const entries: AgentTeamMemberMemoryNode[] = []
  for (const name of MEMBER_MEMORY_TOP_LEVEL) {
    const node = await nodeUnder(root, name, name, state)
    if (node !== undefined) entries.push(node)
  }
  return { entries: Object.freeze(entries), truncated: state.dropped }
}

interface WalkState {
  remaining: number
  dropped: boolean
}

function isSegment(name: string): boolean {
  return name !== '' && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\\')
}

async function nodeUnder(
  directory: string,
  name: string,
  relativePath: string,
  state: WalkState,
): Promise<AgentTeamMemberMemoryNode | undefined> {
  if (!isSegment(name)) return undefined
  const absolute = join(directory, name)
  const stat = await lstat(absolute).catch(() => undefined)
  if (stat === undefined) return undefined
  if (state.remaining <= 0) {
    state.dropped = true
    return undefined
  }
  state.remaining -= 1
  const mtime = stat.mtime.toISOString()
  if (stat.isSymbolicLink()) {
    const target = await readlink(absolute).catch(() => undefined)
    return target === undefined
      ? undefined
      : Object.freeze({ name, path: relativePath, kind: 'symlink' as const, size: stat.size, mtime, target })
  }
  if (stat.isDirectory()) {
    const names = await readdir(absolute).catch(() => [] as string[])
    const children: AgentTeamMemberMemoryNode[] = []
    for (const child of [...names].sort((left, right) => left.localeCompare(right, 'en'))) {
      const node = await nodeUnder(absolute, child, `${relativePath}/${child}`, state)
      if (node !== undefined) children.push(node)
    }
    return Object.freeze({ name, path: relativePath, kind: 'dir' as const, size: stat.size, mtime, children: Object.freeze(children) })
  }
  if (!stat.isFile()) return undefined
  return Object.freeze({ name, path: relativePath, kind: 'file' as const, size: stat.size, mtime })
}
