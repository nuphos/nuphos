import { lstatSync, mkdirSync, readlinkSync, statSync, symlinkSync, unlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { LOGIN_FILE } from './providers.ts'

import type { LocalAgentProvider } from './agent-cli.ts'

/** Left in a home signed out from Nuphos, so the terminal's login is not linked back. */
export const OWNER_LOGIN_OFF = '.nuphos-no-terminal-login'

/** The agents whose own home links the login the user's terminal already has. */
export const OWNER_LOGIN_PROVIDERS: readonly LocalAgentProvider[] = [
  'grok',
  'dsh',
  'hermes',
  'cursor',
  'codebuddy',
  'minimax',
]

/** The login files an agent's CLI writes: its LOGIN_FILE, and MiniMax's token file beside its state. */
export function ownerLoginFiles(provider: LocalAgentProvider): string[] {
  const file = LOGIN_FILE[provider]

  if (!file) return []

  return provider === 'minimax' ? [file, path.join(path.dirname(file), 'auth.json')] : [file]
}

/**
 * Links the user's own terminal login into an agent's home, as Codex's is, so the agent starts
 * signed in while its config, MCP servers and sessions stay in the home. Only a file the user
 * has is linked, and never copied: a sign-in or token refresh made from Nuphos then stays in
 * this home (or is the terminal's own write through the link) and never overwrites theirs.
 * A link whose file is gone is dropped. A login file already here is never replaced, and a home
 * signed out from Nuphos stays unlinked. Where Windows allows no file link, the agent runs
 * signed out.
 */
export function linkOwnerLogin(
  provider: LocalAgentProvider,
  home: string,
  env: NodeJS.ProcessEnv,
): void {
  const ownerHome = env.HOME ?? os.homedir()

  if (lstatSync(path.join(home, OWNER_LOGIN_OFF), { throwIfNoEntry: false })) return
  for (const file of ownerLoginFiles(provider)) {
    try {
      const link = path.join(home, file)
      const own = statSync(path.join(ownerHome, file), { throwIfNoEntry: false })?.isFile()
      const existing = lstatSync(link, { throwIfNoEntry: false })

      const target = path.join(ownerHome, file)

      if (existing?.isSymbolicLink()) {
        if (own && readlinkSync(link) === target) continue
        unlinkSync(link)
      } else if (existing) continue
      if (!own) continue
      mkdirSync(path.dirname(link), { recursive: true, mode: 0o700 })
      symlinkSync(target, link, 'file')
    } catch {
      // The agent still runs, signed out or with its own login.
    }
  }
}
