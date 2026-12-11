import { describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readMemberMemoryTree } from '../src/memory/member-memory-tree.ts'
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

  it('answers nothing for a root that does not exist', async () => {
    const tree = await readMemberMemoryTree(join(tmpdir(), 'team-memory-tree-missing-root'))
    expect(tree.entries).toEqual([])
    expect(tree.truncated).toBe(false)
  })
})
