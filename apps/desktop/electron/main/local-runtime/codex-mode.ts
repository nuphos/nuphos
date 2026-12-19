import { envValue } from './agent-cli-apps.ts'

import type { LocalAgentProvider } from './providers.ts'

/**
 * Android allows neither bubblewrap nor Landlock to an app, so Codex cannot sandbox a command on a
 * phone and its default `agent` mode fails every tool call. There Codex runs with full access and
 * asks for no approval, as on a cloud runtime; the app's own Android sandbox is the boundary.
 *
 * Anywhere else only the computer's owner turns that on, with NUPHOS_CODEX_FULL_ACCESS=1, where
 * something else is the boundary: a container that refuses Codex's bubblewrap a user namespace,
 * such as the Codex runtime image. Nothing is detected, so a bare host keeps Codex's sandbox.
 */
export function codexModeEnv(
  provider: LocalAgentProvider,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const optedIn = /^(1|true)$/iu.test(envValue(env, 'NUPHOS_CODEX_FULL_ACCESS')?.trim() ?? '')

  return provider === 'codex' && (platform === 'android' || optedIn)
    ? { INITIAL_AGENT_MODE: 'agent-full-access' }
    : {}
}
