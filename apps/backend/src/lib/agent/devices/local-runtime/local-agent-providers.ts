/** Every agent a computer can run, as the provider id the backend and the computer share. */
export const LOCAL_AGENT_PROVIDERS = [
  'claude-code',
  'codex',
  'grok',
  'antigravity',
  'opencode',
  'dsh',
  'hermes',
  'pi',
  'cursor',
  'codebuddy',
  'minimax',
  'copilot',
  'omp',
  'custom',
] as const

export type LocalAgentProvider = (typeof LOCAL_AGENT_PROVIDERS)[number]
