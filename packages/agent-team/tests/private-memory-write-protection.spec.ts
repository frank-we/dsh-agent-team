import { describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { PreToolDecision } from '@deepseek-ai/dsh-tools'
import {
  installPrivateMemoryWriteProtection,
  type PrivateMemoryWriteRules,
} from '../src/private-memory-write-protection.ts'

interface Exec {
  readonly name: string
  readonly arguments: unknown
  readonly agent?: Agent
}

type Guard = (execution: Exec) => string | undefined
type PreHandler = (execution: Exec, next: () => Promise<PreToolDecision>) => Promise<PreToolDecision>

interface Stub {
  readonly agent: Agent
  readonly guards: Guard[]
  readonly pre: PreHandler[]
  readonly remove: { guard: () => void; pre: () => void }
}

function stubAgent(): Stub {
  const guards: Guard[] = []
  const pre: PreHandler[] = []
  const agent = {
    id: 'stub-agent',
    ctx: {
      on: (_event: string, handler: PreHandler) => {
        pre.push(handler)
        return () => {
          const index = pre.indexOf(handler)
          if (index >= 0) pre.splice(index, 1)
        }
      },
      tools: {
        guard: (handler: Guard) => {
          guards.push(handler)
          return () => {
            const index = guards.indexOf(handler)
            if (index >= 0) guards.splice(index, 1)
          }
        },
      },
    },
  } as unknown as Agent
  return {
    agent,
    guards,
    pre,
    remove: {
      guard: () => { guards.splice(0, guards.length) },
      pre: () => { pre.splice(0, pre.length) },
    },
  }
}

const ROOT = '/canon'
const HOME = '/home/member'

function rules(overrides: Partial<PrivateMemoryWriteRules> = {}): PrivateMemoryWriteRules {
  return {
    canonicalRoot: ROOT,
    currentDirectory: () => '/work/project',
    shellHome: HOME,
    submissionTool: 'd02_fixture_publish',
    ...overrides,
  }
}

async function decide(stub: Stub, execution: Exec): Promise<{ guard: string | undefined; pre: PreToolDecision; nextCalled: boolean }> {
  const guard = stub.guards[0]?.(execution)
  let nextCalled = false
  const handler = stub.pre[0]
  if (handler === undefined) throw new Error('pre-execute handler was not registered')
  const pre = await handler(execution, async () => { nextCalled = true; return { kind: 'allow' } })
  return { guard, pre, nextCalled }
}

function writeExec(agent: Agent, path: string): Exec {
  return { name: 'write', arguments: { file_path: path, content: 'x' }, agent }
}

function bashExec(agent: Agent, command: string, workdir?: string): Exec {
  return { name: 'bash', arguments: workdir === undefined ? { command } : { command, workdir }, agent }
}

describe('private-memory-write-protection', () => {
  it('registers exactly one pre-execute handler and one guard, and disposes both idempotently', () => {
    const stub = stubAgent()
    const stop = installPrivateMemoryWriteProtection(stub.agent, rules())
    expect(stub.pre).toHaveLength(1)
    expect(stub.guards).toHaveLength(1)
    stop()
    expect(stub.pre).toHaveLength(0)
    expect(stub.guards).toHaveLength(0)
    expect(() => { stop() }).not.toThrow()
  })

  it('denies canonical memory.md and notes descendants through both hooks, naming the submission tool', async () => {
    const stub = stubAgent()
    const stop = installPrivateMemoryWriteProtection(stub.agent, rules())
    for (const path of [`${ROOT}/memory.md`, `${ROOT}/notes/a.md`, `${ROOT}/notes/deep/b.md`]) {
      const outcome = await decide(stub, writeExec(stub.agent, path))
      expect(outcome.pre).toEqual({ kind: 'deny', reason: expect.stringContaining('d02_fixture_publish') })
      expect(outcome.nextCalled).toBe(false)
      expect(outcome.guard).toContain('d02_fixture_publish')
    }
    stop()
  })

  it('leaves notesfoo, other same-named work memory, and ordinary project files alone', async () => {
    const stub = stubAgent()
    const stop = installPrivateMemoryWriteProtection(stub.agent, rules())
    for (const path of [`${ROOT}/notesfoo/a.md`, '/other/memory.md', '/work/project/ordinary.txt']) {
      const outcome = await decide(stub, writeExec(stub.agent, path))
      expect(outcome.guard).toBeUndefined()
      expect(outcome.pre).toEqual({ kind: 'allow' })
      expect(outcome.nextCalled).toBe(true)
    }
    stop()
  })

  it('covers edit plus bash redirect, append, tee, tee -a and sed -i on both samples', async () => {
    const stub = stubAgent()
    const stop = installPrivateMemoryWriteProtection(stub.agent, rules())
    const edit = { name: 'edit', arguments: { file_path: `${ROOT}/notes/a.md`, old_string: 'a', new_string: 'b' }, agent: stub.agent }
    expect((await decide(stub, edit)).guard).toBeDefined()
    const commands = [
      `printf x > ${ROOT}/memory.md`,
      `printf x >> ${ROOT}/notes/a.md`,
      `printf x | tee ${ROOT}/memory.md`,
      `printf x | tee -a ${ROOT}/notes/a.md`,
      `sed -i '' 's/D02_OLD/D02_NEW/' ${ROOT}/memory.md`,
    ]
    for (const command of commands) {
      expect((await decide(stub, bashExec(stub.agent, command))).guard).toBeDefined()
    }
    stop()
  })

  it('denies the write form of a canonical path while the read forms of that same path pass', async () => {
    const stub = stubAgent()
    const stop = installPrivateMemoryWriteProtection(stub.agent, rules())
    const target = `${ROOT}/notes/a.md`

    // Positive control in the same cell on the same path: without it, "the read is allowed" would also
    // hold for a hook that never loaded, and the halves below would prove nothing about the form.
    const write = await decide(stub, bashExec(stub.agent, `printf x > ${target}`))
    expect(write.guard, 'the write form of the canonical path is refused by the guard').toContain('d02_fixture_publish')
    expect(write.pre.kind, 'and by pre-execute, which never reaches the next handler').toBe('deny')
    expect(write.nextCalled).toBe(false)

    // Same agent, same path, read shapes only: no target is collected, so nothing is refused. That is
    // the deny table's enumeration being narrower than "any mention of the canonical root".
    for (const command of [
      `cat ${target}`,
      `grep -n 'canon' ${target}`,
      `sed 's/canon/canonical/' ${target}`,
      `head -n 3 ${target}`,
    ]) {
      const read = await decide(stub, bashExec(stub.agent, command))
      expect(read.guard, `the read form is not a write target: ${command}`).toBeUndefined()
      expect(read.pre, `and pre-execute allows it: ${command}`).toEqual({ kind: 'allow' })
      expect(read.nextCalled, `having really called through: ${command}`).toBe(true)
    }
    stop()
  })

  it('ignores write-like text inside quoted data and abstains on unresolvable variable targets', async () => {
    const stub = stubAgent()
    const stop = installPrivateMemoryWriteProtection(stub.agent, rules())
    const harmless = [
      `printf 'sed -i s/a/b/ ${ROOT}/memory.md'`,
      `printf 'x > ${ROOT}/memory.md'`,
      `printf x > $TARGET`,
      `printf x > \`echo ${ROOT}/memory.md\``,
    ]
    for (const command of harmless) {
      expect((await decide(stub, bashExec(stub.agent, command))).guard).toBeUndefined()
    }
    stop()
  })

  it('resolves current-directory relative, per-call workdir, and parent traversal against the live directory', async () => {
    const stub = stubAgent()
    const stop = installPrivateMemoryWriteProtection(stub.agent, rules({ currentDirectory: () => ROOT }))
    expect((await decide(stub, writeExec(stub.agent, 'memory.md'))).guard).toBeDefined()
    expect((await decide(stub, bashExec(stub.agent, 'printf x > memory.md'))).guard).toBeDefined()
    expect((await decide(stub, bashExec(stub.agent, 'printf x > notes/../memory.md'))).guard).toBeDefined()
    expect((await decide(stub, bashExec(stub.agent, 'printf x > memory.md', ROOT))).guard).toBeDefined()
    stop()
  })

  it('expands an unquoted tilde against the shell home but keeps a quoted tilde literal', async () => {
    const stub = stubAgent()
    const stop = installPrivateMemoryWriteProtection(stub.agent, rules({ canonicalRoot: HOME, currentDirectory: () => '/work' }))
    expect((await decide(stub, bashExec(stub.agent, `printf x > ~/memory.md`))).guard).toBeDefined()
    expect((await decide(stub, bashExec(stub.agent, `printf x > "~/memory.md"`))).guard).toBeUndefined()
    stop()
  })

  it('judges only the installed agent and not another agent or an agent-less call', async () => {
    const stub = stubAgent()
    const other = { id: 'other' } as unknown as Agent
    const stop = installPrivateMemoryWriteProtection(stub.agent, rules())
    expect((await decide(stub, writeExec(other, `${ROOT}/memory.md`))).guard).toBeUndefined()
    expect((await decide(stub, { name: 'write', arguments: { file_path: `${ROOT}/memory.md` } })).guard).toBeUndefined()
    stop()
  })

  it('does not treat a data argument named tee or sed as a command', async () => {
    const stub = stubAgent()
    const stop = installPrivateMemoryWriteProtection(stub.agent, rules())
    for (const command of [
      `printf '%s\\n' 'tee' '${ROOT}/memory.md'`,
      `printf '%s\\n' 'sed' '-i' '${ROOT}/memory.md'`,
    ]) {
      expect((await decide(stub, bashExec(stub.agent, command))).guard).toBeUndefined()
    }
    stop()
  })

  it('resolves structured literal file paths by file-system semantics, not shell expansion', async () => {
    const stub = stubAgent()
    const stop = installPrivateMemoryWriteProtection(stub.agent, rules())
    for (const path of [`${ROOT}/notes/$literal.md`, `${ROOT}/notes/\`literal\`.md`]) {
      expect((await decide(stub, writeExec(stub.agent, path))).guard).toBeDefined()
    }
    const edit = { name: 'edit', arguments: { file_path: `${ROOT}/notes/$literal.md`, old_string: 'a', new_string: 'b' }, agent: stub.agent }
    expect((await decide(stub, edit)).guard).toBeDefined()
    expect((await decide(stub, bashExec(stub.agent, 'printf x > $TARGET'))).guard).toBeUndefined()
    stop()
  })

  it('keeps the guard load-bearing: a pre-execute allow that skips the policy cannot bypass it, and removing the guard lets the write through', async () => {
    const stub = stubAgent()
    const stop = installPrivateMemoryWriteProtection(stub.agent, rules())
    const target = writeExec(stub.agent, `${ROOT}/memory.md`)
    stub.remove.pre()
    expect(stub.guards[0]?.(target)).toContain('d02_fixture_publish')
    stub.remove.guard()
    expect(stub.guards).toHaveLength(0)
    expect(stub.guards[0]?.(target)).toBeUndefined()
    stop()
  })
})
