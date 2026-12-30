import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'

import { olderThan } from './agent-cli-version.ts'

import type { LocalAgentProvider } from './agent-cli.ts'

/** The Keychain entry Claude keeps a sign-in in, selected by its secure-storage dir. */
export function claudeKeychainService(env: NodeJS.ProcessEnv): string {
  const storageDir = env.CLAUDE_SECURESTORAGE_CONFIG_DIR ?? env.CLAUDE_CONFIG_DIR

  return `Claude Code-credentials${
    storageDir
      ? `-${createHash('sha256').update(storageDir.normalize('NFC')).digest('hex').slice(0, 8)}`
      : ''
  }`
}

/** The env that selects the entry this Claude Code version reads. Before 2.1.144 it has no
 *  CLAUDE_SECURESTORAGE_CONFIG_DIR and keys the entry by CLAUDE_CONFIG_DIR alone, so a terminal
 *  sign-in does not reach it. */
export function claudeSignInEnv<Env extends NodeJS.ProcessEnv | undefined>(
  version: string | void,
  env: Env,
): Env {
  if (!env || !version || !olderThan(version, '2.1.144')) return env
  const { CLAUDE_SECURESTORAGE_CONFIG_DIR: _ignored, ...read } = env

  return read as Env
}

/** `security` exits with errSecItemNotFound once no entry matches. */
const ITEM_NOT_FOUND = 44

/** Drops every Keychain entry of an added agent; the default sign-in is never selected here.
 *  The service names that agent alone, whatever account a sign-in stored the entry under.
 *  Throws when an entry may be left, so the agent is never reported signed out while it is not. */
export async function deleteClaudeKeychainEntry(env: NodeJS.ProcessEnv): Promise<void> {
  if (process.platform !== 'darwin' || !env.CLAUDE_SECURESTORAGE_CONFIG_DIR) return
  const service = claudeKeychainService(env)

  // Each call deletes one matching entry, until none is left.
  for (let deleted = true, left = 8; deleted && left > 0; left -= 1)
    deleted = await new Promise<boolean>((resolve, reject) => {
      execFile(
        '/usr/bin/security',
        ['delete-generic-password', '-s', service],
        { timeout: 15_000 },
        (error) => {
          if (!error || (error as { code?: unknown }).code === ITEM_NOT_FOUND) resolve(!error)
          else
            reject(new Error(`Could not delete the Keychain entry "${service}": ${error.message}`))
        },
      )
    })
}

/** The entry named after Nuphos's own home, where Claude Code before 2.1.144 signs in. Never the
 *  computer's default one. */
export const deleteOwnKeychainEntry = (provider: LocalAgentProvider, home: string) =>
  provider === 'claude-code'
    ? deleteClaudeKeychainEntry({ CLAUDE_SECURESTORAGE_CONFIG_DIR: home })
    : undefined
