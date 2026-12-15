/**
 * #107 cells F④ / G — the two remaining read-side surfaces of private memory: what the Remote
 * declaration surface exposes, and what stays discoverable after an index commit loses its CAS.
 *
 * F② (a pure read command inside the canonical root is not a write target) lives in
 * `private-memory-write-protection.spec.ts`, next to the fixtures that own that hook. It is not
 * repeated here: two authoritative fixtures for one hook is how the two drift apart.
 *
 * G drives the memory entrance the product ships (`AgentTeam.memoryForAgent` → `HostMemoryDelegation`
 * → `TeamMemoryPlugin` with the real `HostMemoryQualification` port). The discovery half reads the note
 * **through that entrance**, which is the only product caller of `MemberMemoryFiles.read`
 * (`src/memory/plugin/runtime.ts:141`): a cell built on raw `FsLocal` would use the Harness file system
 * as evidence for a Team property, and no knife inside this repository could ever close it.
 */
import { afterEach, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { memberMemoryDirectoryName } from '../src/member-runtime.ts'
import type { AgentTeamMemberMemoryNode } from '../src/types.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { cleanups, realHarness } from './helpers/member-harness.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

const boots: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

const signal = () => new AbortController().signal

interface Outcome {
  readonly kind: string
  readonly reason?: string
  readonly content?: string
  readonly code?: string
  readonly newRevision?: string
}

function contentOf(result: Outcome): string {
  return result.kind === 'read' ? result.content ?? '' : ''
}

function revisionOf(result: Outcome): { kind: string; version?: string } {
  return (result as unknown as { revision: { kind: string; version?: string } }).revision
}

interface SingleAddressWorld {
  readonly team: MemberBootResult['ctx']['agentTeam']
  readonly canonicalRoot: string
  /** The shipped entrance: `{ action, filePath, baseRevision?, content? }` on the Member's origin Agent. */
  memory(call: Record<string, unknown>): Promise<Outcome>
}

/**
 * One Member whose origin address activated with the memory plugin installed.
 *
 * A second address is deliberately absent: this cell asks whether a note stays reachable by path, and
 * the address axis answers nothing about that (it is the axis `per-address-memory-entrances.spec.ts`
 * already pins). Keeping one address keeps the cell's world minimal, so a red here can only be about
 * discovery.
 */
async function singleAddressWorld(tag: string): Promise<SingleAddressWorld> {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 8; index += 1) adapter.enqueue(textResponse('noted'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  await harness.ctx.plugin(FsLocal, { cwd: harness.root })
  const team = harness.ctx.agentTeam
  const added = await team.addMember({
    requestId: requestId(`${tag}-member`), workspaceId: harness.workspaceId,
    handle: `read-surface-${tag}`, description: '', presetId: 'team-member', projectRefs: [],
  })
  const memberId = added.status.member.memberId
  const ledger = team['ledger'] as AgentTeamLedger
  const origin = originExecutionFixture(team, memberId)
  await origin.read()!.agent.whenIdle()
  const agent = origin.read()!.agent
  const member = ledger.getMember(memberId)!
  return {
    team,
    canonicalRoot: member.privateMemoryPath,
    memory: call => team.memoryForAgent(agent as never, call as never, signal()) as Promise<Outcome>,
  }
}

/**
 * Source text with comments removed, so a cell about the declaration surface is answered by
 * declarations rather than by prose. A hand-written scanner rather than a regular expression: a
 * `//` inside a string literal would truncate the line and could hide the very hit the cell counts.
 */
function withoutComments(source: string): string {
  let out = ''
  let index = 0
  while (index < source.length) {
    const char = source[index] as string
    const next = source[index + 1]
    if (char === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') index += 1
      continue
    }
    if (char === '/' && next === '*') {
      index += 2
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) index += 1
      index += 2
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      out += char
      index += 1
      while (index < source.length) {
        const inner = source[index] as string
        out += inner
        index += 1
        if (inner === '\\') {
          out += source[index] ?? ''
          index += 1
          continue
        }
        if (inner === char) break
      }
      continue
    }
    out += char
    index += 1
  }
  return out
}

/** The declaration file F④ scans: the typed request/result surface the Remote methods speak in. */
const DECLARATION_FILE = new URL('../src/types/requests-results.ts', import.meta.url)
/** The file that declares the Remote methods themselves. */
const REMOTE_FILE = new URL('../src/index.ts', import.meta.url)

it('cell F④: the private-memory entrance is a read-only tree — no content, no host path', async () => {
  // Two readings, one predicate, and the second one is the shape the card ships instead of the
  // "no entrance" world #107 measured: what a node may say, and what it may not. The word scan
  // still answers "does the declaration surface speak of the forbidden identifiers"; the runtime
  // reading answers "does the thing the entrance returns carry content, or a path off the host".
  const declarations = withoutComments(readFileSync(DECLARATION_FILE, 'utf8'))
  const hits = declarations.match(/privateMemory|teamMemory/g) ?? []
  expect(hits, 'F④: no private-memory identifier is declared on the request/result surface').toEqual([])

  // The declared shape is the safety reading this card ships: a node may say name, path, kind, size,
  // mtime and (for a directory) children or (for a link) target; the snapshot adds memberId, entries
  // and truncated. A `content`-like field, or an absolute-host field, is a shape change and reds here.
  const declared = declarations.slice(
    declarations.indexOf('export type AgentTeamMemberMemoryNode'),
    declarations.indexOf('export interface AgentTeamMemberMemoryTree')) +
    declarations.slice(declarations.indexOf('export interface AgentTeamMemberMemoryTree'))
  const declaredFields = [...declared.matchAll(/readonly (\w+)\??:/g)].map(match => match[1] as string)
  expect(declaredFields.length, 'F④: the shape scan really read the memory declarations').toBeGreaterThan(5)
  expect([...new Set(declaredFields)].sort(), 'F④: the declared shape carries no content or host path')
    .toEqual(['children', 'code', 'entries', 'kind', 'memberId', 'mtime', 'name', 'path', 'reason', 'size', 'target', 'truncated', 'unreadable'])

  const { ctx, workspaceId } = await realHarness()
  const project = await ctx.agentTeam.createProject({
    requestId: requestId('f4-project'), workspaceId, name: 'Shape', description: 'F4 shape reading',
  })
  const member = await ctx.agentTeam.addMember({
    requestId: requestId('f4-member'), workspaceId, handle: 'shape-reader', description: '',
    presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId = member.status.member.memberId
  const root = dshHomePath('agent-team', 'members', memberMemoryDirectoryName(memberId))
  await mkdir(join(root, 'notes'), { recursive: true })
  await writeFile(join(root, 'memory.md'), '# index\n')
  await writeFile(join(root, 'notes', 'entry.md'), 'a note that must never travel as content\n')

  const tree = await ctx.agentTeam.memberMemory({ workspaceId, memberId })
  const nodes = [...tree.entries].flatMap(function walk(node): AgentTeamMemberMemoryNode[] {
    return [node, ...('children' in node ? node.children.flatMap(walk) : [])]
  })
  expect(nodes.length, 'F④: the entrance answered with the tree it claims to publish').toBeGreaterThan(1)
  for (const node of nodes) {
    expect(Object.keys(node).filter(key => /content|bytes|body|data/i.test(key)),
      `F④: node '${node.path}' carries no content field`).toEqual([])
    expect(node.path.startsWith('/'), `F④: node '${node.path}' is relative to the Member root`).toBe(false)
  }
  // The unreadable list is part of the same surface: a failure may name a path and a reason, and nothing else.
  for (const entry of tree.unreadable) {
    expect(Object.keys(entry).filter(key => /content|bytes|body|data/i.test(key)),
      `F④: unreadable '${entry.path}' carries no content field`).toEqual([])
    expect(entry.path.startsWith('/'), `F④: unreadable '${entry.path}' is relative to the Member root`).toBe(false)
  }
})

it('cell G: a note that landed before its index commit lost the CAS is still discovered by path', async () => {
  const w = await singleAddressWorld('g')
  const notePath = 'notes/INDEX-CONFLICT-NOTE.md'
  const noteBody = 'G: written while the index still pointed at an older generation'

  // The world: a note lands on its own, then the index moves on, then an index commit based on the
  // pre-move revision is refused. The refusal is the CAS, not a missing file — that distinction is the
  // whole point of this half.
  const note = await w.memory({ action: 'commit', filePath: notePath, baseRevision: { kind: 'absent' }, content: noteBody })
  expect(note.kind, 'G: the note lands before the index is touched').toBe('committed')

  const indexBefore = await w.memory({ action: 'read', filePath: 'memory.md' })
  expect(indexBefore.kind, 'G: the index is readable before the race').toBe('read')
  const stale = revisionOf(indexBefore)

  const moved = await w.memory({ action: 'commit', filePath: 'memory.md', baseRevision: stale, content: 'G: the index moved on' })
  expect(moved.kind, 'G: a first index commit succeeds and moves the version on').toBe('committed')

  const lost = await w.memory({ action: 'commit', filePath: 'memory.md', baseRevision: stale, content: 'G: this index write lost the race' })
  expect(lost.kind, 'G: the stale-base index commit is refused').toBe('conflict')
  expect(lost.code, 'G: and it is refused as a stale version, not as an absent file').toBe('FS_STALE_VERSION')

  // Both halves read after the conflict. The index half is the conflict above; the discovery half is
  // this read, taken by path through the same entrance.
  const indexAfter = await w.memory({ action: 'read', filePath: 'memory.md' })
  expect(contentOf(indexAfter), 'G: the index never carried this note — the world this cell needs').not.toContain('INDEX-CONFLICT-NOTE')

  const found = await w.memory({ action: 'read', filePath: notePath })
  expect(found.kind, 'G: the note is read back through the entrance, not through the index').toBe('read')
  expect(contentOf(found), 'G: and the bytes are the ones written before the conflict').toBe(noteBody)
  expect(w.canonicalRoot.length, 'G: the Member has a recorded canonical root for that note').toBeGreaterThan(0)
})
