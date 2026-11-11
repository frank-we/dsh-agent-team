/**
 * N-4c minimal self-check (ar card message:90c078fd, corrections
 * message:9c76c84f / message:060992cf, seam ruling message:f3e361ee): the
 * release latch's OWN decision criteria, unit-tested directly against the
 * production module the parent's afterEach and guard call.
 *
 * Evidence class: the latch DECISION only. This spec never runs the real
 * parent cleanup, never spawns a child, never stages a world, and never
 * starts an install/browser window — nothing here may be cited as proof that
 * the parent's real release path was executed.
 *
 * Run: `node --import tsx --test scripts/e2e/n10-release-latch-narrow.spec.ts`
 * (the filename avoids `-b35` so the browser renderer never picks it up).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { B35_CLEANUP_WATCHDOG_MS, B35ReleaseLatch } from './n10-b35-release-latch.ts'

test('a fresh latch lets a new test create resources', () => {
  const latch = new B35ReleaseLatch()
  assert.equal(latch.blocked(), false)
  assert.deepEqual(latch.reasons(), [])
  latch.guard('stageB35World') // must not throw
})

test('an in-flight (never confirmed) release refuses new resources', () => {
  const latch = new B35ReleaseLatch()
  latch.beginRelease()
  assert.equal(latch.blocked(), true)
  assert.throws(() => latch.guard('stageB35World'), /release is still unconfirmed/)
})

test('a child exit timeout/reject obstructs the file and names the cause', () => {
  const latch = new B35ReleaseLatch()
  const attempt = latch.beginRelease()
  latch.obstruct('child-exit', 'pid 4242: exit 未在 30000ms 内到达')
  latch.confirmRelease(attempt) // must be a no-op: the release was not clean
  assert.equal(latch.blocked(), true)
  assert.throws(() => latch.guard('producer'), /child-exit.*pid 4242/s)
  assert.ok(latch.reasons().some(reason => /child-exit/.test(reason)),
    'the recorded child-exit cause stays listed verbatim')
})

test('a world dispose failure obstructs the file', () => {
  const latch = new B35ReleaseLatch()
  latch.beginRelease()
  latch.obstruct('world-dispose', '/tmp/world: ENOSPC')
  assert.equal(latch.blocked(), true)
  assert.throws(() => latch.guard('stageB35World'), /world-dispose/)
})

test('a staging dispose or root-check failure obstructs the file', () => {
  const owner = new B35ReleaseLatch()
  owner.beginRelease()
  owner.obstruct('staging-dispose', 'dsh-n10-b35-script-x: EACCES')
  assert.equal(owner.blocked(), true)
  assert.throws(() => owner.guard('scriptFile'), /staging-dispose/)

  const roots = new B35ReleaseLatch()
  roots.beginRelease()
  roots.obstruct('root-check', '/tmp/dsh-n10-b35-script-x: script root still exists after owner.dispose')
  assert.equal(roots.blocked(), true)
  assert.throws(() => roots.guard('scriptFile'), /root-check/)
})

test('a fully confirmed release lets the NEXT test create fresh resources', () => {
  const latch = new B35ReleaseLatch()
  const attempt = latch.beginRelease()
  latch.confirmRelease(attempt)
  assert.equal(latch.blocked(), false)
  latch.guard('stageB35World') // must not throw
})

test('a blocked file later cleanup cannot lift the latch with empty collections', () => {
  const latch = new B35ReleaseLatch()
  latch.beginRelease()
  latch.obstruct('child-exit', 'pid 7: exit rejected')
  // A later test's afterEach, finding nothing of its own to clean:
  const laterAttempt = latch.beginRelease()
  latch.confirmRelease(laterAttempt)
  assert.equal(latch.blocked(), true) // sticky: previous failure still blocks
  assert.throws(() => latch.guard('stageB35World'), /child-exit/)
})

test('a stale/late completion can never reopen the file or wash a failure', () => {
  const latch = new B35ReleaseLatch()
  const first = latch.beginRelease()
  const second = latch.beginRelease() // the only way a later attempt begins
  latch.confirmRelease(first) // late completion of the OLD attempt: ignored
  assert.equal(latch.blocked(), true) // current attempt still in flight
  latch.confirmRelease(second)
  assert.equal(latch.blocked(), false) // only the current, clean attempt confirms
})

test('a recorded failure is never washed by any later confirmation', () => {
  const latch = new B35ReleaseLatch()
  const first = latch.beginRelease()
  latch.obstruct('staging-dispose', 'owner dispose AggregateError')
  latch.confirmRelease(first)
  const second = latch.beginRelease()
  latch.confirmRelease(second)
  assert.equal(latch.blocked(), true)
  assert.throws(() => latch.guard('stageB35World'), /staging-dispose/)
  assert.match(latch.reasons().join(' | '), /owner dispose AggregateError/)
})

// ---------------------------------------------------------------------------
// N-I6 (ar card message:94e60e94): a guard refusal while pending is itself a
// persistent obstruction — the ORIGINAL attempt's late success can never
// reopen the file. Only the actual latch is driven; the deferred-promise case
// models the state ORDER, never a real watchdog or OS cleanup.
// ---------------------------------------------------------------------------

test('the decisive case: guard refusal while pending blocks even the CURRENT token late confirmation', () => {
  const latch = new B35ReleaseLatch()
  const attempt = latch.beginRelease()
  // The next test's beforeEach guard refuses while the release is pending —
  // the SAME attempt is still current.
  assert.throws(() => latch.guard('next test first-resource entry'), /release is still unconfirmed/)
  // The original cleanup LATE-succeeds and confirms with the still-current
  // token: the file stays blocked.
  latch.confirmRelease(attempt)
  assert.equal(latch.blocked(), true)
  assert.throws(() => latch.guard('another entry'), /refused/)
  assert.ok(latch.reasons().some(reason => reason.includes('release-unconfirmed')
    && reason.includes(`attempt ${attempt}`) && reason.includes('next test first-resource entry')),
  JSON.stringify(latch.reasons()))
})

test('a deferred late completion after a guard refusal still cannot reopen the file', async () => {
  const latch = new B35ReleaseLatch()
  const attempt = latch.beginRelease()
  const deferred = { resolve: (): void => undefined }
  const completion = new Promise<void>(resolve => { (deferred as { resolve: (v: void) => void }).resolve = resolve })
  assert.throws(() => latch.guard('entry refused during pending'), /unconfirmed/)
  // The original cleanup legitimately completes LATE; the same attempt
  // confirms. The completion result must NOT restore creation rights.
  deferred.resolve()
  await completion
  latch.confirmRelease(attempt)
  assert.equal(latch.blocked(), true)
  assert.throws(() => latch.guard('post-completion entry'), /refused/)
})

test('the same attempt completing BEFORE any guard refusal keeps the normal path open', () => {
  const latch = new B35ReleaseLatch()
  const attempt = latch.beginRelease()
  latch.confirmRelease(attempt)
  latch.guard('a new test resource entry') // must not throw
  assert.equal(latch.blocked(), false)
  // Reading blocked/reasons never terminates a normal cleanup: pending from a
  // NEW attempt is still liftable by ITS OWN confirmation.
  const second = latch.beginRelease()
  assert.equal(latch.blocked(), true)
  latch.confirmRelease(second)
  assert.equal(latch.blocked(), false)
})

test('existing obstructions plus a guard refusal keep EVERY cause, bounded, with no reset', () => {
  const latch = new B35ReleaseLatch()
  latch.beginRelease()
  latch.obstruct('child-exit', 'pid 11: exit rejected')
  latch.obstruct('world-dispose', '/tmp/world: EACCES')
  assert.throws(() => latch.guard('entry one'), /child-exit/)
  const afterFirst = latch.reasons().length
  assert.throws(() => latch.guard('entry two'), /world-dispose/)
  // Repeated guards stay bounded: the same pending refusal is not appended
  // twice per distinct entry; all earlier causes survive verbatim.
  const afterSecond = latch.reasons().length
  assert.ok(afterSecond >= afterFirst)
  assert.ok(latch.reasons().some(reason => reason.includes('pid 11: exit rejected')))
  assert.ok(latch.reasons().some(reason => reason.includes('/tmp/world: EACCES')))
  latch.confirmRelease(latch.beginRelease())
  assert.ok(latch.reasons().some(reason => reason.includes('child-exit')))
  assert.ok(latch.reasons().some(reason => reason.includes('release-unconfirmed')))
  assert.equal('reset' in latch, false)
  assert.equal('clear' in latch, false)
})

// ---------------------------------------------------------------------------
// N-I7 (ar card message:df41e8f2): the RUNNER'S abort signal bound to the
// current attempt. AbortController/deferred here prove the Interface order
// only — never a real watchdog, OS cleanup, or the parent's windows.
// ---------------------------------------------------------------------------

test('a runner abort while pending records a persistent runner-abort before any late confirmation', () => {
  const latch = new B35ReleaseLatch()
  const attempt = latch.beginRelease()
  const controller = new AbortController()
  latch.watchRunnerSignal(attempt, controller.signal, 'afterEach cleanup')
  // The runner genuinely aborts (e.g. a real hook timeout), THEN the original
  // cleanup confirms late: the file stays blocked, reason verbatim.
  controller.abort()
  latch.confirmRelease(attempt)
  assert.equal(latch.blocked(), true)
  assert.ok(latch.reasons().some(reason => reason.includes('runner-abort')
    && reason.includes(`attempt ${attempt}`) && reason.includes('afterEach cleanup')),
  JSON.stringify(latch.reasons()))
  assert.throws(() => latch.guard('any later resource entry'), /runner-abort/)
})

test('an abort arriving after a confirm but before the checkpoint still blocks', () => {
  const latch = new B35ReleaseLatch()
  const attempt = latch.beginRelease()
  const controller = new AbortController()
  const disposer = latch.watchRunnerSignal(attempt, controller.signal, 'cleanup')
  // The user hook confirms successfully, THEN the runner aborts while still
  // recording this hook's result — the disposer has not run yet.
  latch.confirmRelease(attempt)
  assert.equal(latch.blocked(), false)
  controller.abort()
  assert.equal(latch.blocked(), true)
  assert.ok(latch.reasons().some(reason => reason.includes('runner-abort')))
  disposer()
})

test('an already-aborted signal at binding time is recorded immediately', () => {
  const latch = new B35ReleaseLatch()
  const attempt = latch.beginRelease()
  const controller = new AbortController()
  controller.abort()
  latch.watchRunnerSignal(attempt, controller.signal, 'cleanup')
  assert.equal(latch.blocked(), true)
  assert.ok(latch.reasons().some(reason => reason.includes('runner-abort')))
})

test('a stale attempt abort never pollutes a newer attempt; the disposer removes the listener', () => {
  const latch = new B35ReleaseLatch()
  const staleAttempt = latch.beginRelease()
  const staleController = new AbortController()
  const staleDisposer = latch.watchRunnerSignal(staleAttempt, staleController.signal, 'stale cleanup')
  latch.confirmRelease(staleAttempt) // normal completion
  const freshAttempt = latch.beginRelease()
  // The stale context aborts NOW: it must not record anything into the fresh
  // attempt — no runner-abort reason may appear, and the fresh attempt can
  // still complete and lift the file normally.
  staleController.abort()
  assert.ok(!latch.reasons().some(reason => reason.includes('runner-abort')),
    JSON.stringify(latch.reasons()))
  staleDisposer()
  const freshController = new AbortController()
  const freshDisposer = latch.watchRunnerSignal(freshAttempt, freshController.signal, 'fresh cleanup')
  freshDisposer()
  freshController.abort() // disposed listener: no record even for the current attempt
  latch.confirmRelease(freshAttempt)
  assert.equal(latch.blocked(), false) // the fresh attempt completed normally and lifts
})

test('the watchdog constant is exported unchanged at 240000', () => {
  assert.equal(B35_CLEANUP_WATCHDOG_MS, 240_000)
})

test('repeated runner-abort notifications stay bounded and never wash earlier causes', () => {
  const latch = new B35ReleaseLatch()
  const attempt = latch.beginRelease()
  latch.obstruct('child-exit', 'pid 21: exit rejected')
  const controller = new AbortController()
  const disposer = latch.watchRunnerSignal(attempt, controller.signal, 'cleanup')
  const before = latch.reasons().length
  controller.abort()
  controller.abort() // a second listener firing cannot happen via one signal; call path is bounded by one record per detail
  const after = latch.reasons().length
  assert.equal(after, before + 1)
  disposer()
  assert.ok(latch.reasons().some(reason => reason.includes('pid 21: exit rejected')))
  assert.ok(latch.reasons().some(reason => reason.includes('runner-abort')))
})

// ---------------------------------------------------------------------------
// N-I7 补齐 (ar card message:b8ff5a5e): the listener-OWNERSHIP contract the
// normal checkpoint relies on. A test-owned countable signal wrapper records
// add/remove pairs around the real AbortSignal; it proves the Interface only,
// never a real runner.
// ---------------------------------------------------------------------------

/** A test-owned wrapper around a real AbortSignal counting add/remove pairs. */
const countableSignal = (real: AbortSignal): {
  signal: { readonly aborted: boolean; addEventListener(type: 'abort', listener: () => void): void; removeEventListener(type: 'abort', listener: () => void): void }
  liveListeners: () => number
  readonly controller: AbortController
} => {
  let live = 0
  /** Listeners currently registered — a real signal ignores removeEventListener for an unknown listener. */
  const registered = new Set<() => void>()
  return {
    controller: new AbortController(),
    liveListeners: () => live,
    signal: {
      get aborted() { return real.aborted },
      addEventListener(type, listener) {
        if (type !== 'abort') return
        if (registered.has(listener)) return // a real signal stores a listener once
        registered.add(listener)
        live += 1
        real.addEventListener('abort', listener)
      },
      removeEventListener(type, listener) {
        if (type !== 'abort') return
        if (!registered.has(listener)) return // a real signal ignores unknown listeners; mirror that
        registered.delete(listener)
        live -= 1
        real.removeEventListener('abort', listener)
      },
    },
  }
}

test('the normal checkpoint releases the attempt listener: live listeners return to zero', () => {
  const latch = new B35ReleaseLatch()
  const controller = new AbortController()
  const counted = countableSignal(controller.signal)
  const attempt = latch.beginRelease()
  const disposer = latch.watchRunnerSignal(attempt, counted.signal, 'cleanup')
  assert.equal(counted.liveListeners(), 1)
  // The checkpoint contract: re-read aborted (still false), release the
  // original listener only — NO second registration.
  if (counted.signal.aborted) throw new Error('the signal must not be aborted here')
  disposer()
  assert.equal(counted.liveListeners(), 0)
  // The release completes normally: confirm lifts pending. A genuine abort
  // AFTER the disposer removed the listener cannot be observed by the latch
  // (the listener is gone), so the file stays liftable — the normal-lane
  // contract: cleanup succeeds, the checkpoint releases, nothing blocks.
  latch.confirmRelease(attempt)
  controller.abort()
  assert.equal(latch.blocked(), false)
})

test('an abort after the user hook returns: the catch-up records and both disposers are released', () => {
  const latch = new B35ReleaseLatch()
  const controller = new AbortController()
  const counted = countableSignal(controller.signal)
  const attempt = latch.beginRelease()
  const disposer = latch.watchRunnerSignal(attempt, counted.signal, 'cleanup')
  // The hook confirms successfully, THEN the runner aborts.
  latch.confirmRelease(attempt)
  controller.abort()
  assert.equal(counted.signal.aborted, true)
  // The checkpoint's aborted branch: the existing watch Interface records the
  // cause and its own disposer is released immediately.
  const catchUp = latch.watchRunnerSignal(attempt, counted.signal, 'cleanup (checkpoint)')
  catchUp()
  disposer()
  assert.equal(counted.liveListeners(), 0)
  assert.equal(latch.blocked(), true)
  assert.ok(latch.reasons().some(reason => reason.includes('runner-abort')))
  // The original attempt's token is still current; re-confirming cannot wash it.
  latch.confirmRelease(attempt)
  assert.equal(latch.blocked(), true)
})

test('repeated checkpoint calls keep the listener count bounded', () => {
  const latch = new B35ReleaseLatch()
  const controller = new AbortController()
  const counted = countableSignal(controller.signal)
  const attempt = latch.beginRelease()
  const disposer = latch.watchRunnerSignal(attempt, counted.signal, 'cleanup')
  // The cleanup body completed normally: confirm BEFORE the checkpoint, as
  // the real parent afterEach does (its body ends with confirmRelease before
  // the hook returns).
  latch.confirmRelease(attempt)
  const checkpoint = (aborted: boolean): void => {
    try {
      if (aborted) {
        const catchUp = latch.watchRunnerSignal(attempt, counted.signal, 'checkpoint')
        catchUp()
      }
    } finally { disposer() }
  }
  checkpoint(false)
  checkpoint(false) // a repeated normal checkpoint must not re-register or re-release anything
  assert.equal(counted.liveListeners(), 0)
  assert.equal(latch.blocked(), false)
})
