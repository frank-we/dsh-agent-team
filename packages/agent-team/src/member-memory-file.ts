import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { MEMBER_MEMORY_TOP_LEVEL } from './member-memory-tree.ts'

export const MEMBER_MEMORY_FILE_LIMIT = 262_144

const CREDENTIAL_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore'] as const
const CREDENTIAL_WORDS = /secret|credential|token|password|apikey|access-key/i

export type MemberMemoryFileRejection =
  | 'path'
  | 'directory'
  | 'symlink'
  | 'hard-link'
  | 'credential'
  | 'encoding'
  | 'missing'
  | 'unreadable'

export type MemberMemoryFileOutcome =
  | { readonly kind: 'found'; readonly text: string; readonly truncated: boolean; readonly byteSize: number }
  | { readonly kind: 'rejected'; readonly reason: MemberMemoryFileRejection }

function segmentsOf(path: string): readonly string[] | undefined {
  if (path === '' || path.startsWith('/') || path.includes('\\')) return undefined
  const parts = path.split('/')
  return parts.every(part => part !== '' && part !== '.' && part !== '..') ? parts : undefined
}

function isCredential(name: string): boolean {
  const lower = name.toLowerCase()
  if (lower.startsWith('.env')) return true
  if ((CREDENTIAL_EXTENSIONS as readonly string[]).includes(extname(lower))) return true
  return CREDENTIAL_WORDS.test(lower)
}

export async function readMemberMemoryFile(root: string, path: string): Promise<MemberMemoryFileOutcome> {
  const segments = segmentsOf(path)
  if (segments === undefined || !(MEMBER_MEMORY_TOP_LEVEL as readonly string[]).includes(segments[0]!)) {
    return { kind: 'rejected', reason: 'path' }
  }
  if (isCredential(segments[segments.length - 1]!)) return { kind: 'rejected', reason: 'credential' }

  let current = root
  for (const [index, segment] of segments.entries()) {
    current = join(current, segment)
    const stat = await lstat(current).catch(() => undefined)
    if (stat === undefined) return { kind: 'rejected', reason: 'missing' }
    if (stat.isSymbolicLink()) return { kind: 'rejected', reason: 'symlink' }
    const last = index === segments.length - 1
    if (!last && !stat.isDirectory()) return { kind: 'rejected', reason: 'missing' }
    if (last && stat.isDirectory()) return { kind: 'rejected', reason: 'directory' }
    if (last && !stat.isFile()) return { kind: 'rejected', reason: 'unreadable' }
    if (last && stat.nlink > 1) return { kind: 'rejected', reason: 'hard-link' }
  }

  const handle = await open(current, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => undefined)
  if (handle === undefined) return { kind: 'rejected', reason: 'unreadable' }
  try {
    const stat = await handle.stat()
    const take = Math.min(stat.size, MEMBER_MEMORY_FILE_LIMIT)
    const buffer = Buffer.alloc(take)
    const { bytesRead } = await handle.read(buffer, 0, take, 0)
    const body = buffer.subarray(0, bytesRead)
    if (body.includes(0)) return { kind: 'rejected', reason: 'encoding' }
    const truncated = stat.size > MEMBER_MEMORY_FILE_LIMIT
    const decode = (bytes: Buffer): string | undefined => {
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      } catch {
        return undefined
      }
    }
    let text = decode(body)
    if (text === undefined && truncated) {
      for (let back = 1; back <= 3 && text === undefined; back += 1) text = decode(body.subarray(0, body.byteLength - back))
    }
    if (text === undefined) return { kind: 'rejected', reason: 'encoding' }
    return { kind: 'found', text, truncated, byteSize: stat.size }
  } catch {
    return { kind: 'rejected', reason: 'unreadable' }
  } finally {
    await handle.close()
  }
}
