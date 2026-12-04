/**
 * Run isolation self-check (136): the production allocator/renderer/disposer,
 * called for real twice, with no browser and no scenario.
 *
 * Run: `node --import tsx --test scripts/e2e/browser-run-isolation-narrow.spec.ts`
 * (the filename avoids the renderer filters, so the browser lane never picks it up).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareRun, RENDER_PREFIX } from '../browser-run-isolation.mjs'

const TEMPLATE = [
  "import { UI01_SHOTS } from './__external-agent-team-support.ts'",
  "const SHOTS = '__TEAM_ROOT__/artifacts/browser/tool-selection'",
  "const support = join('__BROWSER_ARTIFACTS__', 'x.png')",
  'const child = fileURLToPath(new URL(`./__external-agent-team-${name}`, import.meta.url))',
  "const root = '__TEAM_ROOT__'",
  "const home = '__HOME__'",
  "const chrome = '__CHROME__'",
].join('\n')

const fixture = async () => {
  const root = await mkdtemp(join(tmpdir(), 'browser-run-isolation-'))
  const teamRoot = join(root, 'team')
  const harnessRoot = join(root, 'harness')
  await mkdir(join(harnessRoot, 'apps', 'web', 'tests'), { recursive: true })
  return { root, teamRoot, harnessRoot }
}

const digest = async paths => Promise.all(paths.map(async path => {
  const info = await stat(path).catch(() => undefined)
  return info === undefined ? `missing:${path}` : `${path}:${info.size}:${info.mtimeMs}`
}))

test('two runs of one tree own disjoint artifacts, support files, configs and temporaries', async () => {
  const { root, teamRoot, harnessRoot } = await fixture()
  try {
    const a = await prepareRun({ teamRoot, harnessRoot, chrome: '/chrome' })
    const b = await prepareRun({ teamRoot, harnessRoot, chrome: '/chrome' })
    assert.notEqual(a.runId, b.runId)
    assert.notEqual(a.artifacts, b.artifacts)
    assert.ok(a.artifacts.startsWith(join(teamRoot, 'artifacts', 'browser', 'runs')))
    assert.notEqual(a.supportPath, b.supportPath)
    assert.notEqual(a.temporary, b.temporary)
    assert.notEqual(a.home, b.home)
    assert.notEqual(a.cacheDir, b.cacheDir)
    assert.notEqual(a.moduleCache, b.moduleCache)
    assert.notEqual(a.configPath, b.configPath)
    assert.ok(a.supportPath.includes(RENDER_PREFIX + a.runId + '-'))
    assert.ok(b.supportPath.includes(RENDER_PREFIX + b.runId + '-'))
    await a.writeScenario('support.ts', TEMPLATE)
    await b.writeScenario('support.ts', TEMPLATE)
    assert.ok(existsSync(a.supportPath) && existsSync(b.supportPath))
    await a.dispose()
    await b.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the renderer rewrites every original reference to the run, and leaves no bare token', async () => {
  const { root, teamRoot, harnessRoot } = await fixture()
  try {
    const run = await prepareRun({ teamRoot, harnessRoot, chrome: '/chrome' })
    const rendered = run.renderText(TEMPLATE)
    for (const token of ['__TEAM_ROOT__', '__HOME__', '__CHROME__', '__BROWSER_ARTIFACTS__']) {
      assert.equal(rendered.includes(token), false, `${token} must be consumed`)
    }
    assert.equal(rendered.includes(`${RENDER_PREFIX}support.ts`), false, 'the original render name must not survive')
    assert.ok(rendered.includes(`./${RENDER_PREFIX}${run.runId}-support.ts`))
    assert.ok(rendered.includes(`./${RENDER_PREFIX}${run.runId}-\${name}`))
    assert.ok(rendered.includes(`'${run.artifacts}/tool-selection'`))
    assert.ok(rendered.includes(`'${run.artifacts}'`))
    assert.ok(rendered.includes(`'${teamRoot}'`))
    assert.ok(rendered.includes(`'${run.home}'`))
    assert.ok(rendered.includes("'/chrome'"))
    await run.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the thin config keeps the original base and narrows include, cacheDir and the module cache to the run', async () => {
  const { root, teamRoot, harnessRoot } = await fixture()
  try {
    const run = await prepareRun({ teamRoot, harnessRoot, chrome: '/chrome' })
    const own = await run.writeScenario('one.e2e.ts', TEMPLATE)
    const configPath = await run.writeConfig([own])
    const config = await readFile(configPath, 'utf8')
    assert.equal(configPath, run.configPath)
    assert.ok(config.includes("import base from './vitest.web.config.ts'"))
    assert.ok(config.includes('...base.test'))
    assert.ok(config.includes(`'apps/web/tests/${RENDER_PREFIX}${run.runId}-one.e2e.ts'`))
    assert.equal(config.includes('__external-agent-team-one.e2e.ts'), false)
    assert.equal(config.includes('apps/web/tests/**/*.e2e.ts'), false)
    assert.ok(config.includes(`cacheDir: '${run.cacheDir}'`))
    assert.ok(config.includes(`fsModuleCachePath: '${run.moduleCache}'`))
    await run.dispose()
    assert.equal(existsSync(configPath), false)
    assert.equal(existsSync(own), false)
    assert.equal(existsSync(run.artifacts), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('dispose removes only this run: another run and an unregistered same-prefix file survive', async () => {
  const { root, teamRoot, harnessRoot } = await fixture()
  try {
    const a = await prepareRun({ teamRoot, harnessRoot, chrome: '/chrome' })
    const b = await prepareRun({ teamRoot, harnessRoot, chrome: '/chrome' })
    const bFile = await b.writeScenario('keep.e2e.ts', TEMPLATE)
    await b.writeDescriptor({ status: 'running' })
    const keep = join(b.artifacts, 'keep.png')
    await writeFile(keep, Buffer.from('89504e470d0a1a0a', 'hex'))
    const stray = join(join(harnessRoot, 'apps', 'web', 'tests'), `${RENDER_PREFIX}${a.runId}-stray.ts`)
    await writeFile(stray, 'not owned by a')
    const before = await digest([bFile, b.supportPath, b.configPath])
    await a.dispose()
    assert.deepEqual(await digest([bFile, b.supportPath, b.configPath]), before)
    assert.equal(existsSync(keep), true)
    assert.equal(existsSync(stray), true, 'an unregistered same-prefix file is not this run\'s')
    assert.equal(existsSync(a.temporary), false)
    await b.dispose()
    assert.equal(existsSync(bFile), false)
    assert.equal(existsSync(keep), true, 'evidence survives the run')
    await rm(stray, { force: true })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
