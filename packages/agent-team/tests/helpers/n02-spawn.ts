/**
 * Parent-side orchestration helpers for the N02 ordinary-ESM producer / observer
 * processes. Bounded waits only — no fixed sleeps to guess a phase.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../../../../')
export const producerPath = resolve(here, '../fixtures/n02-producer.ts')
export const holdProducerPath = resolve(here, '../fixtures/n02-producer-hold.ts')
export const sigkillProducerPath = resolve(here, '../fixtures/n02-producer-sigkill.ts')
export const policyProducerPath = resolve(here, '../fixtures/n02-producer-policy.ts')
export const seamProducerPath = resolve(here, '../fixtures/n02-producer-seam.ts')
export const fullWriteProducerPath = resolve(here, '../fixtures/n02-producer-fullwrite.ts')
export const observerPath = resolve(here, '../fixtures/n02-observer.ts')

export interface ProducerReport { ok: boolean; [key: string]: unknown }

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<T>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`bounded wait exceeded (${label}, ${ms}ms)`)), ms)
  })
  // Clear the deadline once the race settles so no dangling timer keeps the loop alive.
  return Promise.race([promise, timeout]).finally(() => { if (timer !== undefined) clearTimeout(timer) })
}

/** Bounded wait for any phase-barrier promise; rejects (not hangs) past the deadline. */
export function boundedWait<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return withTimeout(promise, ms, label)
}

export interface SpawnedScript {
  readonly child: ChildProcessWithoutNullStreams
  readonly report: Promise<ProducerReport>
  readonly exit: Promise<{ code: number | null; signal: string | null }>
  readonly stderr: () => string
  readonly stdout: () => string
}

/** Spawn a Node ESM script; resolves `report` on the first JSON line (phase barrier). */
export function spawnScript(scriptPath: string, env: Record<string, string> = {}): SpawnedScript {
  const child = spawn(process.execPath, ['--import', 'tsx', scriptPath], {
    cwd: repoRoot,
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stderr.on('data', (buffer: Buffer) => { stderr += buffer.toString() })
  child.stdout.on('data', (buffer: Buffer) => { stdout += buffer.toString() })
  const report = new Promise<ProducerReport>((resolveReport, rejectReport) => {
    const inspect = (): void => {
      const newline = stdout.indexOf('\n')
      if (newline < 0) return
      const line = stdout.slice(0, newline)
      try {
        resolveReport(JSON.parse(line) as ProducerReport)
      } catch {
        rejectReport(new Error(`bad report line: ${line}\nstderr:\n${stderr}`))
      }
    }
    child.stdout.on('data', inspect)
    child.on('error', rejectReport)
    child.on('exit', (code, signal) => {
      if (!stdout.includes('\n')) rejectReport(new Error(`script exited before report (code=${String(code)} signal=${String(signal)})\nstderr:\n${stderr}`))
    })
  })
  const exit = new Promise<{ code: number | null; signal: string | null }>(resolveExit => {
    child.on('exit', (code, signal) => resolveExit({ code, signal }))
  })
  return { child, report, exit, stderr: () => stderr, stdout: () => stdout }
}

export function spawnProducer(tag: string): SpawnedScript {
  return spawnScript(producerPath, { N02_TAG: tag })
}

export function spawnHoldProducer(tag: string): SpawnedScript {
  return spawnScript(holdProducerPath, { N02_TAG: tag })
}

/** Spawn a producer that reaches the barrier and holds forever; the parent must SIGKILL it. */
export function spawnSigkillProducer(tag: string, mode: 'pending' | 'reject' = 'pending'): SpawnedScript {
  return spawnScript(sigkillProducerPath, { N02_TAG: tag, N02_MODE: mode })
}

/** Spawn a request-checkpoint / unsaved-tail producer (M04/M05/M07); it holds for a parent SIGKILL. */
export function spawnPolicyProducer(mode: 'm04' | 'm05' | 'm07', body?: string): SpawnedScript {
  return spawnScript(policyProducerPath, { N02_MODE: mode, ...(body === undefined ? {} : { N02_BODY: body }) })
}

/** Spawn a public-seam unsaved-tail / partial-write producer (M05/M06); it holds for a parent SIGKILL. */
export function spawnSeamProducer(mode: 'm05' | 'm06', options: { body?: string; forward?: number } = {}): SpawnedScript {
  return spawnScript(seamProducerPath, {
    N02_MODE: mode,
    ...(options.body === undefined ? {} : { N02_BODY: options.body }),
    ...(options.forward === undefined ? {} : { N02_FORWARD: String(options.forward) }),
  })
}

/** Spawn the M06 full-write / sibling-listener-failure producer; it holds for a parent SIGKILL. */
export function spawnFullWriteProducer(): SpawnedScript {
  return spawnScript(fullWriteProducerPath, {})
}

/** Send a real SIGKILL and confirm the OS reports that exact signal (not a normal exit). */
export async function killWithSigkill(spawned: SpawnedScript, timeoutMs = 30_000): Promise<void> {
  spawned.child.kill('SIGKILL')
  const exit = await withTimeout(spawned.exit, timeoutMs, 'sigkill exit')
  if (exit.signal !== 'SIGKILL') {
    throw new Error(`expected SIGKILL, got code=${String(exit.code)} signal=${String(exit.signal)}\nstderr:\n${spawned.stderr()}`)
  }
}

/** Run the producer to a normal, parent-approved cleanup and return its report. */
export async function runProducerReport(tag: string, timeoutMs = 120_000): Promise<ProducerReport> {
  const spawned = spawnProducer(tag)
  const report = await withTimeout(spawned.report, timeoutMs, 'producer report')
  spawned.child.stdin.write('cleanup\n')
  const exit = await withTimeout(spawned.exit, 30_000, 'producer exit')
  if (exit.code !== 0) throw new Error(`producer exited code=${String(exit.code)} signal=${String(exit.signal)}\nstderr:\n${spawned.stderr()}`)
  if (!report.ok) throw new Error(`producer reported failure: ${JSON.stringify(report)}\nstderr:\n${spawned.stderr()}`)
  return report
}

/** Run the observer over an existing original medium; it exits on its own after reporting. */
export async function runObserver(env: Record<string, string>, timeoutMs = 60_000): Promise<ProducerReport> {
  const spawned = spawnScript(observerPath, env)
  const report = await withTimeout(spawned.report, timeoutMs, 'observer report')
  const exit = await withTimeout(spawned.exit, 30_000, 'observer exit')
  if (exit.code !== 0) throw new Error(`observer exited code=${String(exit.code)} signal=${String(exit.signal)}\nstderr:\n${spawned.stderr()}`)
  if (!report.ok) throw new Error(`observer reported failure: ${JSON.stringify(report)}\nstderr:\n${spawned.stderr()}`)
  return report
}

/** Let a held producer run its normal cleanup and exit; asserts success. */
export async function releaseAndAwait(spawned: SpawnedScript, timeoutMs = 30_000): Promise<void> {
  spawned.child.stdin.write('cleanup\n')
  const exit = await withTimeout(spawned.exit, timeoutMs, 'held producer exit')
  if (exit.code !== 0) throw new Error(`producer exited code=${String(exit.code)} signal=${String(exit.signal)}\nstderr:\n${spawned.stderr()}`)
}
