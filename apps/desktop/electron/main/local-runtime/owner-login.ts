import { lstatSync, mkdirSync, statSync, unlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { linkFrom, linkOwnerFile } from './owner-file-link.ts'
import { LOGIN_FILE } from './providers.ts'

import type { LocalAgentProvider } from './agent-cli.ts'

/** The agents whose own home links the login the user's terminal already has. */
export const OWNER_LOGIN_PROVIDERS: readonly LocalAgentProvider[] = [
  'grok',
  'dsh',
  'hermes',
  'pi',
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
 * has is linked: a sign-in made from Nuphos then stays in this home and never writes into theirs.
 * A link whose file is gone is dropped. A login file already here is never replaced.
 */
export function linkOwnerLogin(
  provider: LocalAgentProvider,
  home: string,
  env: NodeJS.ProcessEnv,
): void {
  const ownerHome = env.HOME ?? os.homedir()

  for (const file of ownerLoginFiles(provider)) {
    try {
      const link = path.join(home, file)

      if (statSync(path.join(ownerHome, file), { throwIfNoEntry: false })?.isFile()) {
        mkdirSync(path.dirname(link), { recursive: true, mode: 0o700 })
        if (process.platform === 'win32') linkOwnerFile(ownerHome, home, file)
        else linkFrom(ownerHome, home, file)
      } else if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(link)
    } catch {
      // The agent still runs, signed out or with its own login.
    }
  }
}
