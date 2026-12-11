import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SCOPES = ['packages/agent-team/src', 'packages/client-agent-team/src', 'packages/tool-agent-team/src', 'scripts']
const WIRING_SCOPE = 'packages/client-agent-team/src'
const SELF = 'scripts/check-member-session-id-reads.mjs'
const READINGS = [
  /member\s*(?:\?\.|!\.|\.)\s*sessionId/g,
  /\[\s*(?:'member'|"member")\s*\]\s*\[\s*(?:'sessionId'|"sessionId")\s*\]/g,
  /member\s*\[\s*(?:'sessionId'|"sessionId")\s*\]/g,
  /(?:'sessionId'|"sessionId")\s+in\b/g,
]
const WIRING = /rosterAddressKey\(/g
const BASELINE_WIRING = /rosterSessionKey\(/g
const DEFINITION = /export const rosterAddressKey\b/
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/
const SOURCE_FILE = /\.(?:ts|tsx|mts|mjs)$/
const IGNORED_DIRECTORIES = new Set(['node_modules', 'lib', 'dist', 'vendor'])

const args = process.argv.slice(2)
const rootFlag = args.indexOf('--root')
const expectFlag = args.indexOf('--expect')
const root = rootFlag === -1 ? repositoryRoot : resolve(args[rootFlag + 1] ?? '.')
const expectation = expectFlag === -1 ? undefined : (args[expectFlag + 1] ?? '')

function sourceFiles(directory) {
  const found = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (!IGNORED_DIRECTORIES.has(entry.name)) found.push(...sourceFiles(path))
      continue
    }
    if (entry.isFile() && SOURCE_FILE.test(entry.name)) found.push(path)
  }
  return found
}

const asRelative = (file) => relative(root, file).replaceAll('\\', '/')

const missing = [...SCOPES, WIRING_SCOPE].filter(scope => !existsSync(join(root, scope)))
if (missing.length > 0) {
  console.error(`member.sessionId reads — scope directory missing under ${root}: ${missing.join(', ')}`)
  process.exit(1)
}

function scan(scopes, patterns) {
  const hits = []
  for (const scope of scopes) {
    for (const file of sourceFiles(join(root, scope)).sort()) {
      if (asRelative(file) === SELF) continue
      const text = readFileSync(file, 'utf8')
      const lines = text.split('\n')
      const starts = [0]
      for (let offset = 0; offset < text.length; offset += 1) {
        if (text[offset] === '\n') starts.push(offset + 1)
      }
      const lineOf = (offset) => {
        let low = 0
        let high = starts.length - 1
        while (low < high) {
          const middle = Math.ceil((low + high) / 2)
          if (starts[middle] <= offset) low = middle
          else high = middle - 1
        }
        return low + 1
      }
      const found = []
      for (const pattern of patterns) {
        for (const match of text.matchAll(pattern)) found.push(lineOf(match.index))
      }
      found.sort((left, right) => left - right)
      for (const line of found) hits.push({ file, line, text: lines[line - 1] ?? '' })
    }
  }
  return hits
}

const rows = new Map()
let codeTotal = 0
let commentTotal = 0
for (const reading of scan(SCOPES, READINGS)) {
  const comment = COMMENT_LINE.test(reading.text)
  const row = rows.get(reading.file) ?? { code: 0, comment: 0, lines: [] }
  if (comment) row.comment += 1
  else row.code += 1
  row.lines.push(`${reading.line}${comment ? 'c' : ''}`)
  rows.set(reading.file, row)
  if (comment) commentTotal += 1
  else codeTotal += 1
}

const total = codeTotal + commentTotal
const filesWithMatches = rows.size

if (total === 0) {
  console.error('member.sessionId reads — zero occurrences: the scan produced no reading, so a path or the pattern is wrong. That is an instrument failure, never a denominator of zero.')
  process.exit(1)
}

console.log(`member.sessionId reads — production source and scripts: ${SCOPES.join(', ')}`)
console.log('  excluded by directory name, wherever it sits under a scanned root: lib, dist, node_modules, vendor'
  + ' (vendor is an upstream fork kept byte-identical — check-comments.mjs already excludes it the same way)')
console.log('  excluded by scope, because the three packages/*/src directories are the only roots of that shape:'
  + ' packages/*/tests and every sibling of src/ sit outside them. scripts is itself a root, so anything under it — tests/ included — is scanned')
console.log(`  excluded by exact path, not by extension: the checker itself (${SELF})`)
for (const [file, row] of [...rows].sort((left, right) => asRelative(left[0]).localeCompare(asRelative(right[0])))) {
  console.log(`  ${asRelative(file)}  ${row.code + row.comment} (code ${row.code}, comment ${row.comment}) at line ${row.lines.join(',')}`)
}
console.log(`  reads: ${total} occurrence(s) in ${filesWithMatches} file(s) — code ${codeTotal}, comment ${commentTotal}`)

const PAGE_FILES = sourceFiles(join(root, WIRING_SCOPE, 'client')).filter(file => file.endsWith('.tsx'))
const pageHits = (pattern) => PAGE_FILES.filter(file => readFileSync(file, 'utf8').match(pattern) !== null)
const callers = pageHits(WIRING).map(asRelative)
const baseline = pageHits(BASELINE_WIRING).map(asRelative)
const definitionFile = join(root, WIRING_SCOPE, 'client', 'refs.ts')
const definitionText = existsSync(definitionFile) ? readFileSync(definitionFile, 'utf8') : ''
const definitions = DEFINITION.test(definitionText) ? 1 : 0
const controls = /export const rosterSessionKey\b/.test(definitionText) ? 1 : 0
const callSites = callers.length
console.log(`  wiring pages: ${callSites} file(s) calling rosterAddressKey( — ${callers.length === 0 ? 'none' : callers.join(', ')}`)
console.log(`  wiring definition: ${definitions} in ${asRelative(definitionFile)}`)
console.log(`  wiring control: rosterSessionKey definition present in refs.ts — ${controls} (the file read works)`)
console.log(`  wiring invariant: ${baseline.length} page(s) still call rosterSessionKey( directly — the parent commit reads 2, a page re-wired straight to it would read above 0`)

if (definitions !== 1 || controls !== 1) {
  console.error(`member.sessionId reads — wiring instrument failure: ${asRelative(definitionFile)} must export both rosterAddressKey and rosterSessionKey (read ${definitions} and ${controls}); the definition and control readings above cannot be trusted.`)
  process.exit(1)
}

if (baseline.length > 0) {
  console.error(`member.sessionId reads — wiring invariant broken: ${baseline.join(', ')} call${baseline.length === 1 ? 's' : ''} rosterSessionKey( directly. Read the Member through rosterAddressKey( for the address the roster was read from.`)
  process.exit(1)
}

const lineOrder = (left, right) => (Number.parseInt(left, 10) - Number.parseInt(right, 10))
  || (Number(left.endsWith('c')) - Number(right.endsWith('c')))
  || left.localeCompare(right)
const sortLines = (items) => [...items].sort(lineOrder)

if (expectation !== undefined) {
  const expected = new Map()
  for (const chunk of expectation.split(',')) {
    const entry = chunk.trim()
    if (entry === '') continue
    const equals = entry.lastIndexOf('=')
    const at = equals > 0 ? entry.indexOf('@', equals) : -1
    const counts = at === -1 ? entry.slice(equals + 1) : entry.slice(equals + 1, at)
    const slash = counts.indexOf('/')
    const unreadable = equals <= 0 || slash <= 0
    if (unreadable) {
      console.error(`member.sessionId reads — unreadable --expect entry '${entry}': each entry is <path>=<code>/<comment>[@<line>[.<line>...]] with 'c' on a comment hit, separated by ','. Omit the '@…' part to assert only the counts and the code/comment split.`)
      process.exit(1)
    }
    const lines = at === -1 ? [] : entry.slice(at + 1).split('.').map(item => item.trim()).filter(item => item !== '')
    expected.set(entry.slice(0, equals).trim(), {
      code: Number(counts.slice(0, slash)),
      comment: Number(counts.slice(slash + 1)),
      lines,
    })
  }
  const measured = new Map([...rows].map(([file, row]) => [asRelative(file), row]))
  const problems = []
  for (const [path, want] of expected) {
    const got = measured.get(path)
    if (got === undefined) {
      problems.push(`${path}: expected ${want.code}/${want.comment}@${sortLines(want.lines).join(',')}, measured no read`)
      continue
    }
    const wantLines = sortLines(want.lines)
    const gotLines = sortLines(got.lines)
    const pinsLines = wantLines.length > 0
    const sameLines = !pinsLines || (wantLines.length === gotLines.length && wantLines.every((item, index) => item === gotLines[index]))
    if (want.code !== got.code || want.comment !== got.comment || !sameLines) {
      problems.push(`${path}: expected ${want.code}/${want.comment}@${wantLines.join(',')}, measured ${got.code}/${got.comment}@${gotLines.join(',')}`)
    }
  }
  for (const [path, got] of measured) {
    if (!expected.has(path)) problems.push(`${path}: expected no read, measured ${got.code}/${got.comment}@${sortLines(got.lines).join(',')}`)
  }
  if (problems.length > 0) {
    console.error(`member.sessionId reads — MISMATCH (per file; counts and, where pinned, the line-number multiset): ${problems.join('; ')}`)
    process.exit(1)
  }
  console.log(`  expected per file: matched (${expected.size} file(s), ${total} occurrence(s), line numbers compared as a multiset for entries that pin them)`)
}
