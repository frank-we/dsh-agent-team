// #51: an external install must resolve the memory module's runtime Fs dependency. Delete the manifest
// assertion below and this gate goes green on an install whose peer line is missing — the defect itself.
// The copied generation stays under the OS temp dir on purpose: inside this repository a bare specifier
// walks back into the checkout's node_modules and the negative control silently passes.
// Each control opens a fresh Node child; a shared process answers from a cached module instance and
// proves nothing about the copy the control meant to leave unresolvable.
// The negative control must fail on the copy, not on the probe: the probe imports the package as well, so
// a copy that lost the dependency still dies on the probe's own import and both failures name it. Assert
// the copy's realpath appears — Node prints realpaths, and on macOS /var is a symlink to /private/var, so
// compare realpath to realpath. It deletes only the link it planted, after lstat confirms it is one.
// The probe child reports the imported copy's path, the Fs source, its version and its exit; the parent
// judges, the child never decides. The positive control proves resolvability only — the memory-files
// suite owns behaviour. Run: `npm run build && node scripts/verify-memory-files-import.mjs`.
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(join(root, 'package.json'))
const keep = process.argv.includes('--keep')
const PACKAGE = '@deepseek-ai/dsh-fs'
const EXPECTED_RANGE = '>=0.2.1-rc.2 <0.2.2'

const PROBE_SOURCE = `import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const report = { modulePath: null, exports: [], constructed: false, resolvedPackage: null, version: null, fsVersion: null, fsErrorCode: null, fsErrorIsError: false }
try {
  const target = process.argv[2]
  report.modulePath = fileURLToPath(target)
  const mod = await import(target)
  report.exports = Object.keys(mod)
  const fsSpecifier = ${JSON.stringify(PACKAGE)}
  const pkgPath = fileURLToPath(import.meta.resolve(fsSpecifier + '/package.json'))
  const fsMod = await import(fsSpecifier)
  report.resolvedPackage = dirname(pkgPath)
  report.version = JSON.parse(readFileSync(pkgPath, 'utf8')).version
  report.fsVersion = fsMod.FsVersion('probe-version')
  const error = new fsMod.FsError('probe', 'FS_IO_ERROR')
  report.fsErrorCode = error.code
  report.fsErrorIsError = error instanceof Error
  const instance = new mod.MemberMemoryFiles({}, { canonicalRoot: '/probe/canonical', copiesRoot: '/probe/copies' })
  report.constructed = instance instanceof mod.MemberMemoryFiles
} catch (error) {
  console.error(error && error.stack ? error.stack : String(error))
  process.exit(1)
}
console.log(JSON.stringify(report))
`

const step = text => console.log(`[memory-import] ${text}`)

function runFreshImport(probePath, moduleUrl) {
  const child = spawnSync(process.execPath, [probePath, moduleUrl], { encoding: 'utf8' })
  let report
  try {
    report = JSON.parse(child.stdout.trim().split('\n').at(-1) ?? '')
  } catch {
    report = undefined
  }
  return { status: child.status, stdout: child.stdout, stderr: child.stderr, report }
}

function assertOwned(absolute, allowedRoots, what) {
  const owned = allowedRoots.some(prefix => absolute === prefix || absolute.startsWith(prefix + '/'))
  if (!owned) throw new Error(`refusing to remove ${what} outside the owned roots: ${absolute}`)
}

const sandbox = await mkdtemp(join(tmpdir(), 'dsh-memory-import-'))
const gen = join(sandbox, 'gen')
const ownTarget = join(gen, 'node_modules', '@contexera', 'dsh-agent-team')

try {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const declared = manifest.peerDependencies?.[PACKAGE]
  if (declared !== EXPECTED_RANGE) {
    throw new Error(`root peerDependencies["${PACKAGE}"] is ${JSON.stringify(declared)}, expected ${JSON.stringify(EXPECTED_RANGE)}`)
  }
  step(`1. root manifest declares ${PACKAGE}@${declared}`)

  const builtModule = join(root, 'packages/agent-team/lib/memory/member-memory-files.js')
  try {
    await readFile(builtModule)
  } catch {
    throw new Error(`missing built output at ${builtModule} — run \`npm run build\` first`)
  }

  await mkdir(ownTarget, { recursive: true })
  await cp(join(root, 'package.json'), join(ownTarget, 'package.json'))
  await cp(join(root, 'packages/agent-team/lib/memory'), join(ownTarget, 'packages/agent-team/lib/memory'), { recursive: true })
  await cp(join(root, 'packages/agent-team/lib/types'), join(ownTarget, 'packages/agent-team/lib/types'), { recursive: true })
  const copiedModule = join(ownTarget, 'packages/agent-team/lib/memory/member-memory-files.js')
  step(`2. copied the built module, its relative type deps and the real manifest into ${sandbox}`)

  const hostPackage = dirname(require.resolve(`${PACKAGE}/package.json`))
  const hostVersion = JSON.parse(await readFile(join(hostPackage, 'package.json'), 'utf8')).version
  if (!declared.startsWith(`>=${hostVersion} `)) {
    throw new Error(`installed ${PACKAGE}@${hostVersion} is not the declared range's lower bound (${declared})`)
  }
  const hostLink = join(gen, 'node_modules', ...PACKAGE.split('/'))
  await mkdir(dirname(hostLink), { recursive: true })
  await symlink(hostPackage, hostLink, 'junction')
  step(`3. planted the host package ${PACKAGE}@${hostVersion} as the only resolvable copy`)

  const probePath = join(gen, 'probe.mjs')
  await writeFile(probePath, PROBE_SOURCE)

  const positive = runFreshImport(probePath, pathToFileURL(copiedModule).href)
  if (positive.status !== 0) {
    throw new Error(`positive control failed (exit ${positive.status}):\n${positive.stderr || positive.stdout}`)
  }
  const report = positive.report
  if (report === undefined) throw new Error(`positive control produced no JSON report:\n${positive.stdout}`)
  if (!report.exports?.includes('MemberMemoryFiles')) {
    throw new Error(`copied module does not export MemberMemoryFiles: ${JSON.stringify(report.exports)}`)
  }
  if (report.constructed !== true) throw new Error('copied module did not construct MemberMemoryFiles')
  if (report.resolvedPackage !== hostPackage) {
    throw new Error(`copied module resolved ${PACKAGE} from ${report.resolvedPackage}, not the planted host package ${hostPackage}`)
  }
  if (report.fsVersion !== 'probe-version') throw new Error(`FsVersion is not the host package's function: ${report.fsVersion}`)
  if (report.fsErrorCode !== 'FS_IO_ERROR' || report.fsErrorIsError !== true) {
    throw new Error(`FsError is not the host package's class: ${JSON.stringify(report)}`)
  }
  step(`4. positive: fresh child (exit ${positive.status}) imported ${report.modulePath}`)
  step(`   ${PACKAGE} resolved from ${report.resolvedPackage} (version ${report.version})`)
  step('   MemberMemoryFiles constructed; FsVersion/FsError are the host package values')

  const linkStat = await lstat(hostLink)
  if (!linkStat.isSymbolicLink()) throw new Error(`the planted link is no longer a symlink: ${hostLink}`)
  assertOwned(hostLink, [join(gen, 'node_modules')], 'the planted link')
  await rm(hostLink)
  step('5. negative control: removed only the planted link, host package untouched')

  const negative = runFreshImport(probePath, pathToFileURL(copiedModule).href)
  if (negative.status === 0) throw new Error('negative control failed: the import still succeeded without the dependency')
  const negativeCopy = await realpath(copiedModule)
  if (!negative.stderr.includes(negativeCopy) || !negative.stderr.includes(PACKAGE)) {
    throw new Error(`negative control failed for the wrong reason — ${PACKAGE} must fail as ${negativeCopy}'s own import:\n${negative.stderr}`)
  }
  step(`6. negative: fresh child exited ${negative.status}; the failure names the copy's own import of ${PACKAGE}`)

  step(`PASS: the built memory module resolves its runtime Fs dependency only when the host provides ${PACKAGE}`)
} finally {
  if (keep) {
    step(`sandbox kept at ${sandbox}`)
  } else {
    assertOwned(sandbox, [tmpdir()], 'the sandbox')
    await rm(sandbox, { recursive: true, force: true })
  }
}
