// @vitest-environment jsdom
/**
 * The risk row answers for the address the reader is in, not for the Member's origin.
 *
 * A Member can be failing in the Workspace it originates in while the Workspace the reader stands in holds a healthy
 * projection (or none at all). The row's *existence* and the *words* it borrows are two separate questions, and both
 * have to read the reading address: otherwise an origin failure is drawn here, or a class and a reason arrive from a
 * place this page cannot speak for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.setConfig({ testTimeout: 30_000 })
import { cleanup, fireEvent, waitFor } from '@testing-library/react'
import { runtimeWithTeam } from './harness.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)
beforeEach(() => {
  localStorage.clear()
  Object.defineProperty(navigator, 'languages', { value: ['zh-CN'], configurable: true })
  Object.defineProperty(navigator, 'language', { value: 'zh-CN', configurable: true })
})

type Runtime = Awaited<ReturnType<typeof runtimeWithTeam>>

const ORIGIN = 'w2'
const READING = 'w1'

/** Open the seeded Project and land on the Thread page where the claim's risk row is drawn. */
async function openThread(b: Runtime): Promise<void> {
  fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
  b.publishAgentReply()
  const [entry] = await b.view.findAllByRole('button', { name: /^打开 Task #1：/ })
  fireEvent.click(entry!)
  await b.view.findByRole('heading', { name: 'Task #1' })
}

/** The rows the page renders under the runtime-risk heading; empty when the section does not exist. */
function riskText(b: Runtime): string[] {
  const section = b.view.container.querySelector('section[aria-label="当前运行风险"]')
  return [...(section?.querySelectorAll('p') ?? [])].map(row => row.textContent ?? '')
}

/** One roster row whose aggregate comes from the origin address and whose projection belongs to the reading one. */
function twoAddressRow(b: Runtime, originDiagnostic: string, projection: Projection | undefined): AddressRow {
  const origin = b.status('member:builder', ORIGIN, 'builder', 'error', { class: 'activation', detail: originDiagnostic })
  const { execution: _dropped, ...rest } = origin
  return {
    ...rest,
    workspaceIds: [ORIGIN, READING],
    sessions: [{ workspaceId: ORIGIN, sessionId: 'session:builder-origin', state: 'active' as const, started: true }],
    ...(projection === undefined ? {} : { execution: projection }),
  }
}

type Status = ReturnType<Runtime['status']>
type Projection = NonNullable<Status['execution']>
/** A row the Host can answer with: the address projection is absent for an address that never ran there. */
type AddressRow = Omit<Status, 'execution'> & { readonly execution?: Projection }

async function withRoster(b: Runtime, rows: AddressRow[]): Promise<void> {
  // The declared member row keeps `execution` required, so a row that records no projection for this address needs the
  // cast: the absence is exactly what this card is about, not a shape the type is allowed to forget.
  b.members.mockImplementation(async () => ({ ok: true, value: rows as never }))
  b.publishPresence()
  await waitFor(() => expect(b.members).toHaveBeenCalled())
}

describe('risk row reads the address the reader stands in', () => {
  it('still appears when this address itself reports the failure', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: READING, initialProjects: true, seedTaskStatus: 'in_progress', seededMessages: [{ body: '开工任务', occurredAt: '2026-08-21T09:00:00.000Z' }] })
    await openThread(b)
    b.failMember('member:builder', { class: 'runtime', detail: 'reading-address-failure' })
    await waitFor(() => expect(riskText(b).join('\n')).toContain('builder'))
    const text = riskText(b).join('\n')
    expect(text).toContain('builder')
    expect(text).toContain(zh.blockerRuntime)
    await b.runtime.dispose()
  })

  it('stays absent when only the origin address fails', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: READING, initialProjects: true, seedTaskStatus: 'in_progress', seededMessages: [{ body: '开工任务', occurredAt: '2026-08-21T09:00:00.000Z' }] })
    await openThread(b)
    await withRoster(b, [twoAddressRow(b, 'origin-address-failure', { workspaceId: READING, started: true, availability: 'active', presence: 'available' })])
    await waitFor(() => expect(b.members.mock.calls.length).toBeGreaterThan(0))
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(riskText(b)).toEqual([])
    await b.runtime.dispose()
  })

  it('stays absent when this address holds no projection at all', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: READING, initialProjects: true, seedTaskStatus: 'in_progress', seededMessages: [{ body: '开工任务', occurredAt: '2026-08-21T09:00:00.000Z' }] })
    await openThread(b)
    await withRoster(b, [twoAddressRow(b, 'origin-address-failure', undefined)])
    await waitFor(() => expect(b.members.mock.calls.length).toBeGreaterThan(0))
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(riskText(b)).toEqual([])
    await b.runtime.dispose()
  })

  it('borrows no word from the origin address when this address reports its own failure', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: READING, initialProjects: true, seedTaskStatus: 'in_progress', seededMessages: [{ body: '开工任务', occurredAt: '2026-08-21T09:00:00.000Z' }] })
    await openThread(b)
    await withRoster(b, [twoAddressRow(b, 'origin-address-failure', { workspaceId: READING, started: true, availability: 'active', presence: 'error', diagnostic: { class: 'runtime', detail: 'reading-address-failure' } })])
    await waitFor(() => expect(riskText(b).join('\n')).toContain('builder'))
    const text = riskText(b).join('\n')
    expect(text).toContain(zh.blockerRuntime)
    expect(text).not.toContain(zh.blockerActivation)
    await b.runtime.dispose()
  })
})
