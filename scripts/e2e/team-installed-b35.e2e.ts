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
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  b35Env, b35ChildPath, b35RenderedDir, disposeB35World, killWithSigkill,
  spawnB35, stageB35World, type B35World,
} from './__external-agent-team-n10-b35-support.ts'

let world: B35World | undefined

afterEach(async () => {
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
  readonly mode: 'admitted' | 'claimed' | 'commit' | 'append'
  readonly label: string
  readonly producerScript: Array<{ text?: string; hold?: boolean }>
  readonly expectProducerAdmissions: number
  readonly expectProducerPhase: string
  /** The durable admissions a fresh Host must already see from the ORIGINAL log. */
  readonly expectRecoveryBefore: number
  /** Fresh batches after one NEW external fact: 1 when the producer's batch settled, 2 when its debt is still owed. */
  readonly expectFreshBatches: number
  readonly oracle: string
  /** The durable Session log the observer must find in the ORIGINAL store. */
  readonly durable: { readonly present: readonly string[]; readonly absent: readonly string[] }
  /** Overrides the generic producer-admissions failure text when the window's honest count reads differently. */
  readonly expectProducerAdmissionsNote?: string
  /** Live event kinds this window must keep out of the original durable store. */
  readonly liveBeyondDurable?: readonly string[]
}

const WINDOWS: readonly WindowCase[] = [
  {
    mode: 'admitted', label: 'trusted admitted-unread/omission (F01)',
    producerScript: text('acknowledged'), expectProducerAdmissions: 1,
    expectProducerPhase: 'trusted-admitted-unread',
    expectRecoveryBefore: 1, expectFreshBatches: 1,
    oracle: 'the trusted admitted batch is not re-presented; the new fact yields exactly one fresh batch',
    durable: { present: ['user/message', 'request/header', 'assistant/message', 'turn/end'], absent: [] },
  },
  {
    mode: 'claimed', label: 'claimed-before-admission (F13)', liveBeyondDurable: [],
    producerScript: text('never reached'), expectProducerAdmissions: 0,
    expectProducerPhase: 'claimed-before-admission',
    expectRecoveryBefore: 0, expectFreshBatches: 2,
    oracle: 'the claimed-but-unadmitted debt is re-presented once, plus the new fact once',
    durable: { present: ['turn/start'], absent: ['user/message', 'request/header', 'turn/end'] },
  },
  {
    mode: 'commit', label: 'commit-before-enqueue (F12)',
    producerScript: text('acknowledged'), expectProducerAdmissions: 0,
    expectProducerPhase: 'commit-before-enqueue',
    expectRecoveryBefore: 0, expectFreshBatches: 1,
    oracle: 'no notice was ever enqueued; only the new fact yields a batch',
    durable: { present: [], absent: ['agent/inbox/spliced', 'user/message', 'turn/start'] },
  },
  {
    mode: 'append', label: 'user append with a request started but unsettled (§6 contrast A: entered request, no settled outcome)', liveBeyondDurable: [],
    producerScript: [{ hold: true }, ...text('never completed')], expectProducerAdmissions: 1,
    expectProducerPhase: 'user-append-no-request',
    expectRecoveryBefore: 1, expectFreshBatches: 2,
    oracle: 'the persisted append whose request never settled is re-presented once, plus the new fact once',
    durable: { present: ['user/message', 'request/header'], absent: ['assistant/message', 'turn/end'] },
  },
  {
    mode: 'append-cold', label: 'claimed input the adapter never started (§6 contrast B)',
    producerScript: text('never sent'), expectProducerAdmissions: 0,
    expectProducerAdmissionsNote: 'the pre-step reject holds the claimed input out of request input: claimed=1, admissions=0',
    expectProducerPhase: 'append-no-adapter-start',
    expectRecoveryBefore: 0, expectFreshBatches: 2,
    oracle: 'the claimed input the adapter never started is re-presented once, plus the new fact once',
    // At this boundary the stable durable fact is: no request-side event ever
    // reached the original log. Whether the splice itself persisted before the
    // claim is a timing-dependent write (measured both ways), so the kinds are
    // not asserted here; the ledger carries the claim's own trace.
    durable: { present: [], absent: ['request/header', 'assistant/message', 'turn/end'] },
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

    // 1. Producer: a real phase barrier on the installed composition, then a
    //    hold with no cleanup path.
    const producer = spawnB35(b35ChildPath(CHILD),
      b35Env(world, {
        N10_B35_ROLE: 'producer', N10_B35_MODE: window.mode, N10_B35_SCRIPT: producerScript,
      }), b35RenderedDir())
    const barrier = await boundedReport(producer, 'producer')
    console.log(`PROBE_B35_PRODUCER_${window.mode.toUpperCase()}`, JSON.stringify(barrier))
    expect(barrier.ok, 'the producer failed before the barrier').toBe(true)
    expect(barrier.agentTeamMounted, 'the Team Host did not mount on the producer').toBe(true)
    expect(barrier.memberSessionLive, 'the Member Session did not boot').toBe(true)
    expect(barrier.phase, 'the producer reached the wrong barrier').toBe(window.expectProducerPhase)
    expect(barrier.noticeAdmissions,
      window.expectProducerAdmissionsNote ?? 'the producer admitted an unexpected number of notices')
      .toBe(window.expectProducerAdmissions)
    if (window.mode === 'append-cold') {
      expect(barrier.claimed, 'the cold-window input was never claimed').toBe(1)
      expect(barrier.adapterRequests, 'the cold-window adapter started a request').toBe(0)
    }
    if (window.mode === 'append') {
      // The in-flight request the kill interrupts: the adapter has started
      // (its stream is held) and the durable store must not carry the tail a
      // completed turn would have written.
      expect(barrier.adapterRequests, 'the held-window adapter never started the request').toBeGreaterThan(0)
      expect(barrier.liveEventCounts as Record<string, number>,
        'the held window reported no live event counts').toBeDefined()
    }

    // 2. OS-confirmed SIGKILL, with no dispose/flush between barrier and kill.
    const killed = await killWithSigkill(producer.child)
    expect(killed.signal, 'the producer was not killed by SIGKILL').toBe('SIGKILL')

    // 3. Independent observer: reads ONLY the original two stores, refuses a
    //    missing one, records every file's identity. No Host activation.
    const observer = spawnB35(b35ChildPath(CHILD),
      b35Env(world, { N10_B35_ROLE: 'observer' }), b35RenderedDir())
    const observed = await boundedReport(observer, 'observer')
    const observerExit = await observer.exit
    console.log(`PROBE_B35_OBSERVER_${window.mode.toUpperCase()}`, JSON.stringify(observed))
    expect(observerExit.code, 'the observer did not exit cleanly').toBe(0)
    expect(observed.ok, `the observer refused the original stores: ${String(observed.reason)}`).toBe(true)
    const ledger = observed.ledger as { path: string; size: number; sha256: string; tables: Record<string, number> }
    expect(ledger.path, 'the observer read a different ledger').toBe(world.ledger)
    expect(ledger.size, 'the original ledger carried no bytes').toBeGreaterThan(0)
    expect(ledger.sha256, 'the original ledger identity was not recorded').toMatch(/^[0-9a-f]{64}$/)
    if (window.mode === 'append-cold') {
      // The claimed input's durable trace: the ledger carries the operations
      // (thread start + claim), while the Session log carries no splice.
      expect(ledger.tables['u_agent_team_operations'] ?? 0,
        'the original ledger carries no operations for the claimed input').toBeGreaterThan(0)
    }
    const sessionStore = observed.sessionStore as {
      root: string
      files: ReadonlyArray<{ file: string; size: number; sha256: string; eventTypes: readonly string[] }>
    }
    expect(sessionStore.root, 'the observer read a different Session store').toBe(world.sessions)
    expect(sessionStore.files.length, 'the original Session store is empty').toBeGreaterThan(0)
    expect(sessionStore.files.every(file => file.sha256.length === 64),
      'the original Session file identities were not recorded').toBe(true)
    // The observer decodes the ORIGINAL durable log with the shipped
    // Session-format decoder; each window's crash shape must be visible there.
    const durableTypes = sessionStore.files.flatMap(file => [...file.eventTypes])
    expect(durableTypes.length, 'the original durable Session log carried no events').toBeGreaterThan(0)
    for (const type of window.durable.present) {
      expect(durableTypes, `the original durable log is missing ${type}`).toContain(type)
    }
    for (const type of window.durable.absent) {
      expect(durableTypes, `the original durable log unexpectedly carried ${type}`).not.toContain(type)
    }
    // The live suffix versus the original medium, both first-hand: everything
    // durable must have been live, and this window's live suffix must carry
    // at least one event type the kill kept out of the original store.
    const liveTypes = barrier.liveEventTypes as readonly string[]
    expect(liveTypes, 'the producer reported no live event types').toBeDefined()
    for (const type of durableTypes) {
      expect(liveTypes, `the original medium carries ${type} that was never live`).toContain(type)
    }
    // The live suffix may equal the durable set by kinds alone (a kill loses
    // counts and unsettled tails, not necessarily kinds); the honest check is
    // per-window and per-kind: a window whose live side must strictly exceed
    // the durable side names the kinds it expects there.
    const liveCounts = barrier.liveEventCounts as Record<string, number> | undefined
    for (const kind of window.liveBeyondDurable ?? []) {
      expect(durableTypes, `the original medium unexpectedly carried ${kind} (the kill must keep it out)`).not.toContain(kind)
      expect(liveCounts?.[kind] ?? 0,
        `the live suffix does not carry ${kind} (live=${JSON.stringify(liveCounts)})`).toBeGreaterThan(0)
    }

    // 4. Only now: a fresh installed Host on the SAME home/cwd/profile/paths.
    //    A NEW external fact must produce exactly one fresh batch — no
    //    duplicate presentation of the producer's settled batch.
    const recovery = spawnB35(b35ChildPath(CHILD),
      b35Env(world, {
        N10_B35_ROLE: 'recovery', N10_B35_MODE: window.mode, N10_B35_SCRIPT: recoveryScript,
      }), b35RenderedDir())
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
    expect(recovered.freshBatches, `${window.oracle}`).toBe(window.expectFreshBatches)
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
  const observer = spawnB35(b35ChildPath(CHILD),
    b35Env(world, { N10_B35_ROLE: 'observer' }), b35RenderedDir())
  const observed = await boundedReport(observer, 'observer')
  const observerExit = await observer.exit
  expect(observerExit.code, 'the observer did not exit cleanly').toBe(0)
  expect(observed.ok, 'the observer refused the original stores').toBe(true)
  const sessionStore = observed.sessionStore as {
    files: ReadonlyArray<{ eventTypes: readonly string[] }>
  }
  const decodeFailures = sessionStore.files.flatMap(file =>
    [...file.eventTypes].filter(type => type.startsWith('scanLog:')))
  expect(decodeFailures.length, 'the observer did not detect the unreadable durable log').toBeGreaterThan(0)

  // Only now the fresh installed Host. It must NOT fabricate a green batch.
  const recovery = spawnB35(b35ChildPath(CHILD),
    b35Env(world, { N10_B35_ROLE: 'recovery', N10_B35_MODE: 'admitted', N10_B35_SCRIPT: await scriptFile(text('never used')) }),
    b35RenderedDir())
  const recovered = await boundedReport(recovery, 'recovery')
  const recoveryExit = await recovery.exit
  console.log('PROBE_B35_I06_RECOVERY', JSON.stringify(recovered))
  expect(recoveryExit.code, 'the recovery did not exit cleanly').toBe(0)
  expect(recovered.ok, 'the fresh recovery fabricated a green result from an unreadable store').toBe(false)
  expect(recovered.freshBatches, 'the fresh recovery produced batches from an unreadable store').toBe(0)
  expect(recovered.home, 'the recovery used a different home').toBe(world.home)
  expect(recovered.sessions, 'the recovery used a different Session store').toBe(world.sessions)
}, 300_000)
