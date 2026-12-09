import { afterEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DECLARED_DEFAULT_TOOLS } from '../src/default-tool-manifest.ts'
import type { AgentTeamMemberId, AgentTeamRequestId, AgentTeamToolSelectionToken } from '../src/types.ts'
import { bootMemberHarness, EmptyAdapter, type MemberBootResult } from './helpers/member-boot.ts'
import { installOwnerToolGateway, type OwnerToolGateway } from './helpers/owner-tool-gateway.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId

/** The card's world: the shipped `team-member` preset rows, so the declared defaults are real preset rows. */
const bootProduction = async (): Promise<{
  harness: MemberBootResult
  ownerTools: OwnerToolGateway
  memberId: AgentTeamMemberId
}> => {
  const harness = await bootMemberHarness(new EmptyAdapter(), 'jsonl', undefined, false, 'sqlite', { productionToolRows: true })
  cleanups.push(() => harness.dispose())
  const ownerTools = await installOwnerToolGateway(harness.ctx)
  const added = await harness.ctx.agentTeam.addMember({
    requestId: requestId('suspended-catalog-create'), workspaceId: harness.workspaceId,
    handle: 'suspended-catalog-create', description: '', presetId: 'team-member', projectRefs: [],
  })
  expect(added.status.availability).toBe('active')
  return { harness, ownerTools, memberId: added.status.member.memberId }
}

/** The one baseline token set a suspended read offers: derived from this read's `baselineDefault` rows, never hand-made. */
const baselineTokensOf = (read: Awaited<ReturnType<OwnerToolGateway['read']>>): AgentTeamToolSelectionToken[] =>
  read.options.flatMap(option => option.kind === 'selectable' && option.baselineDefault ? [option.token] : [])

describe('a suspended Member reads its preset defaults and restores them (card 168)', () => {
  it('G1: a suspended read lists the declared defaults and a restore built from that read is accepted', { timeout: 180_000 }, async () => {
    const { harness, ownerTools, memberId } = await bootProduction()
    // A fresh Member already carries the defaults, so the restore must start
    // from a different state: clear the selection while the Member is active.
    const cleared = await ownerTools.submit({
      requestId: requestId('suspended-catalog-clear'), memberId,
      expectedSelectionVersion: (await ownerTools.read(memberId)).saved.version,
      intent: { kind: 'replace', selected: [] },
    })
    expect(cleared.kind).toBe('accepted')
    await harness.ctx.agentTeam.suspendMember({ requestId: requestId('suspended-catalog-suspend'), memberId })
    const read = await ownerTools.read(memberId)
    // The suspended Member has no live surface, yet the read still offers the
    // preset's declared defaults: the lease scope answers where the handle cannot.
    expect(read.effective).toEqual({ kind: 'no-live-session' })
    const baselineRows = read.options.flatMap(option => option.kind === 'selectable' && option.baselineDefault ? [option] : [])
    expect(baselineRows.map(row => row.name).sort(), 'the suspended read offers exactly the declared defaults')
      .toEqual([...DECLARED_DEFAULT_TOOLS].sort())
    const baselineTokens = baselineTokensOf(read)
    // Named gate: the submitted token set is this read's own `baselineDefault` token set — never a hand-made list.
    expect(baselineTokens, 'the submitted tokens are the ones this read minted').toEqual(baselineRows.map(row => row.token))
    const restored = await ownerTools.submit({
      requestId: requestId('suspended-catalog-restore'), memberId,
      expectedSelectionVersion: read.saved.version,
      intent: { kind: 'restore-baseline-defaults', catalogRevision: read.catalogRevision, baselineTokens },
    })
    expect(restored.kind, 'the suspended restore is accepted').toBe('accepted')
    if (restored.kind !== 'accepted') throw new Error(`restore refused: ${JSON.stringify(restored)}`)
    expect(restored.saved.map(grant => grant.name).sort(), 'the accepted grants are the declared defaults this read offered')
      .toEqual(baselineRows.map(row => row.name).sort())
  })

  it('G2: after the preset generation retires, the same restore is selection-expired, not accepted', { timeout: 180_000 }, async () => {
    const harness = await bootMemberHarness(new EmptyAdapter(), 'jsonl', undefined, false, 'sqlite')
    cleanups.push(() => harness.dispose())
    const ownerTools = await installOwnerToolGateway(harness.ctx)
    const unregister = await harness.ctx.agentPresets.register({ id: 'suspended-swap-preset', plugins: [
      { id: 'baseline-row', name: pathToFileURL(join(import.meta.dirname, 'helpers', 'optional-row-fixture.mjs')).href },
    ] })
    const added = await harness.ctx.agentTeam.addMember({
      requestId: requestId('suspended-swap-create'), workspaceId: harness.workspaceId,
      handle: 'suspended-swap-create', description: '', presetId: 'suspended-swap-preset', projectRefs: [],
      capabilities: { tools: { allow: ['optional_probe'] } },
    })
    const memberId = added.status.member.memberId
    await harness.ctx.agentTeam.suspendMember({ requestId: requestId('suspended-swap-suspend'), memberId })
    const read = await ownerTools.read(memberId)
    const baselineTokens = baselineTokensOf(read)
    expect(baselineTokens.length, 'the pre-swap read offered the preset defaults').toBeGreaterThan(0)
    // The generation swap retires the scope the read recorded; the recorded
    // scope then answers with nothing, so the frozen tokens cannot resolve.
    await unregister()
    const restored = await ownerTools.submit({
      requestId: requestId('suspended-swap-restore'), memberId,
      expectedSelectionVersion: read.saved.version,
      intent: { kind: 'restore-baseline-defaults', catalogRevision: read.catalogRevision, baselineTokens },
    })
    expect(restored.kind).toBe('rejected')
    if (restored.kind !== 'rejected') throw new Error(`the retired scope still resolved: ${JSON.stringify(restored)}`)
    expect(restored.reason, 'the retired scope reads as selection-expired').toBe('selection-expired')
  })

  it('G3: the save path acquires no preset lease', { timeout: 180_000 }, async () => {
    const { harness, ownerTools, memberId } = await bootProduction()
    const cleared = await ownerTools.submit({
      requestId: requestId('suspended-save-clear'), memberId,
      expectedSelectionVersion: (await ownerTools.read(memberId)).saved.version,
      intent: { kind: 'replace', selected: [] },
    })
    expect(cleared.kind).toBe('accepted')
    await harness.ctx.agentTeam.suspendMember({ requestId: requestId('suspended-save-suspend'), memberId })
    const acquireScope = vi.spyOn(harness.presets, 'acquireScope')
    const read = await ownerTools.read(memberId)
    // Instrument positive control: the read itself leases (the catalog read is the lease holder).
    expect(acquireScope.mock.calls.length, 'the instrument sees the read lease').toBeGreaterThan(0)
    const baselineTokens = baselineTokensOf(read)
    acquireScope.mockClear()
    const restored = await ownerTools.submit({
      requestId: requestId('suspended-save-restore'), memberId,
      expectedSelectionVersion: read.saved.version,
      intent: { kind: 'restore-baseline-defaults', catalogRevision: read.catalogRevision, baselineTokens },
    })
    expect(restored.kind).toBe('accepted')
    // The save resolves through the recorded scope, never through a fresh lease (D3: save path acquires = 0).
    expect(acquireScope.mock.calls.length, 'the save path acquires nothing').toBe(0)
    acquireScope.mockRestore()
  })
})
