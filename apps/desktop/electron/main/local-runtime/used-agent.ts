// What says one of the computer's own agents was used or set up, signed in or not.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { storedCredentials } from './agent-cli-opencode.ts'
import { agentHomeName } from './providers.ts'

import type { LocalAgentProvider } from './agent-cli.ts'

/** Whether a JSON map the agent's CLI or openab writes has an entry: both leave `{}` behind. */
function hasEntries(file: string): boolean {
  try {
    return readFileSync(file, 'utf8').trim() !== '{}'
  } catch (error) {
    // Only a missing file says nothing: an unreadable one still counts.
    return (error as NodeJS.ErrnoException).code !== 'ENOENT'
  }
}

/** openab maps an agent's sessions here from the first one on, and writes the map empty when it
 *  stops an agent that has none. */
export const usedAgent = (dir: string, provider: LocalAgentProvider) =>
  hasEntries(path.join(dir, `openab-home-${provider}`, '.openab', 'thread_map.json'))

/** OpenCode runs signed out on its free models, so on a person's computer only a config Nuphos
 *  wrote, a custom provider's, or a stored login says someone set it up. A Box's was installed
 *  for it. */
export async function configuredOpenCode(dir: string): Promise<boolean> {
  const home = path.join(dir, agentHomeName('opencode'))

  if (existsSync(path.join(home, '.config', 'opencode', 'opencode.json'))) return true
  // 1.x keeps its logins in a file, 2.x in its database.
  if (hasEntries(path.join(home, '.local', 'share', 'opencode', 'auth.json'))) return true

  return (await storedCredentials(home).catch(() => [])).length > 0
}
