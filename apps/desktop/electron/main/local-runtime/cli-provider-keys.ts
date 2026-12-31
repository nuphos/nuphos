// Where `nuphos agent`'s host keeps the keys of the custom providers saved for its agents. It runs
// under plain Node, often on a server with no one signed in to its desktop, so it has no OS
// credential store to use (token-store.ts): one file only this account reads, as the agents' own
// sign-ins there are.

import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { KeyStore } from './custom-provider.ts'

export function fileProviderKeys(dataDir: string): KeyStore {
  const file = path.join(dataDir, 'provider-keys.json')

  function read(): Record<string, string> {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>
    } catch (cause) {
      // Keys that are there but out of reach now are never written over.
      const { code } = cause as NodeJS.ErrnoException

      if (code && code !== 'ENOENT') throw cause

      return {}
    }
  }

  // Beside it first, so a host stopped halfway leaves the keys it had.
  function write(keys: Record<string, string>) {
    const next = `${file}.new`

    mkdirSync(dataDir, { recursive: true })
    writeFileSync(next, JSON.stringify(keys), { mode: 0o600 })
    chmodSync(next, 0o600)
    renameSync(next, file)
  }

  // Async, so a failure is a rejection, as the OS credential store's is.
  return {
    get: async (account) => read()[account] ?? null,
    set: async (account, key) => write({ ...read(), [account]: key }),
    delete: async (account) => {
      const { [account]: _removed, ...others } = read()

      write(others)
    },
  }
}
