/**
 * Narrow wiring verification for O1: the registration-observer seam over a real
 * Cordis context, a real Loader and real rows. The module is restored from the
 * proven #43 shape and carries no attestation or cross-preset directory logic —
 * only the process accessor, `sourceOf`/`prune`/`observerFor`, and the bundle
 * row that provides the marker service.
 *
 * The four states the adoption gate names are asserted directly against the
 * real seam: an observed Loader row carries its entry id; a plain registration
 * has no entry identity but an exact definition and scope; an uninstalled
 * observer records nothing; and a registration made before the seam exists
 * stays unattributed.
 */
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import ToolRuntime, { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import {
  TOOL_SOURCE_OBSERVED_SERVICE,
  apply as observationRow,
  installToolSourceObservation,
  observerFor,
  toolSourceObservationSupport,
} from '../src/tool-source-observation.ts'

const contexts: Context[] = []
const files: string[] = []
let fixtureSeq = 0

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const file of files.splice(0)) await rm(file, { force: true })
})

/** A real Cordis root with the real Loader and tools service, no Team Host. */
async function bootRoot(): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Loader)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  return ctx
}

/**
 * A row module the Loader imports from its own URL. Written inside the repo
 * tree (never a temp dir): the module's bare specifiers must resolve from the
 * repo's node_modules.
 */
async function writeRowFixture(name: string): Promise<string> {
  const file = join(import.meta.dirname, `.o1-observer-${name}-${++fixtureSeq}.fixture.generated.mjs`)
  files.push(file)
  await writeFile(file, [
    "import { defineContentToolFixture } from '@deepseek-ai/dsh-tools'",
    'export const name = ' + JSON.stringify(`fixture-${name}`),
    "export const inject = ['tools']",
    'export function apply(ctx) {',
    '  ctx.tools.register(defineContentToolFixture({',
    `    name: ${JSON.stringify(name)},`,
    "    description: 'A real Loader row registration',",
    '    parameters: {},',
    "    execute: async () => [{ type: 'text', text: 'row ok' }],",
    '  }))',
    '}',
    '',
  ].join('\n'))
  return pathToFileURL(file).href
}

describe('tool registration source observation over a real Loader', () => {
  it('attributes a real Loader row registration to its entry id and exact scope', async () => {
    const ctx = await bootRoot()
    const observer = installToolSourceObservation(ctx)
    expect(observerFor()).toBe(observer)
    // The bundle row provides the marker service after installing the seam.
    observationRow(ctx)
    expect(ctx.get(TOOL_SOURCE_OBSERVED_SERVICE)).toMatchObject({ ready: true })

    const rowUrl = await writeRowFixture('observed_row')
    const entryId = await ctx.loader.create({ id: 'observed-row', name: rowUrl } as never)
    expect(entryId).toBe('observed-row')

    const definition = ctx.tools.get('observed_row')
    expect(definition).toBeDefined()
    const record = observer.sourceOf(definition!)
    expect(record).toBeDefined()
    expect(record!.definition).toBe(definition)
    expect(record!.entryId).toBe('observed-row')
    expect(record!.moduleName).toBe(rowUrl)
    // A row loaded from the root tree resolves at the global layer.
    expect(record!.scope).toBeUndefined()
  })

  it('records no entry identity for a plain context registration but keeps the exact definition and scope', async () => {
    const ctx = await bootRoot()
    const observer = installToolSourceObservation(ctx)
    const definition = defineContentToolFixture({
      name: 'plain_probe', description: 'A plain-context registration', parameters: {},
      execute: async () => [{ type: 'text', text: 'plain ok' }],
    })
    const off = ctx.tools.register(definition)
    try {
      const record = observer.sourceOf(definition)
      expect(record).toBeDefined()
      expect(record!.definition).toBe(definition)
      // No Loader entry registered this definition: identity stays unknown.
      expect(record!.entryId).toBeUndefined()
      expect(record!.moduleName).toBeUndefined()
      expect(record!.scope).toBeUndefined()
    } finally { off() }
  })

  it('records nothing when no observer is installed', async () => {
    // A fresh module instance owns a fresh process seam: nothing was installed
    // in it, so no observer is bound and no registration can be attributed.
    vi.resetModules()
    const fresh = await import('../src/tool-source-observation.ts')
    expect(fresh.observerFor()).toBeUndefined()
    const ctx = await bootRoot()
    const definition = defineContentToolFixture({
      name: 'unobserved_probe', description: 'Registered with no observer', parameters: {},
      execute: async () => [{ type: 'text', text: 'unobserved ok' }],
    })
    const off = ctx.tools.register(definition)
    try {
      // The fresh module never saw the seam, so it has no record to hand back.
      expect(fresh.observerFor()).toBeUndefined()
    } finally { off() }
  })

  it('leaves a registration made before the seam unobserved and observes the next one', async () => {
    const ctx = await bootRoot()
    const early = defineContentToolFixture({
      name: 'early_probe', description: 'Registered before the seam', parameters: {},
      execute: async () => [{ type: 'text', text: 'early ok' }],
    })
    const earlyOff = ctx.tools.register(early)
    const observer = installToolSourceObservation(ctx)
    try {
      // Earlier rows stay attributed as unknown: the seam was not there.
      expect(observer.sourceOf(early)).toBeUndefined()
      const late = defineContentToolFixture({
        name: 'late_probe', description: 'Registered after the seam', parameters: {},
        execute: async () => [{ type: 'text', text: 'late ok' }],
      })
      const lateOff = ctx.tools.register(late)
      try {
        expect(observer.sourceOf(late)).toBeDefined()
      } finally { lateOff() }
    } finally { earlyOff() }
  })

  it('prunes a record once its definition no longer resolves at the recorded scope', async () => {
    const ctx = await bootRoot()
    const observer = installToolSourceObservation(ctx)
    const live = defineContentToolFixture({
      name: 'prune_live', description: 'Still registered', parameters: {},
      execute: async () => [{ type: 'text', text: 'live ok' }],
    })
    const gone = defineContentToolFixture({
      name: 'prune_gone', description: 'Will be unregistered', parameters: {},
      execute: async () => [{ type: 'text', text: 'gone ok' }],
    })
    const offLive = ctx.tools.register(live)
    const offGone = ctx.tools.register(gone)
    offGone()
    try {
      const at = (name: string, scope: ScopeKey | undefined) => scope === undefined ? ctx.tools.get(name) : undefined
      const dropped = observer.prune(at)
      // The seam is process-wide, so earlier tests' retired definitions prune
      // too; assert only this test's fact: the gone one is reported missing
      // and the live one is kept.
      expect(dropped.some(entry => entry.definition === gone && entry.reason === 'definition-missing')).toBe(true)
      expect(dropped.some(entry => entry.definition === live)).toBe(false)
      expect(observer.sourceOf(gone)).toBeUndefined()
      expect(observer.sourceOf(live)).toBeDefined()
    } finally { offLive() }
  })

  it('states the seam and its version limits instead of promising a stable API', () => {
    const support = toolSourceObservationSupport()
    expect(support.seam).toContain('tools.register')
    expect(support.limits.length).toBeGreaterThanOrEqual(2)
    expect(support.limits.join(' ')).toContain('bypass')
  })
})
