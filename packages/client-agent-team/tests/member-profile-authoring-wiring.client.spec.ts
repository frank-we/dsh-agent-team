// @vitest-environment jsdom
/**
 * The Profile authoring surface's wiring: that the page exists in the assembled client at all.
 *
 * The other three Profile specs prove the pure rules, the service and the panel; none of them can see whether the
 * page was ever registered, which is the difference between a component and a surface the Human can reach. This
 * bench mounts the real client plugin through the shared harness, so the assertion is about the assembly.
 */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { apply, inject } from '../src/client/index.ts'

afterEach(cleanup)

/** The Host Remote namespaces the plugin's closures read; no Profile call is issued at mount time. */
const profileRemotes = (): Record<string, unknown> => ({
  agentProfiles: vi.fn(async () => ({ ok: true, value: { profiles: [] } })),
  agentProfileRevisions: vi.fn(),
  memberDesiredProfile: vi.fn(),
  memberProfileActual: vi.fn(),
  members: vi.fn(),
  submitAgentProfile: vi.fn(),
  submitMemberProfile: vi.fn(),
  setMemberDesiredProfile: vi.fn(),
})

/**
 * The assembled client: the shipped settings shell declares `settings.section` as a child of its own
 * `sidebar.settings` seat, which is what makes a Team page's registration possible at all. The bench declares the
 * same edge, then mounts the real plugin.
 */
async function bench() {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() })
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  ctx.provide('locale', new LocaleRuntime(ctx))
  ctx.provide('remote', { $mount: async () => async () => {} } as never)
  ctx.provide('remote.agentTeam', profileRemotes() as never)
  ctx.provide('remote.session', { modelCatalog: vi.fn(async () => ({ ok: true, value: { groups: [], failures: [] } })) })
  ctx.provide('conversation', { input: { for: () => ({ submit: vi.fn() }) } } as never)
  ctx.provide('sessions', {
    list: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} },
    search: vi.fn(async () => ({ items: [], hasMore: false })),
    searchResultLimit: 20,
  } as never)
  ctx.provide('uiWorkspace', { openSession: vi.fn(), startSession: vi.fn(), connectWorkspace: vi.fn(async () => 'workspace:one') } as never)
  let activePanelId: string | null = null
  const panelListeners = new Set<() => void>()
  ctx.provide('layout', {
    toggleSidebar: vi.fn(),
    selectPanel: vi.fn((panelId: string | null) => {
      activePanelId = panelId
      for (const listener of panelListeners) listener()
    }),
    panelInfo: {
      getSnapshot: () => ({ activePanelId }),
      subscribe: (listener: () => void) => { panelListeners.add(listener); return () => { panelListeners.delete(listener) } },
    },
  } as never)
  ctx.provide('connection', { api: { llm: { models: vi.fn(async () => ({ result: { ok: true, value: { groups: [], failures: [] } } })) } } } as never)
  ctx.provide('workspaces', {
    list: {
      getSnapshot: () => ({ items: [{ workspaceId: 'workspace:one', title: 'One', path: '/one', sessionIds: [], createdAt: '', updatedAt: '' }], archivedSessionIds: [], state: 'idle', phase: 'ready', error: null, baselinesReady: true, recentWorkspaceId: undefined }),
      subscribe: () => () => {},
    },
    pickDirectory: vi.fn(async () => null),
    create: vi.fn(),
  } as never)
  const configForms = new Map<string, ReturnType<typeof stubConfigForm>>()
  ctx.provide('configForms', {
    developerTools: { enabled: { getSnapshot: () => true, subscribe: () => () => {} }, setEnabled: async () => {} },
    get: (entryId: string) => {
      let form = configForms.get(entryId)
      if (form === undefined) { form = stubConfigForm(); configForms.set(entryId, form) }
      return form.scope
    },
  } as never)
  const slots = ctx.get('slots') as SlotRegistry
  const root = () => null
  slots.register({ name: 'root', children: { sidebar: { kind: 'single', scope: 'root' }, main: { kind: 'keyed', scope: 'root' } } } as never, root)
  slots.register({ name: 'sidebar', children: {
    'sidebar.workspaces': { kind: 'single', scope: 'root' },
    'sidebar.settings': { kind: 'single', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
  } } as never, root)
  slots.register({ name: 'sidebar.workspaces', priority: 0 }, root)
  // The settings shell's own seat declares the section list it renders; a Team page registers into it. This line
  // mirrors `dsh-client-ui-settings-general/lib/client.js` verbatim: if the shipped declaration changes its kind,
  // this bench keeps passing on a stale shape, so the two must move together.
  slots.register({ name: 'sidebar.settings', priority: 0, children: { 'settings.section': { kind: 'list', scope: 'root' } } } as never, root)
  slots.register({ name: 'main', key: 'conversation', priority: 0, children: { 'main.conversation': { kind: 'single', scope: 'session-maybe' } } } as never, root)
  slots.register({ name: 'main.conversation', priority: 0, children: {
    'conversation.composer.bar': { kind: 'single', scope: 'session-maybe' },
    'conversation.input.dock': { kind: 'list', scope: 'session' },
  } } as never, root)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  return { ctx, slots, fiber }
}

describe('the Profile authoring surface is wired into the assembled client', () => {
  it('registers its own settings page beside the Team settings page', async () => {
    const { slots, fiber } = await bench()
    // Existence, not a count: a third settings page arriving later must not turn this cell red for a reason that
    // has nothing to do with the Profile surface.
    const ids = slots.entries('settings.section').map(entry => String(entry.options.id))
    expect(ids).toContain('team-settings')
    expect(ids).toContain('team-profiles')
    await fiber.dispose()
  })

  it('orders the Profile page after the Team page, so the nav does not depend on registration order', async () => {
    const { slots, fiber } = await bench()
    const byId = new Map(slots.entries('settings.section').map(entry => [String(entry.options.id), entry]))
    expect(byId.get('team-settings')!.options.order).toBe(5)
    expect(byId.get('team-profiles')!.options.order).toBe(6)
    await fiber.dispose()
  })

  it('labels the Profile page with its own word, never an existing control name', async () => {
    const { slots, fiber } = await bench()
    const entry = slots.entries('settings.section').find(candidate => String(candidate.options.id) === 'team-profiles')!
    const label = String((entry.options.label as () => string)())
    // A label equal to an existing control's accessible name makes every query on that name ambiguous.
    expect(label).not.toBe('团队')
    expect(label).not.toBe('设置')
    expect(label.length).toBeGreaterThan(0)
    await fiber.dispose()
  })
})
