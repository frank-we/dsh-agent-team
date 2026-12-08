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
import { afterEach, beforeEach, it, expect, type TestContext } from 'vitest'
import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  b35Env, b35ChildPath, b35RenderedDir, createB35ScriptStaging, disposeB35World,
  killWithSigkill, spawnB35, stageB35World, type B35ScriptStaging, type B35World,
} from './__external-agent-team-n10-b35-support.ts'
// N-2b (ar 6623): the ONE evidence verifier, wired by its rendered sibling
// name — the same convention as the support import above. The parent owns no
// second judgment and re-derives no criterion.
import { verifyTargetErrorEvidence, type TargetErrorReport, type TargetEvidenceInput, type TargetLiveIndex }
  from './__external-agent-team-n10-b35-error-capture.ts'
// The safe-stop oracle's ONE judge: the two stopped windows' declared
// `route-paused` outcome is judged here and nowhere else; the parent adds no
// second criterion.
import { verifyRoutePausedOutcome } from './__external-agent-team-n10-b35-route-paused.ts'
// N-4c (ar card message:90c078fd + corrections): the ONE suite-level release
// latch — the parent's real afterEach and its per-test guard call this
// production object; the narrow spec unit-tests the same criteria.
import { B35_CLEANUP_WATCHDOG_MS, B35ReleaseLatch } from './__external-agent-team-n10-b35-release-latch.ts'

let world: B35World | undefined
/**
 * Every child spawned in the current test — the FULL `B35Child` (the raw child
 * plus its spawn-time report/exit/closed promises), not the bare child alone —
 * so a failure never leaks a held process and afterEach can confirm each exit
 * through the promise registered at spawn time.
 */
const spawnedChildren: ReturnType<typeof spawnB35>[] = []
/**
 * N-4b (ar 6809): worlds whose release could NOT be confirmed (an unconfirmed
 * child exit) stay referenced here — retained for inspection, never reused by
 * a later test, and never deleted behind a live process.
 */
const leakedWorlds: B35World[] = []
/**
 * N-4c (ar card message:90c078fd + corrections): the file's ONE release latch.
 * Set to "unconfirmed" as afterEach's FIRST statement (before its first
 * await), cleared only when every child exit is confirmed and the world AND
 * staging releases plus the required not-exists checks all succeeded. Any
 * exit timeout/reject, dispose failure, or hook cut-off keeps the file
 * fail-closed: every later `it` is refused by the guard below BEFORE creating
 * a world, staging root, or child — no new owner, no skip, no auto retry, and
 * the retained world/owner sets above stay untouched.
 */
const releaseLatch = new B35ReleaseLatch()

beforeEach(() => {
  // N-4c: hard-fail the test at its very first step, before any resource is
  // created, when an earlier test's release was never confirmed.
  releaseLatch.guard('test body resource creation')
})

/**
 * N-3b (ar 6735): one producer's SAME-RUN evidence — the child itself plus
 * what this test actually obtained, in the order it obtained it. Nothing here
 * invents a value: a field this test never reached stays “未取得”.
 */
interface ProducerRun {
  readonly child: ReturnType<typeof spawnB35>
  readonly window: string
  readonly targetMarker: string
  readonly worldRoot: string
  readonly pid: number | undefined
  report: unknown
  reportObtained: boolean
  memberSession: unknown
  memberSessionObtained: boolean
  memberId: unknown
  memberIdObtained: boolean
  frozenProjectRef: unknown
  frozenWorkspaceId: unknown
  verdict: unknown
  verdictObtained: boolean
  saved: boolean
}

const producerRuns: ProducerRun[] = []
/** This checkout's own ignored evidence root; the browser runner never clears it. */
const PRODUCER_EVIDENCE_ROOT = 'artifacts/n10-producer-evidence'
let producerEvidenceSeq = 0

/**
 * N-3b-1 (ar 6793): the outcome of ONE bounded wait — completion, timeout, or
 * the promise's actual rejection — so no downstream step can hang on a wait
 * that already timed out and no rejection can silently skip the rest.
 */
interface ProducerWaitOutcome<T> {
  status: '完成' | '超时' | '拒绝'
  value?: T
  error?: string
}

/** Bounded wait: every branch (value, timeout, rejection) clears the timer. */
async function boundedWait<T>(promise: Promise<T>, label: string, timeoutMs = 30_000): Promise<ProducerWaitOutcome<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise.then(
        value => ({ status: '完成' as const, value }),
        error => ({ status: '拒绝' as const, error: `${label} 拒绝: ${String(error)}` }),
      ),
      new Promise<ProducerWaitOutcome<T>>(resolve => {
        timer = setTimeout(() => resolve({ status: '超时', error: `${label} 未在 ${timeoutMs}ms 内到达` }), timeoutMs)
      }),
    ])
  } finally { if (timer !== undefined) clearTimeout(timer) }
}

/**
 * Drain and save ONE producer's evidence — full original stdout/stderr, the
 * report/verdict/exit/close results as actually obtained.
 *
 * N-3b-1 (ar 6793): EVERY wait is bounded — `closed`, `exit`, and `stdout()`
 * (only called after `closed` succeeded, because it re-awaits `closed`
 * internally). A timeout or rejection never skips the stderr snapshot, the
 * JSON/log writes, or the caller's cleanup; an incomplete status is added to
 * this producer's issues and thrown as an independent evidence error, so a
 * window can never be green with incomplete evidence. The raw `.stdout.log`
 * carries only actually-obtained bytes (possibly zero) — sentinel text like
 * “未取得” is never written into a raw log; incompleteness lives in the JSON.
 */
async function saveProducerEvidence(run: ProducerRun): Promise<void> {
  if (run.saved) return // already saved at its normal point — never saved twice
  run.saved = true
  const issues: string[] = []
  const closed = await boundedWait(run.child.closed, 'closed')
  const closedComplete = closed.status === '完成'
  const closedStatus = closedComplete ? 'closed' : `未完成输出: ${closed.error ?? 'unknown'}`
  if (!closedComplete) issues.push(`producer closed for ${run.window}: ${closedStatus}`)
  let stdoutText = ''
  let stdoutStatus: string
  if (closedComplete) {
    const stdout = await boundedWait(run.child.stdout(), 'stdout')
    if (stdout.status === '完成' && stdout.value !== undefined) {
      stdoutText = stdout.value
      stdoutStatus = '完整（closed 后读取）'
    } else {
      stdoutStatus = stdout.status === '超时' ? `未完成输出: ${stdout.error}` : `未取得: ${stdout.error}`
      issues.push(`producer stdout for ${run.window}: ${stdoutStatus}`)
    }
  } else {
    stdoutStatus = `未取得: closed 未完成，stdout() 未调用（它内部会重等 closed）`
    issues.push(`producer stdout for ${run.window}: ${stdoutStatus}`)
  }
  const exit = await boundedWait(run.child.exit, 'exit')
  if (exit.status !== '完成' || exit.value === undefined) {
    issues.push(`producer exit for ${run.window}: 未取得（${exit.error ?? 'unknown'}）`)
  }
  const stderrText = run.child.stderr()
  const stderrStatus = closedComplete ? '完整（closed 后读取）' : '未完成输出'
  const meta = {
    window: run.window,
    targetMarker: run.targetMarker,
    worldRoot: run.worldRoot,
    pid: run.pid ?? '未取得',
    memberSession: run.memberSessionObtained ? run.memberSession : '未取得',
    report: run.reportObtained ? run.report : '未取得',
    verdict: run.verdictObtained ? run.verdict : '未取得',
    exit: exit.status === '完成' && exit.value !== undefined ? exit.value : '未取得',
    closed: closedStatus,
    stdoutStatus,
    // The raw bytes are the log; this only states whether they can be called complete.
    stderrComplete: stderrStatus,
  }
  const runDir = join(PRODUCER_EVIDENCE_ROOT, `run-${Date.now()}-${process.pid}-${producerEvidenceSeq += 1}`)
  let evidenceDir: string | '未取得' = '未取得'
  try {
    await mkdir(runDir, { recursive: true })
    await writeFile(join(runDir, 'producer.stdout.log'), stdoutText)
    await writeFile(join(runDir, 'producer.stderr.log'), stderrText)
    await writeFile(join(runDir, 'producer.evidence.json'), JSON.stringify(meta, null, 2))
    evidenceDir = runDir
  } catch (error) {
    issues.push(`evidence save failed: ${String(error)}`)
  }
  console.log(`PROBE_B35_PRODUCER_EVIDENCE_${run.window.toUpperCase()}`, JSON.stringify({
    window: run.window,
    pid: meta.pid,
    memberSession: meta.memberSession,
    closed: closedStatus,
    exit: meta.exit,
    evidenceDir,
    // The original stderr as it stands: an empty stderr is recorded as empty,
    // and no fault text is ever appended to it.
    stderr: stderrText,
    issues,
  }))
  if (issues.length > 0) {
    throw new Error(`producer evidence for ${run.window} was NOT completely saved: ${issues.join(' | ')}`)
  }
}

afterEach(async (runnerContext: TestContext) => {
  // N-4c: a test that was refused at entry (an earlier release unconfirmed)
  // must not rerun any cleanup, touch the retained sets, or lift the latch
  // with an empty collection — the file stays fail-closed.
  if (releaseLatch.blocked()) return
  const cleanupErrors: unknown[] = []
  // Release-unconfirmed state BEFORE the first await (ar 6893): from here a
  // new resource may not be created until every exit/dispose/not-exists check
  // below has succeeded.
  const attempt = releaseLatch.beginRelease()
  // N-I7 (ar card message:df41e8f2): bind the RUNNER'S abort signal to THIS
  // attempt BEFORE the first await — a real 240000ms hook timeout (or a
  // runner cancellation) is recorded as a persistent `runner-abort`
  // obstruction synchronously, so no late cleanup completion can reopen the
  // file. The listener is removed by the onTestFinished checkpoint below
  // (NEVER in this hook's own finally: the runner's post-hook checks can
  // still abort after the user hook returns). B35_CLEANUP_WATCHDOG_MS is the
  // same 240000 ceiling this hook's file-local timeout uses.
  const disposer = releaseLatch.watchRunnerSignal(
    attempt, runnerContext.signal, 'afterEach cleanup',
  )
  // N-I7 补齐 (ar card message:b8ff5a5e): the checkpoint must NOT register a
  // second listener unconditionally — a normal (non-aborted) run only releases
  // the ORIGINAL disposer, leaving zero live listeners. Only when the signal
  // has ALREADY aborted (the runner cut in after the user hook returned) does
  // the existing watch Interface record the persistent `runner-abort` cause —
  // and the disposer THAT call returns is released immediately, so both
  // disposer paths are finally-covered and none is dropped. No resource is
  // touched, nothing is awaited, nothing is unlocked here.
  runnerContext.onTestFinished(() => {
    try {
      if (runnerContext.signal.aborted) {
        const catchUpDisposer = releaseLatch.watchRunnerSignal(
          attempt, runnerContext.signal, 'afterEach cleanup (checkpoint)',
        )
        catchUpDisposer()
      }
    } finally {
      disposer()
    }
  })
  const children = spawnedChildren.splice(0)
  // A failed assertion between the barrier and the SIGKILL must not leave a
  // held child holding the lane's world while it is disposed. The kill is
  // fire-and-forget on the raw child (never the exit-awaiting helper — that
  // event may already be gone).
  for (const entry of children) entry.child.kill('SIGKILL')
  // N-3b-1: attempt EVERY producer save — one failure is collected and the
  // loop continues; nothing here can skip the cleanup below. A save error
  // fails THIS window but is not itself an unconfirmed resource release.
  for (const run of producerRuns.splice(0)) {
    try { await saveProducerEvidence(run) } catch (error) { cleanupErrors.push(error) }
  }
  // N-4b (ar 6809): bounded exit confirmation for EVERY child of this test,
  // each through the exit promise registered at spawn time (an
  // already-settled promise is consumed, never re-listened). Parallel, ≤30s
  // per child (the N-3b-1 bound). No sleep, no `child.killed`, no PID
  // inference: only the OS exit fact counts.
  const exits = await Promise.all(children.map(entry =>
    boundedWait(entry.exit, `exit of pid ${entry.child.pid ?? '?'}`)))
  let exitUnconfirmed = false
  for (const [index, outcome] of exits.entries()) {
    if (outcome.status === '完成') continue
    exitUnconfirmed = true
    const entry = children[index]
    const detail = `pid ${entry?.child.pid ?? '?'}: ${outcome.error ?? outcome.status}`
    releaseLatch.obstruct('child-exit', detail)
    cleanupErrors.push(new Error(
      `child exit could NOT be confirmed (${detail})`
      + ' — its world/script roots are RETAINED, nothing is claimed cleaned',
    ))
  }
  // Only with every OS exit confirmed are the world and the script staging
  // owner released. A world dispose failure must still attempt the owner
  // dispose, and an owner failure must not swallow the rest. Everything that
  // failed or stayed unconfirmed is RETAINED (recorded in the leaked sets,
  // never deleted behind a possibly-live process) and obstructs the latch.
  if (exitUnconfirmed) {
    if (world !== undefined) leakedWorlds.push(world)
    if (scriptStaging !== undefined) leakedScriptStagings.push(scriptStaging)
    world = undefined
    scriptStaging = undefined
  } else {
    try {
      if (world !== undefined) await disposeB35World(world)
    } catch (error) {
      cleanupErrors.push(error)
      releaseLatch.obstruct('world-dispose', `${world?.root ?? '?'}: ${String(error)}`)
      if (world !== undefined) leakedWorlds.push(world)
    } finally { world = undefined }
    const owner = scriptStaging
    if (owner !== undefined) {
      try {
        await owner.dispose()
        // Reset ONLY after a successful dispose — a failed owner keeps its
        // remaining roots and stays referenced (below), never reused.
        scriptStaging = undefined
        // N-4b verifiable result: after a successful dispose, assert every
        // recorded script path's root is genuinely absent. ENOENT is the ONLY
        // accepted proof of absence; a permission/IO error surfaces as-is.
        // This record is an assertion source only — never a second deletion
        // authority.
        await Promise.all(createdScriptFiles.splice(0).map(async path => {
          const root = dirname(path)
          try {
            await stat(root)
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
            throw error
          }
          throw new Error(`${root}: script root still exists after owner.dispose`)
        }))
      } catch (error) {
        cleanupErrors.push(error)
        releaseLatch.obstruct(
          error instanceof Error && /still exists/.test(error.message) ? 'root-check' : 'staging-dispose',
          String(error),
        )
        leakedScriptStagings.push(owner)
        scriptStaging = undefined
      }
    }
  }
  // N-4c: the release attempt completes only when every exit and both
  // releases plus the not-exists checks succeeded; any obstruction above
  // keeps the file fail-closed (confirmRelease is a no-op then).
  releaseLatch.confirmRelease(attempt)
  // Hook/evidence failures are reported distinctly — never swallowed into a
  // green result, and never replacing the test's own assertion failure.
  if (cleanupErrors.length > 0) {
    throw new AggregateError(
      cleanupErrors.map(error => error instanceof Error ? error : new Error(String(error))),
      'test-hook cleanup/evidence failures',
    )
  }
  // Hook budget (N-4c, ar 6893/ruling message:f3e361ee): the WAITING portions
  // are conservatively enumerable — one producer's evidence save ≤90s (its
  // closed/exit/stdout boundedWaits, ≤30s each) and the child exit
  // confirmations ≤30s in parallel — ≤120s total; the remaining local file IO
  // and the world/owner disposals have NO built-in hard deadline, so 240s is
  // this file's watchdog PROTECTION ceiling, not a measured whole-hook bound
  // and not proof that every bounded step always fits. The file-local ceiling
  // keeps the hook alive long enough to report its AggregateError instead of
  // being cut off by the runner default mid-cleanup; the global runner
  // configuration is untouched.
}, B35_CLEANUP_WATCHDOG_MS)

const CHILD = 'n10-b35-child.b35-child.ts'

/**
 * N-4b (ar 6809): this file's ONE test-scoped script staging owner, created
 * lazily on a test's first `scriptFile`. The owner's reference is saved BEFORE
 * the first await, so a serialization/write failure still leaves the owner
 * (and the root it already registered) disposable by afterEach. Every script
 * of one test — smoke, producer, recovery, I06 — goes through the same owner;
 * the reference is reset only by afterEach (after a successful dispose or by
 * being moved to the leaked list), so a test never reuses a previous test's
 * owner and the owner algorithm is never re-implemented here.
 */
let scriptStaging: B35ScriptStaging | undefined
/**
 * N-4b: owners whose dispose failed or whose release was not confirmed stay
 * referenced here — retained with their remaining-root debt, never reused,
 * never deleted behind a live process, and named in the cleanup record.
 */
const leakedScriptStagings: B35ScriptStaging[] = []
/**
 * N-4b: read-only locator record of every script path a test actually
 * obtained — used by afterEach ONLY to assert the roots are gone after a
 * successful dispose; never a second deletion authority.
 */
const createdScriptFiles: string[] = []

async function scriptFile(entries: Array<{ text?: string; hold?: boolean }>): Promise<string> {
  const owner = scriptStaging ??= createB35ScriptStaging()
  const path = await owner.scriptFile(entries)
  createdScriptFiles.push(path)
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
  spawnedChildren.push(child)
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
  /**
   * The statically declared recovery outcome: `resumed` for the reachable
   * windows, `route-paused` for the two safe-stop windows. Declared per
   * window, never selected from a measured result; a report whose outcome
   * differs fails even when the rest of its evidence would fit the other
   * branch.
   */
  readonly expectOutcome: 'resumed' | 'route-paused'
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
    expectOutcome: 'resumed',
    expectRecoveryBefore: 1, expectFreshBatches: 1,
    oracle: 'the trusted admitted batch is not re-presented; the new fact yields exactly one fresh batch',
    durable: { present: ['user/message', 'request/header', 'assistant/message', 'turn/end'], absent: [] },
    expectTargetHitsDurable: 1,
  },
  {
    mode: 'claimed', label: 'claimed-before-admission (F13)',
    producerScript: text('never reached'), expectProducerAdmissions: 0,
    expectProducerPhase: 'claimed-before-admission',
    expectOutcome: 'resumed',
    expectRecoveryBefore: 0, expectFreshBatches: 2,
    oracle: 'the claimed-but-unadmitted debt is re-presented once, plus the new fact once',
    durable: { present: ['turn/start'], absent: ['user/message', 'request/header', 'turn/end'] },
    expectTargetHitsDurable: 0,
  },
  {
    mode: 'commit', label: 'commit-before-enqueue (F12)',
    producerScript: text('acknowledged'), expectProducerAdmissions: 0,
    expectProducerPhase: 'commit-before-enqueue',
    expectOutcome: 'resumed',
    expectRecoveryBefore: 0, expectFreshBatches: 1,
    oracle: 'no notice was ever enqueued; only the new fact yields a batch',
    durable: { present: [], absent: ['agent/inbox/spliced', 'user/message', 'turn/start'] },
    expectTargetHitsDurable: 0,
  },
  {
    mode: 'append', label: 'user append with a request started but unsettled (§6 contrast A: entered request, no settled outcome)',
    producerScript: [{ hold: true }, ...text('never completed')], expectProducerAdmissions: 1,
    expectProducerPhase: 'user-append-no-request',
    expectOutcome: 'route-paused',
    expectRecoveryBefore: 1, expectFreshBatches: 2,
    // Dated 2026-11-12 replacement card §3: the original "re-presented once,
    // plus the new fact once" auto-resumption expectation is unreachable
    // under the current route stop contract and is replaced by the accurate
    // safe stop; the original expectation and its measured red stay in the
    // dated obsolete-assertion table. Explicit route clearing (M06) is NOT
    // delivered by this window.
    oracle: 'the unsettled append stops accurately: the prepared attempt stays prepared with no accurate settlement, the cold reconcile pauses it, and no new request or admission runs while the original input and the new fact stay committed and unread',
    durable: { present: ['user/message', 'request/header'], absent: ['assistant/message', 'turn/end'] },
    expectTargetHitsDurable: 1,
  },
  {
    mode: 'append-cold', label: 'durable target input the adapter never received (I05 1a, dated ruling 4871)',
    freezesTargetMarker: true,
    producerScript: text('never sent'), expectProducerAdmissions: 1,
    expectProducerAdmissionsNote: 'the intake user/message is admitted live and durable; only the dispatch is held: admissions=1, adapter=0',
    expectProducerPhase: 'append-durable-adapter-cold',
    expectOutcome: 'route-paused',
    expectRecoveryBefore: 1, expectFreshBatches: 2,
    // Dated 2026-11-12 replacement card §3 (see the append window note): the
    // cold window's safe stop keeps the durable intake held without treating
    // its header as a success.
    oracle: 'the durable intake whose request never started stops accurately: the prepared attempt stays open, the cold reconcile pauses it without treating the header as a settlement, and no new request or admission runs while the original input and the new fact stay committed and unread',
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
    expectOutcome: 'resumed',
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
    expectOutcome: 'resumed',
    expectRecoveryBefore: 0, expectFreshBatches: 2,
    // Issue 166: the ORIGINAL medium proves zero effect, so the open attempt
    // closes as `route-admission-stopped`.
    oracle: 'the write-refused window stops as a zero-effect attempt: the prepared attempt closes as stopped without any request, the recovery resumes, and no duplicate of the settled debt is presented while the new fact yields its own batch',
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
    spawnedChildren.push(producer)
    // N-3b: this test's producer evidence record — the child, the window's
    // identity, and (as they are obtained below) the barrier, Member Session
    // and verifier verdict. afterEach drains and saves whatever this test
    // did not reach.
    const producerRun: ProducerRun = {
      child: producer, window: window.mode, targetMarker, worldRoot: world.root,
      pid: producer.child.pid,
      report: '未取得', reportObtained: false,
      memberSession: '未取得', memberSessionObtained: false,
      memberId: '未取得', memberIdObtained: false,
      verdict: '未取得', verdictObtained: false,
      saved: false,
    }
    producerRuns.push(producerRun)
    const barrier = await boundedReport(producer, 'producer')
    producerRun.report = barrier
    producerRun.reportObtained = true
    producerRun.memberSession = barrier.memberSession
    producerRun.memberSessionObtained = true
    producerRun.memberId = (barrier as { memberId?: unknown }).memberId
    producerRun.memberIdObtained = true
    producerRun.frozenProjectRef = (barrier as { projectRef?: unknown }).projectRef
    producerRun.frozenWorkspaceId = (barrier as { workspaceId?: unknown }).workspaceId
    // ar 9419: the producer froze the ORIGINAL target's thread/message identity
    // at its own startThread return; the parent carries it into the verifier
    // expectation and the recovery child's env — never the recovery report.
    const originalTarget = (barrier as { originalTarget?: { threadRef?: unknown; messageRef?: unknown } }).originalTarget
    const frozenDebtThreadRef = String(originalTarget?.threadRef ?? '')
    const frozenDebtMessageRef = String(originalTarget?.messageRef ?? '')
    console.log(`PROBE_B35_PRODUCER_${window.mode.toUpperCase()}`, JSON.stringify(barrier))
    expect(barrier.ok, 'the producer failed before the barrier').toBe(true)
    expect(barrier.agentTeamMounted, 'the Team Host did not mount on the producer').toBe(true)
    expect(barrier.memberSessionLive, 'the Member Session did not boot').toBe(true)
    expect(barrier.phase, 'the producer reached the wrong barrier').toBe(window.expectProducerPhase)
    expect(barrier.noticeAdmissions,
      window.expectProducerAdmissionsNote ?? 'the producer admitted an unexpected number of notices')
      .toBe(window.expectProducerAdmissions)
    const memberSession = String(barrier.memberSession)
    const targetIndex = (barrier.targetLiveIndex ?? {}) as { marker?: boolean; index?: number; seq?: number; binding?: unknown }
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
      // N-2b (ar 6623): after the fault is taken and BEFORE the SIGKILL, the
      // parent runs the ONE shipped verifier over the barrier's own material
      // and hard-asserts its verdict — incomplete or conflicting evidence
      // fails this window instead of being printed and walked into the
      // recovery path. The five inputs are the barrier's raw values: nothing
      // is defaulted, stringified, substituted from the current Session, or
      // taken from the fixture's own `fault.reason` disclosure. The verdict is
      // printed whole; a pass means THIS material passed the agreed criteria,
      // not that the physical write interruption or F-35-3 is proven closed.
      const evidenceInput: TargetEvidenceInput = {
        targetError: barrier.targetError as TargetErrorReport | undefined,
        targetLiveIndex: barrier.targetLiveIndex as TargetLiveIndex | undefined,
        memberSessionId: barrier.memberSession,
        faultLogPath: fault?.path,
        adapterRequests: barrier.adapterRequests,
        // N-I1 (ar card message:c6008629): the child's independent turn/step
        // observation, passed through VERBATIM. N-I5 (ar card
        // message:4d4a2891): the original-stream material too — the same ONE
        // verifier now re-derives the target and the open turn/step from the
        // stream itself; the parent adds no identity criterion of its own and
        // passes its OWN target marker (never one the material could pick).
        targetStepObservation: barrier.targetStepObservation,
        targetObservationLog: barrier.targetObservationLog,
        targetMarker,
      }
      const evidenceVerdict = verifyTargetErrorEvidence(evidenceInput)
      producerRun.verdict = evidenceVerdict
      producerRun.verdictObtained = true
      console.log(`PROBE_B35_EVIDENCE_VERDICT_${window.mode.toUpperCase()}`, JSON.stringify(evidenceVerdict))
      expect(evidenceVerdict.ok, evidenceVerdict.ok
        ? 'the ② evidence packet passed the shipped verifier'
        : `the ② evidence packet failed the shipped verifier: ${evidenceVerdict.reasons.join(' | ')}`).toBe(true)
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
    // N-3b: the producer's own output is drained (`closed`, not `exit` alone)
    // and saved BEFORE the observer reads anything — the same-run evidence
    // must not be lost to the world cleanup that follows the recovery.
    await saveProducerEvidence(producerRun)

    // 3. Independent observer: reads ONLY the original two stores, refuses a
    //    missing one, records every file's identity. No Host activation. The
    //    logical prefix comes from the shipped public reader.
    const observer = spawnB35(b35ChildPath(CHILD),
      b35Env(world, {
        N10_B35_ROLE: 'observer',
        N10_B35_MEMBER_SESSION: memberSession,
        N10_B35_TARGET_MARKER: targetMarker,
      }), b35RenderedDir())
    spawnedChildren.push(observer)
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
    // N-I3 (ar card message:e7fcce1e): the target's frozen position is a
    // FULL-LOG coordinate, so this reconciliation only means what it claims
    // when BOTH arrays are the same 0-origin log prefix — each item's seq is
    // exactly its own array subscript. Anything else (an own-slice after an
    // inherited prefix, holes, reordering, duplicates, missing seq) fails the
    // window instead of being renumbered or back-filled.
    // N-I3: the whole coordinate block — BOTH 0-origin self-checks and the
    // frozen target reconciliation — is scoped to window ② only
    // (append-unflushed) by the original N-I3 card: the other windows have no
    // target user/message to pin (claimed/commit carry none, omission is the
    // notice set), and fabricating a "legal target" for them would invent an
    // oracle. Every assertion below is verbatim.
    if (window.mode === 'append-unflushed') {
      for (const [index, liveEvent] of live.entries()) {
        expect(liveEvent.seq, `the live prefix is not the 0-origin full log: item ${index} carries seq ${String(liveEvent?.seq)}`)
          .toBe(index)
      }
      for (const [index, durableEvent] of durableEvents.entries()) {
        expect(durableEvent.seq, `the durable prefix is not the 0-origin full log: item ${index} carries seq ${String(durableEvent.seq)}`)
          .toBe(index)
      }
      expect(targetIndex.index, 'the frozen target index is not a legal full-log position').toBeGreaterThanOrEqual(0)
      const targetLiveEvent = live[targetIndex.index as number]
      expect(targetLiveEvent, 'the frozen target index points outside the live log').toBeDefined()
      expect(targetLiveEvent?.seq, 'the frozen target index does not resolve to the target seq')
        .toBe(targetIndex.seq)
      expect(targetLiveEvent?.type, 'the frozen target index does not resolve to the target user/message')
        .toBe('user/message')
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
        N10_B35_DEBT_THREAD_REF: frozenDebtThreadRef,
      }), b35RenderedDir())
    spawnedChildren.push(recovery)
    const recovered = await boundedReport(recovery, 'recovery')
    const recoveryExit = await recovery.exit
    console.log(`PROBE_B35_RECOVERY_${window.mode.toUpperCase()}`, JSON.stringify(recovered))
    expect(recoveryExit.code, 'the recovery did not exit cleanly').toBe(0)
    expect(recovered.ok, 'the fresh installed Host failed').toBe(true)
    expect(recovered.home, 'the recovery used a different home').toBe(world.home)
    expect(recovered.sessions, 'the recovery used a different Session store').toBe(world.sessions)
    expect(recovered.ledger, 'the recovery used a different ledger').toBe(world.ledger)
    expect(recovered.agentTeamMounted, 'the Team Host did not mount on the recovery').toBe(true)
    // Mode-specific oracle (ar 4341): the outcome is the window's
    // pre-declared one — `resumed` windows keep the settled-batch/no-duplicate
    // counts, the two safe-stop windows are judged by the ONE shared
    // route-paused verifier. Both counts are read from the original durable log.
    expect(recovered.outcome, `the recovery outcome for ${window.mode} is not the pre-declared one`)
      .toBe(window.expectOutcome)
    expect(recovered.admissionsBefore, `the original durable admissions for ${window.mode}`)
      .toBe(window.expectRecoveryBefore)
    if (window.expectOutcome === 'route-paused') {
      const admissionsAfter = Number(recovered.routePaused === undefined
        ? NaN : (recovered.routePaused as { admissionsAfter?: unknown }).admissionsAfter)
      expect(admissionsAfter, 'the stopped window admitted a fresh notice after the recovery')
        .toBe(Number(recovered.admissionsBefore))
      const verdict = verifyRoutePausedOutcome({
        report: recovered,
        expectation: {
          memberSession,
          memberId: producerRun.memberIdObtained === true ? String(producerRun.memberId) : '',
          expectRecoveryBefore: window.expectRecoveryBefore,
          originalDebtThreadRef: frozenDebtThreadRef,
          originalDebtMessageRef: frozenDebtMessageRef,
          originalWorkspaceId: producerRun.frozenWorkspaceId ?? '',
          originalProjectRef: producerRun.frozenProjectRef ?? '',
          // R1: RAW observer operations — the ONE verifier decodes both sides.
          observerOperations: ((observed.ledger as { operations?: { ok?: unknown; rows?: unknown } })
            .operations?.rows ?? []) as ReadonlyArray<unknown>,
          observerReadOk: ((observed.ledger as { operations?: { ok?: unknown } }).operations?.ok) === true,
        },
      })
      console.log(`PROBE_B35_SAFE_STOP_VERDICT_${window.mode.toUpperCase()}`, JSON.stringify(verdict))
      expect(verdict.ok, verdict.ok
        ? 'the safe-stop report passed the shared route-paused verifier'
        : `the safe-stop report failed the shared route-paused verifier: ${verdict.reasons.join(' | ')}`).toBe(true)
    } else {
      expect(recovered.freshBatches, window.expectFreshBatchesNote ?? window.oracle).toBe(window.expectFreshBatches)
    }
    if (window.mode === 'append-unflushed') {
      const recoveryOperations = (recovered.routeOperations ?? {}) as { ok?: unknown; rows?: unknown }
      expect(recoveryOperations.ok, 'the recovery reported no readable ledger operations').toBe(true)
      const rows = (recoveryOperations.rows ?? []) as ReadonlyArray<{
        sequence?: number; kind?: string
        data?: { attempt?: { attemptId?: unknown; sessionId?: unknown; memberId?: unknown } }
      }>
      const observerRows = ((observed.ledger as { operations?: { rows?: unknown } }).operations?.rows ?? []) as
        ReadonlyArray<{ kind?: string; data?: { attempt?: { attemptId?: unknown } } }>
      const kindOf = (row: { kind?: string }): string => String(row.kind ?? '')
      const attemptOf = (row: { data?: { attempt?: { attemptId?: unknown } } }): string =>
        String(row.data?.attempt?.attemptId ?? '')
      const targetMessageId = String(targetIndex.id ?? '')
      expect(targetMessageId, 'the producer froze no target message id').not.toBe('')
      const preparedOriginal = observerRows.filter(row => kindOf(row) === 'team/route-admission-prepared'
        && ((row.data as { pendingMessageIds?: unknown } | undefined)?.pendingMessageIds as readonly string[] | undefined ?? [])
          .includes(targetMessageId))
      expect(preparedOriginal.length, `the original medium prepared no attempt claiming the frozen target ${targetMessageId}`).toBe(1)
      const stoppedAttempt = attemptOf(preparedOriginal[0]!)
      const stoppedForTarget = rows.filter(row => kindOf(row) === 'team/route-admission-stopped'
        && attemptOf(row) === stoppedAttempt)
      expect(stoppedForTarget.length,
        `the recovery wrote ${stoppedForTarget.length} stopped record(s) for the frozen target's own attempt ${stoppedAttempt}, expected exactly one`).toBe(1)
      const contradictions = rows.filter(row => ['team/route-admission-paused',
        'team/route-request-associated', 'team/route-migration-committed'].includes(kindOf(row))
        && attemptOf(row) === stoppedAttempt)
      expect(contradictions.map(kindOf),
        `the stopped attempt also carries contradictory closing records: ${contradictions.map(kindOf).join(', ')}`).toEqual([])
      const freshFactMessageRef = String((recovered.freshFact as { messageRef?: unknown } | undefined)?.messageRef ?? '')
      expect(freshFactMessageRef, 'the recovery reported no fresh fact message identity').not.toBe('')
      const freshNotices = (recovered.freshNotices ?? []) as ReadonlyArray<{
        index?: number; seq?: number | null; factRefCount?: number; factRefs?: ReadonlyArray<string>
      }>
      expect(freshNotices.length, 'the recovery reported no per-notice identity chain').toBe(window.expectFreshBatches)
      for (const notice of freshNotices) {
        expect(notice.factRefCount, `notice ${String(notice.index)} rendered no admitted fact identity`).toBeGreaterThan(0)
      }
      const hasDebt = (notice: { factRefs?: ReadonlyArray<string> }): boolean =>
        (notice.factRefs ?? []).includes(frozenDebtMessageRef)
      const hasFact = (notice: { factRefs?: ReadonlyArray<string> }): boolean =>
        (notice.factRefs ?? []).includes(freshFactMessageRef)
      const debtOnly = freshNotices.filter(notice => hasDebt(notice) && !hasFact(notice))
      const withDebt = freshNotices.filter(hasDebt)
      const withFact = freshNotices.filter(hasFact)
      console.log(`PROBE_B35_STOPPED_ORACLE_${window.mode.toUpperCase()}`, JSON.stringify({
        targetMessageId, stoppedAttempt, stoppedForTarget: stoppedForTarget.length,
        freshFactMessageRef, frozenDebtMessageRef,
        notices: freshNotices.map(notice => ({ index: notice.index, seq: notice.seq,
          refs: notice.factRefs, bodies: (notice as { bodies?: unknown }).bodies })),
      }))
      // ar ruling: factRef overlap is a lawful identity line; only a repeated
      // rendered body is a duplicate, and a missing binding is unverified.
      expect(withFact.length, `the new fact ${freshFactMessageRef} is rendered by ${withFact.length} of ${freshNotices.length} fresh notice(s), expected exactly one`).toBe(1)
      expect(debtOnly.length, `no fresh notice binds the frozen original debt ${frozenDebtMessageRef} on its own`).toBe(1)
      expect(withDebt.length, `no fresh notice binds the frozen original debt ${frozenDebtMessageRef} at all`).toBeGreaterThan(0)
      type BodyBinding = { messageRef?: string; bodyDigest?: string }
      const bodiesOf = (notice: unknown): ReadonlyArray<BodyBinding> =>
        ((notice as { bodies?: ReadonlyArray<BodyBinding> }).bodies ?? [])
      expect(freshNotices.every(notice => bodiesOf(notice).every(body => body.bodyDigest !== undefined && body.bodyDigest !== '')),
        'a fresh notice carries a rendered body without its bodyDigest: the duplicate contract cannot be judged').toBe(true)
      const debtAnchor = debtOnly[0]
      expect(debtAnchor, 'no debt-only notice exists to anchor the original rendered body').toBeDefined()
      const debtPairs = new Set(bodiesOf(debtAnchor).map(body => `${String(body.messageRef)}|${String(body.bodyDigest)}`))
      expect(debtPairs.size, 'the debt notice recorded no rendered body pair').toBeGreaterThan(0)
      const repeated = freshNotices.filter(notice => notice !== debtAnchor)
        .flatMap(notice => bodiesOf(notice).filter(body => debtPairs.has(`${String(body.messageRef)}|${String(body.bodyDigest)}`)))
      expect(repeated.map(body => `${String(body.messageRef)}|${String(body.bodyDigest)}`),
        `a later fresh notice re-delivered a body the debt notice had already presented: ${repeated.map(body => String(body.messageRef)).join(', ')}`).toEqual([])
    }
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
  spawnedChildren.push(producer)
  const i06Run: ProducerRun = {
    child: producer, window: 'i06-negative', targetMarker: '(none — I06 uses an acknowledged body)',
    worldRoot: world.root, pid: producer.child.pid,
    report: '未取得', reportObtained: false,
    memberSession: '未取得', memberSessionObtained: false,
    memberId: '未取得', memberIdObtained: false,
    verdict: '未取得', verdictObtained: false,
    saved: false,
  }
  producerRuns.push(i06Run)
  const barrier = await boundedReport(producer, 'producer')
  i06Run.report = barrier
  i06Run.reportObtained = true
  i06Run.memberSession = barrier.memberSession
  i06Run.memberSessionObtained = true
  i06Run.memberId = (barrier as { memberId?: unknown }).memberId
  i06Run.memberIdObtained = true
  expect(barrier.ok, 'the producer failed before the barrier').toBe(true)
  const killed = await killWithSigkill(producer.child)
  expect(killed.signal, 'the producer was not killed by SIGKILL').toBe('SIGKILL')
  await saveProducerEvidence(i06Run)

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
  spawnedChildren.push(observer)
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
  spawnedChildren.push(recovery)
  const recovered = await boundedReport(recovery, 'recovery')
  const recoveryExit = await recovery.exit
  console.log('PROBE_B35_I06_RECOVERY', JSON.stringify(recovered))
  expect(recoveryExit.code, 'the recovery did not exit cleanly').toBe(0)
  expect(recovered.ok, 'the fresh recovery fabricated a green result from an unreadable store').toBe(false)
  expect(recovered.freshBatches, 'the fresh recovery produced batches from an unreadable store').toBe(0)
  expect(recovered.home, 'the recovery used a different home').toBe(world.home)
  expect(recovered.sessions, 'the recovery used a different Session store').toBe(world.sessions)
}, 300_000)
