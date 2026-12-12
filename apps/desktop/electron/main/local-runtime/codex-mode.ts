import type { LocalAgentProvider } from './providers.ts'

/**
 * Android allows neither bubblewrap nor Landlock to an app, so Codex cannot sandbox a command on a
 * phone and its default `agent` mode fails every tool call. There Codex runs with full access and
 * asks for no approval, as on a cloud runtime; the app's own Android sandbox is the boundary.
 */
export function codexModeEnv(
  provider: LocalAgentProvider,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  return provider === 'codex' && platform === 'android'
    ? { INITIAL_AGENT_MODE: 'agent-full-access' }
    : {}
}
