/**
 * N10 B3.5: the installed artifact-process lanes' shared parent-side support.
 *
 * The shape ar's dated ruling (issue 37 §B3.5, 2026-11-08) accepts: a lane-owned
 * `$DSH_HOME` holding the staged bundle as an installed profile package, booted
 * in its own OS process through the Harness's public profile boot
 * (`@deepseek-ai/dsh/profile-boot` — the same entry every `dsh` surface uses).
 * Both durable stores resolve by path under that home, so a producer process
 * and a later recovery process share them without any reinstall:
 *
 * - the Team operation ledger: `$DSH_HOME/storages/agent_team.sqlite` (WAL),
 *   opened by the Host's own `openTeamStorage()`.
 * - the Session log: the `session-persistence-jsonl` row's root, pinned by this
 *   profile's own `cordis.patch.yml` (the profile user layer outranks the
 *   shipped row, unlike a scaffold-time overlay).
 *
 * The web scaffold cannot serve this lane: it always re-roots the session store
 * to a fresh temporary directory and deletes it at teardown, which is exactly
 * the "a new store's green must not stand in for the original store's recovery"
 * trap the ruling names. Nothing here modifies the Harness repository or the
 * bundle's shipped rows: the profile is the lane's own document.
 */
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile, stat } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { fileURLToPath } from 'node:url'

const ROOT = '__TEAM_ROOT__'
/** The browser runner's own shared home; the B3.5 lanes never stage into it. */
const CHROME = '__CHROME__'

export const B35_TEAM_ROOT = ROOT
export const B35_CHROME = CHROME
export const B35_BUNDLE = '@contexera/dsh-agent-team'
export const B35_PROFILE = 'n10-b35'
export const B35_PROVIDER = 'n10-b35-deterministic'
export const B35_MODEL = 'n10-b35-deterministic-model'

/** One lane-owned installed world: its staged bundle, home, profile and stores. */
export interface B35World {
  /** The lane's private root; every path below lives inside it. */
  readonly root: string
  /** The staged bundle copy the profile installs (built bytes only). */
  readonly staged: string
  /** `$DSH_HOME` the producer and the recovery both inherit. */
  readonly home: string
  /** The lane's workspace directory: the boot's cwd and the Sessions' cwd. */
  readonly workspace: string
  /** The profile directory the Lane's manifest and patch live in. */
  readonly profileDir: string
  /** The pinned Session-log root (`session-persistence-jsonl`). */
  readonly sessions: string
  /** The Team ledger SQLite path the Host itself opens. */
  readonly ledger: string
  /** The profile patch file both processes boot with. */
  readonly patch: string
  /**
   * N-I8-P1 (ar card message:ff2da16b): the lane's own child-resolution tsconfig
   * — written ONCE into this lane's own root. No extends/baseUrl; its paths
   * carry exact built-runtime mappings only.
   */
  readonly childTsconfig: string
  /**
   * N-I8-P1: the verbatim mapping records the child's artifact-identity
   * self-guard re-checks at runtime (package/version/declared export/
   * realpath/digest per key), preserved in this lane's own root.
   */
  readonly artifactMap: string
}

/** Names of every row the lane's patch pins, recorded so a run states what it changed. */
export interface B35PatchPins {
  readonly sessionRoot: string
  readonly provider: string
  readonly model: string
}

/**
 * N-I8-P1 (ar card message:ff2da16b): one mapped public runtime export — the
 * exact record of HOW a bare specifier was pinned to a built file. Located
 * through the package's own manifest `exports` runtime condition (never a
 * wildcard, a source tree, a declaration file, a package root, or a fallback
 * array), never by hardcoding a machine-absolute path into shipped code.
 */
export interface B35ExportRecord {
  readonly specifier: string
  readonly packageName: string
  readonly version: string
  /** The manifest's declared export entry for the runtime condition. */
  readonly declaredExport: unknown
  /** Absolute realpath of the mapped built runtime file. */
  readonly file: string
  readonly sha256: string
  readonly staged: boolean
}

/**
 * N-I8-P1: the Harness public runtime exports the lane's child and its boot
 * surface resolve. Each key maps to ONE exact built file, located through the
 * package manifest. Extending this list follows the ruling's clause 2 only:
 * an actually observed unresolvable bare import adds its exact key, disclosed.
 */
const B35_HARNESS_EXPORT_KEYS = [
  '@deepseek-ai/dsh/profile-boot',
  '@deepseek-ai/dsh-app-boot',
  '@deepseek-ai/dsh-session',
  '@deepseek-ai/dsh-agent-loop',
  '@deepseek-ai/dsh-session-persistence-jsonl',
  '@deepseek-ai/dsh-host-plugin-inventory',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/cordis',
  // N-I8-P1 clause 2 (ar card message:ff2da16b): the actual ② boot failed on
  // `@deepseek-ai/dsh-storage` (staged Team lib import, no staged link — see
  // ni8-window2-run.raw.log). The same staged lib imports the workspace
  // packages below as bare specifiers, and the Team repo's two root
  // dependencies give the staged world no links for any of them; each is an
  // actually observed bare import of the staged build, mapped here by the
  // same manifest-located rule. `react` imports live in client chunks the
  // headless lane never activates and stay unmapped (disclosed).
  '@deepseek-ai/dsh-agent',
  '@deepseek-ai/dsh-api-gateway',
  // '@deepseek-ai/dsh-client-ui-primitives' is deliberately NOT mapped: it is
  // imported only by client chunks the headless lane never activates (the ②
  // boot failure was dsh-storage alone), and its lib transitively imports a
  // `.css` module that no Node process can load — a browser-only module, not
  // part of this lane's runtime backend (disclosed).
  '@deepseek-ai/dsh-compaction-basic',
  '@deepseek-ai/dsh-home-paths',
  '@deepseek-ai/dsh-sandbox-policy',
  '@deepseek-ai/dsh-scope',
  '@deepseek-ai/dsh-session-persistence',
  '@deepseek-ai/dsh-skill-filesystem',
  '@deepseek-ai/dsh-storage',
  '@deepseek-ai/dsh-storage-domain',
  '@deepseek-ai/dsh-system-prompt',
  '@deepseek-ai/dsh-tools',
  '@deepseek-ai/dsh-typert-protocol',
  '@deepseek-ai/schemastery',
] as const

/** The Team bundle specifier the child itself must pin to THIS world's staged build. */
const B35_TEAM_KEY = '@contexera/dsh-agent-team'

/**
 * Strip JSONC comments (the Harness tsconfig carries them) while preserving
 * string contents, so a URL-like value inside a string survives.
 */
function parseJsonc(text: string): unknown {
  let out = ''
  let index = 0
  while (index < text.length) {
    const char = text[index]!
    if (char === '"') {
      let end = index + 1
      while (end < text.length && text[end] !== '"') {
        if (text[end] === '\\') end += 1
        end += 1
      }
      out += text.slice(index, end + 1)
      index = end + 1
      continue
    }
    if (char === '/' && text[index + 1] === '/') {
      while (index < text.length && text[index] !== '\n') index += 1
      continue
    }
    if (char === '/' && text[index + 1] === '*') {
      index += 2
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) index += 1
      index += 2
      continue
    }
    out += char
    index += 1
  }
  return JSON.parse(out)
}

/**
 * N-I8-P1: build the lane's exact export mapping. Harness keys locate the
 * package root through the Harness facade paths (a LOCATOR only — the mapped
 * source path points at the package whose manifest is then read), then take
 * the manifest `exports` runtime condition. The Team key reads the STAGED
 * bundle's own manifest, so the child's own import pins to this world's
 * staged build. `withTeam: false` is for the first resolution preflight only
 * (the staged build does not exist yet); the lane's own config write site
 * always uses the default. Returns the paths object for the tsconfig plus the
 * full records for the evidence sidecar.
 */
async function buildB35ExportMapping(harnessRoot: string, staged: string, withTeam = true): Promise<{
  paths: Record<string, string>
  records: B35ExportRecord[]
}> {
  const facade = parseJsonc(await readFile(join(harnessRoot, 'tsconfig.base.json'), 'utf8')) as {
    compilerOptions?: { paths?: Record<string, string[]> }
  }
  const facadePaths = facade.compilerOptions?.paths ?? {}
  const records: B35ExportRecord[] = []
  const paths: Record<string, string> = {}

  const resolveRecord = async (
    specifier: string, packageDir: string, exportSubpath: string, stagedBundle: boolean,
  ): Promise<void> => {
    const manifestPath = join(packageDir, 'package.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      name?: string; version?: string; exports?: Record<string, unknown>
    }
    const declaration = manifest.exports?.[exportSubpath]
    if (declaration === undefined || declaration === null || typeof declaration !== 'object'
      || Array.isArray(declaration)) {
      throw new Error(`the manifest of ${manifest.name ?? packageDir} declares no object export for '${exportSubpath}'`)
    }
    const conditions = declaration as { default?: unknown; import?: unknown }
    // The runtime condition: `default` when declared, else the ESM `import`
    // condition (e.g. schemastery ships lib/index.mjs under `import`). Still
    // exactly ONE runtime file per key — never a fallback array.
    const target = typeof conditions.default === 'string' ? conditions.default
      : typeof conditions.import === 'string' ? conditions.import : undefined
    if (typeof target !== 'string') {
      throw new Error(`the manifest export '${exportSubpath}' of ${manifest.name ?? packageDir} declares no runtime condition`)
    }
    if (target.includes('*')) throw new Error(`the mapped export '${exportSubpath}' is a wildcard pattern`)
    if (target.endsWith('.d.ts') || target.includes('/types/')) {
      throw new Error(`the mapped export '${exportSubpath}' is a declaration surface, not a runtime file`)
    }
    const file = await realpath(join(packageDir, target))
    const normalized = file.replaceAll('\\', '/')
    if (!normalized.includes('/lib/')) {
      throw new Error(`the mapped export '${exportSubpath}' of ${manifest.name ?? packageDir} does not land on a build output: ${file}`)
    }
    const digest = createHash('sha256').update(await readFile(file)).digest('hex')
    const record: B35ExportRecord = {
      specifier, packageName: manifest.name ?? '', version: manifest.version ?? '',
      declaredExport: declaration, file, sha256: digest, staged: stagedBundle,
    }
    records.push(record)
    paths[specifier] = file
  }

  for (const specifier of B35_HARNESS_EXPORT_KEYS) {
    // Locate the package root through the facade (locator only), then verify
    // the manifest name actually matches the specifier's package.
    const mapped = facadePaths[specifier] ?? facadePaths[specifier.split('/').slice(0, 2).join('/')]
    if (mapped === undefined || mapped.length !== 1) {
      throw new Error(`no single facade path locates the package of '${specifier}'`)
    }
    const expectedName = specifier.startsWith('@deepseek-ai/dsh/') ? '@deepseek-ai/dsh'
      : specifier.split('/').slice(0, 2).join('/')
    let current = join(harnessRoot, mapped[0]!)
    for (;;) {
      const parent = dirname(current)
      if (parent === current) throw new Error(`no package root found for '${specifier}' above ${mapped[0]}`)
      const manifestPath = join(parent, 'package.json')
      let name: string | undefined
      try {
        name = (JSON.parse(await readFile(manifestPath, 'utf8')) as { name?: string }).name
      } catch {
        current = parent
        continue
      }
      if (name === expectedName) { current = parent; break }
      current = parent
    }
    const subpath = specifier === expectedName ? '.' : `./${specifier.slice(expectedName.length + 1)}`
    await resolveRecord(specifier, current, subpath, false)
  }
  // The Team bundle: read the STAGED manifest so the mapping pins to THIS
  // world's staged build, never the main tree or a source tree. Skipped only
  // by the first resolution preflight, which runs before a staged build
  // exists; the lane's own config write site always maps it.
  if (withTeam) await resolveRecord(B35_TEAM_KEY, staged, '.', true)
  return { paths, records }
}

/** Exposed for the lane's own resolution preflight probes (same builder, no second authority). */
export { buildB35ExportMapping }

/**
 * Stage one lane-owned installed world: the built tree copied the way the
 * production installer copies it, a profile whose manifest lists the bundle as
 * an installed dependency and selects it, and a profile patch that pins the
 * Session root, disables the shipped DeepSeek adapter and points the
 * composition's default model at this lane's deterministic route.
 */
export async function stageB35World(): Promise<B35World> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-n10-b35-'))
  const staged = join(root, 'staged', B35_BUNDLE)
  const home = join(root, 'home')
  const workspace = join(root, 'workspace')
  const profileDir = join(home, 'profiles', B35_PROFILE)
  const sessions = join(root, 'stores', 'sessions')
  await mkdir(join(staged, '..'), { recursive: true })
  await mkdir(workspace, { recursive: true })
  await mkdir(sessions, { recursive: true })
  await cp(ROOT, staged, {
    recursive: true,
    filter: source => {
      const normalized = source.replaceAll('\\', '/')
      return !normalized.includes('/node_modules') && !normalized.includes('/src')
        && !normalized.includes('/artifacts') && !normalized.includes('/.hoplite')
        && !/\/\.git(\/|$)/.test(normalized)
    },
  })
  const { dependencies } = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>
  }
  for (const name of Object.keys(dependencies)) {
    await cp(join(ROOT, 'node_modules', name), join(staged, 'node_modules', ...name.split('/')), {
      recursive: true, dereference: true,
    })
  }
  await mkdir(profileDir, { recursive: true })
  await mkdir(join(profileDir, 'node_modules', ...B35_BUNDLE.split('/')).replace(/\/[^/]*$/, ''), { recursive: true })
  await symlink(staged, join(profileDir, 'node_modules', B35_BUNDLE), 'junction')
  await writeFile(join(profileDir, 'package.json'), JSON.stringify({
    name: `dsh-profile-${B35_PROFILE}`,
    private: true,
    dependencies: { [B35_BUNDLE]: `file:${staged}` },
    // The shipped web-app bundle supplies the Host platform rows (workspace,
    // preset registry and its declarations, session controller, tools) that
    // the certified browser lanes compose. A production install of the Team
    // bundle sits on top of those rows; only the staged bundle is a fixture
    // package. No browser connects to this process, so the Client rows stay
    // declared-but-unactivated and no UI claim is made for this lane.
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', B35_BUNDLE] } },
  }, undefined, 2) + '\n')
  await writeFile(join(profileDir, 'cordis.yml'), '[]\n')
  const patch = join(profileDir, 'cordis.patch.yml')
  // The profile's own layer: it outranks the shipped rows, and it names every
  // value the lane changed so a report can list them. The Team rows still come
  // only from the staged bundle's own patch — nothing here mounts a Host or a
  // preset by hand. The web-app rows are the same shipped rows the browser
  // lanes compose; the two overrides below keep this process headless.
  await writeFile(patch, [
    '- id: session-persistence-jsonl',
    '  config:',
    `    root: ${JSON.stringify(sessions)}`,
    '- id: llm-deepseek',
    '  disabled: true',
    '- id: agent-default-model',
    '  config:',
    `    provider: ${JSON.stringify(B35_PROVIDER)}`,
    `    model: ${JSON.stringify(B35_MODEL)}`,
    '- id: web-runtime',
    '  config:',
    '    openBrowser: false',
    '    printUrl: false',
    '- id: webserver',
    '  config:',
    "    host: '127.0.0.1'",
    '    port: 0',
    "    compression: gzip",
    '    compressionLevel: 1',
    '    compressionThresholdBytes: 1024',
    '',
  ].join('\n'))
  // N-I8-P1 (ar card message:ff2da16b): the lane's own artifact-resolution
  // config — written ONCE into THIS lane's own root, at the single write site
  // the previous card named. It carries NO extends/baseUrl and borrows NO
  // source facade; its `paths` map each public bare import to ONE exact
  // built runtime file (manifest `exports` runtime condition; no wildcard,
  // no src, no declaration surface, no package root, no fallback array).
  // Each mapped record (package/version/declared export/realpath/digest) is
  // preserved verbatim in the sidecar the child's self-guard checks against,
  // so no machine-absolute path is hardcoded anywhere else.
  const harnessRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
  const mapping = await buildB35ExportMapping(harnessRoot, staged)
  const childTsconfig = join(root, 'tsconfig.b35-child.json')
  await writeFile(childTsconfig, JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      esModuleInterop: true,
      skipLibCheck: true,
      // tsconfig paths values are arrays; each key keeps exactly ONE exact
      // built runtime file (the ruling forbids fallback arrays of >1).
      paths: Object.fromEntries(Object.entries(mapping.paths).map(([key, file]) => [key, [file]])),
    },
  }, undefined, 2) + '\n')
  const artifactMap = join(root, 'tsconfig.b35-child.map.json')
  await writeFile(artifactMap, JSON.stringify({
    tsconfig: childTsconfig,
    harnessRoot,
    records: mapping.records,
  }, undefined, 2) + '\n')
  return {
    root, staged, home, workspace, profileDir, sessions,
    ledger: join(home, 'storages', 'agent_team.sqlite'),
    patch, childTsconfig, artifactMap,
  }
}

/** The environment one child process inherits: the same home, cwd and patch. */
export function b35Env(world: B35World, extra: Record<string, string> = {}): Record<string, string> {
  // N-I8 (ar card message:71f1f552): every role gets the lane's own explicit
  // artifact-resolution config, and conflicting inherited loader/config facts
  // are recorded and REFUSED instead of silently overridden. The child's tsx
  // would otherwise re-read an inherited tsconfig/tsx loader it did not choose,
  // which is exactly the source-resolution mechanism this lane is closing.
  const inheritedTsconfigPath = process.env.TSX_TSCONFIG_PATH
  const inheritedNodeOptions = process.env.NODE_OPTIONS ?? ''
  const inheritedImports = [...inheritedNodeOptions.matchAll(/(?:^|\s)--import(?:=|\s+)(\S+)/g)].map(match => match[1]!)
  const inheritedLoaders = [...inheritedNodeOptions.matchAll(/(?:^|\s)--loader(?:=|\s+)(\S+)/g)].map(match => match[1]!)
  const conflicts: string[] = []
  if (inheritedTsconfigPath !== undefined && inheritedTsconfigPath !== world.childTsconfig) {
    conflicts.push(`inherited TSX_TSCONFIG_PATH=${inheritedTsconfigPath} conflicts with the lane's own ${world.childTsconfig}`)
  }
  for (const specifier of [...inheritedImports, ...inheritedLoaders]) {
    if (/(^|[\\/])tsx([\\/]|$)/.test(specifier)) {
      conflicts.push(`inherited NODE_OPTIONS carries a tsx loader/import ${specifier}, which would double-register tsx beside the lane's own tsx/esm wiring`)
    }
  }
  if (conflicts.length > 0) {
    throw new Error(`b35 child resolution policy conflict — recorded inherited facts: TSX_TSCONFIG_PATH=${JSON.stringify(inheritedTsconfigPath ?? null)}, NODE_OPTIONS=${JSON.stringify(inheritedNodeOptions)}; ${conflicts.join('; ')}`)
  }
  return {
    DSH_HOME: world.home,
    DSH_AGENTS_HOME: join(world.home, 'agents'),
    DSH_TELEMETRY_DISABLED: '1',
    DEEPSEEK_API_KEY: '',
    N10_B35_ROOT: world.root,
    N10_B35_PROFILE: B35_PROFILE,
    N10_B35_PATCH: world.patch,
    N10_B35_HOME: world.home,
    N10_B35_WORKSPACE: world.workspace,
    N10_B35_SESSIONS: world.sessions,
    N10_B35_LEDGER: world.ledger,
    // The lane's own resolution policy, stated for the child's self-guard and
    // for every report: the tsconfig tsx must read, the import specifier the
    // parent wires, and the verbatim mapping records the child re-checks its
    // own resolutions against.
    N10_B35_TSX_TSCONFIG: world.childTsconfig,
    N10_B35_TSX_IMPORT: 'tsx/esm',
    N10_B35_ARTIFACT_MAP: readFileSync(world.artifactMap, 'utf8'),
    TSX_TSCONFIG_PATH: world.childTsconfig,
    ...extra,
  }
}

/**
 * One spawned child script, its bounded report line, and its full raw output.
 *
 * N-3a (ar 6657): the SAME child also carries its complete, unfiltered
 * original output. Raw bytes are captured in arrival order and decoded once
 * after the child's stdio has fully closed, so nothing here can mistake an
 * undrained pipe for a finished log; `exit` stays the OS exit fact alone and
 * the SIGKILL criterion is untouched. This is child-output CAPTURE capacity
 * only — never a writer/checkpoint fault evidence source, and never another
 * child's cache standing in for a same-run log.
 */
export interface B35Child {
  readonly child: ReturnType<typeof spawn>
  readonly report: Promise<Record<string, unknown>>
  readonly exit: Promise<{ code: number | null; signal: string | null }>
  readonly stderr: () => string
  /**
   * The complete raw stdout, decoded once from the Buffer chunks in their
   * arrival order once the child's stdio has closed. Never sliced, filtered,
   * or rebuilt; readable after a normal exit, a non-zero exit, or a SIGKILL.
   */
  readonly stdout: () => Promise<string>
  /**
   * Resolves on the child's own `close` event — the OS exit AND the fully
   * drained stdio streams. It never replaces `exit` and changes no run/exit
   * policy; a spawn-level failure rejects it with the actual error.
   */
  readonly closed: Promise<void>
}

/** Spawn one installed-boot child; its first stdout line is its phase barrier report. */
export function spawnB35(script: string, env: Record<string, string>, cwd: string): B35Child {
  // N-I8 (ar card message:71f1f552): the ESM loader entry `tsx/esm` only — the
  // bare `tsx` entry also wires the CJS preflight, and, decisive here, reads
  // tsconfig discovery from the spawn cwd (the Harness checkout), whose paths
  // facade maps the artifact imports onto source trees. `tsx/esm` plus the
  // lane's own paths-free tsconfig (TSX_TSCONFIG_PATH in `b35Env`) keep every
  // bare-specifier resolution on Node's own package `exports` → built `lib/`.
  const child = spawn(process.execPath, ['--import', 'tsx/esm', script], {
    cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'],
  })
  // Raw bytes in arrival order, plus boundary-safe incremental strings: a
  // StringDecoder holds back a multibyte character split across chunks, so
  // neither stream ever turns it into a replacement character.
  const stdoutChunks: Buffer[] = []
  const stdoutDecoder = new StringDecoder('utf8')
  const stderrDecoder = new StringDecoder('utf8')
  let stdout = ''
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => { stderr += stderrDecoder.write(chunk) })
  child.stdout.on('data', (chunk: Buffer) => { stdoutChunks.push(chunk); stdout += stdoutDecoder.write(chunk) })
  const report = new Promise<Record<string, unknown>>((resolveReport, rejectReport) => {
    const inspect = (): void => {
      const newline = stdout.indexOf('\n')
      if (newline < 0) return
      const line = stdout.slice(0, newline)
      try { resolveReport(JSON.parse(line) as Record<string, unknown>) } catch { rejectReport(new Error(`bad report line: ${line}\nstderr:\n${stderr}`)) }
    }
    child.stdout.on('data', inspect)
    child.on('error', rejectReport)
    child.on('exit', (code, signal) => {
      if (!stdout.includes('\n')) rejectReport(new Error(`child exited before report (code=${String(code)} signal=${String(signal)})\nstderr:\n${stderr}`))
    })
  })
  const exit = new Promise<{ code: number | null; signal: string | null }>(resolveExit => {
    child.on('exit', (code, signal) => resolveExit({ code, signal }))
  })
  // Registered at spawn time, before any report wait or kill: `close` fires
  // only after the OS exit AND the drained stdio, so the flushed decoders and
  // the byte-exact chunks are the child's final output. A spawn-level failure
  // rejects with the actual error instead of fabricating a log or an exit.
  const closed = new Promise<void>((resolveClose, rejectClose) => {
    child.once('close', () => {
      stdout += stdoutDecoder.end()
      stderr += stderrDecoder.end()
      resolveClose()
    })
    child.once('error', error => rejectClose(new Error(`child failed before close: ${String(error)}`)))
  })
  // An unobserved spawn failure must not surface as an unhandled rejection.
  closed.catch(() => undefined)
  return {
    child, report, exit, stderr: () => stderr, closed,
    stdout: async () => {
      await closed
      return Buffer.concat(stdoutChunks).toString('utf8')
    },
  }
}

/** Kill the child with a real SIGKILL and confirm the OS reported that signal. */
export async function killWithSigkill(child: ReturnType<typeof spawn>): Promise<{ code: number | null; signal: string | null }> {
  child.kill('SIGKILL')
  return new Promise(resolve => {
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })
}

/**
 * N-4a (ar 6768): a test-scoped staging owner for producer script files.
 *
 * The owner knows ONLY the roots it created itself — registration happens the
 * moment mkdtemp returns, before any content is written, so a serialization or
 * write failure still leaves the established root disposable. `dispose` never
 * scans the tmp directory and never batch-deletes by prefix: it walks this
 * owner's own recorded roots, verifies each against the recorded parent, and
 * reports what it could not remove with an AggregateError instead of claiming
 * a clean sweep. Unknown-ownership leftovers (the 389 historical directories)
 * are outside this owner's universe by construction.
 */
export interface B35ScriptStaging {
  /** Same input shape and `script.json` format as the original scriptFile. */
  scriptFile: (entries: Array<{ text?: string; hold?: boolean }>) => Promise<string>
  /** Remove this owner's own roots; a second dispose on an emptied owner is a no-op. */
  dispose: () => Promise<void>
}

export function createB35ScriptStaging(parentDir?: string): B35ScriptStaging {
  const base = parentDir ?? tmpdir()
  const roots: string[] = []
  let creating = 0
  let disposing = false
  return {
    scriptFile: async entries => {
      if (disposing) throw new Error('script staging is being disposed; no new script file may be created')
      creating += 1
      try {
        const root = await mkdtemp(join(base, 'dsh-n10-b35-script-'))
        // Attribution FIRST: the exact absolute root is this owner's debt from
        // now on, whatever happens to the content below.
        roots.push(root)
        const payload = JSON.stringify(entries)
        const path = join(root, 'script.json')
        await writeFile(path, payload)
        return path
      } finally { creating -= 1 }
    },
    dispose: async () => {
      if (creating > 0) throw new Error('a script file creation is still in flight; dispose may not run concurrently')
      if (disposing) throw new Error('a dispose is already in flight')
      if (roots.length === 0) return
      disposing = true
      try {
        const failures: Array<Error> = []
        const remaining: string[] = []
        for (const root of roots) {
          // Only roots this owner recorded, each verified against the parent
          // it was created under — never a scanned or prefix-matched path.
          if (dirname(root) !== base) {
            failures.push(new Error(`${root}: not under this owner's recorded parent ${base}`))
            remaining.push(root)
            continue
          }
          try {
            await rm(root, { recursive: true, force: true })
            const still = await stat(root).then(() => true, () => false)
            if (still) throw new Error('root still exists after removal')
          } catch (error) {
            failures.push(new Error(`${root}: ${String(error)}`))
            remaining.push(root)
          }
        }
        roots.length = 0
        roots.push(...remaining)
        if (failures.length > 0) {
          throw new AggregateError(failures, 'script staging cleanup could not remove every root')
        }
      } finally { disposing = false }
    },
  }
}

/** A file's byte size, or undefined when it does not exist — a missing store is reported, never invented. */
export async function fileSize(path: string): Promise<number | undefined> {
  return (await stat(path).catch(() => undefined))?.size
}

/** Remove one lane-owned world; the lane owns every byte it staged. */
export async function disposeB35World(world: B35World): Promise<void> {
  await rm(world.root, { recursive: true, force: true })
}

/** The lane's child-script directory: the rendered files inside the harness checkout. */
export function b35ChildPath(name: string): string {
  return fileURLToPath(new URL(`./__external-agent-team-${name}`, import.meta.url))
}

/** The lane's harness-checkout directory, the child's import-resolution root. */
export function b35RenderedDir(): string {
  return dirname(b35ChildPath('n10-b35-child.b35-child.ts'))
}
