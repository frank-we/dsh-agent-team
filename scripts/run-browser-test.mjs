import { constants, createWriteStream } from 'node:fs'
import { access, readdir, readFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { harnessDir } from './harness-dir.mjs'
import { assertScreenshotEvidence } from './browser-evidence.mjs'
import { prepareRun } from './browser-run-isolation.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const harness = harnessDir
const chrome = process.env.CHROME_PATH ?? '/usr/bin/google-chrome'
const evidenceWidths = [1440, 390]
const narrowed = process.argv.slice(2).some(argument => !argument.startsWith('-') || /^--?(t|testNamePattern|test-name-pattern)(=|$)/.test(argument))
const sourceDir = join(root, 'scripts', 'e2e')
const scenarios = (await readdir(sourceDir))
  .filter(name => name.endsWith('.e2e.ts') || name === 'support.ts' || name.includes('-b35'))
  .sort()

const browserRun = await prepareRun({ teamRoot: root, harnessRoot: harness, chrome })
process.env.DSH_BROWSER_RUN_ID = browserRun.runId
console.log(`browser run ${browserRun.runId} → ${browserRun.artifacts}`)

const run = (command, args, cwd) => new Promise((resolveRun, reject) => {
  const log = createWriteStream(browserRun.logPath, { flags: 'a' })
  const forward = (stream, sink) => stream.on('data', chunk => { sink.write(chunk); log.write(chunk) })
  const options = { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] }
  const child = process.platform === 'win32'
    ? spawn(`${command} ${args.join(' ')}`, { ...options, shell: true })
    : spawn(command, args, options)
  forward(child.stdout, process.stdout)
  forward(child.stderr, process.stderr)
  child.once('error', error => { log.end(); reject(error) })
  child.once('close', code => {
    log.end()
    log.once('close', () => {
      if (code === 0) return resolveRun(code)
      const failure = new Error(`${command} exited with ${code}`)
      failure.exitCode = code
      reject(failure)
    })
  })
})

let status = 'failed'
let exitCode = null
let failure = null
try {
  await access(join(harness, 'apps/web/dist/index.html'), constants.R_OK)
  await access(chrome, constants.X_OK)
  const e2e = []
  for (const scenario of scenarios) {
    const template = await readFile(join(sourceDir, scenario), 'utf8')
    const target = await browserRun.writeScenario(scenario, template)
    if (scenario.endsWith('.e2e.ts')) e2e.push(target)
  }
  const configPath = await browserRun.writeConfig(e2e)
  await browserRun.writeDescriptor({ status: 'running', args: process.argv.slice(2), config: basename(configPath), startedAt: new Date().toISOString() })
  exitCode = await run('corepack', ['pnpm', 'exec', 'vitest', 'run', '--config', basename(configPath),
    '--reporter=verbose', ...process.argv.slice(2)], harness)
  if (!narrowed) console.log(`browser evidence: ${await assertScreenshotEvidence(browserRun.artifacts, evidenceWidths)} screenshots in ${browserRun.artifacts}`)
  status = 'passed'
} catch (error) {
  failure = error
  exitCode = typeof error.exitCode === 'number' ? error.exitCode : exitCode
  throw error
} finally {
  try {
    await browserRun.writeDescriptor({
      status,
      exitCode,
      error: failure === null ? null : { name: failure.name, message: failure.message },
      finishedAt: new Date().toISOString(),
    })
  } catch (error) {
    console.error(`run descriptor ${browserRun.descriptorPath} was not written: ${error.message}`)
  }
  await browserRun.dispose()
}
