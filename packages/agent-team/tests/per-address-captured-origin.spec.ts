/**
 * #104 cell ② — a write that belongs to another address is REFUSED, not absorbed by the live one.
 *
 * `runtime.execute` captures the caller's address once, at `install`, and re-captures it on every
 * call: `sameCapture` compares `memberId`, `binding.workspaceId`, `binding.currentSessionId` and
 * `binding.generation`, and a mismatch returns
 * `rejected('the captured origin of this installation is no longer current')`
 * (`src/memory/plugin/runtime.ts:111-121`). No cell in `packages/*\/tests` drove that sentence before
 * this one (`grep` = 0 hits at `393b7a9f`).
 *
 * The world is the test-owned qualification port, which is why the address can be switched at all:
 * `memory-plugin-world.ts` answers whatever `setQualifiedAddress` names, so ONE Agent can first be
 * qualified to its origin address and then be answered with a second one. That is the whole point of
 * the cell — the refusal must come from the address guard, not from the Agent losing its installation
 * and not from A's live execution quietly serving the write.
 *
 * How this cell reds (written before it was run, per the card's rule): delete the `sameCapture` guard
 * in `runtime.execute`. The post-switch write then succeeds — `kind === 'committed'` and the canonical
 * bytes move — so the `rejected` assertion and the unchanged-bytes assertion both fail. That red lands
 * on the object under test (the guard), not on an expectation.
 */
import { afterEach, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { memoryPluginWorld } from './helpers/memory-plugin-world.ts'
import { cleanups } from './helpers/member-harness.ts'

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

it('cell ②: after the address changes, the write is refused by name and touches no bytes', async () => {
  const world = await memoryPluginWorld()
  cleanups.push(() => world.dispose())
  const runtime = await world.runtime()
  const installation = await runtime.install(world.agentA)
  const caller = world.caller(world.agentA)

  // BEFORE: the same caller, the same action, on the address it was installed under — it works.
  // Without this the post-switch refusal could be any refusal at all.
  const before = await runtime.execute(caller, { action: 'read', filePath: 'memory.md' })
  expect(before.kind, 'the installation reads on its own address').toBe('read')
  const revision = (before as { revision: { kind: 'present'; version: string } }).revision
  expect(revision.kind, 'and the index has a revision to write against').toBe('present')

  // The address this Agent is answered with from now on is a different Workspace. Nothing else
  // changes: same Agent, same installation, same member, same generation.
  world.setQualifiedAddress(WorkspaceId('workspace:cell2-other-address'))

  // The claim: the write is refused BY NAME, and it is a refusal rather than an unknown effect.
  const write = await runtime.execute(caller, {
    action: 'commit', filePath: 'memory.md', baseRevision: revision, content: 'written from the wrong address',
  })
  expect(write.kind, 'the wrong-address write is refused').toBe('rejected')
  expect((write as { reason?: string }).reason, 'and it says which guard refused it')
    .toBe('the captured origin of this installation is no longer current')

  // No file effect: the refusal is not "may already have landed" wearing a refusal's clothes.
  expect(await world.canonicalBytes('memory.md'), 'the index was not written').not.toBe('written from the wrong address')

  // Reads are refused by the same guard — the cell is about the address, not about writes alone.
  const readAfter = await runtime.execute(caller, { action: 'read', filePath: 'memory.md' })
  expect(readAfter.kind, 'a read from the wrong address is refused too').toBe('rejected')

  // The installation is still live (this was not a release): putting the address back makes the same
  // caller work again. That is the positive control for "refused for the address" rather than
  // "refused because the installation died".
  world.setQualifiedAddress(undefined)
  const restored = await runtime.execute(caller, { action: 'read', filePath: 'memory.md' })
  expect(restored.kind, 'the same installation answers again once the address is back').toBe('read')
  expect(installation.memberId, 'and the installation was never released').toBe(world.memberId)
})