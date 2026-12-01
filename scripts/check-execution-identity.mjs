import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = 'packages/agent-team/src/index.ts'
const METHOD = /^ {2}private requireCurrentExecution\(agent: Agent\): void \{$/
const METHOD_END = /^ {2}\}$/
const COMPARISON = /executionHandle(?:For|At)\(/g
const WHOLE_FILE_ACCESSOR = /executionHandleFor\(/g
const PARTICIPATION = /participatesIn\(/g
const BINDING = /currentWorkspaceBindingFor\(/g
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/
const DECLARATION = /^ {2}\S.*\{$/

const args = process.argv.slice(2)
const rootFlag = args.indexOf('--root')
const root = rootFlag === -1 ? repositoryRoot : resolve(args[rootFlag + 1] ?? '.')
const path = join(root, SOURCE)

const count = (text, pattern) => (text.match(pattern) ?? []).length

if (!existsSync(path)) {
  console.error(`execution identity: ${SOURCE} is missing under ${root}. That is an instrument failure, never a clean reading.`)
  process.exit(1)
}
const source = readFileSync(path, 'utf8')
const lines = source.split('\n')

const start = lines.findIndex(line => METHOD.test(line))
if (start === -1) {
  console.error('execution identity: no `private requireCurrentExecution(agent: Agent): void {` line in ' + SOURCE
    + '. The method was renamed or moved; fix this scan before trusting any reading.')
  process.exit(1)
}
const end = lines.findIndex((line, index) => index > start && METHOD_END.test(line))
if (end === -1) {
  console.error(`execution identity: opened the method at line ${start + 1} and found no two-space closing brace.`
    + ' A truncated segment reports zero hits for the same reason an empty one does.')
  process.exit(1)
}

const segment = lines.slice(start, end + 1)
const code = segment.filter(line => !COMMENT_LINE.test(line))
const comments = segment.filter(line => COMMENT_LINE.test(line))
const comparisons = count(code.join('\n'), COMPARISON)
const commentMentions = count(comments.join('\n'), COMPARISON)
const participation = count(code.join('\n'), PARTICIPATION)
const binding = count(code.join('\n'), BINDING)
const wholeFile = count(source, WHOLE_FILE_ACCESSOR)
const declarationLines = segment.filter(line => DECLARATION.test(line))
const declarations = declarationLines.length

console.log(`execution identity: method lines ${start + 1}-${end + 1} (${segment.length} lines)`)
console.log(`  code lines ${code.length}, comment lines ${comments.length}`)
console.log(`  in-segment accessor comparisons (code): ${comparisons}`)
console.log(`  in-segment accessor mentions (comments, informational): ${commentMentions}`)
console.log(`  positive control — participatesIn( in segment: ${participation}`)
console.log(`  positive control — currentWorkspaceBindingFor( in segment: ${binding}`)
console.log(`  positive control — member blocks opened in segment (must be 1): ${declarations}`)
for (const line of declarationLines) console.log(`    ${line}`)
console.log(`  positive control — executionHandleFor( in file: ${wholeFile}`)

const fail = (reason) => {
  console.error(`execution identity: ${reason}`)
  process.exit(1)
}

if (participation < 1 || binding < 1) {
  fail('the segment does not contain both qualifications it is supposed to hold, so it is not that method'
    + ' (an empty or truncated segment reports zero comparisons too).')
}
if (declarations !== 1) {
  fail(`the segment holds ${declarations} member declarations: it swallowed a neighbour or stopped early,`
    + ' so its zero comparison count says nothing about this method.')
}
if (wholeFile < 1) {
  fail('zero executionHandleFor( occurrences in the whole file: the scan produced no reading, so the path or the'
    + ' pattern is wrong. That is an instrument failure, never a denominator of zero.')
}
if (comparisons > 0) {
  fail(`${comparisons} accessor comparison(s) inside the member-call fence: qualification must read participation`
    + ' and the address\'s own Binding, never compare an accessor with the entry handle. See #11 :4703 and #15 :4640.')
}
console.log('execution identity: OK — the fence decides qualification without comparing an accessor.')
