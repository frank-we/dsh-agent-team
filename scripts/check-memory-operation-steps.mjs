/**
 * Operation-step check for the private memory files module.
 *
 * WHY A CHECK AND NOT MORE GUARD LINES. An owner-sensitive effect used to be protected by a fence
 * statement beside it, and a statement can be left out: the earlier fixes added the missing fences,
 * but nothing stopped the next editor from writing another `await this.#fs.readText(...)` with no
 * permission read in front of it. The guarantee this module can make is narrower and mechanical:
 * every owner-sensitive FileSystem call starts inside the one `#step` thunk, whose permission read
 * is synchronous, and the recovered effect is re-checked before the caller acts on it.
 *
 * WHY THE SYNTAX TREE. A text pattern cannot tell a real call from prose that quotes one, and it
 * cannot tell where an effect starts — an unawaited call starts just as well as an awaited one.
 *
 * SCOPE LIMITS, so the rule does not overreach:
 * - The whole `src/memory` tree is inspected, the frozen module by the step rule above and every
 *   other module by a narrower one; not a whole-repository proof, and a handle a module wraps in a
 *   method of its own is outside the shapes this check enumerates.
 * - Synchronous helpers (`contains`, `processPathFromHostPath`) start no effect and are not inspected.
 * - The exceptions below are named per method: the canonical writer, the roots initialisation, the
 *   queue drain and the cleanup each own their effects and cannot be expressed as a rejected step.
 *
 * Runs standalone: `npm run check:memory-steps` (also part of `npm test`); `--root <dir>` checks
 * another tree, which is how the fixture tests drive it.
 */
import { readFile, readdir } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const args = process.argv.slice(2)
const rootFlag = args.indexOf('--root')
const root = rootFlag === -1
  ? resolve(dirname(fileURLToPath(import.meta.url)), '..')
  : resolve(args[rootFlag + 1] ?? '.')
const MEMORY_DIR = join(root, 'packages', 'agent-team', 'src', 'memory')
const MODULE = join(MEMORY_DIR, 'member-memory-files.ts')

/**
 * The only FileSystem methods that start no effect. The list is a synchronous allowlist because the
 * default must fail closed: a method this checker has never seen is treated as an effect, so adding
 * one to the module is refused until someone classifies it here.
 */
const SYNC_METHODS = new Set(['contains', 'processPathFromHostPath'])
/** Awaits that are already classified aggregates; each is inspected in its own right. */
const AGGREGATE_AWAITS = new Set(['#step', '#serial', '#consistentRead', '#fileTarget', '#write'])
/** Methods whose own effects are classified by ownership rather than by a step. */
const IO_ALLOWANCE = new Map([
  ['#rootsFor', new Set(['resolve', 'stat', 'mkdir'])],
  ['#discard', new Set(['rm'])],
  ['#write', new Set(['writeText'])],
])

/** A private identifier's own name: `#fs` and `#step` are compared without the marker. */
const privateText = name => name.text.replace(/^#/, '')

const nameOf = (member) => {
  const name = member.name
  if (name === undefined) return undefined
  if (ts.isPrivateIdentifier(name)) return `#${privateText(name)}`
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text
  return undefined
}

const isThis = node => node !== undefined && node.kind === ts.SyntaxKind.ThisKeyword

/** `this.#fs` — the FileSystem instance this module owns. */
const isThisFs = (node) => {
  if (node === undefined || !ts.isPropertyAccessExpression(node)) return false
  return isThis(node.expression) && ts.isPrivateIdentifier(node.name) && privateText(node.name) === 'fs'
}

/**
 * Every `node:fs/promises` binding, whichever spelling imports it: a named import is an effect under
 * its imported name, and a namespace import makes every member call an effect. Spelling must not
 * decide the verdict — `rm(...)` and `fsp.rm(...)` are the same effect at the same position.
 */
const effectBindings = (source) => {
  const named = new Map()
  const namespaces = new Set()
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue
    if (!ts.isStringLiteralLike(statement.moduleSpecifier)) continue
    if (statement.moduleSpecifier.text !== 'node:fs/promises') continue
    const bindings = statement.importClause?.namedBindings
    if (bindings === undefined) continue
    if (ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text)
      continue
    }
    for (const element of bindings.elements) {
      named.set(element.name.text, element.propertyName?.text ?? element.name.text)
    }
  }
  return { named, namespaces }
}

let text
try {
  text = await readFile(MODULE, 'utf8')
} catch (error) {
  console.error(`Memory operation step check FAILED — cannot read ${relative(root, MODULE)}: ${error.message}`)
  process.exit(1)
}

const source = ts.createSourceFile(MODULE, text, ts.ScriptTarget.Latest, /* setParentNodes */ true)
if (source.parseDiagnostics.length > 0) {
  console.error(`Memory operation step check FAILED — ${relative(root, MODULE)} does not parse:`)
  for (const diagnostic of source.parseDiagnostics) {
    const line = source.getLineAndCharacterOfPosition(diagnostic.start).line + 1
    console.error(`  ${relative(root, MODULE)}:${line} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`)
  }
  process.exit(1)
}
const lineOf = node => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
const effects = effectBindings(source)

const violations = []
const report = (node, message) => violations.push(`${relative(root, MODULE)}:${lineOf(node)} ${message}`)

/** The effect one call starts, or `undefined` when the call starts none. */
const effectOf = (node) => {
  if (!ts.isCallExpression(node)) return undefined
  const callee = node.expression
  if (ts.isPropertyAccessExpression(callee)) {
    if (isThisFs(callee.expression)) {
      const method = privateText(callee.name)
      return SYNC_METHODS.has(method) ? undefined : method
    }
    if (ts.isIdentifier(callee.expression) && effects.namespaces.has(callee.expression.text)) {
      return privateText(callee.name)
    }
    return undefined
  }
  if (ts.isIdentifier(callee)) return effects.named.get(callee.text)
  return undefined
}

const within = (outer, inner) => {
  if (outer === undefined) return false
  let found = false
  const visit = (node) => {
    if (found || node === undefined) return
    if (node === inner) {
      found = true
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(outer)
  return found
}

/** The expression a step thunk hands back, which is where its one effect must start. */
const returnedExpression = (thunk) => {
  if (!ts.isBlock(thunk.body)) return thunk.body
  const last = thunk.body.statements.at(-1)
  return last !== undefined && ts.isReturnStatement(last) ? last.expression : undefined
}

/** `this.#step(...)` — the controlled entry itself. */
const isStepCall = node => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
  && isThis(node.expression.expression) && ts.isPrivateIdentifier(node.expression.name)
  && privateText(node.expression.name) === 'step'

/** The aggregate a step may wrap instead of starting an effect of its own. */
const aggregateCall = (expression) => {
  if (expression === undefined || !ts.isCallExpression(expression)) return undefined
  const callee = expression.expression
  if (!ts.isPropertyAccessExpression(callee) || !isThis(callee.expression)) return undefined
  if (!ts.isPrivateIdentifier(callee.name)) return undefined
  const name = `#${privateText(callee.name)}`
  return AGGREGATE_AWAITS.has(name) || name === '#rootsFor' ? name : undefined
}

const isAsyncArrow = thunk =>
  (ts.canHaveModifiers(thunk) ? ts.getModifiers(thunk) ?? [] : [])
    .some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword)

/**
 * A step's thunk must be a non-async arrow that starts exactly one effect, and
 * that effect must be the expression it returns. `start()` is a call, not an
 * effect: the permission read already happened before the thunk ran.
 */
const checkStepThunk = (call) => {
  if (call.arguments.length !== 2) {
    report(call, 'a step takes the owner and one thunk')
    return
  }
  const thunk = call.arguments[1]
  if (!ts.isArrowFunction(thunk)) {
    report(thunk, 'a step takes a thunk so the effect starts after the permission read')
    return
  }
  if (isAsyncArrow(thunk)) {
    report(thunk, 'the step thunk must not be async: an async thunk can start its effect after the caller recovered')
  }
  const started = []
  const awaited = []
  const visit = (node) => {
    if (ts.isCallExpression(node) && effectOf(node) !== undefined) started.push(node)
    if (ts.isAwaitExpression(node)) awaited.push(node)
    ts.forEachChild(node, visit)
  }
  visit(thunk.body)
  for (const node of awaited) report(node, 'the step thunk must not await: it starts one effect and returns it')
  if (started.length === 0) {
    if (aggregateCall(returnedExpression(thunk)) === undefined) {
      report(thunk, 'a step thunk returns one effect or one aggregate call, this one returns neither')
    }
    return
  }
  if (started.length !== 1) {
    report(thunk, `a step thunk starts exactly one effect, this one starts ${started.length}`)
    return
  }
  if (!within(returnedExpression(thunk), started[0])) {
    report(started[0], 'the step thunk must return the effect it starts, not start it beside a return')
  }
}

/**
 * `#step` must be a straight line — permission, effect, permission, return — so both permission
 * reads are on every path. Two occurrences are not the same as two required ones: a fence inside a
 * branch, or a `return` above it, leaves a path that starts the effect unguarded.
 */
const checkStepShape = (body) => {
  const isFenceStatement = statement => ts.isExpressionStatement(statement)
    && ts.isCallExpression(statement.expression)
    && ts.isPropertyAccessExpression(statement.expression.expression)
    && isThis(statement.expression.expression.expression)
    && ts.isPrivateIdentifier(statement.expression.expression.name)
    && privateText(statement.expression.expression.name) === 'fence'
  const awaitsStart = (statement) => {
    const awaited = []
    const visit = (node) => {
      if (ts.isAwaitExpression(node)) awaited.push(node)
      ts.forEachChild(node, visit)
    }
    visit(statement)
    return awaited.length === 1 && ts.isCallExpression(awaited[0].expression)
      && ts.isIdentifier(awaited[0].expression.expression)
      && awaited[0].expression.expression.text === 'start'
  }
  const branchy = (statement) => ts.isIfStatement(statement) || ts.isTryStatement(statement)
    || ts.isSwitchStatement(statement) || ts.isForStatement(statement) || ts.isForOfStatement(statement)
    || ts.isForInStatement(statement) || ts.isWhileStatement(statement) || ts.isDoStatement(statement)
    || ts.isConditionalExpression(statement)

  const statements = [...body.statements]
  for (const statement of statements) {
    if (branchy(statement)) report(statement, 'a step body has no branch: no path may skip a permission read')
  }
  const returnBeforeEnd = statements.slice(0, -1).find(statement => ts.isReturnStatement(statement))
  if (returnBeforeEnd !== undefined) {
    report(returnBeforeEnd, 'a step returns once, after it re-read permission')
  }
  // Name the missing permission read first: that is the defect a reader has to fix, and the count
  // below is only its shape.
  const effectAt = statements.findIndex(awaitsStart)
  const fences = statements.filter(isFenceStatement)
  if (effectAt !== -1) {
    const effect = statements[effectAt]
    if (!fences.some(fence => fence.getStart(source) < effect.getStart(source))) {
      report(effect, 'a step reads permission before it starts the effect')
    }
    if (!fences.some(fence => fence.getStart(source) > effect.getEnd())) {
      report(effect, 'a step re-reads permission after the effect recovered')
    }
  }
  if (statements.length !== 4) {
    report(body, `a step body is exactly four statements, this one has ${statements.length}`)
    return
  }
  if (!isFenceStatement(statements[0])) {
    report(statements[0], 'a step reads permission as its first statement')
  }
  if (!awaitsStart(statements[1])) {
    report(statements[1], 'a step awaits its thunk exactly once, as `await start()`')
  }
  if (!isFenceStatement(statements[2])) {
    report(statements[2], 'a step re-reads permission after the effect recovered')
  }
  if (!ts.isReturnStatement(statements[3])) {
    report(statements[3], 'a step returns the value it recovered')
  }
}

const classes = source.statements.filter(ts.isClassDeclaration)
const owner = classes.find(node => node.name?.text === 'MemberMemoryFiles')
if (owner === undefined) {
  console.error(`Memory operation step check FAILED — ${relative(root, MODULE)} declares no MemberMemoryFiles class`)
  process.exit(1)
}

const declaresStep = owner.members.some(member => ts.isMethodDeclaration(member) && nameOf(member) === '#step')
if (!declaresStep) {
  console.error(`Memory operation step check FAILED — ${relative(root, MODULE)} declares no #step, so it has no controlled entry`)
  process.exit(1)
}

for (const member of owner.members) {
  if (!ts.isMethodDeclaration(member) || member.body === undefined) continue
  const method = nameOf(member) ?? '<computed>'
  if (method === '#step') checkStepShape(member.body)
  const allowance = IO_ALLOWANCE.get(method)
  let methodEffects = 0

  const visit = (node, inThunk) => {
    if (ts.isPropertyAccessExpression(node) && !SYNC_METHODS.has(privateText(node.name))) {
      const fromFileSystem = isThisFs(node.expression)
      const fromNamespace = ts.isIdentifier(node.expression) && effects.namespaces.has(node.expression.text)
      const parent = node.parent
      const isCallee = parent !== undefined && ts.isCallExpression(parent) && parent.expression === node
      if ((fromFileSystem || fromNamespace) && !isCallee) {
        report(node, `'${privateText(node.name)}' is taken out of its module instead of called inside a step`)
      }
    }
    if (isStepCall(node)) checkStepThunk(node)
    if (isStepCall(node)) {
      const parent = node.parent
      const awaited = parent !== undefined && ts.isAwaitExpression(parent)
      const returned = parent !== undefined && ts.isReturnStatement(parent)
      if (!awaited && !returned) {
        report(node, 'a step is awaited or returned: a step nobody waits for leaves its effect in flight')
      }
    }
    const effect = effectOf(node)
    if (effect !== undefined) {
      methodEffects += 1
      const allowedByOwner = allowance?.has(effect) === true
      if (!inThunk && !allowedByOwner) {
        report(node, `'${effect}' starts outside a step: an owner-sensitive effect starts inside the #step thunk`)
      }
      if (allowance !== undefined && !allowedByOwner) {
        report(node, `'${effect}' is not a classified effect of ${method}`)
      }
      if (method === '#rootsFor' && effect === 'readText') {
        report(node, `'readText' is a private-content read and cannot live in the shared roots initialisation`)
      }
      if (method === '#write' && methodEffects > 1) {
        report(node, 'the canonical writer starts exactly one provider write')
      }
    }
    if (ts.isAwaitExpression(node)) {
      const awaited = node.expression
      let target
      if (ts.isCallExpression(awaited)) {
        const callee = awaited.expression
        if (ts.isPropertyAccessExpression(callee)) {
          if (isThis(callee.expression)) target = `#${privateText(callee.name)}`
          else if (isThisFs(callee.expression)) target = callee.name.text
        } else if (ts.isIdentifier(callee)) {
          target = callee.text
        }
      } else if (ts.isPropertyAccessExpression(awaited) && isThis(awaited.expression)) {
        target = `#${privateText(awaited.name)}`
      } else if (ts.isIdentifier(awaited)) {
        target = awaited.text
      }
      const classified = AGGREGATE_AWAITS.has(target)
        || allowance?.has(target) === true
        || (method === '#rootsFor' && target === '#roots')
        || (method === '#step' && target === 'start')
        || (method === '#serial' && target === 'run')
        || ((method === 'release' || method === 'dispose') && (target === '#queue' || target === '#discard'))
        || (method === '#write' && target === 'writeText')
      if (!classified) {
        report(node, `'await ${target ?? '…'}' is unclassified: await a step, an aggregate, or a named exception`)
      }
    }
    ts.forEachChild(node, child => visit(child, inThunk || (isStepCall(node) && child === node.arguments[1])))
  }
  visit(member.body, false)
}

const unwrap = (expression) => {
  let node = expression
  while (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
    || ts.isNonNullExpression(node) || ts.isParenthesizedExpression(node)) node = node.expression
  return node
}

const handsOutFileSystem = (expression) => {
  const node = unwrap(expression)
  if (isThisFs(node)) return true
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false
  const callee = node.expression
  if (isThis(callee.expression)) return privateText(callee.name) === 'fsNow'
  const receiver = ts.isPropertyAccessExpression(callee.expression)
    ? privateText(callee.expression.name)
    : ts.isIdentifier(callee.expression) ? callee.expression.text : undefined
  return receiver === 'ctx' && privateText(callee.name) === 'get'
    && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0])
    && node.arguments[0].text === 'fs'
}

const isScopeNode = node =>
  ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node)
  || ts.isFunctionLike(node) || ts.isCatchClause(node)

const bindingsInScope = (scope) => {
  const found = []
  if (ts.isCatchClause(scope)) {
    const declaration = scope.variableDeclaration
    if (declaration !== undefined && ts.isIdentifier(declaration.name)) {
      found.push({ name: declaration.name.text, declaration })
    }
    return found
  }
  if (ts.isFunctionLike(scope)) {
    for (const parameter of scope.parameters) {
      if (ts.isIdentifier(parameter.name)) found.push({ name: parameter.name.text })
    }
  }
  for (const statement of scope.statements ?? []) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name)) {
        found.push({ name: declaration.name.text, declaration })
      } else if (ts.isObjectBindingPattern(declaration.name)) {
        for (const element of declaration.name.elements) {
          if (ts.isIdentifier(element.name)) {
            found.push({ name: element.name.text, declaration, element })
          }
        }
      }
    }
  }
  return found
}

const resolveBinding = (identifier) => {
  const name = identifier.text
  let current = identifier.parent
  while (current !== undefined) {
    if (isScopeNode(current)) {
      let winner
      for (const entry of bindingsInScope(current)) {
        if (entry.name !== name) continue
        if (entry.declaration === undefined) {
          winner = entry
          continue
        }
        if (entry.declaration.getStart() < identifier.getStart()) {
          if (winner === undefined || winner.declaration === undefined
            || winner.declaration.getStart() < entry.declaration.getStart()) winner = entry
        }
      }
      if (winner !== undefined) return winner
    }
    current = current.parent
  }
  return undefined
}

const handleBindings = new Map()
const methodBindings = new Map()

const bindingHandsOutFileSystem = (entry) => {
  if (entry?.declaration === undefined) return false
  const initializer = entry.declaration.initializer
  if (initializer === undefined) return false
  const from = unwrap(initializer)
  if (handsOutFileSystem(from)) return true
  return ts.isIdentifier(from) && readsHandle(from)
}

const readsHandle = (identifier) => {
  const known = handleBindings.get(identifier)
  if (known !== undefined) return known
  handleBindings.set(identifier, false)
  const answer = bindingHandsOutFileSystem(resolveBinding(identifier))
  handleBindings.set(identifier, answer)
  return answer
}

const readsHandleMethod = (identifier) => {
  const known = methodBindings.get(identifier)
  if (known !== undefined) return known
  methodBindings.set(identifier, false)
  const entry = resolveBinding(identifier)
  const answer = entry?.element !== undefined && bindingHandsOutFileSystem(entry)
  methodBindings.set(identifier, answer)
  return answer
}

const modulesUnder = async (directory) => {
  const found = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) found.push(...await modulesUnder(path))
    else if (entry.name.endsWith('.ts')) found.push(path)
  }
  return found.sort()
}

const inspectForeign = (path, text) => {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, /* setParentNodes */ true)
  const where = relative(root, path)
  const at = node => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1
  const push = (node, message) => violations.push(`${where}:${at(node)} ${message}`)
  if (file.parseDiagnostics.length > 0) {
    for (const diagnostic of file.parseDiagnostics) {
      const line = file.getLineAndCharacterOfPosition(diagnostic.start).line + 1
      violations.push(`${where}:${line} does not parse: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`)
    }
    return
  }
  const effects = effectBindings(file)
  const startsOutside = method =>
    `'${method}' is started outside the frozen module: a module beside it may pass a FileSystem along, it may not start an effect on one`
  const visit = (node) => {
    if (ts.isPropertyAccessExpression(node) && !SYNC_METHODS.has(privateText(node.name))) {
      const parent = node.parent
      const isCallee = parent !== undefined && ts.isCallExpression(parent) && parent.expression === node
      const onHandle = handsOutFileSystem(node.expression)
        || (ts.isIdentifier(node.expression)
          && (readsHandle(node.expression) || effects.namespaces.has(node.expression.text)))
      if (onHandle) {
        push(node, isCallee
          ? startsOutside(privateText(node.name))
          : `'${privateText(node.name)}' is taken out of its FileSystem: a module beside the frozen one may pass one along, it may not hold a method`)
      }
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const imported = effects.named.get(node.expression.text)
      if (imported !== undefined) push(node, startsOutside(imported))
      if (readsHandleMethod(node.expression)) push(node, startsOutside(node.expression.text))
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
}

let siblings = 0
try {
  for (const path of await modulesUnder(MEMORY_DIR)) {
    if (path === MODULE) continue
    siblings += 1
    inspectForeign(path, await readFile(path, 'utf8'))
  }
} catch (error) {
  console.error(`Memory operation step check FAILED — cannot read the memory tree ${relative(root, MEMORY_DIR)}: ${error.message}`)
  process.exit(1)
}

if (violations.length > 0) {
  console.error('Memory operation step check FAILED — every owner-sensitive effect starts inside the #step thunk:\n')
  for (const violation of violations) console.error(`  ${violation}`)
  console.error(`\n${violations.length} violation(s) under ${relative(root, MEMORY_DIR)}.`)
  console.error('A classified exception is named per method; everything else must run inside a step.')
  process.exit(1)
}

console.log(`Memory operation step check OK: ${relative(root, MODULE)} starts every owner-sensitive effect inside #step; the other ${siblings} module(s) under ${relative(root, MEMORY_DIR)} start none of their own.`)
