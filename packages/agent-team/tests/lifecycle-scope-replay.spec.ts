/**
 * Card 92's replay-stability cell: an operation table captured on a build that predates the
 * address-scoped lifecycle operation must fold to exactly the vector that build observed.
 *
 * The point is what a green here rules out. A new operation is absent from any old table, so a
 * correct fold leaves the old table's projection untouched; a fold that back-filled, defaulted or
 * re-derived a binding while replaying would move it and show up in the two comparisons below.
 * Capturing with the new build instead would only re-prove the new build, which is why the fixture
 * names the commit it was taken on.
 */
import { describe, expect, it } from 'vitest'
import { lifecycleScopeLedger } from './fixtures/lifecycle-scope-ledger.ts'
import { alpha, beta, harness, ledgerAtBoot, storedPool, type TeamHarness } from './helpers/host-harness.ts'

/**
 * Both Workspaces the capture knew are registered: boot reconciles participation against the
 * registered set, so a replay that hides one would write a departure of its own and the count
 * comparison below would be measuring the harness instead of the fold.
 */
const boot = async (): Promise<TeamHarness> => harness(storedPool(lifecycleScopeLedger.records), [alpha, beta])

/**
 * Operations this build writes while booting over a captured table: a Member that joined a
 * Workspace the run does not register loses that participation, and a Member with no adopted tool
 * selection gets one. Both are bookkeeping the capture predates, not the fold re-deriving a
 * binding. Any other appended kind fails the cell until it is named here on purpose.
 */
const BOOT_BOOKKEEPING: readonly string[] = ['team/member-workspace-left', 'team/member-tool-adopted']

describe('the lifecycle replay fixture', () => {
  it('replays every captured operation unchanged and appends no binding operation', async () => {
    const test = await boot()
    try {
      ledgerAtBoot(test)
      const table = test.facility.get('agent_team')!.table('operations') as unknown as {
        entries(): IterableIterator<[string, { readonly kind: string }]>
      }
      const replayed = new Map([...table.entries()])
      for (const [key, captured] of lifecycleScopeLedger.records) {
        // Byte-identical, not "present": a fold that rewrote a captured binding while replaying —
        // defaulting a state, re-deriving a generation — would keep the key and change the record.
        expect(replayed.get(key), `the replay changed captured operation ${key}`).toEqual(captured)
      }
      // An explicit allowlist, not a kind prefix: the build writes bookkeeping of its own on boot,
      // and that set grows. Naming what may appear means a new boot write fails here loudly and is
      // admitted by editing this constant, instead of slipping in under a prefix the cell never
      // excluded.
      const appended = [...replayed.entries()]
        .filter(([key]) => !lifecycleScopeLedger.records.some(([captured]) => captured === key))
        .map(([, record]) => record.kind)
        .filter(kind => !BOOT_BOOKKEEPING.includes(kind))
      expect(appended).toEqual([])
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('projects the captured state vector address by address, with no entry moving', async () => {
    const test = await boot()
    try {
      const ledger = ledgerAtBoot(test)
      const memberId = lifecycleScopeLedger.memberId as never
      const projected = lifecycleScopeLedger.bindings.map(expected => {
        const binding = ledger.executionBindingOf(memberId, expected.workspaceId as never)
        return binding === undefined
          ? { workspaceId: expected.workspaceId, state: 'absent', generation: 0, currentSessionId: '' }
          : {
              workspaceId: String(binding.workspaceId),
              state: binding.state,
              generation: binding.generation,
              currentSessionId: String(binding.currentSessionId),
            }
      })
      // An active address and a retired one: a fold that collapsed either into the other, or that
      // reset the recycled generation to 1, answers a different vector here.
      expect(projected).toEqual(lifecycleScopeLedger.bindings)
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })
})
