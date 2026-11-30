/**
 * One Member's two Workspace addresses read their own context and end their own
 * execution — never the other address's.
 *
 * MVP-A decision 4 asks that each Workspace Session load its own Workspace's
 * engineering instructions and working-memory entry without automatically
 * receiving the other one's; decision 7's local half asks that one address's
 * suspend, resume or leave never pollutes another address. Both mechanisms are
 * present in `src`; what this file pins is that they hold in the assembled
 * product, measured on the two surfaces a Member actually sees.
 *
 * Seven cells, one `it` each, each over its own world:
 *   D4a  each address's Session carries the cwd of its own Workspace — the
 *        value the shipped instruction loader reads, and the only thing that
 *        can make D4b possible.
 *   D4b  each address loads its own AGENTS.md: the origin block carries the
 *        origin marker and never the second address's. Read from the
 *        `agent-instructions` message, not from `member-context`'s Workspace
 *        list — that list naming every address's path is the design, so
 *        asserting isolation there would judge a correct implementation a
 *        defect.
 *   D4c  the control the two cells above rest on: the two markers differ, and
 *        the second address really does load its own. Without it D4b is
 *        satisfied by a world in which nothing loads at all.
 *   D4d  the other direction, which D4b and D4c cannot see: the second
 *        address's block never carries the origin marker either. Decision 4
 *        quantifies over every Session, so each address is one direction and
 *        one direction alone is not the claim.
 *   D7a  suspending one address leaves the other running, and the suspended
 *        address holds no execution to run on.
 *   D7b  resuming one address restores it and leaves the other exactly as it
 *        was — measured after the other address ran a turn, so "unchanged" is
 *        not the arithmetic of zero to zero.
 *   D7c  leaving the second address leaves the first one live and running.
 *
 * What this file does not prove: that the private memory index is per address
 * (it is per Member by design, and decision 4's "working-memory marker" is the
 * Workspace-reachable entry, which is the instruction/cwd layer this file
 * measures); that `leaveWorkspace` converges the leaving address's own
 * execution face (measured open, not closed — see the card); or that decision
 * 7's global half holds, which `workspace-execution-global-exit.spec.ts` owns.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import * as AgentInstructions from '@deepseek-ai/dsh-agent-instructions'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { WorkspaceExecutionKey, WorkspaceExecutionOwners } from '../src/workspace-execution-owners.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

const SECOND_SESSION = SessionId('session:per-address-second')

/**
 * Two markers that cannot be confused for each other. D4c asserts they differ,
 * because with one marker both instruction cells hold for free.
 */
// Declared as `string`: D4c compares the two, and two literal types would be a
// comparison TypeScript can already answer, which it refuses to compile.
const ORIGIN_MARKER: string = 'marker-origin-274'
const SECOND_MARKER: string = 'marker-second-274'

type Handle = NonNullable<ReturnType<WorkspaceExecutionOwners['lookup']>>['handle']

/** Requests the adapter received for one Session, counted by the address they were filed under. */
const requestsOf = (adapter: ScriptedAdapter, session: string): number =>
  adapter.requestSessions.filter(id => String(id) === session).length

/** Assistant turns one Agent's own Session log already holds. */
const turnsOf = (agent: Agent): number =>
  agent.session.ownEvents().filter(event => event.type === 'assistant/message').length

/**
 * The instruction text one Agent actually loaded, or `undefined` when it loaded
 * none. Read from the message the shipped loader writes rather than from any
 * rendered context string: a path named in a context block is not a file read.
 */
const loadedInstructions = (agent: Agent): string | undefined => {
  const blocks = agent.session.ownEvents().flatMap(event => {
    if (event.type !== 'user/message' || event.data.source.kind !== 'agent-instructions') return []
    const message = agent.session.deriveEventMessage(event)
    if (message?.role !== 'user') return []
    return message.content.flatMap(part => part.type === 'text' ? [part.text] : [])
  })
  return blocks.length === 0 ? undefined : blocks.join('\n')
}

const userTurn = (text: string) =>
  createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })

/** Run one whole turn on one address and answer how many adapter requests it took. */
const runTurn = async (adapter: ScriptedAdapter, handle: Handle, text: string): Promise<number> => {
  const before = requestsOf(adapter, String(handle.agent.session.id))
  adapter.enqueue(textResponse(`${String(handle.agent.session.id)} answered`))
  handle.agent.followup(userTurn(text))
  await handle.agent.whenIdle()
  return requestsOf(adapter, String(handle.agent.session.id)) - before
}

/**
 * Give one address the step that loads its instructions. The two activation
 * entries differ: `addMember` wakes the origin address into a turn, while
 * `recoverMember` activates the second address without running a step. A cell
 * that read instructions without stepping would therefore be measuring which
 * entry activated the address, not what the address loads.
 */
const firstStep = (adapter: ScriptedAdapter, handle: Handle): Promise<number> =>
  runTurn(adapter, handle, 'a first step, so this address has loaded its instructions')

/**
 * One Member, a live origin address, and a second Workspace address that is a
 * real execution: a committed Binding plus the Agent the shipped recovery entry
 * activates for it. Nothing here reaches into the Host's activation step.
 *
 * The instruction loader and the filesystem provider it reads through are
 * mounted here, in this world, and deliberately not in the shared harness: the
 * shared harness is a dozen specs' world, and mounting them there would make
 * every other Agent read AGENTS.md from its cwd as well.
 */
async function world(tag: string) {
  const adapter = new ScriptedAdapter()
  // Queued replies cover the activation and participation wakes as well as the
  // turns each cell measures; every cell counts requests and finished turns,
  // never how many replies are still queued.
  for (let index = 0; index < 24; index += 1) adapter.enqueue(textResponse('noted'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  // The same two rows the shipped `cordis.patch.yml` team-member preset carries:
  // `agent-instructions` with its required `maxBytes`, over a real local
  // filesystem. Without the filesystem the loader returns silently, and every
  // marker assertion below would fail for a reason that is not the product.
  await harness.ctx.plugin(FsLocal)
  await harness.ctx.plugin(AgentInstructions, { maxBytes: 65_536 })

  const originPath = harness.checkout
  const secondPath = join(harness.root, `second-${tag}`)
  await mkdir(secondPath, { recursive: true })
  // Each address is its own project root: `findProjectRoot` answers the cwd
  // itself when no marker sits above it, and these two must not share a root —
  // a shared root would hand both addresses one AGENTS.md and make the two
  // markers identical, a defect of this world rather than of the product.
  await writeFile(join(originPath, 'AGENTS.md'), `# origin address\n\n${ORIGIN_MARKER}\n`)
  await writeFile(join(secondPath, 'AGENTS.md'), `# second address\n\n${SECOND_MARKER}\n`)

  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId,
    name: `per address ${tag}`, description: 'per address context and lifecycle',
  })
  const added = await team.addMember({
    requestId: requestId(`${tag}-add`), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const ledger = team['ledger'] as AgentTeamLedger
  const originHandle = originExecutionFixture(team, memberId).read()!
  await originHandle.agent.whenIdle()

  const second = WorkspaceId(`workspace:per-address-${tag}`)
  harness.workspaces.set(second, { id: second, path: secondPath, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId(`${tag}-join`), workspaceId: second, memberId })
  if (originHandle.agent.status !== 'idle') await originHandle.agent.whenIdle()
  const created = await ledger.createExecutionBinding({
    requestId: requestId(`${tag}-bind`), actor: agentTeamHostActor(), memberId,
    workspaceId: second, sessionId: SECOND_SESSION,
  })
  if (!created.committed) throw new Error('the second address holds no committed Binding')

  const originKey: WorkspaceExecutionKey = { memberId, workspaceId: harness.workspaceId }
  const secondKey: WorkspaceExecutionKey = { memberId, workspaceId: second }
  // The shipped recovery entry activates the address it names. Without it the
  // second address is a row nothing executes.
  await team.recoverMember({ requestId: requestId(`${tag}-recover`), memberId, workspaceId: second })
  const owners = team['executionOwners'] as WorkspaceExecutionOwners
  const origin = owners.lookup(originKey)?.handle
  const beta = owners.lookup(secondKey)?.handle
  if (origin === undefined || beta === undefined) throw new Error('an address did not activate')
  await Promise.all([origin.agent.whenIdle(), beta.agent.whenIdle()])

  return {
    adapter, harness, team, ledger, owners, memberId, origin, beta,
    originKey, secondKey, originPath, secondPath,
  }
}

// ── 决策 4:每址装载自己的上下文 ─────────────────────────────────────────────

it('D4a: each address Session carries the cwd of the Workspace it runs in', async () => {
  const w = await world('cwd')
  const originCwd = w.origin.agent.session.header.cwd
  const secondCwd = w.beta.agent.session.header.cwd
  // Pinned first: with no cwd the instruction loader falls back to the fixture's
  // default directory, which is this repository's root — and the instruction
  // cells below would then be red for a reason that is not the product.
  expect(typeof originCwd, 'the origin Session carries a cwd').toBe('string')
  expect(originCwd, 'the origin address runs in the path its Workspace names').toBe(w.originPath)
  expect(secondCwd, 'the second address runs in its own path').toBe(w.secondPath)
  // Compared as a scalar: a failed `not.toBe` on two paths feeds them to
  // vitest's equality probe, which can throw instead of reporting a red line.
  expect(originCwd === secondCwd, 'the two addresses do not share one cwd').toBe(false)
})

it('D4b: each address loads its own engineering instructions', async () => {
  const w = await world('instructions')
  const originText = loadedInstructions(w.origin.agent)
  expect(typeof w.origin.agent.session.header.cwd, 'the origin Session carries a cwd').toBe('string')
  expect(originText, 'the origin address loaded an instruction block at all').toBeDefined()
  expect(originText!.includes(ORIGIN_MARKER), 'its block carries the origin marker').toBe(true)
  expect(originText!.includes(SECOND_MARKER), 'and never the second address marker').toBe(false)
})

it('D4c: the control — the two markers differ, and the second address loads its own', async () => {
  const w = await world('control')
  // The second address is activated by `recoverMember`, which runs no step; the
  // cell gives it one, so the reading is "what it loads" and not "which entry
  // activated it". D4a and D4b are satisfied by a world with one marker, and by
  // a world where nothing is loaded at all — this cell is what makes them mean
  // something.
  await firstStep(w.adapter, w.beta)
  expect(ORIGIN_MARKER === SECOND_MARKER, 'the two markers are different').toBe(false)
  const secondText = loadedInstructions(w.beta.agent)
  expect(secondText, 'the second address loaded an instruction block at all').toBeDefined()
  expect(secondText!.includes(SECOND_MARKER), 'the second address really loads its own marker').toBe(true)
})

it('D4d: the origin instructions never reach the second address Session', async () => {
  const w = await world('reverse')
  // The step comes first, and that ordering is this cell's premise rather than a
  // second claim: `recoverMember` activates the second address without running a
  // turn, and a negative read over a Session that loaded nothing is true for a
  // reason that is not the product. D4c is the positive control for the world and
  // the loader — it pins that a block loads at all and that the block is the
  // second address's own — so this cell adds only the direction D4c cannot see.
  await firstStep(w.adapter, w.beta)
  const secondText = loadedInstructions(w.beta.agent)
  expect(secondText, 'the second address loaded an instruction block at all').toBeDefined()
  expect(secondText!.includes(ORIGIN_MARKER),
    'and its block never carries the origin address marker').toBe(false)
})

// ── 决策 7 的局部半边:一址的失败不污染另一址 ──────────────────────────────

it('D7a: suspending one address leaves the other address running', async () => {
  const w = await world('suspend')
  const binding = w.ledger.executionBindingOf(w.memberId, w.originKey.workspaceId)
  if (binding === undefined) throw new Error('the origin address holds no Binding to suspend')
  await w.team.suspendMemberAt({
    requestId: requestId('suspend-origin'), memberId: w.memberId, workspaceId: w.originKey.workspaceId,
    expectedSessionId: binding.currentSessionId, expectedGeneration: binding.generation,
  })
  // The control, read before the claim: the suspension has to land on the
  // address it names, or "the other address still runs" is also true of a
  // suspension that did nothing.
  expect(w.owners.lookup(w.originKey)?.handle, 'the suspended address holds no live Agent').toBeUndefined()
  expect(w.team.membersForClient({ workspaceId: w.originKey.workspaceId })
    .find(entry => entry.member.memberId === w.memberId)!.execution?.availability,
  'and the Host reports it as suspended rather than as this Member\'s execution').toBe('suspended')

  const secondSession = String(w.beta.agent.session.id)
  const turnsBefore = turnsOf(w.beta.agent)
  expect(await runTurn(w.adapter, w.beta, 'a turn after the other address was suspended'),
    'the surviving address still reaches the adapter').toBeGreaterThan(0)
  expect(turnsOf(w.beta.agent), 'and it finished its turn').toBeGreaterThan(turnsBefore)
  expect(w.owners.lookup(w.secondKey)?.handle === w.beta, 'the very same Agent still serves it').toBe(true)
  expect(String(w.beta.agent.session.id), 'and it still runs its own Session').toBe(secondSession)
})

it('D7b: resuming one address restores it and leaves the other exactly as it was', async () => {
  const w = await world('resume')
  const beforeSuspend = w.ledger.executionBindingOf(w.memberId, w.originKey.workspaceId)
  if (beforeSuspend === undefined) throw new Error('the origin address holds no Binding to suspend')
  await w.team.suspendMemberAt({
    requestId: requestId('resume-origin-suspend'), memberId: w.memberId, workspaceId: w.originKey.workspaceId,
    expectedSessionId: beforeSuspend.currentSessionId, expectedGeneration: beforeSuspend.generation,
  })
  // The other address runs a turn BEFORE the resume. A reading of zero to zero
  // cannot tell "untouched" from "never ran", and that is the reading a resume
  // cell would otherwise produce for free.
  await runTurn(w.adapter, w.beta, 'a turn before the other address resumed')
  const before = {
    agent: w.owners.lookup(w.secondKey)?.handle,
    binding: w.ledger.executionBindingOf(w.memberId, w.secondKey.workspaceId),
    turns: turnsOf(w.beta.agent),
    requests: requestsOf(w.adapter, String(w.beta.agent.session.id)),
  }
  const suspended = w.ledger.executionBindingOf(w.memberId, w.originKey.workspaceId)
  if (suspended === undefined) throw new Error('the suspended address lost its Binding')
  await w.team.resumeMemberAt({
    requestId: requestId('resume-origin'), memberId: w.memberId, workspaceId: w.originKey.workspaceId,
    expectedSessionId: suspended.currentSessionId, expectedGeneration: suspended.generation,
  })

  const restored = w.owners.lookup(w.originKey)?.handle
  expect(restored === undefined, 'the resumed address is live again').toBe(false)
  expect(restored!.agent.session.header.cwd, 'and it runs its own Workspace path again').toBe(w.originPath)
  // The claim: the other address is untouched, measured against a turn it ran.
  expect(w.owners.lookup(w.secondKey)?.handle === before.agent, 'the other address kept the very same Agent').toBe(true)
  expect(w.ledger.executionBindingOf(w.memberId, w.secondKey.workspaceId), 'and its Binding row is unchanged').toEqual(before.binding)
  expect(turnsOf(w.beta.agent), 'the resume ran no turn on the other address').toBe(before.turns)
  expect(requestsOf(w.adapter, String(w.beta.agent.session.id)),
    'and reached the adapter for it no further').toBe(before.requests)
})

it('D7c: leaving the second address leaves the first one live and running', async () => {
  const w = await world('leave')
  const left = await w.team.leaveWorkspace({
    requestId: requestId('leave-second'), workspaceId: w.secondKey.workspaceId, memberId: w.memberId,
  })
  // The leave has to be the leave it claims: a no-op would leave every line
  // below green while proving nothing about pollution.
  expect(left.receipt.operationId, 'the leave committed an operation').toBeDefined()
  expect(w.ledger.participatesIn(w.memberId, w.secondKey.workspaceId),
    'the Member no longer participates in that Workspace').toBe(false)
  expect(w.ledger.participatesIn(w.memberId, w.originKey.workspaceId),
    'and still participates in the origin one').toBe(true)

  const originSession = String(w.origin.agent.session.id)
  const turnsBefore = turnsOf(w.origin.agent)
  expect(await runTurn(w.adapter, w.origin, 'a turn after the other address left'),
    'the remaining address still reaches the adapter').toBeGreaterThan(0)
  expect(turnsOf(w.origin.agent), 'and it finished its turn').toBeGreaterThan(turnsBefore)
  expect(w.owners.lookup(w.originKey)?.handle === w.origin, 'the very same Agent still serves it').toBe(true)
  expect(String(w.origin.agent.session.id), 'and it still runs its own Session').toBe(originSession)
})
