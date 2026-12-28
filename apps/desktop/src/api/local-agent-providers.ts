/**
 * The agents a computer can run itself, in the order its + menu offers them. The desktop
 * host reads the same list; team runtimes can run more (`AgentProvider`).
 */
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

/**
 * The agents that run as a local runtime on macOS and Linux only, so Windows neither offers nor
 * installs them.
 */
export const WINDOWS_UNSUPPORTED_LOCAL_AGENT_PROVIDERS: readonly LocalAgentProvider[] = [
  'cursor',
  'codebuddy',
  'minimax',
  'copilot',
  'custom',
]

/** This computer's custom ACP program: an absolute path, its arguments and its env. */
export type CustomAgentInput = { command: string; args: string[]; env: Record<string, string> }
