// Direct-dependency lock drift guard (#230; authoritative text: issues/54 §3).
//
// Scope of this格: every dependency this repository declares for itself must have a root-importer
// entry in pnpm-lock.yaml carrying the same specifier. It is NOT a proof of the transitive closure
// (L3) and it does NOT run an install (L2) — a green here cannot stand in for either.
//
// One test case per declared dependency on purpose: the consumer needs to see "which格 is red",
// not "the loop failed once". The denominator is the manifest itself, so an empty denominator
// cannot quietly pass — vitest refuses a file with no tests, and a missing importer fails every格
// with its own name in the message.
//
// peerDependencies stay out of the denominator: autoInstallPeers is false, so a peer declaration
// is not a root install obligation.
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { parse } from 'yaml'

const root = resolve(import.meta.dirname, '../../..')
const sections = ['dependencies', 'devDependencies', 'optionalDependencies'] as const

const manifest = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8')) as Record<
  string,
  Record<string, string> | undefined
>
const lock = parse(await readFile(resolve(root, 'pnpm-lock.yaml'), 'utf8')) as {
  importers: Record<string, Record<string, Record<string, { specifier: string }> | undefined>>
}
const importer = lock.importers['.']

const declared = sections.flatMap(section =>
  Object.entries(manifest[section] ?? {}).map(([name, specifier]) => ({ section, name, specifier })))

it.each(declared.map(entry => [entry.section, entry.name, entry.specifier] as const))(
  '%s.%s is locked at %s',
  (section, name, specifier) => {
    expect(importer?.[section]?.[name]?.specifier, `${section}.${name} is locked at the declared range`)
      .toBe(specifier)
  })
