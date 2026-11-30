// @vitest-environment jsdom
/**
 * The Project member picker answers for the address the reader stands in.
 *
 * A Member can be down in the Workspace it originates in while the reading Workspace holds a healthy projection. Two
 * consumers read that one projection: the option's `disabled`/hint, and the pruning of the already-selected set on
 * every roster refresh. They fail differently — one greys a usable Member out, the other silently drops a choice — so
 * each is asserted on its own red value, and the two mirror directions are asserted beside them: an address that is
 * itself down must stay unselectable, and a globally suspended Member must stay unselectable with its hint.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.setConfig({ testTimeout: 30_000 })
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

type Runtime = Awaited<ReturnType<typeof runtimeWithTeam>>
type Status = ReturnType<Runtime['status']>
type Projection = NonNullable<Status['execution']>
/** A row the Host can answer with: the address projection is absent for an address that never ran there. */
type AddressRow = Omit<Status, 'execution'> & { readonly execution?: Projection }

const ORIGIN = 'w2'
const READING = 'w1'
const HINT = '当前不可用，不能加入项目'

/** Open the new-Project dialog and its member menu, whose option rows are the surface under test. */
async function openCreateDialog(b: Runtime): Promise<void> {
  fireEvent.click(await b.view.findByRole('button', { name: '新建项目' }))
  const trigger = await b.view.findByRole('button', { name: '初始成员' })
  fireEvent.click(trigger)
  await waitFor(() => expect(optionRow(b)).toBeTruthy())
}

/** The one option row for the Member under test, read off the open menu. */
function optionRow(_b: Runtime): HTMLElement | null {
  // The menu is portalled out of the page container, so the rows are read off the document body.
  const items = within(document.body).queryAllByRole('menuitem')
  return (items.find(item => (item.textContent ?? '').includes('builder')) as HTMLElement | undefined) ?? null
}

/** A roster row whose aggregate belongs to the origin address and whose projection belongs to the reading one. */
function addressRow(b: Runtime, options: { originPresence: 'available' | 'error' | 'unavailable', originState?: 'enabled' | 'suspended', projection?: Projection, memberId?: string, handle?: string }): AddressRow {
  const state = options.originState ?? 'enabled'
  // A Member that is not enabled reports the lifecycle word and no live surface at all (index.ts:5100).
  const presence = state === 'enabled' ? options.originPresence : 'unavailable'
  const base = b.status(options.memberId ?? 'member:builder', ORIGIN, options.handle ?? 'builder', presence)
  const { execution: _dropped, ...rest } = base
  return {
    ...rest,
    member: { ...rest.member, state },
    availability: state === 'enabled' ? (options.originPresence === 'unavailable' ? 'unavailable' : 'active') : state,
    workspaceIds: [ORIGIN, READING],
    sessions: [{ workspaceId: ORIGIN, sessionId: 'session:builder-origin', state: 'active' as const, started: true }],
    ...(options.projection === undefined ? {} : { execution: options.projection }),
  } as AddressRow
}

const healthyHere: Projection = { workspaceId: READING, started: true, availability: 'active', presence: 'available' }
const downHere: Projection = { workspaceId: READING, started: true, availability: 'unavailable', presence: 'unavailable' }

/** Choose the Member under test. The trigger reports the selection, so the click's effect is readable without the menu. */
async function chooseMember(b: Runtime): Promise<void> {
  const trigger = (): HTMLElement => within(document.body).getAllByRole('button')
    .find(candidate => candidate.getAttribute('aria-label') === '初始成员')!
  if (within(document.body).queryAllByRole('menuitem').length === 0) fireEvent.click(trigger())
  const row = await waitFor(() => {
    const found = optionRow(b)
    expect(found).toBeTruthy()
    return found as HTMLElement
  })
  fireEvent.click(row)
  await waitFor(() => expect(trigger().textContent ?? '').toContain('已选 1 个成员'))
}

async function installRoster(b: Runtime, row: AddressRow | AddressRow[]): Promise<void> {
  // The declared member row keeps `execution` required, so a row that records no projection for this address needs the
  // cast: the absence is a shape the Host answers with, not something the type is allowed to forget.
  const rows = Array.isArray(row) ? row : [row]
  b.members.mockImplementation(async () => ({ ok: true, value: rows as never }))
  b.publishWorkspaceUpdate()
  await waitFor(() => expect(b.members.mock.calls.length).toBeGreaterThan(1))
}

async function withTeam(seed: (b: Runtime) => void = () => {}): Promise<Runtime> {
  const b = await runtimeWithTeam({ mode: 'team', workspaceId: READING, initialProjects: true })
  seed(b)
  return b
}

describe('the Project member picker reads the address it stands in', () => {
  it('offers a Member whose origin address is down while this one is healthy', async () => {
    const b = await withTeam()
    await openCreateDialog(b)
    await installRoster(b, addressRow(b, { originPresence: 'unavailable', projection: healthyHere }))
    const row = await waitFor(() => {
      const found = optionRow(b)
      expect(found).toBeTruthy()
      return found as HTMLElement
    })
    const option = row as HTMLButtonElement
    expect(option.disabled).toBe(false)
    expect(row.textContent ?? '').not.toContain(HINT)
    await b.runtime.dispose()
  })

  it('keeps the same chosen Member when this address is healthy, without closing the dialog', async () => {
    const b = await withTeam()
    // Two selectable Members, so "still one chosen" cannot be satisfied by a different one.
    const builder = addressRow(b, { originPresence: 'available', projection: healthyHere })
    const ferry = addressRow(b, { originPresence: 'available', projection: healthyHere, memberId: 'member:ferry', handle: 'ferry' })
    await installRoster(b, [builder, ferry])
    await openCreateDialog(b)
    const trigger = (): HTMLElement => within(document.body).getAllByRole('button')
      .filter(candidate => candidate.getAttribute('aria-label') === '初始成员').pop()!
    fireEvent.click(optionRow(b)!)
    await waitFor(() => expect(trigger().textContent ?? '').toContain('已选 1 个成员'))
    // An origin-address failure is the refresh the aggregate predicate pruned the choice on.
    await installRoster(b, [addressRow(b, { originPresence: 'unavailable', projection: healthyHere }), ferry])
    await new Promise(resolve => setTimeout(resolve, 200))
    // The chosen row is still the chosen row: the menu marks it, and nothing else, as selected.
    const chosen = within(document.body).queryAllByRole('menuitem').filter(row => (row.textContent ?? '').includes('builder'))
    expect(chosen).toHaveLength(1)
    expect(chosen[0]!.className).toContain('selected')
    expect(trigger().textContent ?? '').toContain('已选 1 个成员')
    await b.runtime.dispose()
  })

  it('keeps a Member unselectable when this address itself is down', async () => {
    const b = await withTeam()
    await openCreateDialog(b)
    await installRoster(b, addressRow(b, { originPresence: 'available', projection: downHere }))
    const row = await waitFor(() => {
      const found = optionRow(b)
      expect(found).toBeTruthy()
      return found as HTMLElement
    })
    expect((row as HTMLButtonElement).disabled).toBe(true)
    expect(row.textContent ?? '').toContain(HINT)
    await b.runtime.dispose()
  })

  it('keeps a globally suspended Member unselectable with its hint even when this address is healthy', async () => {
    const b = await withTeam()
    await openCreateDialog(b)
    await installRoster(b, addressRow(b, { originPresence: 'available', originState: 'suspended', projection: healthyHere }))
    const row = await waitFor(() => {
      const found = optionRow(b)
      expect(found).toBeTruthy()
      return found as HTMLElement
    })
    expect((row as HTMLButtonElement).disabled).toBe(true)
    expect(row.textContent ?? '').toContain(HINT)
    await b.runtime.dispose()
  })
})
