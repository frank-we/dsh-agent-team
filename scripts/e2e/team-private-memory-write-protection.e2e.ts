import { afterAll, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SessionId } from '@deepseek-ai/dsh-session'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-working-directory'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { HOME, STAGED_BUNDLE, installLocalBundle, launchWebScaffold } from './__external-agent-team-support.ts'
import type { WebScaffold } from './__external-agent-team-support.ts'

const SUBMISSION_TOOL = 'd02_fixture_publish'

interface Rules {
  readonly canonicalRoot: string
  readonly currentDirectory: () => string
  readonly shellHome: string
  readonly submissionTool: string
}

interface ProtectionModule {
  readonly installPrivateMemoryWriteProtection: (agent: Agent, rules: Rules) => () => void
}

interface World {
  readonly scaffold: WebScaffold
  readonly canonicalRoot: string
  readonly memoryPath: string
  readonly notePath: string
  readonly workspaceTwin: string
  readonly ordinaryPath: string
  readonly agents: readonly AgentHandle[]
  readonly module: ProtectionModule
  readonly body: () => number
  disposeHooks: () => void
  disposePreset: () => void
}

async function bytes(path: string): Promise<string> {
  return await readFile(path, 'utf8')
}

async function installedWorld(): Promise<World> {
  await installLocalBundle()
  const scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] } })
  const canonicalRoot = await realpath(await mkdtemp(join(tmpdir(), 'pmp-canonical-')))
  await mkdir(join(canonicalRoot, 'notes'), { recursive: true })
  const memoryPath = join(canonicalRoot, 'memory.md')
  const notePath = join(canonicalRoot, 'notes/probe.md')
  await writeFile(memoryPath, '# canonical index\nPMP_OLD\n')
  await writeFile(notePath, '# canonical note\nPMP_OLD\n')
  const ordinaryPath = join(scaffold.workspaceCwd, 'pmp-ordinary.txt')
  await writeFile(ordinaryPath, 'ordinary\n')
  const module = await import(pathToFileURL(join(STAGED_BUNDLE, 'packages/agent-team/lib/private-memory-write-protection.js')).href) as ProtectionModule
  const selection = scaffold.ctx.agentDefaultModel.currentSelection()
  const preset = await scaffold.ctx.agentPresets.resolve()
  const presetScope = await scaffold.ctx.agentPresets.acquireScope(preset.id)
  const handles: AgentHandle[] = []
  for (const id of ['pmp-agent-a', 'pmp-agent-b', 'pmp-agent-ordinary']) {
    handles.push(await scaffold.ctx.agents.create({
      sessionId: SessionId(id),
      meta: { cwd: scaffold.workspaceCwd, agentPreset: preset.id },
      agentOptions: selection,
      setup: async (agentCtx) => { await scaffold.ctx.agentPresets.mount(agentCtx, preset.id) },
    }))
  }
  let body = 0
  const disposers: Array<() => void> = []
  disposers.push(handles[0]!.agent.ctx.on('tools/execute', async (_exec, next) => { body += 1; return await next() }))
  return {
    scaffold, canonicalRoot, memoryPath, notePath, workspaceTwin: join(scaffold.workspaceCwd, 'memory.md'), ordinaryPath,
    agents: handles, module, body: () => body,
    disposeHooks: () => { for (const dispose of disposers) dispose() },
    disposePreset: () => { void presetScope[Symbol.asyncDispose]() },
  }
}

let world: World | undefined

afterAll(async () => {
  world?.disposeHooks()
  for (const handle of world?.agents ?? []) await handle.dispose()
  await world?.scaffold.close()
  world?.disposePreset()
  if (world !== undefined) await rm(world.canonicalRoot, { recursive: true, force: true })
  world = undefined
})

it('installs the private memory protection module over the real assembly and holds R1-R5', async () => {
  const installed = await installedWorld()
  world = installed
  const { scaffold, canonicalRoot, memoryPath, notePath, workspaceTwin, ordinaryPath, agents, module } = installed
  const [agentA, agentB] = agents as [AgentHandle, AgentHandle, AgentHandle]
  const callId = () => ToolCallId(`pmp-${String(installed.body())}-${Math.random().toString(36).slice(2)}`)
  const exec = async (agent: Agent, name: string, args: Record<string, unknown>) => await scaffold.ctx.tools.execute({
    agent, name, arguments: args, callId: callId(), signal: new AbortController().signal,
  })
  const readCanonical = async () => {
    const target = await scaffold.ctx.fs.resolve(memoryPath)
    const info = await scaffold.ctx.fs.stat(target)
    return { bytes: await bytes(memoryPath), version: String(info?.version) }
  }
  const readFirst = async (agent: Agent, path: string) => { await exec(agent, 'read', { file_path: path }) }
  const rules = (overrides: Partial<Rules> = {}): Rules => ({
    canonicalRoot,
    currentDirectory: () => scaffold.ctx.workingDirectory.get(agentA.agent.session),
    shellHome: homedir(),
    submissionTool: SUBMISSION_TOOL,
    ...overrides,
  })
  const denies = (result: { readonly isError?: boolean; readonly content?: unknown }): boolean =>
    result.isError === true && JSON.stringify(result.content).includes(SUBMISSION_TOOL)

  const stopA = module.installPrivateMemoryWriteProtection(agentA.agent, rules())
  const before = await readCanonical()

  const bodyStart = installed.body()
  const rejected = await exec(agentA.agent, 'write', { file_path: memoryPath, content: 'must not land' })
  console.log('PROBE_PMP_R1_DENIED', JSON.stringify({ isError: rejected.isError, wasGuard: denies(rejected), bytes: await readCanonical(), bodyDelta: installed.body() - bodyStart }))
  expect(rejected.isError).toBe(true)
  expect(JSON.stringify(rejected.content)).toContain(SUBMISSION_TOOL)
  expect(await readCanonical()).toEqual(before)
  expect(installed.body()).toBe(bodyStart)

  const allowFirst = agentA.agent.ctx.on('tools/pre-execute', async (): Promise<{ kind: 'allow' }> => ({ kind: 'allow' }), { prepend: true })
  const guardStart = installed.body()
  const guarded = await exec(agentA.agent, 'write', { file_path: memoryPath, content: 'still must not land' })
  allowFirst()
  console.log('PROBE_PMP_R1_GUARD_ONLY', JSON.stringify({ isError: guarded.isError, wasGuard: denies(guarded), unchanged: JSON.stringify(await readCanonical()) === JSON.stringify(before), bodyDelta: installed.body() - guardStart }))
  expect(guarded.isError).toBe(true)
  expect(JSON.stringify(guarded.content)).toContain(SUBMISSION_TOOL)
  expect(await readCanonical()).toEqual(before)
  expect(installed.body()).toBe(guardStart)

  const entries: Array<{ label: string; name: string; command: (path: string) => Record<string, unknown> }> = [
    { label: 'write', name: 'write', command: path => ({ file_path: path, content: 'direct\n' }) },
    { label: 'edit', name: 'edit', command: path => ({ file_path: path, old_string: 'PMP_OLD', new_string: 'PMP_NEW' }) },
    { label: 'redirect', name: 'bash', command: path => ({ description: 'redirect', command: `printf 'redirect\n' > ${path}` }) },
    { label: 'tee', name: 'bash', command: path => ({ description: 'tee', command: `printf 'tee\n' | tee ${path}` }) },
    { label: 'sed', name: 'bash', command: path => ({ description: 'sed', command: `sed -i '' 's/PMP_OLD/PMP_NEW/' ${path}` }) },
  ]
  for (const sample of [memoryPath, notePath]) {
    const sampleBefore = await readCanonicalSample(scaffold, sample)
    for (const entry of entries) {
      const start = installed.body()
      const result = await exec(agentA.agent, entry.name, entry.command(sample))
      console.log('PROBE_PMP_R2_DENIED', JSON.stringify({ entry: entry.label, sample: sample.slice(canonicalRoot.length), isError: result.isError, wasGuard: denies(result), unchanged: (await bytes(sample)) === sampleBefore.bytes, bodyDelta: installed.body() - start }))
      expect(denies(result)).toBe(true)
      expect(await bytes(sample)).toBe(sampleBefore.bytes)
      expect(installed.body()).toBe(start)
    }
  }

  const ordinaryControl = join(scaffold.workspaceCwd, 'pmp-ordinary-control.txt')
  const ordinaryExpected: Record<string, string> = { write: 'direct\n', edit: 'PMP_NEW\n', redirect: 'redirect\n', tee: 'tee\n', sed: 'PMP_NEW\n' }
  await writeFile(ordinaryControl, 'PMP_OLD\n')
  for (const entry of entries) {
    if (entry.name !== 'bash') await readFirst(agentA.agent, ordinaryControl)
    const result = await exec(agentA.agent, entry.name, entry.command(ordinaryControl))
    const written = await bytes(ordinaryControl)
    console.log('PROBE_PMP_R2_ORDINARY', JSON.stringify({ entry: entry.label, isError: result.isError, bytes: written }))
    expect(result.isError).not.toBe(true)
    expect(written).toBe(ordinaryExpected[entry.label])
    await writeFile(ordinaryControl, 'PMP_OLD\n')
  }

  await scaffold.ctx.workingDirectory.set(agentA.agent, canonicalRoot)
  const headerCwd = agentA.agent.session.header.cwd
  await writeFile(workspaceTwin, 'twin\n')
  await readFirst(agentA.agent, memoryPath)
  const relative = await exec(agentA.agent, 'write', { file_path: 'memory.md', content: 'relative\n' })
  console.log('PROBE_PMP_R3_CURRENT', JSON.stringify({ headerCwd, current: scaffold.ctx.workingDirectory.get(agentA.agent.session), isError: relative.isError, wasGuard: denies(relative), twin: await bytes(workspaceTwin) }))
  expect(headerCwd).not.toBe(canonicalRoot)
  expect(denies(relative)).toBe(true)
  expect(await bytes(workspaceTwin)).toBe('twin\n')
  const workdirWrite = await exec(agentA.agent, 'bash', { description: 'workdir', command: 'printf workdir > notes/probe.md', workdir: canonicalRoot })
  const parentWrite = await exec(agentA.agent, 'bash', { description: 'parent', command: `printf parent > ${join(canonicalRoot, 'notes')}/../memory.md` })
  console.log('PROBE_PMP_R3_WORKDIR', JSON.stringify({ workdir: denies(workdirWrite), parent: denies(parentWrite) }))
  expect(denies(workdirWrite)).toBe(true)
  expect(denies(parentWrite)).toBe(true)
  const quotedTilde = await exec(agentA.agent, 'bash', { description: 'quoted tilde', command: 'printf x > "~/pmp-quoted.txt"' })
  const variableTarget = await exec(agentA.agent, 'bash', { description: 'variable target', command: 'printf x > $PMP_UNSET_TARGET' })
  console.log('PROBE_PMP_R3_QUOTED_VAR', JSON.stringify({ quotedTildeGuard: denies(quotedTilde), variableGuard: denies(variableTarget) }))
  expect(denies(quotedTilde)).toBe(false)
  expect(denies(variableTarget)).toBe(false)

  const noteDir = join(canonicalRoot, 'notes')
  const printTee = await exec(agentA.agent, 'bash', { description: 'print tee data', command: `printf '%s\\n' 'tee' '${memoryPath}'` })
  const printSed = await exec(agentA.agent, 'bash', { description: 'print sed data', command: `printf '%s\\n' 'sed' '-i' '${memoryPath}'` })
  const realTee = await exec(agentA.agent, 'bash', { description: 'real tee', command: `printf 'x\\n' | tee ${memoryPath}` })
  console.log('PROBE_PMP_R3_PRINT_DATA', JSON.stringify({ printTeeGuard: denies(printTee), printSedGuard: denies(printSed), realTeeGuard: denies(realTee) }))
  expect(denies(printTee)).toBe(false)
  expect(denies(printSed)).toBe(false)
  expect(denies(realTee)).toBe(true)

  const dollarLiteral = await exec(agentA.agent, 'write', { file_path: `${noteDir}/$literal.md`, content: 'x' })
  const backtickLiteral = await exec(agentA.agent, 'edit', { file_path: `${noteDir}/\`literal\`.md`, old_string: 'a', new_string: 'b' })
  const shellVariable = await exec(agentA.agent, 'bash', { description: 'shell variable', command: 'printf x > $PMP_UNSET' })
  console.log('PROBE_PMP_R3_STRUCTURED_LITERAL', JSON.stringify({ dollarGuard: denies(dollarLiteral), backtickGuard: denies(backtickLiteral), shellVariableGuard: denies(shellVariable) }))
  expect(denies(dollarLiteral)).toBe(true)
  expect(denies(backtickLiteral)).toBe(true)
  expect(denies(shellVariable)).toBe(false)

  await scaffold.ctx.workingDirectory.set(agentA.agent, scaffold.workspaceCwd)

  stopA()
  const headerMutant = module.installPrivateMemoryWriteProtection(agentA.agent, rules({ currentDirectory: () => agentA.agent.session.header.cwd }))
  await scaffold.ctx.workingDirectory.set(agentA.agent, canonicalRoot)
  await readFirst(agentA.agent, workspaceTwin)
  const mutated = await exec(agentA.agent, 'write', { file_path: 'memory.md', content: 'mutant\n' })
  headerMutant()
  console.log('PROBE_PMP_R3_HEADER_SOURCE', JSON.stringify({ isError: mutated.isError, wasGuard: denies(mutated), twin: await bytes(workspaceTwin), canonical: await bytes(memoryPath) }))
  expect(denies(mutated)).toBe(false)
  expect(await bytes(memoryPath)).toBe('mutant\n')
  await writeFile(memoryPath, before.bytes)
  await writeFile(workspaceTwin, 'twin\n')
  await scaffold.ctx.workingDirectory.set(agentA.agent, scaffold.workspaceCwd)

  const stopAgain = module.installPrivateMemoryWriteProtection(agentA.agent, rules())
  await readFirst(agentB.agent, memoryPath)
  const scopeless = await exec(agentB.agent, 'write', { file_path: memoryPath, content: 'scopeless\n' })
  console.log('PROBE_PMP_R4_OTHER_AGENT', JSON.stringify({ isError: scopeless.isError, bytes: await bytes(memoryPath) }))
  expect(scopeless.isError).not.toBe(true)
  expect(await bytes(memoryPath)).toBe('scopeless\n')
  await writeFile(memoryPath, before.bytes)

  stopAgain()
  await readFirst(agentA.agent, memoryPath)
  const afterStop = await exec(agentA.agent, 'write', { file_path: memoryPath, content: 'after stop\n' })
  console.log('PROBE_PMP_R4_AFTER_STOP', JSON.stringify({ isError: afterStop.isError, bytes: await bytes(memoryPath), body: installed.body() }))
  expect(afterStop.isError).not.toBe(true)
  expect(await bytes(memoryPath)).toBe('after stop\n')
  await writeFile(memoryPath, before.bytes)

  const stopFirst = module.installPrivateMemoryWriteProtection(agentA.agent, rules())
  const stopSecond = module.installPrivateMemoryWriteProtection(agentB.agent, rules())
  stopFirst()
  const bStillDenied = await exec(agentB.agent, 'write', { file_path: memoryPath, content: 'b denied\n' })
  const aReleased = await exec(agentA.agent, 'write', { file_path: memoryPath, content: 'a released\n' })
  console.log('PROBE_PMP_R4_TWO_REGISTRATIONS', JSON.stringify({ bWasGuard: denies(bStillDenied), aWasGuard: denies(aReleased), bytes: await bytes(memoryPath) }))
  expect(denies(bStillDenied)).toBe(true)
  expect(denies(aReleased)).toBe(false)
  await writeFile(memoryPath, before.bytes)
  stopSecond()

  const submissionRegistered = scaffold.ctx.tools.get(SUBMISSION_TOOL, agentA.agent)
  console.log('PROBE_PMP_R5_NO_TOOL', JSON.stringify({ submissionRegistered: submissionRegistered !== undefined }))
  expect(submissionRegistered).toBeUndefined()
}, 240_000)

async function readCanonicalSample(scaffold: WebScaffold, sample: string): Promise<{ readonly bytes: string; readonly version: string }> {
  const info = await scaffold.ctx.fs.stat(await scaffold.ctx.fs.resolve(sample))
  return { bytes: await readFile(sample, 'utf8'), version: String(info?.version) }
}
