/**
 * `memberMemoryFile`: one published file's body, read-only, refused by a typed reason rather than an empty body.
 * Every refusal below is a security cell — outside the published roots, a link, a credential name, binary bytes,
 * a missing path — so a future reader can tell "there is nothing there" from "we refused to look".
 */
import { afterEach, describe, expect, it } from 'vitest'
import { link, mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { memberMemoryDirectoryName } from '../src/member-runtime.ts'
import { MEMBER_MEMORY_FILE_LIMIT } from '../src/member-memory-file.ts'
import { cleanups, realHarness, requestId } from './helpers/member-harness.ts'

afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

async function world() {
  const { ctx, workspaceId } = await realHarness()
  const project = await ctx.agentTeam.createProject({
    requestId: requestId('project'), workspaceId, name: 'Memory', description: '',
  })
  const member = await ctx.agentTeam.addMember({
    requestId: requestId('member'), workspaceId, handle: 'archivist', description: '',
    presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId = member.status.member.memberId
  const root = dshHomePath('agent-team', 'members', memberMemoryDirectoryName(memberId))
  await mkdir(join(root, 'notes'), { recursive: true })
  await mkdir(join(root, 'skills'), { recursive: true })
  await writeFile(join(root, 'memory.md'), '# index\nline two\n')
  await writeFile(join(root, 'notes', 'entry.md'), 'note body\n')
  return { ctx, workspaceId, memberId, root }
}

describe('memberMemoryFile Remote: the body or a typed refusal', () => {
  it('answers a published file\'s text, and refuses paths outside the published roots', async () => {
    const w = await world()
    const read = (path: string) => w.ctx.agentTeam.memberMemoryFile({ workspaceId: w.workspaceId, memberId: w.memberId, path })

    expect(await read('memory.md')).toMatchObject({ kind: 'found', text: '# index\nline two\n', truncated: false, byteSize: 17 })
    expect(await read('notes/entry.md')).toMatchObject({ kind: 'found', text: 'note body\n' })
    for (const path of ['../outside.md', '/etc/passwd', 'notes/../../memory.md', '', 'other/file.md', 'notes//entry.md']) {
      expect(await read(path), path).toStrictEqual({ kind: 'rejected', reason: 'path' })
    }
    expect(await read('notes')).toStrictEqual({ kind: 'rejected', reason: 'directory' })
    expect(await read('notes/missing.md')).toStrictEqual({ kind: 'rejected', reason: 'missing' })
  })

  it('never follows a link, never returns a credential, and refuses binary bytes', async () => {
    const w = await world()
    const read = (path: string) => w.ctx.agentTeam.memberMemoryFile({ workspaceId: w.workspaceId, memberId: w.memberId, path })
    const outside = await mkdtemp(join(tmpdir(), 'team-memory-body-'))
    await writeFile(join(outside, 'secret.md'), 'outside body\n')
    await symlink(join(outside, 'secret.md'), join(w.root, 'notes', 'link.md'))
    expect(await read('notes/link.md')).toStrictEqual({ kind: 'rejected', reason: 'symlink' })

    await writeFile(join(w.root, 'notes', '.env'), 'TOKEN=1\n')
    await writeFile(join(w.root, 'notes', 'deploy.pem'), 'cert\n')
    await writeFile(join(w.root, 'notes', 'my-secret.md'), 'x\n')
    for (const path of ['notes/.env', 'notes/deploy.pem', 'notes/my-secret.md']) {
      expect(await read(path), path).toStrictEqual({ kind: 'rejected', reason: 'credential' })
    }

    await writeFile(join(w.root, 'notes', 'binary.bin'), Buffer.from([0x00, 0xff, 0x10]))
    expect(await read('notes/binary.bin')).toStrictEqual({ kind: 'rejected', reason: 'encoding' })
  })

  it('truncates on a code-point boundary: a multi-byte body past the limit is not "not text"', async () => {
    const w = await world()
    const body = 'a'.repeat(MEMBER_MEMORY_FILE_LIMIT - 1) + '中' + 'x'.repeat(10)
    await writeFile(join(w.root, 'notes', 'chinese.md'), body)
    const answer = await w.ctx.agentTeam.memberMemoryFile({ workspaceId: w.workspaceId, memberId: w.memberId, path: 'notes/chinese.md' })
    expect(answer.kind).toBe('found')
    if (answer.kind !== 'found') return
    expect(answer.truncated).toBe(true)
    expect(answer.byteSize).toBe(Buffer.byteLength(body))
    // The cut falls inside 中's three bytes; the answer backs off to the last whole code point instead.
    expect(answer.text.length).toBe(MEMBER_MEMORY_FILE_LIMIT - 1)
    expect(answer.text.endsWith('a')).toBe(true)
  })

  // @ar 16:30: the root is pinned by bytes, so a hard link that shares an inode with an outside file is refused.
  it('refuses a hard link that shares bytes with a file outside the root', async () => {
    const w = await world()
    const outside = await mkdtemp(join(tmpdir(), 'team-memory-hard-'))
    await writeFile(join(outside, 'private.md'), 'outside canary\n')
    await link(join(outside, 'private.md'), join(w.root, 'notes', 'archive.md'))
    expect(await w.ctx.agentTeam.memberMemoryFile({ workspaceId: w.workspaceId, memberId: w.memberId, path: 'notes/archive.md' }))
      .toStrictEqual({ kind: 'rejected', reason: 'hard-link' })
  })

  it('truncates a long body at the limit and still reports it as a success', async () => {
    const w = await world()
    const long = 'a'.repeat(MEMBER_MEMORY_FILE_LIMIT + 10)
    await writeFile(join(w.root, 'notes', 'long.md'), long)
    const answer = await w.ctx.agentTeam.memberMemoryFile({ workspaceId: w.workspaceId, memberId: w.memberId, path: 'notes/long.md' })
    expect(answer.kind).toBe('found')
    if (answer.kind !== 'found') return
    expect(answer.truncated).toBe(true)
    expect(answer.byteSize).toBe(long.length)
    expect(answer.text.length).toBe(MEMBER_MEMORY_FILE_LIMIT)
  })
})
