import { readFileSync } from 'node:fs'
import path from 'node:path'

import { homeOf } from './agent-cli-apps.ts'
import { CLAUDE_PROVIDER_ENV } from './host-provider.ts'

/** Gateway settings Claude reads from its own file, beyond the host-provider list. */
const CLAUDE_SETTINGS_ENV = [
  ...CLAUDE_PROVIDER_ENV,
  'ANTHROPIC_SMALL_FAST_MODEL',
  'CLAUDE_CODE_MODEL_CAPABILITIES',
] as const

/** Auth Claude Code already keeps in its own settings, not a Nuphos sign-in. */
export function claudeSettingsAuth(dir: string): Record<string, string> {
  const auth: Record<string, string> = {}

  for (const name of ['settings.json', 'settings.local.json']) {
    const env = readSettingsEnv(path.join(dir, name))

    for (const key of CLAUDE_SETTINGS_ENV) {
      const value = env?.[key]

      if (typeof value === 'string' && value.trim()) auth[key] = value.trim()
    }
  }

  return auth
}

/** Model choice from the owner's Claude settings: a relay's picker, not Nuphos's provider. */
export function claudeUserModels(home: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(
      readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'),
    ) as Record<string, unknown>
    const picked: Record<string, unknown> = {}

    for (const key of ['model', 'modelPicker', 'modelSettings'] as const)
      if (parsed[key] !== undefined) picked[key] = parsed[key]

    return picked
  } catch {
    return {}
  }
}

/** The owner's relay, when this runtime has no sign-in of its own. */
export function claudeRelayEnv(
  env: NodeJS.ProcessEnv | undefined,
): Record<string, string> | undefined {
  if (!env || env.NUPHOS_VAULT_SOCKET) return undefined
  const configDir = env.CLAUDE_CONFIG_DIR

  if (configDir && claudeAuthPresent(claudeSettingsAuth(configDir))) return undefined
  const auth = claudeUserAuth(homeOf(env))

  return claudeAuthPresent(auth) ? auth : undefined
}

/** The login in the owner's `~/.claude`, which an isolated Nuphos home does not contain. */
export function claudeUserAuth(home: string): Record<string, string> {
  return claudeSettingsAuth(path.join(home, '.claude'))
}

export function claudeAuthPresent(auth: Record<string, string>): boolean {
  return Boolean(auth.ANTHROPIC_API_KEY || auth.ANTHROPIC_AUTH_TOKEN)
}

function readSettingsEnv(file: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { env?: unknown }

    return parsed.env && typeof parsed.env === 'object'
      ? (parsed.env as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}
