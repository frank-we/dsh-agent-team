import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * The ruler guards `scripts/**`, which `tsc` cannot see, and nothing guarded the ruler: it was only
 * ever run against this repository, and this repository contains no read that per-line matching
 * would miss, so reverting the scan to per-line left every gate green. These cases drive the real
 * checker through its CLI against a generated fixture, because the property under test is what the
 * scan can see: a file whose bytes hold no contiguous `member.sessionId` must still be reported.
 */
const run = promisify(execFile)
const script = fileURLToPath(new URL('../../../scripts/check-member-session-id-reads.mjs', import.meta.url))
const SCOPES = ['packages/agent-team/src', 'packages/client-agent-team/src', 'packages/tool-agent-team/src', 'scripts']
const BASE = 'packages/agent-team/src/base.ts'
const CROSS_LINE = 'packages/agent-team/src/k11.ts'
const SINGLE_LINE_READ = 'const base = roster.member.sessionId\n'
const CROSS_LINE_READ = 'const k11 = status.member\n  .sessionId\n'
const DEFINITIONS = 'export const rosterAddressKey = 1\nexport const rosterSessionKey = 2\n'

let root: string

const build = async (directory: string): Promise<void> => {
  for (const scope of SCOPES) await mkdir(join(directory, scope), { recursive: true })
  await mkdir(join(directory, 'packages/client-agent-team/src/client'), { recursive: true })
  await writeFile(join(directory, 'packages/client-agent-team/src/client/refs.ts'), DEFINITIONS)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'session-reads-'))
  await build(root)
  await writeFile(join(root, BASE), SINGLE_LINE_READ)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const check = async (at: string, expectation?: string): Promise<{ code: number; output: string }> => {
  const argv = [script, '--root', at]
  if (expectation !== undefined) argv.push('--expect', expectation)
  try {
    const { stdout } = await run(process.execPath, argv)
    return { code: 0, output: stdout }
  } catch (error) {
    const failure = error as { code?: number; stderr?: string; stdout?: string }
    return { code: failure.code ?? -1, output: `${failure.stderr ?? ''}${failure.stdout ?? ''}` }
  }
}

describe('member.sessionId read ruler', () => {
  it('reports a read that only a whole-file scan can see', async () => {
    await writeFile(join(root, CROSS_LINE), CROSS_LINE_READ)
    const result = await check(root, `${BASE}=1/0@1`)
    expect(result.code).not.toBe(0)
    expect(result.output).toContain(`${CROSS_LINE}: expected no read, measured 1/0@1`)
    expect(result.output).not.toContain('scope directory missing')
    expect(result.output).not.toContain('zero occurrences')
  })

  it('builds a fixture whose text holds no contiguous read', async () => {
    await writeFile(join(root, CROSS_LINE), CROSS_LINE_READ)
    const text = await readFile(join(root, CROSS_LINE), 'utf8')
    expect(text).toContain('member')
    expect(text).toContain('.sessionId')
    expect(text.includes('member.sessionId')).toBe(false)
    const result = await check(root, `${BASE}=1/0@1`)
    expect(result.output).toContain('reads: 2 occurrence(s) in 2 file(s)')
  })

  it('passes when every read sits on one line', async () => {
    const result = await check(root, `${BASE}=1/0@1`)
    expect(result.code).toBe(0)
    expect(result.output).toContain('expected per file: matched (1 file(s), 1 occurrence(s)')
  })

  it('separates the other reasons this checker exits non-zero', async () => {
    const empty = join(root, 'empty')
    await mkdir(empty)
    const withoutScopes = await check(empty)
    expect(withoutScopes.code).not.toBe(0)
    expect(withoutScopes.output).toContain('scope directory missing')

    const readless = join(root, 'readless')
    await build(readless)
    const withoutReads = await check(readless)
    expect(withoutReads.code).not.toBe(0)
    expect(withoutReads.output).toContain('zero occurrences')
  })
})
