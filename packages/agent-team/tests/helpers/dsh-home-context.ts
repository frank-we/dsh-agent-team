import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dshHomeStorage = new AsyncLocalStorage<{ readonly value: string | undefined; readonly cleanups: Array<() => Promise<void>> }>()
let installed = false

/** Install a context-aware DSH_HOME view for concurrent test Hosts. */
export function installDshHomeContext(): void {
  if (installed) return
  const environment = process.env
  process.env = new Proxy(environment, {
    get(target, property, receiver) {
      if (property === 'DSH_HOME') {
        const scoped = dshHomeStorage.getStore()
        if (scoped !== undefined) return scoped.value
      }
      return Reflect.get(target, property, receiver)
    },
    set(_target, property, value) {
      if (property === 'DSH_HOME') {
        const scoped = dshHomeStorage.getStore()
        if (scoped !== undefined) {
          dshHomeStorage.enterWith({ ...scoped, value: typeof value === 'string' ? value : undefined })
          return true
        }
        return Reflect.set(environment, property, value)
      }
      return Reflect.set(environment, property, value)
    },
    deleteProperty(_target, property) {
      if (property === 'DSH_HOME') {
        const scoped = dshHomeStorage.getStore()
        if (scoped !== undefined) {
          dshHomeStorage.enterWith({ ...scoped, value: undefined })
          return true
        }
        return Reflect.deleteProperty(environment, property)
      }
      return Reflect.deleteProperty(environment, property)
    },
  })
  installed = true
}

export function currentDshHomeCleanups(): Array<() => Promise<void>> | undefined {
  return dshHomeStorage.getStore()?.cleanups
}

/** Run one concurrent test with a unique DSH_HOME and remove it after teardown. */
export async function runInDshHome<T>(callback: () => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), 'dsh-agent-team-test-case-home-'))
  const cleanups: Array<() => Promise<void>> = []
  return dshHomeStorage.run({ value: home, cleanups }, async () => {
    try {
      return await callback()
    } finally {
      for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
      await rm(home, { recursive: true, force: true })
    }
  })
}
