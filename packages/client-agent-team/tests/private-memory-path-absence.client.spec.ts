import { describe, expect, it } from 'vitest'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The client documentation claims the client never assembles a private-memory path: it holds neither
 * `privateMemoryPath` nor any portion of the Host home, because the Host answers relative paths. That
 * claim is only worth making if something reds when a later change types one of those names — a
 * sentence that no test measures is the same shape as a comment that no test enforces.
 *
 * The positive control below keeps the sweep honest: a moved or renamed source tree would otherwise
 * collect nothing and pass vacuously.
 */
const SOURCE_ROOT = fileURLToPath(new URL('../src', import.meta.url))
const BANNED = ['privateMemoryPath', 'DSH_HOME', 'agents/members'] as const

async function collectFiles(directory: string): Promise<readonly string[]> {
  const found: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'lib') continue
      found.push(...await collectFiles(path))
    } else if (/\.(?:ts|tsx)$/.test(entry.name)) {
      found.push(path)
    }
  }
  return found
}

describe('the client never assembles a private-memory path', () => {
  it('names none of the Host-owned path fragments in any client source file', async () => {
    const files = await collectFiles(SOURCE_ROOT)
    expect(files.length, 'the sweep reached the client source tree').toBeGreaterThan(50)

    const offenders: string[] = []
    for (const file of files) {
      const text = await readFile(file, 'utf8')
      for (const banned of BANNED) {
        if (text.includes(banned)) offenders.push(`${banned} in ${file.slice(SOURCE_ROOT.length + 1)}`)
      }
    }
    expect(offenders).toEqual([])
  })
})
