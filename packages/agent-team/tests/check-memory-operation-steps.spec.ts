import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * The step gate reads a real source tree, so it is driven through its own CLI against a fixture
 * repository. The positive control is the delivered module verbatim, and every negative control
 * inserts or removes exactly one syntax node in it — a checker that only ever passes would look
 * identical to one that works, so each refusal also asserts the file and line it names.
 */
const run = promisify(execFile)
const script = fileURLToPath(new URL('../../../scripts/check-memory-operation-steps.mjs', import.meta.url))
const modulePath = 'packages/agent-team/src/memory/member-memory-files.ts'
const moduleRelative = modulePath.split('/').join(sep)

let root: string
let delivered: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'memory-operation-steps-'))
  await mkdir(join(root, 'packages', 'agent-team', 'src', 'memory'), { recursive: true })
  delivered = await readFile(new URL('../src/memory/member-memory-files.ts', import.meta.url), 'utf8')
  await source(delivered)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const source = (text: string): Promise<void> => writeFile(join(root, modulePath), text)

const check = async (at = root): Promise<{ code: number; output: string }> => {
  try {
    const { stdout } = await run(process.execPath, [script, '--root', at])
    return { code: 0, output: stdout }
  } catch (error) {
    const failure = error as { code?: number; stderr?: string; stdout?: string }
    return { code: failure.code ?? -1, output: failure.stderr ?? failure.stdout ?? '' }
  }
}

/** Rewrite one anchor of the delivered module and report where a marker inside it landed. */
const replace = async (anchor: string, replacement: string): Promise<string> => {
  expect(delivered.split(anchor)).toHaveLength(2)
  const mutated = delivered.replace(anchor, replacement)
  await source(mutated)
  return mutated
}

/** Apply several anchor swaps to the delivered module in one write. */
const mutate = async (pairs: ReadonlyArray<readonly [string, string]>): Promise<string> => {
  let text = delivered
  for (const [anchor, replacement] of pairs) {
    expect(text.split(anchor)).toHaveLength(2)
    text = text.replace(anchor, replacement)
  }
  await source(text)
  return text
}

const lineOf = (text: string, marker: string): number => {
  const at = text.indexOf(marker)
  expect(at).toBeGreaterThanOrEqual(0)
  return text.slice(0, at).split('\n').length
}

/**
 * The memory tree is checked as a tree, so a fixture holding only the frozen module cannot show that
 * the scan reaches the modules beside it. These write the delivered plugin files verbatim as the
 * positive control; each negative control then adds one effect to a file the gate used to skip.
 */
const pluginDir = join('packages', 'agent-team', 'src', 'memory', 'plugin')
const deliveredPlugin = (name: string): Promise<string> =>
  readFile(new URL(`../src/memory/plugin/${name}`, import.meta.url), 'utf8')
const plugin = async (name: string, text: string): Promise<void> => {
  await mkdir(join(root, pluginDir), { recursive: true })
  await writeFile(join(root, pluginDir, name), text)
}
const pluginRelative = (name: string): string => join(pluginDir, name)
const deliverPluginTree = async (): Promise<void> => {
  for (const name of ['index.ts', 'interface.ts', 'runtime.ts']) await plugin(name, await deliveredPlugin(name))
}

const IMPORT = "import { mkdir, rm } from 'node:fs/promises'"
const NAMESPACE = `${IMPORT}\nimport * as fsp from 'node:fs/promises'`
const RELEASE = `    await this.#queue
    await this.#discard(directory => this.#owned.get(directory) === agent)`
const STEP_READ = '        : await this.#step(owner, () => this.#fs.readText(target, owner.signal))'
const STEP_OPEN = `  async #step<T>(owner: MemoryFileOwner, start: () => Promise<T>): Promise<T> {
    this.#fence(owner)
    const value = await start()`
const STEP_CLOSE = `    const value = await start()
    this.#fence(owner)
    return value`
const STEP_BODY = `  async #step<T>(owner: MemoryFileOwner, start: () => Promise<T>): Promise<T> {
    this.#fence(owner)
    const value = await start()
    this.#fence(owner)
    return value
  }`
const STEP_WRITE = '      await this.#step(owner, () => this.#fs.writeText(copyTarget, read.content ?? \'\'))'

/**
 * A short name is not an identity: one module may hold a FileSystem under `fs` and an unrelated `fs`
 * beside it. The gate resolves each use to the binding it actually reads, so the pair below is the
 * control that a file-level name set fails, and the four below it are the shapes that must stay refused.
 */
const probe = async (body: string): Promise<{ code: number; output: string }> => {
  await plugin('scope.ts', body)
  return check()
}

const HANDLE_CLASS = (members: string): string => `export class Probe {
  readonly #ctx: { get(name: string): unknown } | undefined
  #fsNow(): { readText(path: string): Promise<string> } {
    return { readText: async (path: string) => path }
  }
${members}
}
`

describe('memory operation step scope resolution', () => {
  it('accepts an unrelated local that happens to share the handle name', async () => {
    const result = await probe(HANDLE_CLASS(`  held(): void {
    const fs = this.#ctx?.get('fs')
    void fs
  }
  unrelated(): void {
    const fs = { readText: (path: string): string => path }
    fs.readText('x')
  }`))
    expect(result.code).toBe(0)
  })

  it('refuses a call on a binding that really is a handle', async () => {
    const result = await probe(HANDLE_CLASS(`  run(): void {
    const h = this.#fsNow()
    void h.readText('x')
  }`))
    expect(result.code).toBe(1)
    expect(result.output).toContain("'readText' is started outside the frozen module")
  })

  it('refuses both destructured forms of a handle method', async () => {
    const named = await probe(HANDLE_CLASS(`  run(): void {
    const { readText } = this.#fsNow()
    void readText('x')
  }`))
    expect(named.code).toBe(1)
    expect(named.output).toContain("'readText' is started outside the frozen module")
    const renamed = await probe(HANDLE_CLASS(`  run(): void {
    const { readText: r } = this.#fsNow()
    void r('x')
  }`))
    expect(renamed.code).toBe(1)
    expect(renamed.output).toContain("'r' is started outside the frozen module")
  })

  it('refuses a method taken out of a handle before it is called', async () => {
    const result = await probe(HANDLE_CLASS(`  run(): void {
    const purge = this.#fsNow().readText
    void purge
  }`))
    expect(result.code).toBe(1)
    expect(result.output).toContain("'readText' is taken out of its FileSystem")
  })

  it('refuses a handle that is passed through one more binding', async () => {
    const result = await probe(HANDLE_CLASS(`  run(): void {
    const handle = this.#fsNow()
    const { readText } = handle
    void readText('x')
  }`))
    expect(result.code).toBe(1)
    expect(result.output).toContain("'readText' is started outside the frozen module")
  })
})

describe('memory operation step check', () => {
  it('accepts the delivered module', async () => {
    const result = await check()
    expect(result.code).toBe(0)
    expect(result.output).toContain(`${moduleRelative} starts every owner-sensitive effect inside #step`)
  })

  it('accepts a module whose comment quotes an unsafe call', async () => {
    await source(`${delivered}\n// a note may write \`await this.#fs.readText(target)\` without starting anything\n`)
    expect(await check()).toMatchObject({ code: 0 })
  })

  it('refuses a raw await of the same effect', async () => {
    const mutated = await replace(STEP_READ, '        : await this.#fs.readText(target, owner.signal)')
    const line = lineOf(mutated, 'await this.#fs.readText(target, owner.signal)')
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${moduleRelative}:${line}`)
    expect(result.output).toContain("'readText' starts outside a step")
  })

  it('refuses the same effect started without await', async () => {
    const mutated = await replace(STEP_READ, `        : await this.#step(owner, () => {
          void this.#fs.readText(target, owner.signal)
          return Promise.resolve(undefined)
        })`)
    const line = lineOf(mutated, 'void this.#fs.readText')
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${moduleRelative}:${line}`)
    expect(result.output).toContain('the step thunk must return the effect it starts')
  })

  it('refuses a step that reads permission only before the effect', async () => {
    const mutated = await replace(STEP_OPEN, `  async #step<T>(owner: MemoryFileOwner, start: () => Promise<T>): Promise<T> {
    const value = await start()`)
    const line = lineOf(mutated, 'const value = await start()')
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${moduleRelative}:${line}`)
    expect(result.output).toContain('reads permission before it starts the effect')
  })

  it('refuses a step that reads permission only after the effect', async () => {
    const mutated = await replace(STEP_CLOSE, `    const value = await start()
    return value`)
    const line = lineOf(mutated, 'const value = await start()')
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${moduleRelative}:${line}`)
    expect(result.output).toContain('re-reads permission after the effect recovered')
  })

  it('refuses a private content read added to the shared roots initialisation', async () => {
    const anchor = '      await mkdir(this.#copiesRoot, { recursive: true })'
    const mutated = await replace(anchor, `${anchor}
      await this.#fs.readText(this.#fs as never, undefined)`)
    const line = lineOf(mutated, 'await this.#fs.readText(this.#fs as never')
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${moduleRelative}:${line}`)
    expect(result.output).toContain("'readText' starts outside a step")
  })

  it('refuses an alias taken out of the FileSystem', async () => {
    const anchor = '    const roots = await this.#step(owner, () => this.#rootsFor())'
    const mutated = await replace(anchor, `    const stolen = this.#fs.readText
    void stolen
    const roots = await this.#step(owner, () => this.#rootsFor())`)
    const line = lineOf(mutated, 'const stolen = this.#fs.readText')
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${moduleRelative}:${line}`)
    expect(result.output).toContain('is taken out of its module')
  })

  it('refuses the same effect under a namespace import', async () => {
    const mutated = await mutate([
      [IMPORT, NAMESPACE],
      [RELEASE, RELEASE.replace('    await this.#queue', '    await this.#queue\n    void fsp.rm(this.#copiesRoot)')],
    ])
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${moduleRelative}:${lineOf(mutated, 'void fsp.rm(')}`)
    expect(result.output).toContain("'rm' starts outside a step")
  })

  it('refuses a verb the checker has never seen', async () => {
    const mutated = await mutate([
      [IMPORT, "import { mkdir, rename, rm } from 'node:fs/promises'"],
      [RELEASE, RELEASE.replace('    await this.#queue', '    await this.#queue\n    void rename(this.#copiesRoot, this.#copiesRoot)')],
    ])
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${moduleRelative}:${lineOf(mutated, 'void rename(')}`)
    expect(result.output).toContain("'rename' starts outside a step")
  })

  it('refuses a namespace member taken out of its module', async () => {
    const mutated = await mutate([
      [IMPORT, NAMESPACE],
      [RELEASE, RELEASE.replace('    await this.#queue', '    const purge = fsp.rm\n    void purge\n    await this.#queue')],
    ])
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${moduleRelative}:${lineOf(mutated, 'const purge = fsp.rm')}`)
    expect(result.output).toContain('is taken out of its module')
  })

  it('refuses a permission read an exception can swallow', async () => {
    const mutated = await replace(STEP_OPEN, `  async #step<T>(owner: MemoryFileOwner, start: () => Promise<T>): Promise<T> {
    try { this.#fence(owner) } catch { /* swallowed */ }
    const value = await start()`)
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${moduleRelative}:${lineOf(mutated, 'const value = await start()')}`)
    expect(result.output).toContain('reads permission before it starts the effect')
  })

  it('refuses a step nobody waits for', async () => {
    const mutated = await replace(STEP_WRITE, STEP_WRITE.replace('await', 'void'))
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${moduleRelative}:${lineOf(mutated, 'void this.#step')}`)
    expect(result.output).toContain('a step is awaited or returned')
  })

  it('refuses a step result held in a variable instead of awaited', async () => {
    const mutated = await replace(
      '      const copyTarget = await this.#step(owner, () => this.#fs.resolve(copyPath))',
      `      const pending = this.#step(owner, () => this.#fs.resolve(copyPath))
      const copyTarget = await pending`)
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${moduleRelative}:${lineOf(mutated, 'const pending = this.#step')}`)
    expect(result.output).toContain('a step is awaited or returned')
  })

  it('refuses a return above the first permission read', async () => {
    const mutated = await replace(STEP_BODY, STEP_BODY.replace('    this.#fence(owner)\n    const value',
      '    if (start === undefined) return undefined as T\n    this.#fence(owner)\n    const value'))
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${moduleRelative}:${lineOf(mutated, 'if (start === undefined)')}`)
    expect(result.output).toContain('no path may skip a permission read')
  })

  it('refuses a step body that is not the four straight statements', async () => {
    const mutated = await replace(STEP_CLOSE, `    const value = await start()
    this.#fence(owner)
    const copy = value
    return copy`)
    const result = await check()
    expect(result.code).toBe(1)
    // The count is reported on the body, so pin the file and line through the pattern rather than a marker.
    expect(result.output).toMatch(new RegExp(`${moduleRelative}:\\d+ a step body is exactly four statements`))
    expect(mutated).toContain('const copy = value')
  })

  it('refuses a module that declares no step at all', async () => {
    await replace(STEP_BODY, STEP_BODY.replace('#step', '#noStep'))
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain('declares no #step')
  })

  it('refuses a module that does not parse', async () => {
    await source(`${delivered.replace('      return { copyRef, filePath, copyPath, baseRevision: read.revision }',
      '      return { copyRef, filePath, copyPath, baseRevision: read.revision ')}`)
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain('does not parse')
    expect(result.output).toContain(moduleRelative)
  })

  it('refuses a local syntax error that leaves the tree shape intact', async () => {
    await replace("baseRevision.kind === 'present'", "baseRevision.kind ==== 'present'")
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain('does not parse')
    expect(result.output).toMatch(new RegExp(`${moduleRelative}:\\d+`))
  })

  it('fails on a root that cannot be read', async () => {
    const result = await check(join(root, 'missing'))
    expect(result.code).not.toBe(0)
    expect(result.output).toContain('cannot read')
  })

  it('accepts the delivered memory tree and names how many modules it scanned beside the frozen one', async () => {
    await deliverPluginTree()
    const result = await check()
    expect(result.code).toBe(0)
    expect(result.output).toContain(`the other 3 module(s) under ${join('packages', 'agent-team', 'src', 'memory')}`)
  })

  it('refuses a FileSystem effect a module beside the frozen one starts for itself', async () => {
    await deliverPluginTree()
    const anchor = '  #fsNow(): FileSystem {'
    const runtime = await deliveredPlugin('runtime.ts')
    expect(runtime.split(anchor)).toHaveLength(2)
    const mutated = runtime.replace(anchor, `  async probe(): Promise<string> {
    return await this.#fs.readText(undefined)
  }

${anchor}`)
    await plugin('runtime.ts', mutated)
    const line = lineOf(mutated, 'await this.#fs.readText(undefined)')
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${pluginRelative('runtime.ts')}:${line}`)
    expect(result.output).toContain("'readText' is started outside the frozen module")
  })

  it('refuses the FileSystem handle a module beside the frozen one already takes from its context', async () => {
    await deliverPluginTree()
    const anchor = '  #fsNow(): FileSystem {'
    const runtime = await deliveredPlugin('runtime.ts')
    expect(runtime.split(anchor)).toHaveLength(2)
    const mutated = runtime.replace(anchor, `  async probe(): Promise<string | undefined> {
    const handle = this.#ctx?.get('fs') as FileSystem | undefined
    return await handle?.readText(undefined)
  }

${anchor}`)
    await plugin('runtime.ts', mutated)
    const line = lineOf(mutated, 'await handle?.readText(undefined)')
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${pluginRelative('runtime.ts')}:${line}`)
    expect(result.output).toContain("'readText' is started outside the frozen module")
  })

  it('refuses the FileSystem handle the plugin helper hands out', async () => {
    await deliverPluginTree()
    const anchor = '  #fsNow(): FileSystem {'
    const runtime = await deliveredPlugin('runtime.ts')
    expect(runtime.split(anchor)).toHaveLength(2)
    const mutated = runtime.replace(anchor, `  async probe(): Promise<string> {
    const handle = this.#fsNow()
    return await handle.readText(undefined)
  }

${anchor}`)
    await plugin('runtime.ts', mutated)
    const line = lineOf(mutated, 'await handle.readText(undefined)')
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${pluginRelative('runtime.ts')}:${line}`)
    expect(result.output).toContain("'readText' is started outside the frozen module")
  })

  it('refuses an effect started on the FileSystem handle a module beside the frozen one asks for inline', async () => {
    await deliverPluginTree()
    const anchor = '  #fsNow(): FileSystem {'
    const runtime = await deliveredPlugin('runtime.ts')
    expect(runtime.split(anchor)).toHaveLength(2)
    const mutated = runtime.replace(anchor, `  async probe(): Promise<string> {
    return await this.#fsNow().readText('probe-a', undefined)
  }

${anchor}`)
    await plugin('runtime.ts', mutated)
    const line = lineOf(mutated, "await this.#fsNow().readText('probe-a'")
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${pluginRelative('runtime.ts')}:${line}`)
    expect(result.output).toContain("'readText' is started outside the frozen module")
  })

  it('refuses a FileSystem field a module beside the frozen one copies into a local first', async () => {
    await deliverPluginTree()
    const anchor = '  #fsNow(): FileSystem {'
    const runtime = await deliveredPlugin('runtime.ts')
    expect(runtime.split(anchor)).toHaveLength(2)
    const mutated = runtime.replace(anchor, `  async probe(): Promise<string> {
    const handle = this.#fs
    return await handle.readText(undefined)
  }

${anchor}`)
    await plugin('runtime.ts', mutated)
    const line = lineOf(mutated, 'await handle.readText(undefined)')
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${pluginRelative('runtime.ts')}:${line}`)
    expect(result.output).toContain("'readText' is started outside the frozen module")
  })

  it('refuses a FileSystem method a module beside the frozen one destructures out of a handle', async () => {
    await deliverPluginTree()
    const anchor = '  #fsNow(): FileSystem {'
    const runtime = await deliveredPlugin('runtime.ts')
    expect(runtime.split(anchor)).toHaveLength(2)
    const mutated = runtime.replace(anchor, `  async probe(): Promise<string> {
    const { readText } = this.#fsNow()
    return await readText(undefined)
  }

${anchor}`)
    await plugin('runtime.ts', mutated)
    const line = lineOf(mutated, 'await readText(undefined)')
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${pluginRelative('runtime.ts')}:${line}`)
    expect(result.output).toContain("'readText' is started outside the frozen module")
  })

  it('refuses a destructured FileSystem method that is renamed on the way out', async () => {
    await deliverPluginTree()
    const anchor = '  #fsNow(): FileSystem {'
    const runtime = await deliveredPlugin('runtime.ts')
    expect(runtime.split(anchor)).toHaveLength(2)
    const mutated = runtime.replace(anchor, `  async probe(): Promise<string> {
    const { readText: r } = this.#fsNow()
    return await r(undefined)
  }

${anchor}`)
    await plugin('runtime.ts', mutated)
    const line = lineOf(mutated, 'await r(undefined)')
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${pluginRelative('runtime.ts')}:${line}`)
    expect(result.output).toContain("'r' is started outside the frozen module")
  })

  it('refuses a FileSystem method a module beside the frozen one holds instead of calling', async () => {
    await deliverPluginTree()
    const anchor = '  #fsNow(): FileSystem {'
    const runtime = await deliveredPlugin('runtime.ts')
    expect(runtime.split(anchor)).toHaveLength(2)
    const mutated = runtime.replace(anchor, `  probe(): unknown {
    const handle = this.#fsNow()
    const purge = handle.readText
    return purge
  }

${anchor}`)
    await plugin('runtime.ts', mutated)
    const line = lineOf(mutated, 'const purge = handle.readText')
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${pluginRelative('runtime.ts')}:${line}`)
    expect(result.output).toContain("'readText' is taken out of its FileSystem")
  })

  it('refuses a module beside the frozen one that imports node:fs/promises for itself', async () => {
    await plugin('index.ts', `import * as fsp from 'node:fs/promises'

export const probe = () => fsp.rm('/tmp/x')
`)
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${pluginRelative('index.ts')}:3`)
    expect(result.output).toContain("'rm' is started outside the frozen module")
  })

  it('refuses a module beside the frozen one that imports one effect from node:fs/promises', async () => {
    await plugin('index.ts', `import { rm } from 'node:fs/promises'

export const probe = (path: string) => rm(path)
`)
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${pluginRelative('index.ts')}:3`)
    expect(result.output).toContain("'rm' is started outside the frozen module")
  })

  it('still refuses a raw effect in the frozen module when the plugin tree is beside it', async () => {
    await deliverPluginTree()
    const mutated = await replace(STEP_READ, '        : await this.#fs.readText(target, owner.signal)')
    const line = lineOf(mutated, 'await this.#fs.readText(target, owner.signal)')
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`${moduleRelative}:${line}`)
    expect(result.output).toContain("'readText' starts outside a step")
  })

  it('fails on a module beside the frozen one that does not parse', async () => {
    await plugin('broken.ts', 'export const x = (\n')
    const result = await check()
    expect(result.code).toBe(1)
    expect(result.output).toContain('does not parse')
    expect(result.output).toContain(pluginRelative('broken.ts'))
  })

  it('fails on a memory tree that holds no frozen module', async () => {
    await rm(join(root, modulePath))
    await deliverPluginTree()
    const result = await check()
    expect(result.code).not.toBe(0)
    expect(result.output).toContain('cannot read')
  })
})
