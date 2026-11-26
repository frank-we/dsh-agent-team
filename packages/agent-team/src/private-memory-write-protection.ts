import { join, resolve, sep } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools'

export interface PrivateMemoryWriteRules {
  readonly canonicalRoot: string
  readonly currentDirectory: () => string
  readonly shellHome: string
  readonly submissionTool: string
}

interface Target {
  readonly raw: string
  readonly quoted: boolean
  readonly shell: boolean
}

type Evaluable = Pick<ToolExecution, 'name' | 'arguments' | 'agent'>

interface Token {
  readonly text: string
  readonly quoted: boolean
  readonly operator: boolean
}

const STRUCTURED_TOOLS = new Set(['write', 'edit'])

function tokenize(command: string): Token[] {
  const out: Token[] = []
  let current = ''
  let quoted = false
  let has = false
  let quote: '"' | "'" | undefined
  const flush = (): void => {
    if (!has) return
    out.push({ text: current, quoted, operator: false })
    current = ''
    quoted = false
    has = false
  }
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] as string
    if (quote !== undefined) {
      if (char === quote) quote = undefined
      else current += char
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      quoted = true
      has = true
      continue
    }
    if (char === '|' || char === ';' || char === '&' || char === '(' || char === ')' || char === '<') {
      flush()
      out.push({ text: char, quoted: false, operator: true })
      continue
    }
    if (char === '>') {
      flush()
      const doubled = command[index + 1] === '>'
      out.push({ text: doubled ? '>>' : '>', quoted: false, operator: true })
      if (doubled) index += 1
      continue
    }
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r') {
      flush()
      continue
    }
    current += char
    has = true
  }
  flush()
  return out
}

function collectBashTargets(command: string): Target[] {
  const tokens = tokenize(command)
  const out: Target[] = []
  const push = (raw: string | undefined, quoted: boolean): void => {
    if (raw === undefined || raw === '') return
    out.push({ raw, quoted, shell: true })
  }
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] as Token
    if (!token.operator || (token.text !== '>' && token.text !== '>>')) continue
    const next = tokens[index + 1]
    if (next !== undefined && !next.operator) push(next.text, next.quoted)
  }
  let segment: Token[] = []
  const segments: Token[][] = []
  for (const token of tokens) {
    if (token.operator) {
      if (token.text === '|' || token.text === ';' || token.text === '&' || token.text === '(' || token.text === ')') {
        if (segment.length > 0) segments.push(segment)
        segment = []
      }
      continue
    }
    segment.push(token)
  }
  if (segment.length > 0) segments.push(segment)
  for (const words of segments) {
    const head = words[0]
    if (head === undefined) continue
    if (head.text === 'tee') {
      for (const word of words.slice(1)) {
        if (word.text.startsWith('-')) continue
        push(word.text, word.quoted)
        break
      }
      continue
    }
    if (head.text !== 'sed') continue
    let inPlace = false
    const operands: Token[] = []
    for (const word of words.slice(1)) {
      if (word.text.startsWith('-i')) inPlace = true
      else if (!word.text.startsWith('-')) operands.push(word)
    }
    if (!inPlace) continue
    const file = operands[operands.length - 1]
    if (file !== undefined) push(file.text, file.quoted)
  }
  return out
}

function resolveTarget(target: Target, base: string, shellHome: string): string | undefined {
  if (target.shell) {
    if (target.raw.includes('$') || target.raw.includes('`')) return undefined
    if (!target.quoted && (target.raw === '~' || target.raw.startsWith('~/'))) {
      return resolve(shellHome, target.raw.slice(2))
    }
    return resolve(base, target.raw)
  }
  return resolve(base, target.raw)
}

function isCanonical(path: string, canonicalRoot: string): boolean {
  if (path === join(canonicalRoot, 'memory.md')) return true
  return path.startsWith(join(canonicalRoot, 'notes') + sep)
}

function evaluate(agent: Agent, rules: PrivateMemoryWriteRules, execution: Evaluable): string | undefined {
  if (execution.agent !== agent) return undefined
  const args = execution.arguments
  if (args === null || typeof args !== 'object') return undefined
  const record = args as Record<string, unknown>
  const currentDirectory = rules.currentDirectory()
  let base = currentDirectory
  let targets: Target[] = []
  if (STRUCTURED_TOOLS.has(execution.name)) {
    const filePath = record['file_path']
    if (typeof filePath === 'string' && filePath !== '') targets = [{ raw: filePath, quoted: false, shell: false }]
  } else if (execution.name === 'bash') {
    const workdir = record['workdir']
    if (typeof workdir === 'string' && workdir !== '') base = resolve(currentDirectory, workdir)
    const command = record['command']
    if (typeof command === 'string') targets = collectBashTargets(command)
  }
  for (const target of targets) {
    const resolved = resolveTarget(target, base, rules.shellHome)
    if (resolved === undefined || !isCanonical(resolved, rules.canonicalRoot)) continue
    return `Canonical private memory is Team-owned: "${target.raw}" is refused with zero bytes changed. `
      + `Commit through ${rules.submissionTool} with the version you read.`
  }
  return undefined
}

export function installPrivateMemoryWriteProtection(agent: Agent, rules: PrivateMemoryWriteRules): () => void {
  const offPreExecute = agent.ctx.on('tools/pre-execute', async (execution, next): Promise<PreToolDecision> => {
    const reason = evaluate(agent, rules, execution)
    return reason === undefined ? await next() : { kind: 'deny', reason }
  })
  const offGuard = agent.ctx.tools.guard(execution => evaluate(agent, rules, execution))
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    offPreExecute()
    offGuard()
  }
}
