/**
 * Card 202's journey: the assembled, really built Team client running inside jsdom on top of a real
 * Host's Remote, driven through the shipped dialog, with the answer read back from the Host itself.
 *
 * What is real here: the client bundles are the built `lib/client.js` artifacts composed exactly as
 * `dsh web` composes them (see `assembled-team-graph.ts`); the carrier is the served page's own HTTP
 * channel plus its cookie-authenticated WebSocket (`assembled-team-host.ts`, `assembled-team-socket.ts`);
 * the Host is a web Profile booted in `assembled.global-setup.ts` over a throwaway home. No `vi.fn()`
 * and no RemoteMock stands anywhere on the tested link.
 *
 * What the fixture adds, and why it is not a mock of that link: a fixture LLM provider registered in
 * the Host's own LLM registry, because a throwaway home has no provider credentials and the journey
 * needs a second, nameable model to choose. The Team services, the ledger, the transport and the
 * React components are the shipped ones.
 *
 * The journey is the card's own, unchanged: open the Member dialog, choose "use a Profile revision",
 * change the model to a value that is neither the revision's nor the Host default, create, then read
 * that Member's model back from the Host.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { AppWebEntry } from '@deepseek-ai/dsh-client-web'
import type { WebBootGraph } from '@deepseek-ai/dsh-client-modules/client'
import { bootInjections } from '@deepseek-ai/dsh-client-modules'
import { afterEach, expect, it, vi } from 'vitest'
import {
  assertTeamRowPresent, bootstrapBatch, composeTeamClientGraph, describeRows,
} from './assembled-team-graph.ts'
import { CHOSEN_MODEL, FIXTURE_PROVIDER, TEMPLATE_MODEL } from './assembled-team-values.ts'
import { openFixtureSocket } from './assembled-team-socket.ts'
import { callHost as callHostWire } from './assembled-team-wire.ts'


/** The page global the served app reads its carrier from. */
interface FixtureWindow extends Window {
  __DSH_BOOT__?: WebBootGraph
  __ModuleLoader__?: unknown
  __DSH_TRANSPORT__?: {
    fetch(input: string | URL, init: RequestInit): Promise<Response>
    createWebSocket(url: string): ReturnType<typeof openFixtureSocket>
    streamBaseUrl: string
  }
}

/** One created Member, as the Host's own roster read reports it. */
interface HostMemberRow {
  readonly member: { readonly memberId: string; readonly handle: string }
}

const origin = process.env.ASSEMBLED_TEAM_ORIGIN ?? ''
const cookie = process.env.ASSEMBLED_TEAM_COOKIE ?? ''
const workspaceId = process.env.ASSEMBLED_TEAM_WORKSPACE ?? ''
/** The handle the journey types: unique to it, so a stale row can never pass for this creation. */
const HANDLE = 'journey-202'
let unmount: (() => Promise<void>) | undefined

class ResizeObserverStub {
  observe(): void {}
  disconnect(): void {}
  unobserve(): void {}
}

/** Install the DOM facts jsdom lacks before the client graph boots. */
function installJsdomFacts(): void {
  if (typeof Element.prototype.scrollIntoView !== 'function') Element.prototype.scrollIntoView = () => {}
  Object.defineProperty(document, 'fonts', { configurable: true, value: new EventTarget() })
  // The page's own locale derives from the browser; pinning it keeps the journey's labels stable.
  Object.defineProperty(navigator, 'languages', { value: ['zh-CN'], configurable: true })
  Object.defineProperty(navigator, 'language', { value: 'zh-CN', configurable: true })
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
    setTimeout(() => { callback(0) }, 0) as unknown as number)
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { clearTimeout(id) })
}

/**
 * Post one page request through the Host's `/api` channel as the served page would: the cookie the
 * launch-token redirect minted, and the document-relative route the client's own caller emits.
 * @param input - document-relative route, e.g. `api/agentTeam/members`.
 * @param init - the request the client assembled.
 * @returns the Host's answer.
 */
function authedFetch(input: string | URL, init: RequestInit): Promise<Response> {
  const headers = new Headers(init.headers)
  headers.set('cookie', cookie)
  return fetch(new URL(`/${String(input)}`, origin), { ...init, headers })
}

/** Mount the assembled application on the real Host's carrier. */
function mountAssembledApp(): void {
  const win = window as FixtureWindow
  // No live-reload row: the fixture is one booted page, and its version banner would cover the dialog.
  const client = composeTeamClientGraph({ exclude: ['@deepseek-ai/dsh-client-hmr'] })
  console.log(describeRows(client).join('\n'))
  assertTeamRowPresent(client)
  win.__DSH_BOOT__ = client.graph
  win.__DSH_TRANSPORT__ = {
    fetch: authedFetch,
    createWebSocket: url => openFixtureSocket(url, cookie),
    streamBaseUrl: origin,
  }
  const root = document.createElement('div')
  root.id = 'root'
  document.body.appendChild(root)
  const [facade] = bootInjections(client.graph)
  if (facade?.kind !== 'script') throw new Error('assembled team journey: module-loader facade row missing')
  ;(0, eval)(facade.text)
  ;(0, eval)(bootstrapBatch(client))
  act(() => {
    const entry = new AppWebEntry(root, {
      loadBundle: async (url: string) => {
        const code = client.bundles.get(url)
        if (code === undefined) throw new Error(`assembled team journey: missing bundle ${url}`)
        ;(0, eval)(code)
      },
    })
    void entry.run()
    unmount = () => entry.dispose()
  })
}

/** Walk the shipped UI to the dialog's submitted state, and submit it. */
async function createMemberThroughDialog(): Promise<void> {
  // First run shows the preview notice over the page; dismissing it is what a person does.
  fireEvent.click(await screen.findByRole('button', { name: '继续' }, { timeout: 30_000 }))
  fireEvent.click(await screen.findByRole('button', { name: '团队' }))
  fireEvent.click(await screen.findByRole('button', { name: '添加 Agent' }))
  const dialog = await screen.findByRole('dialog', { name: '添加 Agent' })
  // The card's first step, in the page's own words: the initial configuration comes from a Profile revision.
  fireEvent.click(within(dialog).getByRole('button', { name: '初始配置' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '使用 Profile 版本' }))
  // Only one shared Profile exists, so the page picks it and its head revision by itself; the model
  // picker then shows the revision's own model until the Human changes it.
  await waitFor(() => { expect(within(dialog).getByText('模板')).toBeTruthy() })
  fireEvent.change(within(dialog).getByLabelText('名称'), { target: { value: HANDLE } })
  // The card's second step: a model that is neither the revision's nor the Host default.
  fireEvent.click(within(dialog).getByRole('button', { name: '模型' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Fixture chosen' }))
  fireEvent.click(within(dialog).getByRole('button', { name: '创建 Agent' }))
}

/**
 * Read one Member's model back from the Host by handle.
 * @returns the roster row and the accepted model target, once the Host has both.
 */
async function readBackFromHost(): Promise<{ row: HostMemberRow; provider: string; model: string } | undefined> {
  const roster = await callHostWire(origin, cookie, 'agentTeam/members', { request: {} })
  const rows = (roster.value ?? []) as readonly HostMemberRow[]
  const row = rows.find(candidate => candidate.member.handle === HANDLE)
  if (row === undefined) return undefined
  const target = await callHostWire(origin, cookie, 'agentTeam/memberModelTarget', {
    request: { memberId: row.member.memberId, workspaceId },
  })
  const value = target.value as { target?: { provider?: string; model?: string } | null } | undefined
  const pinned = value?.target ?? undefined
  return {
    row,
    provider: pinned?.provider ?? '',
    model: pinned?.model ?? '',
  }
}

afterEach(async () => {
  await act(async () => { await unmount?.() })
  unmount = undefined
  cleanup()
  const win = window as FixtureWindow
  delete win.__DSH_BOOT__
  delete win.__ModuleLoader__
  delete win.__DSH_TRANSPORT__
  document.body.innerHTML = ''
  window.history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
})

it('creates a Member through the shipped dialog and the Host answers with the model the Human picked', async () => {
  expect(origin.startsWith('http://127.0.0.1:'), 'the setup booted the Host and published its origin').toBe(true)
  // The readings this run is read against: one real Host on an OS-assigned port, its own home, and
  // the Workspace the Team surfaces are scoped to.
  console.log(`fixture host origin: ${origin} home: ${process.env.ASSEMBLED_TEAM_HOME ?? ''} workspace: ${workspaceId}`)
  installJsdomFacts()
  mountAssembledApp()

  // Nothing in this fixture pre-makes the Member: the roster starts without the journey's handle, so
  // the read below can only be about this dialog's request.
  expect(await readBackFromHost()).toBeUndefined()

  await createMemberThroughDialog()

  const readBack = await waitFor(async () => {
    const answer = await readBackFromHost()
    expect(answer, 'the Host recorded the Member this dialog created').toBeDefined()
    return answer!
  }, { timeout: 30_000 })

  // ① the Host took part: its own roster carries the Member...
  expect(readBack.row.member.handle).toBe(HANDLE)
  // ...and ③ the model it keeps is the Human's pick - not the revision's, not the Host default, not empty.
  expect({ provider: readBack.provider, model: readBack.model })
    .toStrictEqual({ provider: FIXTURE_PROVIDER, model: CHOSEN_MODEL })
  expect(readBack.model).not.toBe(TEMPLATE_MODEL)

  // The page itself draws that Member from the roster read this creation invalidated.
  await waitFor(() => {
    expect(screen.getAllByText(HANDLE).length).toBeGreaterThan(0)
  }, { timeout: 30_000 })
})
