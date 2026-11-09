/**
 * The vitest-facing thin wrapper over the runner-neutral boot in
 * `./member-boot.ts`.
 *
 * The real plugin assembly lives once in `member-boot.ts` (no test-runner
 * import). This module keeps the per-file vitest contract that specs depend on:
 * the shared `cleanups` array, `waitForArchive` (which needs `vi.waitFor`), and
 * `realHarness`, which boots through the neutral module and registers its
 * normal cleanup in `cleanups`. Every other helper/adapter is re-exported so a
 * spec's import surface is unchanged.
 */

import { vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { isAcceptanceNotice } from '../../src/context-projection.ts'
import {
  bootMemberHarness,
  EmptyAdapter,
  type MemberBootResult,
  type PersistenceBackend,
} from './member-boot.ts'

export * from './member-boot.ts'

/** Per-file teardown list: a spec drains this in its own `afterEach`. */
export const cleanups: Array<() => Promise<void>> = []

/**
 * The swap commits its new binding before it archives the retired Session, so
 * `members()` reports the new binding while the archive is still in flight.
 */
export function waitForArchive(ctx: Context, sessionId: SessionId): Promise<void> {
  return vi.waitFor(() => {
    if (!ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) throw new Error(`Session '${sessionId}' is not archived yet`)
  }, { timeout: 20_000 })
}

/** Every acceptance reminder this Session's log holds, in arrival order. */
export function acceptanceReminders(agent: NonNullable<ReturnType<Context['agents']['get']>>): string[] {
  return agent.session.ownEvents().flatMap(event => event.type === 'user/message' && isAcceptanceNotice(event.data)
    ? [event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')]
    : [])
}

export async function realHarness(
  adapter: LlmAdapter = new EmptyAdapter(),
  persistenceBackend: PersistenceBackend = 'jsonl',
  reopen?: { readonly root: string },
  realCompaction = false,
  storageBackend: 'memory' | 'sqlite' = 'memory',
  options?: { readonly ordinaryDelivery?: { readonly windowMs: number; readonly cooldownMs: number } },
): Promise<MemberBootResult> {
  const result = await bootMemberHarness(adapter, persistenceBackend, reopen, realCompaction, storageBackend, options)
  cleanups.push(() => result.dispose())
  return result
}

/**
 * `realHarness` with the ordinary lane's windows collapsed to zero: a spec
 * that tests delivery mechanics, not the shipped 5s/60s windows, boots with
 * this so an armed batch releases one tick after its arm.
 */
export async function realHarnessFastRelease(
  adapter: LlmAdapter = new EmptyAdapter(),
  persistenceBackend: PersistenceBackend = 'jsonl',
  reopen?: { readonly root: string },
  realCompaction = false,
  storageBackend: 'memory' | 'sqlite' = 'memory',
): Promise<MemberBootResult> {
  return realHarness(adapter, persistenceBackend, reopen, realCompaction, storageBackend,
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 }, ...(realCompaction ? { realMeter: true as const } : {}) })
}
