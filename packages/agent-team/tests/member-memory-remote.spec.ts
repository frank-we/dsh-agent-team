import { afterEach, describe, expect, it } from 'vitest'
import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp } from 'node:fs/promises'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { memberMemoryDirectoryName } from '../src/member-runtime.ts'
import type { AgentTeamMemberMemoryNode } from '../src/types.ts'
import { cleanups, realHarness, requestId } from './helpers/member-harness.ts'

afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

function flatten(nodes: readonly AgentTeamMemberMemoryNode[]): AgentTeamMemberMemoryNode[] {
  return nodes.flatMap(node => [node, ...('children' in node ? flatten(node.children) : [])])
}

describe('memberMemory Remote: one snapshot per Member, relative paths, links named but never expanded', () => {
  it('answers the three published categories from the Member root and never reveals the host home', async () => {
    const { ctx, workspaceId } = await realHarness()
    const project = await ctx.agentTeam.createProject({
      requestId: requestId('project'), workspaceId, name: 'Memory', description: 'Private memory review',
    })
    const member = await ctx.agentTeam.addMember({
      requestId: requestId('member'), workspaceId, handle: 'archivist', description: 'Keeps notes',
      presetId: 'team-member', projectRefs: [project.project.projectRef],
    })
    const memberId = member.status.member.memberId
    const root = dshHomePath('agent-team', 'members', memberMemoryDirectoryName(memberId))
    await mkdir(join(root, 'notes'), { recursive: true })
    await mkdir(join(root, 'skills'), { recursive: true })
    await writeFile(join(root, 'memory.md'), '# index\n')
    await writeFile(join(root, 'notes', 'entry.md'), 'note\n')
    const outside = await mkdtemp(join(tmpdir(), 'team-memory-outside-'))
    await writeFile(join(outside, 'secret.md'), 'outside\n')
    await symlink(join(outside, 'secret.md'), join(root, 'notes', 'probe-link'))

    const tree = await ctx.agentTeam.memberMemory({ workspaceId, memberId })
    expect(tree.memberId).toBe(memberId)
    expect(tree.entries.map(entry => entry.name)).toEqual(['memory.md', 'notes', 'skills'])
    const nodes = flatten(tree.entries)
    expect(nodes.some(node => node.name === 'secret.md')).toBe(false)
    const link = nodes.find(node => node.kind === 'symlink')
    expect(link?.path).toBe('notes/probe-link')
    if (link === undefined || link.kind !== 'symlink') throw new Error('probe link missing from the tree')
    expect(link.target).toContain(outside)
    expect('children' in link).toBe(false)
    for (const node of nodes) expect(node.path.startsWith('/')).toBe(false)
    const home = process.env.DSH_HOME!
    expect(JSON.stringify(tree)).not.toContain(home)
    expect(JSON.stringify(tree)).not.toContain(root)
  })

  it('answers in a joined Workspace exactly as in the Member own Workspace: one memory, one tree', async () => {
    const { ctx, workspaceId, workspaces, checkout } = await realHarness()
    const project = await ctx.agentTeam.createProject({
      requestId: requestId('project'), workspaceId, name: 'Shared', description: 'Memory across addresses',
    })
    const member = await ctx.agentTeam.addMember({
      requestId: requestId('member'), workspaceId, handle: 'shared-notes', description: 'Keeps one memory',
      presetId: 'team-member', projectRefs: [project.project.projectRef],
    })
    const memberId = member.status.member.memberId
    const root = dshHomePath('agent-team', 'members', memberMemoryDirectoryName(memberId))
    await mkdir(join(root, 'notes'), { recursive: true })
    await writeFile(join(root, 'memory.md'), '# index\n')
    await writeFile(join(root, 'notes', 'entry.md'), 'note\n')
    const second = 'workspace:memory-second' as never
    workspaces.set(second, { id: second, path: checkout, attachSession: async () => {} })
    await ctx.agentTeam.joinWorkspace({ requestId: requestId('join'), workspaceId: second, memberId })
    const joined = await ctx.agentTeam.memberMemory({ workspaceId: second, memberId })
    const home = await ctx.agentTeam.memberMemory({ workspaceId, memberId })
    expect(joined.entries.map(entry => entry.path)).toEqual(home.entries.map(entry => entry.path))
    expect(joined.entries.map(entry => entry.name)).toEqual(['memory.md', 'notes', 'skills'])
    expect(joined.memberId).toBe(memberId)
  })

  it('answers a folder it could not read differently from an empty one, so the two states never look alike', async () => {
    const { ctx, workspaceId } = await realHarness()
    const project = await ctx.agentTeam.createProject({
      requestId: requestId('project'), workspaceId, name: 'Blocked', description: 'Read failure at the boundary',
    })
    const member = await ctx.agentTeam.addMember({
      requestId: requestId('member'), workspaceId, handle: 'blocked-notes', description: 'Owns an unreadable folder',
      presetId: 'team-member', projectRefs: [project.project.projectRef],
    })
    const memberId = member.status.member.memberId
    const root = dshHomePath('agent-team', 'members', memberMemoryDirectoryName(memberId))
    await mkdir(join(root, 'notes'), { recursive: true })
    await writeFile(join(root, 'memory.md'), '# index\n')
    const readable = await ctx.agentTeam.memberMemory({ workspaceId, memberId })
    expect(readable.unreadable).toEqual([])
    await chmod(join(root, 'notes'), 0o000)
    try {
      const blocked = await ctx.agentTeam.memberMemory({ workspaceId, memberId })
      expect(blocked.unreadable).toEqual([{ path: 'notes', kind: 'dir', reason: 'permission', code: 'EACCES' }])
      expect(blocked.entries.find(entry => entry.name === 'notes')).toMatchObject({ kind: 'dir', children: [] })
      // The reading that filed this card: these two answers used to be byte-identical.
      expect(JSON.stringify(blocked)).not.toBe(JSON.stringify(readable))
    } finally {
      await chmod(join(root, 'notes'), 0o755)
    }
  })

  it('rejects an archived Member with the archived wording every ref-addressed read uses', async () => {
    const { ctx, workspaceId } = await realHarness()
    const project = await ctx.agentTeam.createProject({
      requestId: requestId('project'), workspaceId, name: 'Gone', description: 'Archival',
    })
    const member = await ctx.agentTeam.addMember({
      requestId: requestId('member'), workspaceId, handle: 'archived-one', description: 'Will be archived',
      presetId: 'team-member', projectRefs: [project.project.projectRef],
    })
    await ctx.agentTeam.archiveMember({ requestId: requestId('archive'), memberId: member.status.member.memberId })
    await expect(ctx.agentTeam.memberMemory({ workspaceId, memberId: member.status.member.memberId }))
      .rejects.toThrow(/is archived/)
  })

  it('refuses an unknown Member instead of answering an empty tree', async () => {
    const { ctx, workspaceId } = await realHarness()
    await expect(ctx.agentTeam.memberMemory({ workspaceId, memberId: 'member:00000000-0000-4000-8000-000000000000' as never }))
      .rejects.toThrow()
  })
})
