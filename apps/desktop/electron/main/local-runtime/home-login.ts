// Apart from providers.ts, which the Android phone's runtime bundles without the Desktop's packages.
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

import { copilotSignedIn } from '../../../../runtime/image/copilot-auth.mjs'
import { DSH_PROFILE_PATCH, dshSignedIn } from '../../../../runtime/image/dsh-auth.mjs'
import { minimaxRegion } from '../../../../runtime/image/minimax-auth.mjs'
import { loadYaml } from '../../../src/lib/yaml.ts'

import { LOGIN_FILE } from './providers.ts'

import type { LocalAgentProvider } from './providers.ts'

/** Whether a parsed Hermes config names a provider; `auto` names none. */
export function namesHermesProvider(config: unknown): boolean {
  const provider = (config as { model?: { provider?: unknown } } | null | undefined)?.model
    ?.provider

  return typeof provider === 'string' && provider !== '' && provider !== 'auto'
}

/** Hermes keeps the chosen provider in its config, not with the login: without one, only an
 *  OpenRouter key is found on its own, and every other turn fails with no model provider set. */
async function hermesSignedIn(agentHome: string): Promise<boolean> {
  const read = (file: string) =>
    readFile(path.join(agentHome, '.hermes', file), 'utf8').catch(() => '')
  const auth = await read('auth.json')

  if (auth.length <= 2) return false
  try {
    if (namesHermesProvider(loadYaml(await read('config.yaml')))) return true
    const { credential_pool: pool } = JSON.parse(auth) as {
      credential_pool?: { openrouter?: unknown[] }
    }

    return Boolean(pool?.openrouter?.length)
  } catch {
    return false
  }
}

/** Whether the agent's home holds its login; undefined for an agent its CLI reports on. */
export async function homeLogin(
  provider: LocalAgentProvider,
  agentHome: string,
): Promise<boolean | undefined> {
  // mcode has a login per region, and writes its state file while it waits for approval too.
  if (provider === 'minimax') return minimaxRegion(agentHome) !== undefined
  const file = LOGIN_FILE[provider]

  if (!file) return undefined
  const full = path.join(agentHome, file)

  if (provider === 'hermes') return hermesSignedIn(agentHome)

  // Copilot's config.json also holds trusted folders and plugins: only an account is a login.
  if (provider === 'copilot') return copilotSignedIn(await readFile(full, 'utf8').catch(() => ''))
  // DSH's login only counts for the route its profile takes, which may be another one's.
  if (provider === 'dsh')
    return dshSignedIn(
      await readFile(full, 'utf8').catch(() => ''),
      await readFile(path.join(agentHome, '.dsh', DSH_PROFILE_PATCH), 'utf8').catch(() => null),
    )
  const found = await stat(full).catch(() => null)

  return Boolean(found?.isFile() && found.size > 2)
}
