import { describe, expect, it } from 'vitest'
import { chmod, mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readMemberMemoryTree } from '../src/member-memory-tree.ts'
import type { AgentTeamMemberMemoryNode } from '../src/types.ts'

async function fixture(): Promise<{ root: string; outside: string }> {
  const root = await mkdtemp(join(tmpdir(), 'team-memory-tree-'))
  const outside = await mkdtemp(join(tmpdir(), 'team-memory-outside-'))
  await writeFile(join(root, 'memory.md'), '# index\n')
  await mkdir(join(root, 'notes'))
  await writeFile(join(root, 'notes', 'a.md'), 'note a\n')
  await mkdir(join(root, 'notes', 'nested'))
  await writeFile(join(root, 'notes', 'nested', 'b.md'), 'note b\n')
  await mkdir(join(root, 'skills'))
  await mkdir(join(root, 'skills', 's1'))
  await writeFile(join(root, 'skills', 's1', 'SKILL.md'), 'skill\n')
  await writeFile(join(root, 'stray.txt'), 'not published\n')
  await writeFile(join(outside, 'secret.md'), 'outside\n')
  await symlink(join(outside, 'secret.md'), join(root, 'notes', 'probe-link'))
  await symlink(outside, join(root, 'skills', 'probe-dir'))
  return { root, outside }
}

function flatten(nodes: readonly AgentTeamMemberMemoryNode[]): AgentTeamMemberMemoryNode[] {
  return nodes.flatMap(node => [node, ...('children' in node ? flatten(node.children) : [])])
}

describe('memberMemory tree: the three published categories, relative paths, links never expanded', () => {
  it('publishes memory.md, notes and skills only, and names every path relative to the root', async () => {
    const { root } = await fixture()
    const tree = await readMemberMemoryTree(root)
    expect(tree.entries.map(entry => entry.name)).toEqual(['memory.md', 'notes', 'skills'])
    const nodes = flatten(tree.entries)
    expect(nodes.map(node => node.path)).toEqual([
      'memory.md',
      'notes',
      'notes/a.md',
      'notes/nested',
      'notes/nested/b.md',
      'notes/probe-link',
      'skills',
      'skills/probe-dir',
      'skills/s1',
      'skills/s1/SKILL.md',
    ])
    for (const node of nodes) {
      expect(node.path.startsWith('/')).toBe(false)
      expect(node.path.includes(root)).toBe(false)
      expect('content' in node).toBe(false)
    }
    expect(nodes.some(node => node.name === 'stray.txt')).toBe(false)
    expect(tree.truncated).toBe(false)
  })

  it('gives a symlink its recorded target and no children, even when it points at a directory outside the root', async () => {
    const { root, outside } = await fixture()
    const tree = await readMemberMemoryTree(root)
    const nodes = flatten(tree.entries)
    const links = nodes.filter(node => node.kind === 'symlink')
    expect(links.map(node => node.path)).toEqual(['notes/probe-link', 'skills/probe-dir'])
    for (const link of links) {
      expect('children' in link).toBe(false)
      if (link.kind !== 'symlink') throw new Error('unreachable')
      expect(link.target).toContain(outside)
    }
    const outsideNodes = nodes.filter(node => node.path.startsWith('notes/probe-link/') || node.path.startsWith('skills/probe-dir/'))
    expect(outsideNodes).toEqual([])
    expect(nodes.some(node => node.name === 'secret.md')).toBe(false)
  })

  it('keeps directories as the only nodes that can carry children', async () => {
    const { root } = await fixture()
    const tree = await readMemberMemoryTree(root)
    for (const node of flatten(tree.entries)) {
      expect('children' in node).toBe(node.kind === 'dir')
    }
  })

  it('reports truncation only when a node was actually dropped, not when the tree exactly fills the ceiling', async () => {
    for (const [count, expected] of [[999, false], [1000, false], [1001, true]] as const) {
      const root = await mkdtemp(join(tmpdir(), `team-memory-tree-${count}-`))
      await writeFile(join(root, 'memory.md'), '# index\n')
      await mkdir(join(root, 'notes'))
      await mkdir(join(root, 'skills'))
      const files = count - 3
      await Promise.all(Array.from({ length: files }, async (_unused, index) =>
        writeFile(join(root, 'notes', `n${String(index).padStart(4, '0')}.md`), 'x\n')))
      const tree = await readMemberMemoryTree(root)
      expect(tree.truncated).toBe(expected)
      if (!expected) expect(flatten(tree.entries)).toHaveLength(count)
    }
  })

  it('answers nothing for a root that does not exist, and says so instead of claiming an empty memory', async () => {
    const tree = await readMemberMemoryTree(join(tmpdir(), 'team-memory-tree-missing-root'))
    expect(tree.entries).toEqual([])
    expect(tree.truncated).toBe(false)
    expect(tree.unreadable).toEqual([{ path: '.', kind: 'dir', reason: 'not-found', code: 'ENOENT' }])
  })

  it('imports only the listing effects: it may ask what is there, never what it says', async () => {
    // Spelling must not decide the verdict: every node:fs specifier in the port is read, in either
    // quote style, whatever the binding form - default, namespace, or named; the answer is a set.
    const source = await readFile(new URL('../src/member-memory-tree.ts', import.meta.url), 'utf8')
    const specifiers = [...source.matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)]
      .map(match => match[1] as string)
      .filter(specifier => /^node:fs(\/|$)/.test(specifier))
    expect([...new Set(specifiers)].sort(), 'the port imports one node:fs entry: promises').toEqual(['node:fs/promises'])

    const clauses = [...source.matchAll(/^import\s+([^'"]+?)\s+from\s+['"]node:fs\/promises['"]/gm)]
      .map(match => (match[1] as string).trim())
    expect(clauses.length, 'the port really has an fs/promises import to judge').toBeGreaterThan(0)
    const names: string[] = []
    for (const clause of clauses) {
      expect(clause.startsWith('{'), 'the fs/promises import is named-only: no default binding, no namespace import').toBe(true)
      expect(clause.includes('*'), 'no namespace import').toBe(false)
      for (const part of clause.replace(/[{}]/g, '').split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0]
        if (name !== undefined && name.length > 0) names.push(name)
      }
    }
    expect([...new Set(names)].sort(), 'the named imports are exactly the three listing effects').toEqual(['lstat', 'readdir', 'readlink'])
  })

  it('lists a directory it cannot enter instead of publishing it as empty', async () => {
    const { root } = await fixture()
    await chmod(join(root, 'notes'), 0o000)
    try {
      const tree = await readMemberMemoryTree(root)
      const notes = tree.entries.find(entry => entry.name === 'notes')
      expect(notes).toMatchObject({ kind: 'dir', children: [] })
      expect(tree.unreadable).toEqual([{ path: 'notes', kind: 'dir', reason: 'permission', code: 'EACCES' }])
    } finally {
      await chmod(join(root, 'notes'), 0o755)
    }
  })

  it('records every top-level name a root can list but never stat, and keeps them out of the tree', async () => {
    const { root } = await fixture()
    await chmod(root, 0o444)
    try {
      const tree = await readMemberMemoryTree(root)
      expect(tree.entries).toEqual([])
      expect(tree.unreadable).toEqual([
        { path: 'memory.md', kind: 'file', reason: 'permission', code: 'EACCES' },
        { path: 'notes', kind: 'dir', reason: 'permission', code: 'EACCES' },
        { path: 'skills', kind: 'dir', reason: 'permission', code: 'EACCES' },
      ])
    } finally {
      await chmod(root, 0o755)
    }
  })

  it('answers the same empty listing for an empty memory and a different one for an unreadable one', async () => {
    const { root } = await fixture()
    const empty = await mkdtemp(join(tmpdir(), 'team-memory-empty-'))
    const readOnly = await mkdtemp(join(tmpdir(), 'team-memory-readonly-'))
    await mkdir(join(readOnly, 'notes'))
    await chmod(readOnly, 0o444)
    try {
      const emptyTree = await readMemberMemoryTree(empty)
      const unreadableTree = await readMemberMemoryTree(readOnly)
      expect(emptyTree.unreadable).toEqual([])
      expect(emptyTree.entries).toEqual([])
      expect(unreadableTree.unreadable).not.toEqual([])
      expect(JSON.stringify(unreadableTree)).not.toBe(JSON.stringify(emptyTree))
    } finally {
      await chmod(readOnly, 0o755)
    }
  })

  it('does not invent a read failure for a brand new member whose memory was never written', async () => {
    const fresh = await mkdtemp(join(tmpdir(), 'team-memory-fresh-'))
    const tree = await readMemberMemoryTree(fresh)
    expect(tree.entries).toEqual([])
    expect(tree.unreadable).toEqual([])
  })
})
