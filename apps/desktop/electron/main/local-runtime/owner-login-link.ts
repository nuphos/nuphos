import { execFile } from 'node:child_process'
import { lstatSync, mkdirSync, readlinkSync, symlinkSync, unlinkSync } from 'node:fs'
import path from 'node:path'

import { homeOf } from './agent-cli-apps.ts'
import { LOGIN_FILE } from './providers.ts'

import type { LocalAgentProvider } from './agent-cli.ts'

/** A symlink at `home/file` pointing at the owner's file, left alone when a real file is there. */
function linkFile(ownerRoot: string, homeRoot: string, file: string): void {
  const target = path.join(ownerRoot, file)

  if (!lstatSync(target, { throwIfNoEntry: false })) return
  const link = path.join(homeRoot, file)
  const existing = lstatSync(link, { throwIfNoEntry: false })

  if (existing) {
    if (!existing.isSymbolicLink()) return
    const current = path.resolve(path.dirname(link), readlinkSync(link))

    if (path.toNamespacedPath(current) === path.toNamespacedPath(target)) return
    unlinkSync(link)
  }
  mkdirSync(path.dirname(link), { recursive: true })
  symlinkSync(target, link, 'junction')
}

/**
 * The owner's existing login, and nothing else of their config. Grok and Antigravity
 * keep a credential file; Cursor on macOS keeps it in the login keychain, which
 * `security` only searches under HOME.
 */
export function linkOwnerLogin(
  provider: LocalAgentProvider,
  home: string,
  env: NodeJS.ProcessEnv,
): void {
  const owner = homeOf(env)

  if (provider === 'grok') linkFile(owner, home, path.join('.grok', 'auth.json'))
  if (provider === 'antigravity')
    linkFile(owner, home, path.join('.gemini', 'antigravity-cli', 'antigravity-oauth-token'))
  if (provider !== 'cursor') return
  if (process.platform === 'darwin') linkFile(owner, home, path.join('Library', 'Keychains'))
  else if (LOGIN_FILE.cursor) linkFile(owner, home, LOGIN_FILE.cursor)
}

/**
 * Cursor's ACP refuses a session once the access token is inside five minutes of
 * expiry, the same window its own login check uses. The secret itself is dropped.
 */
export function cursorTokenUsable(token: string): boolean {
  try {
    const payload = token.trim().split('.')[1]

    if (!payload) return false
    const exp = (JSON.parse(Buffer.from(payload, 'base64url').toString()) as { exp?: unknown }).exp

    return typeof exp === 'number' && exp - Date.now() / 1000 >= 300
  } catch {
    return false
  }
}

/** Cursor's macOS CLI reads the login keychain, never auth.json. */
export function cursorKeychainLogin(env: NodeJS.ProcessEnv): Promise<boolean> {
  if (process.platform !== 'darwin') return Promise.resolve(false)

  return new Promise((resolve) => {
    execFile(
      '/usr/bin/security',
      ['find-generic-password', '-a', 'cursor-user', '-s', 'cursor-access-token', '-w'],
      { env, timeout: 5_000 },
      (error, stdout) => resolve(!error && cursorTokenUsable(stdout)),
    )
  })
}
