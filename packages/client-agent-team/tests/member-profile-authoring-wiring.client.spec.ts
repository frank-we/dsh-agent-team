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
import { en, zh } from '../src/client/locales.ts'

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
   updateMember: vi.fn(),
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

describe('the Team settings page carries the Profile surface inside it', () => {
  it('registers one Team entry and no Profile page of its own', async () => {
    const { slots, fiber } = await bench()
    const ids = slots.entries('settings.section').map(entry => String(entry.options.id))
    // The Profile surface is a tab inside the Team page; a second registration would be a second navigation row.
    expect(ids.filter(id => id === 'team-settings')).toHaveLength(1)
    expect(ids).not.toContain('team-profiles')
    await fiber.dispose()
  })

  it('keeps the Team entry at order 5, so General and Models keep their places around it', async () => {
    const { slots, fiber } = await bench()
    const byId = new Map(slots.entries('settings.section').map(entry => [String(entry.options.id), entry]))
    expect(byId.get('team-settings')!.options.order).toBe(5)
    await fiber.dispose()
  })

  it('labels the entry with the Team word the navigation icon is painted onto', async () => {
    const { slots, fiber } = await bench()
    const entry = slots.entries('settings.section').find(candidate => String(candidate.options.id) === 'team-settings')!
    const label = String((entry.options.label as () => string)())
    // `settings-nav-icon.ts` finds its row by this exact text; a renamed label silently retires the icon. The bench's
    // locale decides which half of the pair renders, so both halves are the accepted answer and nothing else is.
    expect([zh.teamSettingsNav, en.teamSettingsNav]).toContain(label)
    await fiber.dispose()
  })
})
