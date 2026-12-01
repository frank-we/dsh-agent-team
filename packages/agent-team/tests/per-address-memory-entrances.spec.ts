/**
 * #106 cells A / B / C / D2 — the private-memory entrance read from more than one address, and
 * from a Member that is not the caller.
 *
 * Every cell drives the private-memory entrance the product actually ships:
 * `AgentTeam.memoryForAgent` → `HostMemoryDelegation` → the Host-mounted `TeamMemoryPlugin` with the
 * real `HostMemoryQualification` port. No stubbed port appears here on purpose: a stub would prove the
 * forwarding shape and nothing about the address rules these cells exist to pin.
 *
 * WHICH PREDICATE EACH CELL SITS ON (so "two cells went red" is never read as "one source").
 * The qualification path answers at four distinct points, and the cells below separate them:
 *   P1 `sameCapture` (`src/memory/plugin/runtime.ts:29-34`, used at `:114-121` and `:88-96`) — cell A.
 *   P2 `#capture`     (`src/memory-host/qualification.ts:58-67` → runtime `:193-198`) — NOT reached by
 *      cell C either. C takes the production leave, whose release drains the installation
 *      (`runtime.ts:104-107`, installed at `:103`), so the entrance answers one gate earlier: the
 *      `installation === undefined` branch at `runtime.ts:114-116`. That branch is what C pins.
 *   P3 `#assertCurrent` (`:69-77`, reached through `MemoryFileOwner.assertCurrent` inside `MemberMemoryFiles`)
 *      — NOT reached by any cell below: P1 answers first whenever a whole request is refused. A cell
 *      that claimed P3 from these two would be red on a sentence it never produced.
 *   P4 the CAS in `MemberMemoryFiles.#write` — cell B.
 * ⇒ A knife on P1 reds A only; a knife on the drain gate (`:114`) reds C only; a knife on P4 reds B only.
 *   That is the separability claim, and it is the one thing asserting it must be honest about: A and C are
 *   NOT "one judgement, two read paths" — they refuse at different gates, with different sentences.
 *
 * ASSERTION FORM. Every subject below is a boolean, a string, or a number of items — never a live object.
 * A received value that carries an execution handle makes the failure message itself crash
 * (`PrettyFormatPluginError: cannot get property "$$typeof" without inject`), and a red nobody can read is
 * indistinguishable from an unverified cell (#104 cell ③, diagnosed 16:0x).
 */
import { afterEach, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { HostMemoryQualification } from '../src/memory-host/qualification.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'
import type { AgentTeamMemberId } from '../src/types/entities.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

const boots: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

const signal = () => new AbortController().signal

/** The two refusal sentences these cells read; asserted as strings so a renamed refusal shows up. */
const NOT_INSTALLED = 'this Agent has no active memory installation'
const CAPTURE_MOVED = 'the captured origin of this installation is no longer current'

type Outcome = { readonly kind: string; readonly reason?: string; readonly content?: string }

function reasonOf(result: Outcome): string {
  return result.kind === 'rejected' ? result.reason ?? '' : ''
}

function contentOf(result: Outcome): string {
  return result.kind === 'read' ? result.content ?? '' : ''
}

function revisionOf(result: unknown): { kind: string; version?: string } {
  return (result as { revision: { kind: string; version?: string } }).revision
}

interface AddressWorld {
  readonly harness: MemberBootResult
  readonly team: MemberBootResult['ctx']['agentTeam']
  readonly ledger: AgentTeamLedger
  readonly memberId: AgentTeamMemberId
  readonly canonicalRoot: string
  /** The Member's origin address: activation installed the memory plugin for this Agent. */
  readonly agentA: unknown
  /** The second address: joined, bound, and holding an owners entry, exactly as at an activation. */
  readonly agentB: unknown
  readonly beta: WorkspaceId
  readonly keyB: WorkspaceExecutionKey
  /** The memory installation step of a real activation (`src/index.ts:5055-5058`) for the given Agent. */
  installMemory(agent: unknown): Promise<void>
  memoryRead(agent: unknown): Promise<Outcome>
  memoryCommit(agent: unknown, baseRevision: unknown, content: string): Promise<Outcome>
  canonicalBytes(filePath: string): Promise<string>
}

/**
 * One Member with a live origin address A and a real second address B.
 *
 * Address B is wired the way an activation wires it (join, Session, preset, Binding row, owners entry)
 * rather than through a second full activation: what B needs for these cells is its own Agent and its own
 * owners entry, and a second activation would add a profile/model round trip that no cell here reads.
 * The one step the manual wiring does not perform is the memory installation, which activation does at
 * `src/index.ts:5055-5058`; `withInstallation()` performs exactly that step for B and nothing else.
 */
async function addressWorld(tag: string): Promise<AddressWorld> {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 16; index += 1) adapter.enqueue(textResponse('noted'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  await harness.ctx.plugin(FsLocal, { cwd: harness.root })
  const team = harness.ctx.agentTeam
  const added = await team.addMember({
    requestId: requestId(`${tag}-member`), workspaceId: harness.workspaceId,
    handle: `entrance-${tag}`, description: '', presetId: 'team-member', projectRefs: [],
  })
  const memberId = added.status.member.memberId
  const ledger = team['ledger'] as AgentTeamLedger
  const origin = originExecutionFixture(team, memberId)
  await origin.read()!.agent.whenIdle()

  const beta = WorkspaceId(`workspace:entrance-${tag}-B`)
  harness.workspaces.set(beta, { id: beta, path: harness.checkout, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId(`${tag}-join`), workspaceId: beta, memberId })
  const created = await harness.ctx.agents.create({ sessionId: SessionId(`session:entrance-${tag}-B`) })
  installModelSelection(created.agent.ctx, { current: { provider: 'mock', model: 'mock' }, assembled: undefined })
  await harness.ctx.agentPresets.mount(created.agent.ctx, 'team-member')
  await ledger.createExecutionBinding({
    requestId: requestId(`${tag}-bind`), actor: agentTeamHostActor(), memberId,
    workspaceId: beta, sessionId: created.agent.session.id,
  })
  const keyB: WorkspaceExecutionKey = { memberId, workspaceId: beta }
  team['executionOwners'].install(keyB, created)
  await created.agent.whenIdle()

  const member = ledger.getMember(memberId)!
  const memoryHost = (team as unknown as {
    memoryHost: { install(agent: unknown): Promise<void> }
  }).memoryHost
  const agentA = origin.read()!.agent
  const agentB = created.agent
  return {
    harness, team, ledger, memberId, canonicalRoot: member.privateMemoryPath, agentA, agentB, beta, keyB,
    memoryRead: agent => team.memoryForAgent(agent as never, { action: 'read', filePath: 'memory.md' }, signal()),
    memoryCommit: (agent, baseRevision, content) => team.memoryForAgent(
      agent as never, { action: 'commit', filePath: 'memory.md', baseRevision: baseRevision as never, content }, signal()),
    canonicalBytes: async filePath => harness.ctx.fs.readText(
      await harness.ctx.fs.resolve(`${member.privateMemoryPath}/${filePath}`)),
    /** Named as a step of its own: this is the fixture completing a wiring, not the product behaving. */
    installMemory: agent => memoryHost.install(agent),
  }
}

it('cell A: after the origin generation moves on, the entrance refuses both read and write', async () => {
  const w = await addressWorld('a')

  // Positive control first: without it, a refusal below would also be satisfied by an entrance that
  // refuses everything, which is not the constraint this cell exists to pin.
  const before = await w.memoryRead(w.agentA)
  expect(before.kind, 'A: the origin address reads its own memory before any generation move').toBe('read')
  expect(contentOf(before), 'A: the read returns the Member scaffold').toContain('Member memory')
  const seeded = await w.memoryCommit(w.agentA, revisionOf(before), 'A: written at the captured generation')
  expect(seeded.kind, 'A: and it really can write at the captured generation').toBe('committed')
  expect(await w.canonicalBytes('memory.md'), 'A: the write landed').toBe('A: written at the captured generation')

  // The production ledger operation that moves a generation on while keeping the same Session.
  const binding = w.ledger.executionBindingOf(w.memberId, w.ledger.getMember(w.memberId)!.workspaceId)!
  await w.ledger.replaceExecutionBinding({
    requestId: requestId('cell-a-bump'), actor: agentTeamHostActor(), memberId: w.memberId,
    workspaceId: w.ledger.getMember(w.memberId)!.workspaceId,
    expectedSessionId: binding.currentSessionId, expectedGeneration: binding.generation,
    sessionId: binding.currentSessionId,
  })
  expect(w.ledger.executionBindingOf(w.memberId, w.ledger.getMember(w.memberId)!.workspaceId)!.generation,
    'A: the generation really moved, so the refusal below is about a moved world').toBe(binding.generation + 1)

  const read = await w.memoryRead(w.agentA)
  expect(read.kind, 'A: a read from the captured generation is refused').toBe('rejected')
  expect(reasonOf(read), 'A: and it says the capture moved, not something vague').toBe(CAPTURE_MOVED)

  const write = await w.memoryCommit(w.agentA, revisionOf(before), 'A: written from the stale generation')
  expect(write.kind, 'A: a write from the captured generation is refused').toBe('rejected')
  expect(reasonOf(write), 'A: with the same sentence, because one gate answers both').toBe(CAPTURE_MOVED)
  expect(await w.canonicalBytes('memory.md'), 'A: the refused write left the bytes alone')
    .toBe('A: written at the captured generation')
}, 120_000)

it('cell B: two addresses share one canonical root, so one base revision yields one commit and one conflict', async () => {
  const w = await addressWorld('b')
  await w.installMemory(w.agentB)

  // The address-relevant reading, and the only one that is not also true of two Sessions of one address:
  // the canonical root is derived per MEMBER. Two addresses that produced two roots would make "zero loss"
  // a statement about two files; the assertion is a string identity, not a shape.
  const port = new HostMemoryQualification(w.harness.ctx, { submissionTool: 'team_memory' })
  const rootA = port.qualify(w.agentA as never)!.canonicalRoot
  const rootB = port.qualify(w.agentB as never)!.canonicalRoot
  expect(rootB, 'B: both addresses are handed the same canonical root').toBe(rootA)
  expect(rootA.endsWith(w.canonicalRoot), 'B: and that root is the Member route on disk').toBe(true)

  const readA = await w.memoryRead(w.agentA)
  const readB = await w.memoryRead(w.agentB)
  expect(readA.kind, 'B: address A reads').toBe('read')
  expect(readB.kind, 'B: address B reads the same file').toBe('read')
  expect(revisionOf(readB).version, 'B: both addresses read the same revision string')
    .toBe(revisionOf(readA).version)

  // Same base revision from both ends: exactly one commit, exactly one refusal. Sequential on purpose —
  // a raced pair would make "which one won" a property of the scheduler instead of of the constraint.
  const first = await w.memoryCommit(w.agentA, revisionOf(readA), 'B: first writer')
  expect(first.kind, 'B: the first writer commits').toBe('committed')
  const second = await w.memoryCommit(w.agentB, revisionOf(readB), 'B: second writer from the same base')
  expect(second.kind, 'B: the second writer from the same base conflicts').toBe('conflict')
  expect(await w.canonicalBytes('memory.md'), 'B: zero loss — the loser wrote nothing').toBe('B: first writer')

  // The retry the contract asks for: re-read, commit against the fresh revision, then read it back from
  // the OTHER address, which is the half that makes this a two-address cell rather than a CAS cell.
  const fresh = await w.memoryRead(w.agentB)
  const retried = await w.memoryCommit(w.agentB, revisionOf(fresh), 'B: retried from B')
  expect(retried.kind, 'B: the retry after a fresh read commits').toBe('committed')
  const seenByA = await w.memoryRead(w.agentA)
  expect(contentOf(seenByA), 'B: address A reads what address B committed').toBe('B: retried from B')
}, 120_000)

it('cell C: after the address leaves its Workspace, the entrance refuses its read and its write', async () => {
  const w = await addressWorld('c')
  await w.installMemory(w.agentB)

  // Positive control: the address reads and writes before the leave, so the refusals below are the
  // transition, not a world where B never had an installation.
  const before = await w.memoryRead(w.agentB)
  expect(before.kind, 'C: address B reads its memory before the leave').toBe('read')
  const landed = await w.memoryCommit(w.agentB, revisionOf(before), 'C: written before the leave')
  expect(landed.kind, 'C: and writes before the leave').toBe('committed')

  // The production path, not a bare ledger drive: `leaveWorkspace` is what converges the address.
  const left = await w.team.leaveWorkspace({
    requestId: requestId('cell-c-leave'), workspaceId: w.beta, memberId: w.memberId,
  })
  expect(String(left.receipt.operationId).length > 0, 'C: the leave committed an operation').toBe(true)
  expect(w.ledger.executionBindingOf(w.memberId, w.beta)?.state, 'C: the Binding row reads retired')
    .toBe('retired')
  expect(w.team['executionOwners'].lookup(w.keyB) === undefined, 'C: the owners entry is gone').toBe(true)

  // Both faces of the entrance answer the FIRST gate — release drained this Agent's installation before
  // any capture comparison could run — so the sentence is the installation one, not the capture one.
  const read = await w.memoryRead(w.agentB)
  expect(read.kind, 'C: a read from the retired address is refused').toBe('rejected')
  expect(reasonOf(read), 'C: with the installation sentence, because release ran first').toBe(NOT_INSTALLED)

  const write = await w.memoryCommit(w.agentB, revisionOf(before), 'C: written from the retired address')
  expect(write.kind, 'C: a write from the retired address is refused').toBe('rejected')
  expect(reasonOf(write), 'C: with the same sentence').toBe(NOT_INSTALLED)
  expect(await w.canonicalBytes('memory.md'), 'C: the refused write changed nothing')
    .toBe('C: written before the leave')

  // The counter-example the card names: a leave that disabled EVERY address would turn both assertions
  // above green while the Member lost its private memory. A still reads, and still sees the same bytes.
  const stillThere = await w.memoryRead(w.agentA)
  expect(stillThere.kind, 'C: the other address still reads').toBe('read')
  expect(contentOf(stillThere), 'C: and it reads the bytes written before the leave')
    .toBe('C: written before the leave')
}, 120_000)

it('cell D2: two Members hold two recorded roots, and neither entrance reaches the other', async () => {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 8; index += 1) adapter.enqueue(textResponse('noted'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  await harness.ctx.plugin(FsLocal, { cwd: harness.root })
  const team = harness.ctx.agentTeam
  const ledger = team['ledger'] as AgentTeamLedger
  const ids: AgentTeamMemberId[] = []
  for (const handle of ['entrance-x', 'entrance-y']) {
    const added = await team.addMember({
      requestId: requestId(`d2-${handle}`), workspaceId: harness.workspaceId,
      handle, description: '', presetId: 'team-member', projectRefs: [],
    })
    ids.push(added.status.member.memberId)
  }
  const [xId, yId] = ids as unknown as [AgentTeamMemberId, AgentTeamMemberId]
  const memberX = ledger.getMember(xId)!
  const memberY = ledger.getMember(yId)!
  const agentOf = (memberId: AgentTeamMemberId): unknown => harness.ctx.agents.get(
    ledger.executionBindingOf(memberId, harness.workspaceId)!.currentSessionId)!
  const agentX = agentOf(xId)
  const agentY = agentOf(yId)
  const read = (agent: unknown) => team.memoryForAgent(agent as never, { action: 'read', filePath: 'memory.md' }, signal())
  const commit = (agent: unknown, baseRevision: unknown, content: string) => team.memoryForAgent(
    agent as never, { action: 'commit', filePath: 'memory.md', baseRevision: baseRevision as never, content }, signal())

  // D2 is about ROOTS, so it reads the roots the ledger recorded — not a pure function recomputed here:
  // a derivation that agrees with itself would stay green while the two Members shared a directory.
  expect(memberY.privateMemoryPath, 'D2: the two recorded roots are different strings')
    .not.toBe(memberX.privateMemoryPath)
  expect(memberX.privateMemoryPath.includes(xId.replaceAll(':', '-')), 'D2: X root carries X').toBe(true)
  expect(memberY.privateMemoryPath.includes(yId.replaceAll(':', '-')), 'D2: Y root carries Y').toBe(true)
  expect(memberX.privateMemoryPath.includes(yId.replaceAll(':', '-')), 'D2: X root does not carry Y').toBe(false)

  const seededY = await read(agentY)
  const wroteY = await commit(agentY, revisionOf(seededY), 'MARKER-Y-ONLY')
  expect(wroteY.kind, 'D2: Y writes its own index').toBe('committed')

  const readX = await read(agentX)
  expect(readX.kind, 'D2: X reads through its own entrance').toBe('read')
  expect(contentOf(readX).includes('MARKER-Y-ONLY'), 'D2: X never sees Y bytes').toBe(false)
  expect(contentOf(readX).includes('Member memory'), 'D2: X still sees its own scaffold').toBe(true)
  expect(contentOf(await read(agentY)).includes('MARKER-Y-ONLY'), 'D2: and Y sees its own write').toBe(true)
}, 120_000)
