/**
 * K4 in issue 49: the origin caller address is fixed BEFORE the wait it guards,
 * not re-derived after it.
 *
 * These cells observe one thing on a real hold: whether the caller's origin
 * address was already taken when the hold opened, and whether a later check
 * re-takes it. They do not rewrite a durable Member row and they do not
 * substitute a ledger answer — the address value is immutable in this contract,
 * so the only observable face is WHEN and BY WHOM it is derived.
 *
 * `executionHandleFor` derives the origin once per call to refuse another
 * Workspace: that is K1's own implementation, not a caller re-capturing, so the
 * caller-side count excludes it by delegation depth (issue 49 §5).
 */

import { afterEach, expect, it, vi } from 'vitest'

import { bootMemberHarness, requestId, ScriptedAdapter } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import type { OriginExecutionFixture } from './helpers/origin-execution-fixture.ts'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamMemberId } from '../src/types.ts'

const boots: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
  vi.restoreAllMocks()
})

type Key = { readonly memberId: AgentTeamMemberId; readonly workspaceId: WorkspaceId }

/** The caller windows K4 names, reached the way the Host's own lifecycle reaches them. */
interface HostInternals {
  originExecutionKeyFor: (memberId: AgentTeamMemberId) => Key | undefined
  executionHandleFor: (key: Key) => AgentHandle | undefined
  currentOriginBindingFor: (memberId: AgentTeamMemberId, actualSessionId: unknown, expected?: unknown) => unknown
  currentWorkspaceBindingFor: (memberId: AgentTeamMemberId, workspaceId: WorkspaceId, actualSessionId: unknown, expected?: unknown) => unknown
  optionalToolExecutionOwner: (key: { readonly memberId: AgentTeamMemberId; readonly workspaceId: WorkspaceId }) => { readonly current: () => boolean } | undefined
  runAcceptanceCompaction: (agent: Agent, memberId: AgentTeamMemberId, engine: unknown) => Promise<void>
  notifyMemberAtWake: (memberId: AgentTeamMemberId, agent: Agent, cause: unknown, sequenced: boolean) => Promise<void>
  wakeGateFor: (agent: Agent) => Promise<Error | undefined>
  executionOwners: {
    forAgent: (agent: Agent) => { readonly key: Key } | undefined
    lookup: (key: Key) => { readonly handle: AgentHandle } | undefined
  }
  recoverNotificationBookkeeping: (...args: unknown[]) => Promise<unknown>
  verifyRecoveryDurability: (...args: unknown[]) => Promise<unknown>
  sessionReader: { read: (sessionId: unknown) => Promise<unknown> }
}

/** One observation: a wait boundary opened, an origin address was derived, an entry was read, or a key was handed to the execution lookup. */
interface Step {
  readonly kind: 'wait' | 'derive' | 'capture' | 'lookup'
  readonly frames: readonly string[]
  /** The key a capture returned or a lookup received, as a flat value. */
  readonly key?: Key | undefined
}

interface Subject {
  readonly harness: MemberBootResult
  readonly team: MemberBootResult['ctx']['agentTeam']
  readonly host: HostInternals
  readonly memberId: AgentTeamMemberId
  readonly fixture: OriginExecutionFixture
  readonly captured: AgentHandle
  readonly agent: Agent
}

/** One real Member on its real origin entry, converged to a true idle boundary. */
async function subject(tag: string): Promise<Subject> {
  const adapter = new ScriptedAdapter()
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId,
    name: `caller window ${tag}`, description: 'origin caller key window',
  })
  const added = await team.addMember({
    requestId: requestId(`${tag}-add`), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const fixture = originExecutionFixture(team, memberId)
  const captured = fixture.read()!
  await captured.agent.whenIdle()
  return { harness, team, host: team as unknown as HostInternals, memberId, fixture, captured, agent: captured.agent }
}

/** Every frame name in the current stack, so a derivation can be attributed to its caller. */
function framesOf(): string[] {
  return (new Error().stack ?? '')
    .split('\n')
    .slice(2)
    .map(line => /([A-Za-z0-9_$]+)\s*\(/.exec(line.replace(/^.*at\s+/, ''))?.[1])
    .filter((name): name is string => name !== undefined)
}

/** Record each origin derivation with the caller that made it. Delegates to the real entry every time. */
function traceAddressUse(host: HostInternals, into?: Step[]): Step[] {
  const steps: Step[] = into ?? []
  const realKey = host.originExecutionKeyFor.bind(host)
  host.originExecutionKeyFor = (memberId: AgentTeamMemberId): Key | undefined => {
    steps.push({ kind: 'derive', frames: framesOf() })
    return realKey(memberId)
  }
  return steps
}

/**
 * Record every read of an Agent's exact entry, with the caller and the key it
 * answered. This is the capture the wake window must make before its gate: the
 * candidate reads `executionOwners.forAgent(agent).key`, which never passes
 * through `originExecutionKeyFor`, so the address tracer above cannot see it.
 */
function traceEntryCapture(host: HostInternals, into?: Step[]): Step[] {
  const steps: Step[] = into ?? []
  const owners = host.executionOwners
  const real = owners.forAgent.bind(owners)
  owners.forAgent = (agent: Agent) => {
    const entry = real(agent)
    steps.push({ kind: 'capture', frames: framesOf(), key: entry?.key })
    return entry
  }
  return steps
}

/** Record every key handed to the execution lookup, so the key used after the gate can be compared with the captured one. */
function traceKeyedLookup(host: HostInternals, into?: Step[]): Step[] {
  const steps: Step[] = into ?? []
  const owners = host.executionOwners
  const real = owners.lookup.bind(owners)
  owners.lookup = (key: Key) => {
    steps.push({ kind: 'lookup', frames: framesOf(), key })
    return real(key)
  }
  return steps
}

/** Hold the idle wait `runAcceptanceCompaction` starts with, after the REAL wait has settled. */
function holdIdle(agent: Agent, steps: Step[]) {
  const real = agent.whenIdle.bind(agent)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const spy = vi.spyOn(agent, 'whenIdle').mockImplementation(async () => {
    await real()
    steps.push({ kind: 'wait', frames: ['whenIdle'] })
    entered.resolve()
    await release.promise
  })
  return { entered: entered.promise, release: () => release.resolve(), restore: () => spy.mockRestore() }
}

/** Hold the real wake gate, after the gate itself has answered. */
function holdWakeGate(host: HostInternals, steps: Step[]) {
  const real = host.wakeGateFor.bind(host)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  host.wakeGateFor = async (agent: Agent): Promise<Error | undefined> => {
    const gate = await real(agent)
    steps.push({ kind: 'wait', frames: ['wakeGateFor'] })
    entered.resolve()
    await release.promise
    return gate
  }
  return { entered: entered.promise, release: () => release.resolve(), restore: () => { host.wakeGateFor = real } }
}

/** Captures whose DIRECT caller is `name`. `frames.includes` would also match a
 * capture made deeper in its stack (memberForAgent runs under the same window),
 * so the ordering assertion would read the wrong step. */
const capturesBy = (steps: Step[], name: string): number[] =>
  steps.flatMap((step, index) => (step.kind === 'capture' && step.frames[1] === name ? [index] : []))
const derivedBy = (steps: Step[], name: string): number[] =>
  steps.flatMap((step, index) => (step.kind === 'derive' && step.frames.includes(name) ? [index] : []))
const waitAt = (steps: Step[], name: string): number =>
  steps.findIndex(step => step.kind === 'wait' && step.frames.includes(name))

it('W1: the acceptance-compaction window takes its origin address before the idle wait', async () => {
  const s = await subject('acceptance-window')
  const steps = traceAddressUse(s.host)
  const hold = holdIdle(s.agent, steps)
  const engine = { compactNow: async () => null }
  let run: Promise<void> | undefined
  try {
    run = s.host.runAcceptanceCompaction(s.agent, s.memberId, engine)
    await hold.entered
    hold.release()
    await run
  } finally {
    hold.release()
    await run?.catch(() => undefined)
    hold.restore()
  }
  const waited = waitAt(steps, 'whenIdle')
  const derived = derivedBy(steps, 'runAcceptanceCompaction')
  expect(derived.length, 'the window derives the origin address at all').toBeGreaterThan(0)
  expect(waited !== -1 && derived[0]! < waited,
    'the origin address is fixed before the idle wait settles, not derived after it').toBe(true)
}, 60_000)

it('W1 control: the same idle wait with its origin unchanged reaches compaction', async () => {
  const s = await subject('acceptance-legal')
  const steps = traceAddressUse(s.host)
  const hold = holdIdle(s.agent, steps)
  let compactions = 0
  const engine = { compactNow: async () => { compactions += 1; return null } }
  let run: Promise<void> | undefined
  try {
    run = s.host.runAcceptanceCompaction(s.agent, s.memberId, engine)
    await hold.entered
    hold.release()
    await run
  } finally {
    hold.release()
    await run?.catch(() => undefined)
    hold.restore()
  }
  expect(compactions, 'the legal window proceeds to compaction').toBe(1)
}, 60_000)

it('W2: the wake window takes its origin address before the wake gate is awaited', async () => {
  const s = await subject('wake-window')
  // One shared log: three tracers write into it so their step indices are comparable.
  const steps: Step[] = []
  traceAddressUse(s.host, steps)
  traceEntryCapture(s.host, steps)
  traceKeyedLookup(s.host, steps)
  const hold = holdWakeGate(s.host, steps)
  let run: Promise<void> | undefined
  try {
    run = s.host.notifyMemberAtWake(s.memberId, s.agent, { kind: 'activation' }, false)
    await hold.entered
    hold.release()
    await run
  } finally {
    hold.release()
    await run?.catch(() => undefined)
    hold.restore()
  }
  const waited = waitAt(steps, 'wakeGateFor')
  expect(waited, 'the wake gate really opened on this call').toBeGreaterThanOrEqual(0)

  // The address this wake works with is the Agent's exact entry, read as a VALUE
  // before the gate. Counting origin derivations cannot see it: the candidate
  // reads `executionOwners.forAgent(agent).key`, which never passes through
  // `originExecutionKeyFor`, and the first origin derivation it does produce is
  // the origin-only Adapter re-check inside `executionHandleFor` AFTER the gate.
  const captures = capturesBy(steps, 'notifyMemberAtWake')
  expect(captures.length, 'the wake window reads the exact entry at all').toBeGreaterThan(0)
  expect(captures[0]! < waited,
    'the entry is captured before the wake gate is awaited, not after it answers').toBe(true)
  const capturedKey = steps[captures[0]!]!.key
  expect(capturedKey === undefined ? 'none' : String(capturedKey.workspaceId), 'the capture answered a real entry')
    .toBe(String(s.fixture.key.workspaceId))

  // The re-check after the gate must consume that captured value. Re-deriving the
  // address there would be a re-selection, which is what this window forbids.
  // Objective identity, not a call count: the window holds ONE captured value and
  // hands that same value over after the gate. Counting origin derivations would
  // vary with whatever the downstream lookup does internally; which object it was
  // given does not.
  const lookups = steps
    .map((step, index) => ({ step, index }))
    .filter(item => item.index > waited && item.step.kind === 'lookup' && item.step.frames.includes('notifyMemberAtWake'))
  expect(lookups.length, 'the window looks the execution up again after the gate').toBeGreaterThan(0)
  // The CONTRACT: the re-check consumes the address fixed before the gate. A
  // defence-in-depth copy of that address still satisfies it, so this compares
  // the two halves and nothing else.
  const passedKey = lookups[0]!.step.key
  expect(passedKey === undefined ? 'none' : [String(passedKey.memberId), String(passedKey.workspaceId)],
    'the re-check consumes the address fixed before the gate, not one re-selected after it')
    .toEqual([String(capturedKey?.memberId), String(capturedKey?.workspaceId)])

}, 60_000)

it('W2 control: the same wake wait with its origin unchanged finds the captured handle', async () => {
  const s = await subject('wake-legal')
  // The window's address is the Agent's exact entry, so the entry capture is the
  // instrument that can see it. Counting origin derivations measured the old
  // origin-gated read inside the window, which card 10 removed: that count is 0
  // now precisely because the wake consumes the entry key it captured, which is
  // the contract this control exists for (W2 above states the same limit).
  const steps: Step[] = []
  traceAddressUse(s.host, steps)
  traceEntryCapture(s.host, steps)
  const deliver = vi.spyOn(s.host as unknown as { deliverInboxNotice: (...args: unknown[]) => unknown }, 'deliverInboxNotice')
  const hold = holdWakeGate(s.host, steps)
  let run: Promise<void> | undefined
  try {
    run = s.host.notifyMemberAtWake(s.memberId, s.agent, { kind: 'activation' }, false)
    await hold.entered
    hold.release()
    await run
  } finally {
    hold.release()
    await run?.catch(() => undefined)
    hold.restore()
  }
  expect(capturesBy(steps, 'notifyMemberAtWake').length, 'the wake window took an address').toBeGreaterThan(0)
  expect(deliver.mock.calls.length, 'and the unchanged origin wake still delivers once').toBe(1)
  expect(deliver.mock.calls[0]![0] === s.captured.agent, 'through the very Agent this key holds').toBe(true)
  expect(s.fixture.read() === s.captured, 'the captured handle is still the entry under this key').toBe(true)
}, 60_000)

/**
 * Hold the real stored read the recovery window awaits, and record every origin
 * derivation that happens inside that window AFTER the read is in flight.
 *
 * A derivation made at the window's own entry lands before the hold and is the
 * captured address the contract asks for; one made after it is the caller
 * re-taking the address per check. `executionHandleFor`'s own K1 guard is
 * excluded by delegation depth: the frames before `scopeOwns` name it.
 */
function holdRecoveryRead(host: HostInternals) {
  const states: Array<{ afterHold: string[]; opened: boolean }> = []
  let current: { afterHold: string[]; opened: boolean } | undefined
  let inside = 0
  const realKey = host.originExecutionKeyFor.bind(host)
  const realRead = host.recoverNotificationBookkeeping.bind(host)
  const realFlush = host.verifyRecoveryDurability.bind(host)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const reader = host.sessionReader
  const realStoredRead = reader.read.bind(reader)

  host.recoverNotificationBookkeeping = async (...args: unknown[]) => {
    const state = { afterHold: [] as string[], opened: false }
    states.push(state)
    const previous = current
    current = state
    inside += 1
    try { return await realRead(...args) } finally { inside -= 1; current = previous }
  }
  host.verifyRecoveryDurability = async (...args: unknown[]) => {
    const state = { afterHold: [] as string[], opened: false }
    states.push(state)
    const previous = current
    current = state
    inside += 1
    try { return await realFlush(...args) } finally { inside -= 1; current = previous }
  }
  host.originExecutionKeyFor = (memberId: AgentTeamMemberId): Key | undefined => {
    if (inside > 0 && current !== undefined && current.opened) {
      const frames = framesOf()
      const scope = frames.indexOf('scopeOwns')
      const before = scope === -1 ? [] : frames.slice(0, scope)
      if (scope !== -1 && !before.includes('executionHandleFor')) current.afterHold.push(frames.join('<'))
    }
    return realKey(memberId)
  }
  reader.read = async (sessionId: unknown) => {
    const out = await realStoredRead(sessionId)
    if (inside > 0 && current !== undefined && !current.opened) {
      current.opened = true
      entered.resolve()
      await release.promise
    }
    return out
  }
  return {
    entered: entered.promise,
    release: () => release.resolve(),
    opened: () => states.filter(state => state.opened).length,
    afterHold: () => states.flatMap(state => state.afterHold),
    restore: () => {
      host.recoverNotificationBookkeeping = realRead
      host.verifyRecoveryDurability = realFlush
      host.originExecutionKeyFor = realKey
      reader.read = realStoredRead
    },
  }
}

it('W3: the recovery read holds its entry key when the stored read is in flight', async () => {
  const s = await subject('recovery-window')
  const hold = holdRecoveryRead(s.host)
  let state: string | undefined
  let availability: string | undefined
  const run = s.team.recoverMember({
    requestId: requestId('recovery-window-recover'), workspaceId: s.fixture.key.workspaceId, memberId: s.memberId,
  }).then(result => { state = result.status.member.state; availability = result.status.availability })
  try {
    await hold.entered
    hold.release()
    await run
  } finally {
    hold.release()
    await run.catch(() => undefined)
    hold.restore()
  }
  expect(hold.opened(), 'the stored read really was in flight inside the recovery window').toBeGreaterThan(0)
  expect(state === 'enabled' && availability === 'active', 'the legal recovery completes').toBe(true)
  expect(hold.afterHold().length,
    'after the stored read is released the caller no longer derives the origin address').toBe(0)
}, 60_000)

it('W4: the Held review qualifies with its caller coordinates instead of re-deriving the origin', async () => {
  const s = await subject('held-review')
  const originReadsFromHeld: string[][] = []
  const explicitReads: Array<{ workspaceId: string }> = []
  const realOrigin = s.host.currentOriginBindingFor.bind(s.host)
  const realExplicit = s.host.currentWorkspaceBindingFor.bind(s.host)
  s.host.currentOriginBindingFor = (memberId: AgentTeamMemberId, session: unknown, expected?: unknown) => {
    const frames = framesOf()
    if (frames.includes('optionalToolExecutionOwnerHeld')) originReadsFromHeld.push(frames)
    return realOrigin(memberId, session, expected)
  }
  s.host.currentWorkspaceBindingFor = (memberId: AgentTeamMemberId, workspaceId: WorkspaceId, session: unknown, expected?: unknown) => {
    explicitReads.push({ workspaceId: String(workspaceId) })
    return realExplicit(memberId, workspaceId, session, expected)
  }
  let held: boolean | undefined
  try {
    // The entry takes a WorkspaceExecutionKey, not a bare Member id: passing the
    // id reaches `lookup` with `key.memberId === undefined` and answers nothing,
    // so the premise would fail on a call shape rather than on the review under
    // test. The origin address is the one this window holds.
    const owner = s.host.optionalToolExecutionOwner(s.fixture.key)
    expect(owner !== undefined, 'the fixture Member really holds an origin owner').toBe(true)
    held = owner!.current()
  } finally {
    s.host.currentOriginBindingFor = realOrigin
    s.host.currentWorkspaceBindingFor = realExplicit
  }
  expect(held, 'the legal Held review reports the origin as still held').toBe(true)
  expect(originReadsFromHeld.length,
    'the Held review does not re-derive the origin address: it qualifies with the coordinates it was handed').toBe(0)
  expect(explicitReads.length, 'the Held review qualifies through the explicit Workspace reader').toBeGreaterThan(0)
  expect(explicitReads.every(read => read.workspaceId === String(s.fixture.key.workspaceId)),
    'the explicit reader is asked for the Member captured Workspace, not for whatever the row says now').toBe(true)
}, 60_000)

it('W5: the recovery read and flush qualify through the explicit reader with the captured address', async () => {
  const s = await subject('recovery-explicit')
  const originReads: string[][] = []
  const explicitReads: Array<{ workspaceId: string }> = []
  const realOrigin = s.host.currentOriginBindingFor.bind(s.host)
  const realExplicit = s.host.currentWorkspaceBindingFor.bind(s.host)
  const closureNames = ['recoverNotificationBookkeeping', 'verifyRecoveryDurability', 'eligibleToRead', 'superseded', 'ownerQualified']
  s.host.currentOriginBindingFor = (memberId: AgentTeamMemberId, session: unknown, expected?: unknown) => {
    const frames = framesOf()
    if (frames.some(name => closureNames.includes(name))) originReads.push(frames)
    return realOrigin(memberId, session, expected)
  }
  s.host.currentWorkspaceBindingFor = (memberId: AgentTeamMemberId, workspaceId: WorkspaceId, session: unknown, expected?: unknown) => {
    explicitReads.push({ workspaceId: String(workspaceId) })
    return realExplicit(memberId, workspaceId, session, expected)
  }
  let state: string | undefined
  let availability: string | undefined
  try {
    const recovery = await s.team.recoverMember({
      requestId: requestId('recovery-explicit-recover'), workspaceId: s.fixture.key.workspaceId, memberId: s.memberId,
    })
    state = recovery.status.member.state
    availability = recovery.status.availability
  } finally {
    s.host.currentOriginBindingFor = realOrigin
    s.host.currentWorkspaceBindingFor = realExplicit
  }
  expect(state === 'enabled' && availability === 'active', 'the legal recovery completes').toBe(true)
  expect(explicitReads.length, 'the explicit reader really answers inside these windows').toBeGreaterThan(0)
  expect(explicitReads.every(read => read.workspaceId === String(s.fixture.key.workspaceId)),
    'the explicit reader is asked for the Member captured Workspace').toBe(true)
  expect(originReads.length,
    'no recovery qualification re-derives the origin address through the origin reader').toBe(0)
}, 60_000)
