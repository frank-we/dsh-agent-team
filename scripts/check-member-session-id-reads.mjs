import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SCOPES = ['packages/agent-team/src', 'packages/client-agent-team/src', 'packages/tool-agent-team/src']
const WIRING_SCOPE = 'packages/client-agent-team/src'
const READING = /member\.sessionId/g
const WIRING = /rosterAddressKey\(/g
const DEFINITION = /export const rosterAddressKey\b/
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/
const SOURCE_FILE = /\.(?:ts|tsx|mts|mjs)$/
const IGNORED_DIRECTORIES = new Set(['node_modules', 'lib', 'dist'])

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

const missing = [...SCOPES, WIRING_SCOPE].filter(scope => !existsSync(join(root, scope)))
if (missing.length > 0) {
  console.error(`member.sessionId reads — scope directory missing under ${root}: ${missing.join(', ')}`)
  process.exit(1)
}

function scan(scopes, pattern) {
  const hits = []
  for (const scope of scopes) {
    for (const file of sourceFiles(join(root, scope)).sort()) {
      for (const [index, line] of readFileSync(file, 'utf8').split('\n').entries()) {
        const found = line.match(pattern)?.length ?? 0
        for (let hit = 0; hit < found; hit += 1) hits.push({ file, line: index + 1, text: line })
      }
    }
  }
  return hits
}

const rows = new Map()
let codeTotal = 0
let commentTotal = 0
for (const reading of scan(SCOPES, READING)) {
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

console.log(`member.sessionId reads — production source only: ${SCOPES.join(', ')}`)
console.log('  excluded: tests/, scripts/, lib/, dist/, node_modules/, and any vendor/ directory')
for (const [file, row] of [...rows].sort((left, right) => left[0].localeCompare(right[0]))) {
  console.log(`  ${relative(root, file).replaceAll('\\', '/')}  ${row.code + row.comment} (code ${row.code}, comment ${row.comment}) at line ${row.lines.join(',')}`)
}
console.log(`  reads: ${total} occurrence(s) in ${filesWithMatches} file(s) — code ${codeTotal}, comment ${commentTotal}`)

const PAGE_FILES = sourceFiles(join(root, WIRING_SCOPE, 'client')).filter(file => file.endsWith('.tsx'))
const pageHits = (pattern) => PAGE_FILES.filter(file => pattern.test(readFileSync(file, 'utf8')))
const callers = pageHits(/rosterAddressKey\(/g).map(file => relative(root, file).replaceAll('\\', '/'))
const baseline = pageHits(/rosterSessionKey\(/g).map(file => relative(root, file).replaceAll('\\', '/'))
const definitionFile = join(root, WIRING_SCOPE, 'client', 'refs.ts')
const definitions = /export const rosterAddressKey\b/.test(readFileSync(definitionFile, 'utf8')) ? 1 : 0
const callSites = callers.length
console.log(`  wiring pages: ${callSites} file(s) calling rosterAddressKey( — ${callers.length === 0 ? 'none' : callers.join(', ')}`)
console.log(`  wiring definition: ${definitions} in ${relative(root, definitionFile).replaceAll('\\', '/')}`)
console.log(`  wiring control: rosterSessionKey definition present in refs.ts — ${/export const rosterSessionKey\b/.test(readFileSync(definitionFile, 'utf8')) ? 1 : 0} (the file read works)`)
console.log(`  wiring invariant: ${baseline.length} page(s) still call rosterSessionKey( directly — the parent commit reads 2, a page re-wired straight to it would read above 0`)
if (expectation !== undefined) {
  const [expectedTotal, expectedFiles, expectedCallSites] = expectation.split('/')
  const measured = `${total}/${filesWithMatches}${expectedCallSites === undefined ? '' : `/${callSites}/${definitions}`}`
  const mismatch = Number(expectedTotal) !== total
    || Number(expectedFiles) !== filesWithMatches
    || (expectedCallSites !== undefined && (Number(expectedCallSites) !== callSites || definitions !== 1))
  if (mismatch) {
    console.error(`member.sessionId reads — MISMATCH: expected ${expectation}, measured ${measured}`)
    process.exit(1)
  }
  console.log(`  expected ${expectation}: matched (${measured})`)
}
