/**
 * N10 B3.5: the installed artifact-process fault windows.
 *
 * Each window owns its own lane home, profile and both durable stores. The
 * chain follows ar 4341 exactly: producer real phase barrier → no extra
 * flush/dispose → OS-confirmed SIGKILL → an independent observer reads ONLY the
 * original SQLite + Session JSONL and leaves evidence of their identity → only
 * then a fresh installed Host (`runProfile`, same home/cwd/profile/paths)
 * recovers and a NEW external fact must produce exactly one fresh batch.
 *
 * No `installLocalBundle` between the kill and the recovery: the staged bundle
 * is installed once, and the recovery reads the producer's original stores.
 */
import { afterEach, it, expect } from 'vitest'
import { chmod, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  b35Env, b35ChildPath, b35RenderedDir, disposeB35World, killWithSigkill,
  spawnB35, stageB35World, type B35World,
} from './__external-agent-team-n10-b35-support.ts'

let world: B35World | undefined
/** Every child spawned in the current test, so a failure never leaks a held process. */
const spawnedChildren: Array<ReturnType<typeof spawnB35>['child']> = []

afterEach(async () => {
  // A failed assertion between the barrier and the SIGKILL must not leave a
  // held child holding the lane's world while it is disposed.
  for (const child of spawnedChildren.splice(0)) child.kill('SIGKILL')
  if (world !== undefined) await disposeB35World(world)
  world = undefined
})

const CHILD = 'n10-b35-child.b35-child.ts'

async function scriptFile(entries: Array<{ text?: string; hold?: boolean }>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-n10-b35-script-'))
  const path = join(root, 'script.json')
  await writeFile(path, JSON.stringify(entries))
  return path
}

const text = (body: string): Array<{ text: string }> => Array.from({ length: 6 }, () => ({ text: body }))

/** Bounded wait for a child report; on timeout, surface its stage markers. */
async function boundedReport(
  child: ReturnType<typeof spawnB35>, label: string, timeoutMs = 90_000,
): Promise<Record<string, unknown>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      child.report,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out; stderr:\n${child.stderr()}`)), timeoutMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

it('boots the staged bundle as an installed artifact process with both stores under the lane home', async () => {
  world = await stageB35World()
  const script = await scriptFile(text('acknowledged'))
  const child = spawnB35(b35ChildPath(CHILD),
    b35Env(world, { N10_B35_ROLE: 'smoke', N10_B35_SCRIPT: script }), b35RenderedDir())
  const report = await boundedReport(child, 'smoke')
  console.log('PROBE_B35_SMOKE', JSON.stringify(report))
  const killed = await killWithSigkill(child.child)
  expect(killed.signal, 'the smoke child was not killed by SIGKILL').toBe('SIGKILL')
  expect(report.ok, 'the installed boot failed').toBe(true)
  expect(report.agentTeamMounted, 'the Team Host row did not mount').toBe(true)
  expect(typeof report.ledgerSize, 'the Team ledger did not exist under the lane home').toBe('number')
  expect(report.ledgerSize as number, 'the Team ledger carried no bytes').toBeGreaterThan(0)
}, 240_000)

interface WindowCase {
  readonly mode: 'admitted' | 'claimed' | 'commit' | 'append' | 'append-cold' | 'append-unflushed' | 'omission'
  readonly label: string
  readonly producerScript: Array<{ text?: string; hold?: boolean }>
  readonly expectProducerAdmissions: number
  readonly expectProducerPhase: string
  /** The durable admissions a fresh Host must already see from the ORIGINAL log. */
  readonly expectRecoveryBefore: number
  /** Fresh batches after one NEW external fact: 1 when the producer's batch settled, 2 when its debt is still owed. */
  readonly expectFreshBatches: number
  /** Overrides the fresh-batch failure text when the count is bound to causes instead of a bare number. */
  readonly expectFreshBatchesNote?: string
  readonly oracle: string
  /** The durable Session log the observer must find in the ORIGINAL store. */
  readonly durable: { readonly present: readonly string[]; readonly absent: readonly string[] }
  /** How many durable user/message events must carry the window's unique target marker. */
  readonly expectTargetHitsDurable?: number
  /** Overrides the generic producer-admissions failure text when the window's honest count reads differently. */
  readonly expectProducerAdmissionsNote?: string
  /** The window freezes the notice's own binding (omissions/factRefs) and crop state instead of a single target message. */
  readonly omitIdentity?: boolean
  /** The window's producer froze the target notice's live index (the 1a/1b rebuild's per-event identity); the legacy F-windows carry no unique target marker in their bodies. */
  readonly freezesTargetMarker?: boolean
}

const WINDOWS: readonly WindowCase[] = [
  {
    mode: 'admitted', label: 'trusted admitted-unread/omission (F01)',
    producerScript: text('acknowledged'), expectProducerAdmissions: 1,
    expectProducerPhase: 'trusted-admitted-unread',
    expectRecoveryBefore: 1, expectFreshBatches: 1,
    oracle: 'the trusted admitted batch is not re-presented; the new fact yields exactly one fresh batch',
    durable: { present: ['user/message', 'request/header', 'assistant/message', 'turn/end'], absent: [] },
    expectTargetHitsDurable: 1,
  },
  {
    mode: 'claimed', label: 'claimed-before-admission (F13)',
    producerScript: text('never reached'), expectProducerAdmissions: 0,
    expectProducerPhase: 'claimed-before-admission',
    expectRecoveryBefore: 0, expectFreshBatches: 2,
    oracle: 'the claimed-but-unadmitted debt is re-presented once, plus the new fact once',
    durable: { present: ['turn/start'], absent: ['user/message', 'request/header', 'turn/end'] },
    expectTargetHitsDurable: 0,
  },
  {
    mode: 'commit', label: 'commit-before-enqueue (F12)',
    producerScript: text('acknowledged'), expectProducerAdmissions: 0,
    expectProducerPhase: 'commit-before-enqueue',
    expectRecoveryBefore: 0, expectFreshBatches: 1,
    oracle: 'no notice was ever enqueued; only the new fact yields a batch',
    durable: { present: [], absent: ['agent/inbox/spliced', 'user/message', 'turn/start'] },
    expectTargetHitsDurable: 0,
  },
  {
    mode: 'append', label: 'user append with a request started but unsettled (§6 contrast A: entered request, no settled outcome)',
    producerScript: [{ hold: true }, ...text('never completed')], expectProducerAdmissions: 1,
    expectProducerPhase: 'user-append-no-request',
    expectRecoveryBefore: 1, expectFreshBatches: 2,
    oracle: 'the persisted append whose request never settled is re-presented once, plus the new fact once',
    durable: { present: ['user/message', 'request/header'], absent: ['assistant/message', 'turn/end'] },
    expectTargetHitsDurable: 1,
  },
  {
    mode: 'append-cold', label: 'durable target input the adapter never received (I05 1a, dated ruling 4871)',
    freezesTargetMarker: true,
    producerScript: text('never sent'), expectProducerAdmissions: 1,
    expectProducerAdmissionsNote: 'the intake user/message is admitted live and durable; only the dispatch is held: admissions=1, adapter=0',
    expectProducerPhase: 'append-durable-adapter-cold',
    expectRecoveryBefore: 1, expectFreshBatches: 2,
    oracle: 'the durable input whose request never started is re-presented once, plus the new fact once',
    // The checkpoint's own flush persisted the intake BEFORE the hold, so the
    // original log carries the target user/message and the request header,
    // while no assistant/turn end ever reached it.
    durable: { present: ['user/message', 'request/header'], absent: ['assistant/message', 'turn/end'] },
    expectTargetHitsDurable: 1,
  },
  {
    mode: 'omission', label: 'cross-Thread omission debt, lane coverage and the persisted body crop (I04/I05)',
    producerScript: text('Acknowledged the omission window.'), expectProducerAdmissions: 2,
    expectProducerAdmissionsNote: 'unexpected notice count (two settled timelies: the first carries the oversized direct body, the second renders the remaining mentions and records the omission debt)',
    expectProducerPhase: 'admitted-omission-crop',
    expectRecoveryBefore: 2, expectFreshBatches: 2,
    expectFreshBatchesNote: 'two recovery-window batches, each bound to its cause: the boot-window debt re-derivation, and the new fact; the duplicate-delivery discriminator is the rendered-body binding below, never this count',
    oracle: 'the settled admitted batch is not re-presented; the new fact yields exactly one fresh batch while the omission debt stays discoverable',
    durable: { present: ['user/message', 'turn/end'], absent: [] },
    expectTargetHitsDurable: 0,
    omitIdentity: true,
  },
  {
    mode: 'append-unflushed', label: 'write refused, hard exit, complete prefix lacks the target input (I05 1b; dated ruling 5015)',
    freezesTargetMarker: true,
    producerScript: text('never sent'), expectProducerAdmissions: 1,
    expectProducerAdmissionsNote: 'the intake user/message is live-only: the checkpoint flush failed on the disclosed read-only fault, admissions=1 live',
    expectProducerPhase: 'append-live-unpersisted',
    expectRecoveryBefore: 0, expectFreshBatches: 2,
    oracle: 'the claimed-but-never-durable debt is re-presented once, plus the new fact once',
    // The disclosed external fault (the session log turning read-only) makes
    // the request checkpoint's flush fail AFTER the pre-step flush persisted
    // the turn boundary: the readable original prefix stops before the intake.
    durable: { present: ['turn/start'], absent: ['user/message', 'request/header', 'assistant/message', 'turn/end'] },
    expectTargetHitsDurable: 0,
  },
]

async function durableLog(world: B35World): Promise<string | undefined> {
  const visit = async (dir: string): Promise<string | undefined> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const child = join(dir, entry.name)
      if (entry.isDirectory()) {
        const found = await visit(child)
        if (found !== undefined) return found
      } else if (entry.name.endsWith('.zstd')) return child
    }
    return undefined
  }
  return visit(world.sessions)
}

for (const window of WINDOWS) {
  it(`B3.5 window ${window.mode}: ${window.label} — SIGKILL, original double-store read, fresh recovery`, async () => {
    world = await stageB35World()
    const producerScript = await scriptFile(window.producerScript)
    const recoveryScript = await scriptFile(text('post-recovery acknowledgement'))
    // One unique target marker per run: it rides the window's own Thread body,
    // so the target user/message is identifiable by content on both planes
    // (the live freeze and the original durable decode) without touching any
    // product behavior.
    const targetMarker = `n10-b35-target-${window.mode}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

    // 1. Producer: a real phase barrier on the installed composition, then a
    //    hold with no cleanup path.
    const producer = spawnB35(b35ChildPath(CHILD),
      b35Env(world, {
        N10_B35_ROLE: 'producer', N10_B35_MODE: window.mode, N10_B35_SCRIPT: producerScript,
        N10_B35_TARGET_MARKER: targetMarker,
      }), b35RenderedDir())
    spawnedChildren.push(producer.child)
    const barrier = await boundedReport(producer, 'producer')
    console.log(`PROBE_B35_PRODUCER_${window.mode.toUpperCase()}`, JSON.stringify(barrier))
    expect(barrier.ok, 'the producer failed before the barrier').toBe(true)
    expect(barrier.agentTeamMounted, 'the Team Host did not mount on the producer').toBe(true)
    expect(barrier.memberSessionLive, 'the Member Session did not boot').toBe(true)
    expect(barrier.phase, 'the producer reached the wrong barrier').toBe(window.expectProducerPhase)
    expect(barrier.noticeAdmissions,
      window.expectProducerAdmissionsNote ?? 'the producer admitted an unexpected number of notices')
      .toBe(window.expectProducerAdmissions)
    const memberSession = String(barrier.memberSession)
    const targetIndex = (barrier.targetLiveIndex ?? {}) as { marker?: boolean; index?: number; binding?: unknown }
    if (window.omitIdentity === true) {
      // The omission window's identity is the notice SET, not one target
      // message: each lane delivers its own notice, each carrying its own
      // shipped binding (lane/batch/hintCutoff/factRefs/omissions, flat on
      // teamFacts). The TARGET is the timely notice that carries the oversized
      // direct body: its persisted text must keep the live body head and the
      // shipped crop marker, and its omission debt must stay discoverable and
      // attributed. The whole-Session admission count is reported separately;
      // the one-bounded-hint-per-recovery-window rule is checked in stage 4.
      const notices = (barrier.notices ?? []) as ReadonlyArray<{
        lane?: string | null; batch?: string | null; hintCutoff?: number | null
        factRefCount?: number; omissionCount?: number
        firstThreadOmissions?: number; secondThreadOmissions?: number; unattributed?: number
        cropObserved?: boolean; cropBodyStillLive?: boolean; textLength?: number
      }>
      expect(notices.length, 'the producer froze no per-notice bindings').toBe(barrier.noticeAdmissions)
      for (const [index, notice] of notices.entries()) {
        expect(notice.lane, `notice ${index} carries no lane binding`).toBeDefined()
        expect(notice.batch, `notice ${index} carries no batch digest binding`).toBeDefined()
        expect(notice.hintCutoff, `notice ${index} carries no hintCutoff binding`).toBeGreaterThan(-1)
      }
      // The TARGET for the crop readout is the TIMELY notice carrying the
      // oversized direct body (re 5663: never the last arbitrary notice): the
      // persisted text must keep the live body head and the shipped crop
      // marker, and it must still attest at least one fact identity.
      const cropNotice = notices.find(notice => notice.cropBodyStillLive === true)
      expect(cropNotice, 'no notice carries the oversized direct body head').toBeDefined()
      expect(cropNotice?.lane, 'the crop-carrying notice is not on the timely lane').toBe('timely')
      expect(cropNotice?.cropObserved,
        'the oversized body was not persisted with the shipped crop marker').toBe(true)
      expect(cropNotice?.textLength, 'the cropped notice lost the live head of its body')
        .toBeGreaterThanOrEqual(8 * 1024)
      expect(cropNotice?.factRefCount, 'the crop-carrying notice rendered no fact identity').toBeGreaterThan(0)
      // The omission debt lives on whichever notice the caps or budget dropped
      // facts from; it must stay discoverable and fully attributed to the
      // constructing Threads. A later timely delivery lawfully withdraws a
      // pending ordinary notice and resets that lane's coverage — the followed
      // Thread's owed debt is therefore asserted on the recovery side, not as
      // a producer-side ordinary-lane notice.
      const omissionNotice = notices.find(notice => (notice.omissionCount ?? 0) > 0)
      expect(omissionNotice, 'no notice recorded the omission debt').toBeDefined()
      expect((omissionNotice?.firstThreadOmissions ?? 0) + (omissionNotice?.secondThreadOmissions ?? 0),
        'the omission debt is not attributable across both constructing Threads').toBeGreaterThan(0)
      expect(omissionNotice?.unattributed, 'a notice carries unattributed omissions').toBe(0)
    } else if (window.freezesTargetMarker === true) {
      expect(targetIndex.marker, 'the target marker was not frozen live').toBe(true)
      expect(targetIndex.index, 'the target user/message was not found among the live events').toBeGreaterThan(-1)
      expect(targetIndex.binding, 'the target notice binding (lane/batch/refs/cutoff) was not frozen').toBeDefined()
    }
    if (window.mode === 'append-cold') {
      expect(barrier.claimed, 'the cold-window input was never claimed').toBe(1)
      expect(barrier.adapterRequests, 'the cold-window adapter started a request').toBe(0)
      expect(barrier.checkpointHoldEntered, 'the checkpoint hold was never entered').toBe(true)
      // Self-guard (dated ruling 4871): the ORIGINAL medium must already
      // carry the same target user/message before the barrier was reported.
      const original = barrier.originalSession as { ok?: boolean; targetNoticeHits?: number }
      expect(original.ok, 'the producer could not read the original medium for its self-guard').toBe(true)
      expect(original.targetNoticeHits, 'the original medium did not carry the target user/message at the barrier').toBe(1)
    }
    if (window.mode === 'append-unflushed') {
      expect(barrier.claimed, 'the unflushed-window input was never claimed').toBe(1)
      expect(barrier.adapterRequests, 'the unflushed-window adapter started a request').toBe(0)
      const fault = barrier.fault as { kind?: string; path?: string; mode?: string } | undefined
      expect(fault?.kind, 'the disclosed read-only fault was not armed').toBe('session-log-read-only')
      const original = barrier.originalSession as { ok?: boolean; targetNoticeHits?: number }
      expect(original.ok, 'the producer could not read the original medium for its self-guard').toBe(true)
      expect(original.targetNoticeHits, 'the original medium unexpectedly carried the target user/message at the barrier').toBe(0)
    }
    if (window.mode === 'append') {
      // The in-flight request the kill interrupts: the adapter has started
      // (its stream is held) and the durable store must not carry the tail a
      // completed turn would have written.
      expect(barrier.adapterRequests, 'the held-window adapter never started the request').toBeGreaterThan(0)
    }

    // 2. OS-confirmed SIGKILL, with no dispose/flush between barrier and kill.
    const killed = await killWithSigkill(producer.child)
    expect(killed.signal, 'the producer was not killed by SIGKILL').toBe('SIGKILL')

    // 3. Independent observer: reads ONLY the original two stores, refuses a
    //    missing one, records every file's identity. No Host activation. The
    //    logical prefix comes from the shipped public reader.
    const observer = spawnB35(b35ChildPath(CHILD),
      b35Env(world, {
        N10_B35_ROLE: 'observer',
        N10_B35_MEMBER_SESSION: memberSession,
        N10_B35_TARGET_MARKER: targetMarker,
      }), b35RenderedDir())
    spawnedChildren.push(observer.child)
    const observed = await boundedReport(observer, 'observer')
    const observerExit = await observer.exit
    console.log(`PROBE_B35_OBSERVER_${window.mode.toUpperCase()}`, JSON.stringify(observed))
    expect(observerExit.code, 'the observer did not exit cleanly').toBe(0)
    expect(observed.ok, `the observer refused the original stores: ${String(observed.reason)}`).toBe(true)
    const ledger = observed.ledger as { path: string; size: number; sha256: string; tables: Record<string, number> }
    expect(ledger.path, 'the observer read a different ledger').toBe(world.ledger)
    expect(ledger.size, 'the original ledger carried no bytes').toBeGreaterThan(0)
    expect(ledger.sha256, 'the original ledger identity was not recorded').toMatch(/^[0-9a-f]{64}$/)
    if (window.mode === 'append-cold' || window.mode === 'append-unflushed') {
      // The claimed input's durable trace: the ledger carries the operations
      // (thread start + claim), while the Session log carries no splice.
      expect(ledger.tables['u_agent_team_operations'] ?? 0,
        'the original ledger carries no operations for the claimed input').toBeGreaterThan(0)
    }
    const sessionStore = observed.sessionStore as {
      root: string
      files: ReadonlyArray<{ file: string; size: number; sha256: string }>
      logical: {
        ok?: boolean; reason?: string; sessionId?: string; path?: string
        reader?: string; digestSpec?: string
        targetMarkerHits?: number; targetNoticeHits?: number; targetMarkerTypes?: ReadonlyArray<string>
        logicalEvents?: ReadonlyArray<{ seq?: number; type: string; digest: string }>
        physical?: { path?: string; files?: ReadonlyArray<{ file: string; frames: number; tornStart?: number }> }
      }
    }
    expect(sessionStore.root, 'the observer read a different Session store').toBe(world.sessions)
    expect(sessionStore.files.length, 'the original Session store is empty').toBeGreaterThan(0)
    expect(sessionStore.files.every(file => file.sha256.length === 64),
      'the original Session file identities were not recorded').toBe(true)
    const logical = sessionStore.logical
    expect(logical.ok, `the shipped reader refused the original log: ${String(logical.reason)}`).toBe(true)
    expect(logical.sessionId, 'the shipped reader read a different session').toBe(memberSession)
    expect(logical.digestSpec, 'the observer did not record its digest spec').toContain('sha256')
    const durableEvents = logical.logicalEvents ?? []
    const durableTypes = durableEvents.map(event => event.type)
    expect(durableEvents.length, 'the original durable Session log carried no events').toBeGreaterThan(0)
    for (const type of window.durable.present) {
      expect(durableTypes, `the original durable log is missing ${type}`).toContain(type)
    }
    for (const type of window.durable.absent) {
      expect(durableTypes, `the original durable log unexpectedly carried ${type}`).not.toContain(type)
    }
    // The per-event identity reconciliation (ar 4620 + dated ruling 4871):
    // the producer froze the LIVE event list of the SAME session at its
    // barrier as (seq, type, time, complete-payload digest); the observer
    // read the ORIGINAL medium's logical prefix through the shipped reader.
    // The durable prefix must equal the live prefix item by item — seq
    // continuity included — and must never exceed what was live.
    const live = barrier.liveEvents as ReadonlyArray<{ seq?: number; type: string; digest: string }>
    expect(live.length, 'the producer froze no live events').toBeGreaterThan(0)
    expect(durableEvents.length, 'the original medium persisted more events than were live')
      .toBeLessThanOrEqual(live.length)
    for (let index = 0; index < durableEvents.length; index += 1) {
      const durableEvent = durableEvents[index]!
      const liveEvent = live[index]
      expect(liveEvent, `the durable prefix exceeds the live prefix at ${index}`).toBeDefined()
      expect(durableEvent.seq, `the durable seq diverges from the live prefix at ${index}`).toBe(liveEvent?.seq)
      expect(durableEvent.type, `the durable type diverges from the live prefix at ${index}`).toBe(liveEvent?.type)
      expect(durableEvent.digest, `the durable payload digest diverges from the live prefix at ${index}`).toBe(liveEvent?.digest)
    }
    for (let index = 1; index < durableEvents.length; index += 1) {
      expect(durableEvents[index]!.seq, `the durable seq is not contiguous at ${index}`)
        .toBe((durableEvents[index - 1]!.seq ?? 0) + 1)
    }
    // Target identity across both planes, per window's expectation. The
    // target is the notice's OWN user/message event: the context projection
    // can carry the same Thread text, so the raw marker count is recorded
    // (transparency) while the notice count is what the assertion pins on.
    if (window.expectTargetHitsDurable !== undefined) {
      expect(logical.targetNoticeHits, `the durable target user/message hits for ${window.mode}`)
        .toBe(window.expectTargetHitsDurable)
      console.log(`PROBE_B35_TARGET_${window.mode.toUpperCase()}`,
        JSON.stringify({ window: window.mode, targetNoticeHits: logical.targetNoticeHits,
          targetMarkerHits: logical.targetMarkerHits, targetMarkerTypes: logical.targetMarkerTypes }))
    }
    if (window.mode === 'append-unflushed') {
      // The ruled evidence label: the write was REFUSED (EACCES at
      // `open(path,'a')`), the process then exited by SIGKILL, and the
      // complete readable prefix lacks the target input. No torn-write,
      // mid-write or power-loss claim: the physical facts are recorded
      // separately and the classification is the readable-prefix one.
      const physical = logical.physical ?? {}
      console.log(`PROBE_B35_PHYSICAL_${window.mode.toUpperCase()}`, JSON.stringify(physical))
      expect(physical.files?.some(file => (file.tornStart ?? -1) >= 0) ?? true,
        'the ruled label (write refused, not torn-write) contradicts a torn physical tail').toBe(false)
      expect(targetIndex.index!, 'the live target position must be beyond the durable prefix')
        .toBeGreaterThanOrEqual(durableEvents.length)
      expect(barrier.adapterRequests, 'the write-refused request reached the adapter').toBe(0)
    }

    // 4. Only now: a fresh installed Host on the SAME home/cwd/profile/paths.
    //    A NEW external fact must produce exactly one fresh batch — no
    //    duplicate presentation of the producer's settled batch.
    if (window.mode === 'append-unflushed') {
      // Repair the disclosed external fault before the recovery boots: the
      // fault belongs to the producer's kill boundary, and the observer's
      // read-only stage already completed. Disclosed in the report.
      const fault = barrier.fault as { path?: string } | undefined
      await chmod(fault?.path ?? '', 0o644)
    }
    const recovery = spawnB35(b35ChildPath(CHILD),
      b35Env(world, {
        N10_B35_ROLE: 'recovery', N10_B35_MODE: window.mode, N10_B35_SCRIPT: recoveryScript,
      }), b35RenderedDir())
    spawnedChildren.push(recovery.child)
    const recovered = await boundedReport(recovery, 'recovery')
    const recoveryExit = await recovery.exit
    console.log(`PROBE_B35_RECOVERY_${window.mode.toUpperCase()}`, JSON.stringify(recovered))
    expect(recoveryExit.code, 'the recovery did not exit cleanly').toBe(0)
    expect(recovered.ok, 'the fresh installed Host failed').toBe(true)
    expect(recovered.home, 'the recovery used a different home').toBe(world.home)
    expect(recovered.sessions, 'the recovery used a different Session store').toBe(world.sessions)
    expect(recovered.ledger, 'the recovery used a different ledger').toBe(world.ledger)
    expect(recovered.agentTeamMounted, 'the Team Host did not mount on the recovery').toBe(true)
    // Mode-specific oracle (ar 4341): a settled batch must NOT be duplicated;
    // an unsettled debt must be re-presented exactly once, and the NEW fact
    // exactly once. Both counts are read from the original durable log.
    expect(recovered.admissionsBefore, `the original durable admissions for ${window.mode}`)
      .toBe(window.expectRecoveryBefore)
    expect(recovered.freshBatches, window.expectFreshBatchesNote ?? window.oracle).toBe(window.expectFreshBatches)
    // Recovery-side identity chain (re 5682/5686): the count alone never
    // decides — each fresh batch is bound to its cause, and the
    // duplicate-delivery discriminator is the rendered-body binding
    // (messageRef + bodyDigest), never the ref list: a trusted ref may fold
    // into a later hint as an identity line (N09/F14), but re-delivering an
    // already-presented BODY as a new delivery is a duplicate.
    if (window.omitIdentity === true) {
      const fresh = (recovered.freshNotices ?? []) as ReadonlyArray<{
        seq?: number | null; time?: number | null; lane?: string | null; batch?: string | null
        hintCutoff?: number | null; textDigest?: string | null
        factRefs?: ReadonlyArray<string>; omissions?: ReadonlyArray<string>
        messages?: ReadonlyArray<{ messageRef?: string | null; bodyDigest?: string | null }>
        cropObserved?: boolean; cropBodyStillLive?: boolean
        mentionsFollowedDebt?: boolean; mentionsNewFact?: boolean
      }>
      expect(fresh.length, 'the recovery reported no per-batch identity chain').toBe(recovered.freshBatches)
      const producerNotices = (barrier.notices ?? []) as ReadonlyArray<{
        omissions?: ReadonlyArray<string>
        messages?: ReadonlyArray<{ messageRef?: string | null; bodyDigest?: string | null }>
      }>
      const producerBodies = new Set(producerNotices
        .flatMap(notice => (notice.messages ?? []).map(message => `${message.messageRef}|${message.bodyDigest}`)))
      const freshBodies = new Set(fresh
        .flatMap(notice => (notice.messages ?? []).map(message => `${message.messageRef}|${message.bodyDigest}`)))
      expect([...freshBodies].filter(body => producerBodies.has(body)).length,
        'a recovery batch re-delivered a body the producer had already settled-presented').toBe(0)
      expect(fresh.filter(notice => notice.mentionsNewFact === true).length,
        'the recovery did not answer the new fact with exactly one fresh batch').toBe(1)
      const producerOmitted = new Set(producerNotices.flatMap(notice => notice.omissions ?? []))
      expect(fresh.some(notice => (notice.factRefs ?? []).some(ref => producerOmitted.has(ref))),
        'the recovery re-derived none of the settled omission debt').toBe(true)
      console.log(`PROBE_B35_RECOVERY_IDENTITY_${window.mode.toUpperCase()}`, JSON.stringify({
        freshBatches: recovered.freshBatches, newFactSpliceSeq: recovered.newFactSpliceSeq,
        fresh: fresh.map(notice => ({ seq: notice.seq, time: notice.time, lane: notice.lane, batch: notice.batch,
          rendered: (notice.factRefs ?? []).length, omissions: (notice.omissions ?? []).length,
          bodies: (notice.messages ?? []).length, mentionsNewFact: notice.mentionsNewFact,
          mentionsFollowedDebt: notice.mentionsFollowedDebt })),
      }))
      // ar 5752/5755 ruling: the fold verdict turns on the RENDER-ORDER
      // premise — not admission order, not the post-turn surface. The product
      // freezes body/identity inside notificationText BEFORE the
      // steer/followup enqueue (index.ts:3859), so a splice payload whose
      // identity (batch + textDigest) equals a later admitted notice, spliced
      // before the earlier notice's admission, proves that notice RENDERED
      // FIRST: its body overlap with the earlier admitted notice is the lawful
      // union of not-yet-presented debt at generation time, not a
      // re-delivery. Without that binding the premise is undetermined and the
      // check stays red under its own name; if the earlier notice's full body
      // were proven present on the render-time surface instead, the fold
      // contract would demand identity lines with no new body binding (arm B,
      // not evaluable from this dump).
      const timeline = (recovered.recoveryTimeline ?? []) as ReadonlyArray<{
        seq?: number | null; type?: string
        insertedNotice?: { lane?: string | null; batch?: string | null; textDigest?: string | null } | null
        reason?: unknown
      }>
      const rec0 = fresh.find(notice => notice.mentionsNewFact !== true)
      const rec1 = fresh.find(notice => notice.mentionsNewFact === true)
      const rec1Splice = rec1 === undefined || rec1.batch === null || rec1.textDigest === null ? undefined
        : timeline.find(splice => splice.type === 'agent/inbox/spliced'
          && splice.insertedNotice !== null && splice.insertedNotice !== undefined
          && splice.insertedNotice.batch === rec1.batch && splice.insertedNotice.textDigest === rec1.textDigest)
      const premiseRenderedFirst = rec1Splice !== undefined && rec0 !== undefined
        && (rec1Splice.seq ?? Number.MAX_SAFE_INTEGER) < Number(rec0.seq ?? Number.MAX_SAFE_INTEGER)
      const intraWindow = fresh.filter((notice, index) => (notice.messages ?? [])
        .some(message => fresh.slice(0, index).some(earlier => (earlier.messages ?? [])
          .some(earlierMessage => earlierMessage.messageRef === message.messageRef
            && earlierMessage.bodyDigest === message.bodyDigest))))
      console.log(`PROBE_B35_FOLD_${window.mode.toUpperCase()}`, JSON.stringify({
        arm: premiseRenderedFirst ? 'rendered-before-earlier-admission' : 'premise-undetermined',
        spliceSeq: rec1Splice?.seq ?? null, rec0Admission: rec0?.seq ?? null, rec1Admission: rec1?.seq ?? null,
        turnEndReason: timeline.find(entry => entry.type === 'turn/end')?.reason ?? null,
        intraWindowBodyOverlap: intraWindow.length,
      }))
      if (premiseRenderedFirst) {
        expect(rec1Splice?.seq, 'the rec1 splice must precede rec0 admission for the render-order premise')
          .toBeLessThan(Number(rec0?.seq ?? Number.MAX_SAFE_INTEGER))
      } else {
        expect(premiseRenderedFirst,
          'recovery fold premise undetermined: no splice→admitted identity binding proves rec1 rendered before rec0 admission (pending ar/re)')
          .toBe(true)
      }
    }
  }, 300_000)
}


it('B3.5 I06 negative: an unreadable original Session store makes the fresh recovery refuse, not fabricate', async () => {
  world = await stageB35World()
  const producerScript = await scriptFile(text('acknowledged'))
  const producer = spawnB35(b35ChildPath(CHILD),
    b35Env(world, { N10_B35_ROLE: 'producer', N10_B35_MODE: 'admitted', N10_B35_SCRIPT: producerScript }),
    b35RenderedDir())
  const barrier = await boundedReport(producer, 'producer')
  expect(barrier.ok, 'the producer failed before the barrier').toBe(true)
  const killed = await killWithSigkill(producer.child)
  expect(killed.signal, 'the producer was not killed by SIGKILL').toBe('SIGKILL')

  // Deliberate fault injection, disclosed: the ORIGINAL durable Session log is
  // made unreadable. Nothing is reinstalled, re-staged, or seeded.
  const log = await durableLog(world)
  expect(log, 'the original durable Session log is missing').toBeDefined()
  const original = await readFile(log!)
  expect(original.length, 'the original durable log carried no bytes').toBeGreaterThan(0)
  await writeFile(log!, Buffer.from('not a zstd frame', 'utf8'))
  console.log('PROBE_B35_I06_CORRUPTED', log, 'originalBytes=', String(original.length))

  // The independent observer must SEE the unreadable store, not paper over it.
  // The logical read goes through the shipped public reader, whose refusal is
  // recorded as a failure — never swallowed into a shorter legal prefix.
  const observer = spawnB35(b35ChildPath(CHILD),
    b35Env(world, {
      N10_B35_ROLE: 'observer',
      N10_B35_MEMBER_SESSION: String(barrier.memberSession),
    }), b35RenderedDir())
  spawnedChildren.push(observer.child)
  const observed = await boundedReport(observer, 'observer')
  const observerExit = await observer.exit
  expect(observerExit.code, 'the observer did not exit cleanly').toBe(0)
  expect(observed.ok, 'the observer refused the original stores').toBe(true)
  const sessionStore = observed.sessionStore as {
    logical: { ok?: boolean; reason?: string; logicalEvents?: ReadonlyArray<unknown> }
  }
  expect(sessionStore.logical.ok, 'the shipped reader accepted the corrupted durable log').toBe(false)
  const refusal = String(sessionStore.logical.reason ?? '')
  expect(refusal.length, 'the reader refusal was not recorded').toBeGreaterThan(0)
  console.log('PROBE_B35_I06_READER_REFUSAL', refusal.slice(0, 200))
  expect(sessionStore.logical.logicalEvents?.length ?? 0,
    'the corrupted log was swallowed into a legal-looking prefix').toBe(0)

  // Only now the fresh installed Host. It must NOT fabricate a green batch.
  const recovery = spawnB35(b35ChildPath(CHILD),
    b35Env(world, { N10_B35_ROLE: 'recovery', N10_B35_MODE: 'admitted', N10_B35_SCRIPT: await scriptFile(text('never used')) }),
    b35RenderedDir())
  spawnedChildren.push(recovery.child)
  const recovered = await boundedReport(recovery, 'recovery')
  const recoveryExit = await recovery.exit
  console.log('PROBE_B35_I06_RECOVERY', JSON.stringify(recovered))
  expect(recoveryExit.code, 'the recovery did not exit cleanly').toBe(0)
  expect(recovered.ok, 'the fresh recovery fabricated a green result from an unreadable store').toBe(false)
  expect(recovered.freshBatches, 'the fresh recovery produced batches from an unreadable store').toBe(0)
  expect(recovered.home, 'the recovery used a different home').toBe(world.home)
  expect(recovered.sessions, 'the recovery used a different Session store').toBe(world.sessions)
}, 300_000)
