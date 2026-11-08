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
import { cp, mkdir, mkdtemp, rm, symlink, writeFile, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawn } from 'node:child_process'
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
}

/** Names of every row the lane's patch pins, recorded so a run states what it changed. */
export interface B35PatchPins {
  readonly sessionRoot: string
  readonly provider: string
  readonly model: string
}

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
  return {
    root, staged, home, workspace, profileDir, sessions,
    ledger: join(home, 'storages', 'agent_team.sqlite'),
    patch,
  }
}

/** The environment one child process inherits: the same home, cwd and patch. */
export function b35Env(world: B35World, extra: Record<string, string> = {}): Record<string, string> {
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
    ...extra,
  }
}

/** One spawned child script and its bounded report line. */
export interface B35Child {
  readonly child: ReturnType<typeof spawn>
  readonly report: Promise<Record<string, unknown>>
  readonly exit: Promise<{ code: number | null; signal: string | null }>
  readonly stderr: () => string
}

/** Spawn one installed-boot child; its first stdout line is its phase barrier report. */
export function spawnB35(script: string, env: Record<string, string>, cwd: string): B35Child {
  const child = spawn(process.execPath, ['--import', 'tsx', script], {
    cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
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
  return { child, report, exit, stderr: () => stderr }
}

/** Kill the child with a real SIGKILL and confirm the OS reported that signal. */
export async function killWithSigkill(child: ReturnType<typeof spawn>): Promise<{ code: number | null; signal: string | null }> {
  child.kill('SIGKILL')
  return new Promise(resolve => {
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })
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
