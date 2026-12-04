import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'

export const RENDER_PREFIX = '__external-agent-team-'

const ARTIFACTS_UNDER_TEAM_ROOT = '__TEAM_ROOT__/artifacts/browser'

const quote = value => value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")

export async function prepareRun({ teamRoot, harnessRoot, chrome, runId = randomUUID().slice(0, 8) }) {
  const temporary = await mkdtemp(join(tmpdir(), `dsh-agent-team-browser-${runId}-`))
  const home = join(temporary, 'home')
  const cacheDir = join(temporary, 'vite-cache')
  const moduleCache = join(temporary, 'vitest-modules')
  const artifacts = join(teamRoot, 'artifacts', 'browser', 'runs', runId)
  const testsDir = join(harnessRoot, 'apps', 'web', 'tests')
  const prefix = `${RENDER_PREFIX}${runId}-`
  const supportPath = join(testsDir, `${prefix}support.ts`)
  const configPath = join(harnessRoot, `vitest.web.run-${runId}.config.ts`)
  const logPath = join(artifacts, 'run.log')
  const descriptorPath = join(artifacts, 'run.json')
  const generated = []
  await mkdir(artifacts, { recursive: true })

  const targetPath = name => join(testsDir, `${prefix}${name}`)

  const renderText = template => template
    .replaceAll(ARTIFACTS_UNDER_TEAM_ROOT, quote(artifacts))
    .replaceAll(RENDER_PREFIX, prefix)
    .replaceAll('__BROWSER_ARTIFACTS__', quote(artifacts))
    .replaceAll('__TEAM_ROOT__', quote(teamRoot))
    .replaceAll('__HOME__', quote(home))
    .replaceAll('__CHROME__', quote(chrome))

  const own = path => {
    generated.push(path)
    return path
  }

  const writeScenario = async (name, template) => {
    const target = own(targetPath(name))
    await writeFile(target, renderText(template))
    return target
  }

  const writeConfig = async e2ePaths => {
    const target = own(configPath)
    const include = e2ePaths.map(path => `'${quote(relative(harnessRoot, path).replaceAll('\\', '/'))}'`)
    await writeFile(target, [
      "import base from './vitest.web.config.ts'",
      '',
      'export default {',
      '  ...base,',
      `  cacheDir: '${quote(cacheDir)}',`,
      '  test: {',
      '    ...base.test,',
      `    include: [${include.join(', ')}],`,
      `    experimental: { ...base.test?.experimental, fsModuleCachePath: '${quote(moduleCache)}' },`,
      '  },',
      '}',
      '',
    ].join('\n'))
    return target
  }

  const descriptor = {
    runId,
    teamRoot,
    harnessRoot,
    chrome,
    artifacts,
    temporary,
    home,
    cacheDir,
    moduleCache,
    supportPath,
    configPath,
    generated,
  }

  const writeDescriptor = async fields => {
    Object.assign(descriptor, fields)
    descriptor.generated = [...generated]
    await writeFile(descriptorPath, `${JSON.stringify(descriptor, null, 2)}\n`)
  }

  const dispose = async () => {
    await Promise.all(generated.splice(0).map(path => rm(path, { force: true })))
    await rm(temporary, { recursive: true, force: true })
  }

  return {
    runId,
    prefix,
    artifacts,
    temporary,
    home,
    cacheDir,
    moduleCache,
    testsDir,
    supportPath,
    configPath,
    logPath,
    descriptorPath,
    generated,
    targetPath,
    renderText,
    writeScenario,
    writeConfig,
    writeDescriptor,
    dispose,
  }
}
