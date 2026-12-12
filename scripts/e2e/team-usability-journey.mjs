#!/usr/bin/env node
/**
 * #380 usability journey against a disposable instance: spawn it from the tree
 * under test, drive the build-a-team path in the real GUI, read the five ledger
 * categories, archive every reading, then tear the instance down. No product
 * code is touched; the instance home is one-shot and deleted on exit by default.
 * The Chinese UI is the verified first-run venue: match the sidebar Team entry bilingually (Team/团队); required data-team-entry ids prove we landed on the Team home, while the five entry selectors are logged for diagnosis.
 *
 * Usage:
 *   node scripts/e2e/team-usability-journey.mjs --port <n>                  # spawn + full journey + teardown
 *   node scripts/e2e/team-usability-journey.mjs --port <n> --probe          # steps 1-2 only, zero writes
 *   node scripts/e2e/team-usability-journey.mjs --attach <url> --token <t>  # drive an existing disposable instance
 * Options: --home <dir> --artifacts <dir> --headless 0|1 --keep
 * Env: DSH_JOURNEY_PORT DSH_JOURNEY_HOME DSH_HEADLESS DSH_ARTIFACTS DSH_PROFILE_SOURCE DSH_PROFILE_NAME DSH_CREDENTIALS DSH_TARGET_URL DSH_TARGET_TOKEN PW_MODULE CHROME_PATH
 * (deliberately NOT DSH_PORT/DSH_HOME: the host session carries those, and consuming them would aim the one-shot home at the live desktop home)
 * Venue: the port is a parameter, never a constant; the first-run venue (currently 3193) is documented in the milestone README.
 */
import { execFile as execFileCb, spawn } from 'node:child_process'
import net from 'node:net'
import { mkdtemp, mkdir, writeFile, appendFile, readFile, rm, chmod, copyFile, symlink, readdir, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { homedir, tmpdir } from 'node:os'
import { promisify } from 'node:util'

const execFile = promisify(execFileCb)
const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../..')
const args = process.argv.slice(2)
const argValue = name => { const i = args.indexOf(`--${name}`); return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined }
const flag = name => args.includes(`--${name}`)
if (flag('help')) { console.log(`usage: node scripts/e2e/team-usability-journey.mjs --port <n> [--probe] [--keep] [--home <dir>] [--artifacts <dir>] [--headless 0|1]\n       node scripts/e2e/team-usability-journey.mjs --attach <url> --token <t>\nvenue port: required parameter; the first-run venue (currently 3193) is documented in the milestone README`); process.exit(0) }
const probe = flag('probe')
const forbiddenPort = 3191 // the Human's live instance; this journey writes, so it must never target it
const port = Number(argValue('port') ?? process.env.DSH_JOURNEY_PORT)
const attachUrl = argValue('attach') ?? process.env.DSH_TARGET_URL
const attachToken = argValue('token') ?? process.env.DSH_TARGET_TOKEN
const attach = attachUrl !== undefined && attachToken !== undefined && attachUrl !== '' && attachToken !== ''
if (!attach && (!Number.isSafeInteger(port) || port < 1)) {
  console.error('the venue port is a required parameter: pass --port <n> or DSH_JOURNEY_PORT (first-run venue documented in the milestone README)')
  process.exit(2)
}
if ((attach && attachUrl.includes(`:${forbiddenPort}`)) || (!attach && port === forbiddenPort)) {
  console.error(`refusing port ${forbiddenPort}: that is the Human's live instance and this journey writes to its target`)
  process.exit(2)
}
if (!attach) {
  const busy = await new Promise(resolved => {
    const socket = net.connect({ port, host: '127.0.0.1', timeout: 1500 })
    socket.on('connect', () => { socket.destroy(); resolved(true) })
    socket.on('error', () => resolved(false))
    socket.on('timeout', () => { socket.destroy(); resolved(false) })
  })
  if (busy) { console.error(`port ${port} is already occupied; free it or pick the venue's actual port`); process.exit(2) }
}

const home = resolve(argValue('home') ?? process.env.DSH_JOURNEY_HOME ?? await mkdtemp(join(tmpdir(), 'dsh-journey-')))
const keep = flag('keep')
if (!keep && !home.startsWith(tmpdir())) { console.error(`refusing to auto-delete --home outside ${tmpdir()}; pass --keep to manage it yourself`); process.exit(2) }
const headless = (argValue('headless') ?? process.env.DSH_HEADLESS ?? '1') !== '0'
const artifacts = resolve(argValue('artifacts') ?? process.env.DSH_ARTIFACTS ?? join(repoRoot, 'artifacts/browser/team-usability', new Date().toISOString().replace(/[:.]/g, '-')))
const pwModule = process.env.PW_MODULE ?? join(here, '../../../deepseek-harness/apps/web/node_modules/playwright/index.mjs')
const profileSource = resolve(process.env.DSH_PROFILE_SOURCE ?? join(homedir(), '.dsh-ar2-mainline/profiles/mainline-dev'))
const profileName = process.env.DSH_PROFILE_NAME ?? 'mainline-dev'
const credentialsSource = resolve(process.env.DSH_CREDENTIALS ?? join(homedir(), '.dsh-ar2-mainline/.credentials.yaml'))
const electronBin = process.env.DSH_ELECTRON ?? '/Applications/DSH NEXT.app/Contents/MacOS/DSH NEXT'
const dshBinJs = process.env.DSH_BINJS ?? '/Applications/DSH NEXT.app/Contents/Resources/app.asar/node_modules/@deepseek-ai/dsh/lib/bin.js'
const redact = text => String(text).replace(/([?&])token=[^&\s'"<>]*/g, '$1token=<redacted>')

const require2 = createRequire(import.meta.url)
const { chromium } = await import(pathToFileURL(pwModule).href)
const edgeExecutable = '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
const configuredExecutable = process.env.CHROME_PATH?.trim()
const browserCandidates = [
  ...(configuredExecutable === undefined || configuredExecutable === '' ? [] : [resolve(configuredExecutable)]),
  '/usr/bin/google-chrome',
  edgeExecutable,
]
let executablePath
for (const candidate of browserCandidates) {
  try {
    const candidateStat = await stat(candidate)
    if (candidateStat.isFile() && (candidateStat.mode & 0o111) !== 0) { executablePath = candidate; break }
  } catch {}
}
if (executablePath === undefined) console.log('browser: letting Playwright resolve its bundled Chromium')
else console.log(`browser: ${executablePath}`)

const resultsPath = join(artifacts, 'results.jsonl')
await mkdir(artifacts, { recursive: true })
await writeFile(resultsPath, '', 'utf8')
const logLine = async line => { console.log(redact(line)); await appendFile(resultsPath, `${redact(line)}\n`, 'utf8').catch(() => {}) }

const git = async (...a) => (await execFile('git', ['-C', repoRoot, ...a])).stdout.trim()
const run = async (cmd, a) => (await execFile(cmd, a)).stdout
const head = await git('rev-parse', 'HEAD').catch(() => 'unknown')
const tree = await git('rev-parse', 'HEAD^{tree}').catch(() => 'unknown')
const porcelain = await git('status', '--porcelain').catch(() => 'unknown')
const clientJs = join(repoRoot, 'packages/client-agent-team/lib/client.js')
let clientJsBlob = 'missing'
try { clientJsBlob = await git('hash-object', clientJs) } catch {}
await logLine(JSON.stringify({ step: '0-object', head, tree, porcelain: porcelain === '' ? 'clean' : porcelain, clientJsBlob, mode: attach ? 'attach' : 'spawn', ...(attach ? {} : { port }), at: new Date().toISOString() }))
if (clientJsBlob === 'missing') { console.error('packages/client-agent-team/lib is not built; run node scripts/build-client.mjs first (the Team panel cannot mount without it)'); process.exit(2) }

let spawnedPid
let profilePatched = 'skipped-attach'
let token
const instanceLog = join(home, 'instance.log')
if (!attach) {
  await mkdir(join(home, 'profiles'), { recursive: true })
  await run('ditto', [profileSource, join(home, 'profiles', profileName)]) // ditto, not rsync: rsync nests one extra directory level
  const pluginLink = join(home, 'profiles', profileName, 'node_modules/@contexera/dsh-agent-team')
  await rm(pluginLink, { force: true }) // the copied profile carries a relative link that breaks across homes; replace it absolutely
  await symlink(repoRoot, pluginLink)
  if (!await readdir(join(pluginLink, 'packages/client-agent-team')).then(() => true).catch(() => false)) { console.error(`plugin link does not resolve to the tree under test: ${pluginLink}`); process.exit(2) }
  const patchPath = join(home, 'profiles', profileName, 'cordis.patch.yml')
  try {
    const lines = (await readFile(patchPath, 'utf8')).split('\n')
    const start = lines.findIndex(l => l.trim() === '- id: dsh-lan-gateway')
    if (start >= 0) for (let i = start + 1; i < lines.length && !lines[i].trim().startsWith('- id:'); i += 1) {
      if (lines[i].trim() === 'enabled: true') { lines[i] = lines[i].replace('enabled: true', 'enabled: false'); profilePatched = 'lan-gateway-disabled' }
    }
    if (profilePatched === 'lan-gateway-disabled') await writeFile(patchPath, lines.join('\n'), 'utf8')
  } catch { profilePatched = 'patch-file-missing' }
  await copyFile(credentialsSource, join(home, '.credentials.yaml'))
  await chmod(join(home, '.credentials.yaml'), 0o600)
  const childEnv = { ...process.env }
  for (const key of ['DSH_PROFILE_DIR', 'DSH_PROFILE', 'DSH_SESSION_ID', 'DSH_WEB_URL', 'DSH_HOME']) delete childEnv[key]
  childEnv.ELECTRON_RUN_AS_NODE = '1' // mandatory: without it the app exits silently with no log and no listener
  childEnv.DSH_HOME = home
  let instanceOutput = ''
  const child = spawn(electronBin, [dshBinJs, '--profile', profileName, '--no-open', '--port', String(port)], {
    cwd: repoRoot, detached: false, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'],
  })
  spawnedPid = child.pid
  const capture = data => { instanceOutput += String(data); appendFile(instanceLog, String(data)).catch(() => {}) }
  child.stdout.on('data', capture)
  child.stderr.on('data', capture)
  await logLine(JSON.stringify({ step: 'spawn', pid: child.pid, port, home, profilePatched, at: new Date().toISOString() }))
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    const match = instanceOutput.match(/token=([^&\s'"<>]+)/)
    if (match !== null) { token = match[1]; break }
    await new Promise(r => setTimeout(r, 500))
  }
  if (token === undefined) {
    const tail = instanceOutput.split('\n').slice(-8).map(redact).join('\n')
    await logLine(JSON.stringify({ step: 'spawn', ok: false, error: `no token link within 90s; log tail: ${tail}`, at: new Date().toISOString() }))
    process.exit(1)
  }
  const dbDeadline = Date.now() + 15_000
  while (Date.now() < dbDeadline) { try { await stat(join(home, 'storages/agent_team.sqlite')); break } catch { await new Promise(r => setTimeout(r, 500)) } }
  await logLine(JSON.stringify({ step: 'spawn', ok: true, token: `captured (len=${token.length})`, at: new Date().toISOString() }))
}
const targetUrl = attach ? attachUrl : `http://127.0.0.1:${port}`
const dbPath = attach ? undefined : join(home, 'storages/agent_team.sqlite')
const ledger = async () => {
  if (dbPath === undefined) return { captured: false, reason: 'attach mode: instance home unknown' }
  const kindsSql = "select json_extract(value,'$.kind') k, count(*) c from u_agent_team_operations group by k order by k;"
  const acceptSql = "select count(*) from u_agent_team_operations where json_extract(value,'$.kind')='team/task-changed' and json_extract(value,'$.data.activity.kind')='accept';"
  const tasksSql = "select count(*) from u_agent_team_operations where json_extract(value,'$.kind')='team/thread-started' and json_extract(value,'$.data.kind')='task';"
  try {
    const rows = (await run('sqlite3', [dbPath, kindsSql])).trim().split('\n').filter(l => l !== '').map(l => { const [k, c] = l.split('|'); return [k, Number(c)] })
    const acceptance = Number((await run('sqlite3', [dbPath, acceptSql])).trim())
    const tasks = Number((await run('sqlite3', [dbPath, tasksSql])).trim())
    return { captured: true, kinds: Object.fromEntries(rows), acceptance, tasks, total: rows.reduce((sum, [, count]) => sum + count, 0) }
  } catch (error) { return { captured: false, reason: String(error).slice(0, 200) } }
}
const baselineLedger = await ledger()
await logLine(JSON.stringify({ step: 'ledger-baseline', ...baselineLedger, at: new Date().toISOString() }))
const waitForLedgerDelta = async (stepId, kind, task = false) => {
  const deadline = Date.now() + 15_000
  let current
  let kindDelta = 0
  let taskDelta = 0
  while (Date.now() < deadline) {
    current = await ledger()
    if (!current.captured) throw new Error(`${stepId} ledger unavailable: ${current.reason ?? 'unknown reason'}`)
    kindDelta = (current.kinds?.[kind] ?? 0) - (baselineLedger.kinds?.[kind] ?? 0)
    taskDelta = (current.tasks ?? 0) - (baselineLedger.tasks ?? 0)
    if (kindDelta > 0 && (!task || taskDelta > 0)) return { kindDelta, ...(task ? { taskDelta } : {}) }
    await page.waitForTimeout(500)
  }
  throw new Error(`${stepId} expected ${kind}${task ? ' with data.kind=task' : ''} delta > 0, found ${kindDelta}${task ? ` (task delta=${taskDelta})` : ''}`)
}

let browser
try {
  browser = await chromium.launch({ headless, ...(executablePath === undefined ? {} : { executablePath }) })
} catch (error) {
  console.error("找不到浏览器？先设 CHROME_PATH='/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'（见 scripts/AGENTS.md）")
  console.error(redact(String(error)))
  if (spawnedPid !== undefined && !keep) {
    try {
      process.kill(spawnedPid, 'SIGTERM')
      await new Promise(r => setTimeout(r, 3000))
      try { process.kill(spawnedPid, 'SIGKILL') } catch {}
    } catch {}
    await rm(home, { recursive: true, force: true })
  }
  process.exit(2)
}
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
const consoleErrors = []
const stepResults = {}
let projectName = ''
let memberHandle = ''
page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 300)) })
page.on('pageerror', error => consoleErrors.push(`pageerror: ${String(error).slice(0, 300)}`))

const survey = page => page.evaluate(() => {
  const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
  const text = el => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 60)
  const buttons = [...document.querySelectorAll('button,[role="button"],a')].filter(visible).map(text).filter(s => s !== '').slice(0, 60)
  const inputs = [...document.querySelectorAll('input,textarea,select')].filter(visible).map(el => el.getAttribute('aria-label') ?? el.getAttribute('placeholder') ?? el.tagName.toLowerCase()).slice(0, 30)
  return { url: location.href, title: document.title, buttons, inputs }
})
const step = async (page, id, runStep) => {
  try {
    const detail = await runStep()
    stepResults[id] = true
    await logLine(JSON.stringify({ step: id, ok: true, ...(detail ?? {}), at: new Date().toISOString() }))
    return true
  } catch (error) {
    stepResults[id] = false
    const screenshot = await shot(page, `fail-${id}.png`).catch(() => 'screenshot-failed')
    const seen = await survey(page).catch(() => ({ survey: 'failed' }))
    await logLine(JSON.stringify({ step: id, ok: false, error: redact(String(error)).slice(0, 500), screenshot, seen, at: new Date().toISOString() }))
    return false
  }
}
const shot = async (page, name) => { await page.screenshot({ path: join(artifacts, name), fullPage: true }); return join(artifacts, name) }
const bilingualName = (zh, en) => new RegExp(`^(?:${zh}|${en})$`)
const selectorCounts = {}
const teamRail = () => page.getByRole('button', { name: bilingualName('团队', 'Team') })

let ok = await step(page, '1-open', async () => {
  await page.goto(`${targetUrl}/?token=${encodeURIComponent(token)}`, { waitUntil: 'load', timeout: 30_000 })
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {})
  await page.keyboard.press('Escape').catch(() => {}) // the recipe's first-open dialog: Escape closes it, a no-op when absent
  await page.waitForTimeout(400)
  const seen = await survey(page)
  selectorCounts.sidebarTeam = await teamRail().count()
  await shot(page, '1-open.png')
  if (seen.buttons.length === 0) throw new Error(`page opened but no visible buttons; title='${seen.title}' url='${seen.url}'`)
  return { url: seen.url, buttons: seen.buttons.slice(0, 20), selectorCounts: { sidebarTeam: selectorCounts.sidebarTeam } }
})
ok = ok && await step(page, '2-enter-team', async () => {
  selectorCounts.sidebarTeam = await teamRail().count()
  if (selectorCounts.sidebarTeam === 0) throw new Error('sidebar Team/团队 button not found; supported UI labels were not present')
  await teamRail().first().click()
  await page.waitForSelector('[data-team-workspace-trigger]', { timeout: 20_000 })
  const entryIds = await page.locator('[data-team-entry]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-team-entry')))
  selectorCounts.teamHomeEntries = entryIds.length
  const requiredEntryIds = ['new-project', 'my-tasks', 'acceptance-queue']
  const missingEntryIds = requiredEntryIds.filter(id => !entryIds.includes(id))
  if (missingEntryIds.length > 0) throw new Error(`missing Team-home data-team-entry controls: ${missingEntryIds.join(', ')}`)
  const seen = await survey(page)
  await shot(page, '2-team.png')
  return { buttons: seen.buttons.slice(0, 30), inputs: seen.inputs, selectorCounts: { sidebarTeam: selectorCounts.sidebarTeam, teamHomeEntries: selectorCounts.teamHomeEntries, entryIds } }
})

if (!probe && ok) {
  ok = ok && await step(page, '3-create-project', async () => {
    const create = page.getByRole('button', { name: bilingualName('新建项目', 'New Project') })
    selectorCounts.newProject = await create.count()
    if (selectorCounts.newProject === 0) {
      const candidates = (await survey(page)).buttons.filter(name => /新建|New|Add|Create|Project/.test(name))
      throw new Error(`no project-create control found; candidates on screen: ${JSON.stringify(candidates)}`)
    }
    await create.first().click()
    const dialog = page.getByRole('dialog').first()
    await dialog.waitFor({ timeout: 10_000 })
    const seenDialog = await survey(page)
    const nameInput = dialog.locator('input,textarea').first()
    projectName = `usability-${Date.now().toString(36)}`
    await nameInput.fill(projectName)
    await dialog.getByRole('button', { name: /Create|Add|Save|OK|确定|创建/ }).first().click()
    const projectLedger = attach ? undefined : await waitForLedgerDelta('3-create-project', 'team/project-created')
    await shot(page, '3-project.png')
    return { dialogInputs: seenDialog.inputs, dialogText: (await dialog.textContent().catch(() => '')).slice(0, 200), ...(projectLedger === undefined ? {} : { projectCreatedDelta: projectLedger.kindDelta }), selectorCounts: { newProject: selectorCounts.newProject } }
  })
  ok = ok && await step(page, '4-add-member', async () => {
    const add = page.getByRole('button', { name: bilingualName('添加 Agent', 'Add Agent') })
    selectorCounts.addAgent = await add.count()
    if (selectorCounts.addAgent === 0) {
      const candidates = (await survey(page)).buttons
      throw new Error(`no member-add control found; buttons on screen: ${JSON.stringify(candidates)}`)
    }
    await add.first().click()
    const dialog = page.getByRole('dialog').first()
    await dialog.waitFor({ timeout: 10_000 })
    const seenDialog = await survey(page)
    const fields = dialog.locator('input,textarea')
    memberHandle = `e2e-${Date.now().toString(36)}`
    await fields.first().fill(memberHandle)
    await dialog.getByRole('button', { name: /Create|Add|Save|OK|确定|创建|添加/ }).first().click()
    const memberLedger = attach ? undefined : await waitForLedgerDelta('4-add-member', 'team/member-added')
    await shot(page, '4-member.png')
    return { dialogInputs: seenDialog.inputs, ...(memberLedger === undefined ? {} : { memberAddedDelta: memberLedger.kindDelta }), selectorCounts: { addAgent: selectorCounts.addAgent } }
  })
  ok = ok && await step(page, '5-open-project', async () => {
    const row = page.getByRole('button', { name: `# ${projectName}`, exact: true }).first()
    if (await row.count() === 0) {
      const candidates = (await survey(page)).buttons
      throw new Error(`project row '# ${projectName}' not found; buttons on screen: ${JSON.stringify(candidates)}`)
    }
    await row.click()
    await page.waitForSelector('textarea,[contenteditable="true"]', { timeout: 15_000 })
    await page.waitForTimeout(800)
    await shot(page, '5-project.png')
    return {}
  })
  ok = ok && await step(page, '6-dispatch', async () => {
    const composer = page.locator('textarea,[contenteditable="true"]').last()
    if (await composer.count() === 0) throw new Error('no composer found after opening the project')
    await page.keyboard.press('Escape')
    const kindToggle = page.getByRole('button', { name: bilingualName('讨论/任务', 'Discussion/Task') })
    selectorCounts.threadKindToggle = await kindToggle.count()
    if (selectorCounts.threadKindToggle === 0) {
      throw new Error(`discussion/task switch not found; buttons on screen: ${JSON.stringify((await survey(page)).buttons)}`)
    }
    await kindToggle.first().click()
    if (await kindToggle.first().getAttribute('aria-pressed') !== 'true') throw new Error('discussion/task switch did not stay enabled')
    const asTask = page.getByRole('checkbox', { name: bilingualName('作为任务', 'As task') })
    selectorCounts.asTask = await asTask.count()
    if (selectorCounts.asTask === 0) {
      throw new Error(`As task checkbox not found after opening discussion/task switch; buttons on screen: ${JSON.stringify((await survey(page)).buttons)}`)
    }
    await asTask.first().check()
    if (!await asTask.first().isChecked()) throw new Error('As task checkbox did not stay checked')
    await composer.fill(`@${memberHandle} 请回复「收到」确认任务已建立`)
    await page.keyboard.press('Enter')
    const threadLedger = attach ? undefined : await waitForLedgerDelta('6-dispatch', 'team/thread-started', true)
    await shot(page, '6-dispatch.png')
    return { ...(threadLedger === undefined ? {} : { threadStartedDelta: threadLedger.kindDelta, taskThreadStartedDelta: threadLedger.taskDelta }), selectorCounts: { threadKindToggle: selectorCounts.threadKindToggle, asTask: selectorCounts.asTask } }
  })
  ok = ok && await step(page, '7-receipt', async () => {
    const threadCard = page.getByRole('button', { name: /^(?:Open Task #\d+|打开 Task #\d+)/ })
    selectorCounts.taskCard = await threadCard.count()
    const main = page.getByRole('button', { name: bilingualName('主对话', 'Main stream') })
    selectorCounts.mainStream = await main.count()
    const hasTaskCard = selectorCounts.taskCard > 0
    if (hasTaskCard) {
      await threadCard.first().click()
      await page.waitForTimeout(1500)
    } else {
      if (selectorCounts.mainStream === 0) throw new Error('main-stream button not found; supported UI labels were not present')
      await main.first().click()
    }
    const pageBody = () => page.locator('main,[role="main"]').first().textContent().catch(() => '')
    const pageReceiptCount = async () => ((await pageBody()).match(/收到/g) ?? []).length
    const threadRepliedDelta = async () => {
      const currentLedger = await ledger()
      if (!currentLedger.captured) throw new Error(`ledger unavailable while waiting for receipt: ${currentLedger.reason ?? 'unknown reason'}`)
      return (currentLedger.kinds?.['team/thread-replied'] ?? 0) - (baselineLedger.kinds?.['team/thread-replied'] ?? 0)
    }
    const dispatchPageReceiptCount = await pageReceiptCount()
    let replyDelta = await threadRepliedDelta()
    const startedAt = Date.now()
    const deadline = startedAt + 180_000
    let nextProgressAt = 15_000
    let reply = replyDelta > 0
    while (!reply && Date.now() < deadline) {
      replyDelta = await threadRepliedDelta()
      const pageCount = await pageReceiptCount()
      const elapsed = Date.now() - startedAt
      if (replyDelta > 0) { reply = true; break }
      if (elapsed >= nextProgressAt) {
        await logLine(JSON.stringify({ step: '7-receipt-wait', elapsedSeconds: Math.floor(elapsed / 1000), threadRepliedDelta: replyDelta, pageReceiptCount: pageCount, at: new Date().toISOString() }))
        nextProgressAt += 15_000
      }
      await page.waitForTimeout(3000)
    }
    await shot(page, '7-receipt.png')
    if (!reply) throw new Error(`no team/thread-replied within 180s (ledger delta=${replyDelta}; page receipt count=${await pageReceiptCount()}, dispatch count=${dispatchPageReceiptCount}; console errors: ${JSON.stringify(consoleErrors.slice(-5))})`)
    return { openedTaskCard: hasTaskCard, dispatchPageReceiptCount, threadRepliedDelta: replyDelta, consoleErrorCount: consoleErrors.length, selectorCounts: { taskCard: selectorCounts.taskCard, mainStream: selectorCounts.mainStream } }
  })
}

const finalLedger = await ledger()
const deltaKinds = (before, after) => Object.fromEntries([...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])]
  .map(kind => [kind, (after?.[kind] ?? 0) - (before?.[kind] ?? 0)]))
const kindDelta = deltaKinds(baselineLedger.kinds, finalLedger.kinds)
await logLine(JSON.stringify({ step: 'ledger-final', ...finalLedger, delta: kindDelta, acceptanceDelta: (finalLedger.acceptance ?? 0) - (baselineLedger.acceptance ?? 0), at: new Date().toISOString() }))
const grew = kind => kindDelta[kind] > 0
const replyKinds = Object.keys(finalLedger.kinds ?? {}).filter(kind => /message|replied/i.test(kind) && grew(kind))
const namedKinds = new Set(['team/project-created', 'team/member-added', 'team/thread-started', ...replyKinds])
const readViaLedger = {
  '3-create-project': `team/project-created +${kindDelta['team/project-created'] ?? 0}`,
  '4-add-member': `team/member-added +${kindDelta['team/member-added'] ?? 0}`,
  '6-dispatch': `team/thread-started +${kindDelta['team/thread-started'] ?? 0}`,
  ...(replyKinds.length > 0 ? { '7-receipt': replyKinds.map(kind => `${kind} +${kindDelta[kind]}`).join(', ') } : {}),
}
const otherKindsGrew = Object.keys(kindDelta).filter(kind => grew(kind) && !namedKinds.has(kind))
const pageOnlySteps = ['1-open', '2-enter-team', '5-open-project']
const fiveCategories = { project: finalLedger.kinds?.['team/project-created'] ?? 0, thread: finalLedger.kinds?.['team/thread-started'] ?? 0, task: finalLedger.tasks ?? 0, claim: finalLedger.kinds?.['team/claim-created'] ?? 0, acceptance: finalLedger.acceptance ?? 0 }
const ledgerAssertion = {
  required: !probe && !attach,
  threadStartedDelta: kindDelta['team/thread-started'] ?? 0,
  tasks: (finalLedger.tasks ?? 0) - (baselineLedger.tasks ?? 0),
}
if (ledgerAssertion.required && (ledgerAssertion.threadStartedDelta < 1 || ledgerAssertion.tasks < 1)) {
  ok = false
  await logLine(JSON.stringify({ step: 'ledger-assertion', ok: false, expected: 'team/thread-started delta >= 1 and task thread-started delta >= 1', ...ledgerAssertion, at: new Date().toISOString() }))
}
await logLine(JSON.stringify({
  run: 'run', probe, ok, mode: attach ? 'attach' : 'spawn', ...(attach ? {} : { port }), stepResults,
  consoleErrorCount: consoleErrors.length, ledgerCaptured: finalLedger.captured === true,
  fiveCategories, ledgerAssertion, selectorCounts,
  readViaLedger, pageOnlySteps, otherKindsGrew, artifacts, head, at: new Date().toISOString(),
}))
await browser.close()
if (spawnedPid !== undefined && !keep) {
  try {
    process.kill(spawnedPid, 'SIGTERM')
    await new Promise(r => setTimeout(r, 3000))
    try { process.kill(spawnedPid, 'SIGKILL') } catch {}
  } catch {}
  await rm(home, { recursive: true, force: true })
  await logLine(JSON.stringify({ step: 'cleanup', killed: true, homeDeleted: true, home, at: new Date().toISOString() }))
} else if (spawnedPid !== undefined) {
  await logLine(JSON.stringify({ step: 'cleanup', kept: true, pid: spawnedPid, home, at: new Date().toISOString() }))
}
process.exit(ok ? 0 : 1)
