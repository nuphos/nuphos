// Which side asks before a `nuphos-tools` call runs on a computer or reads a Vault item.
import { runtimeProvider } from './runtime-provider'

import type { OpenAbProvider } from './runtime-provider'

/** The `nuphos-tools` calls that act on a computer or read a Vault item. */
export const HOST_TOOLS: readonly string[] = [
  'local_exec',
  'local_terminal',
  'local_upload',
  'local_download',
  'vault_get',
  'local_browser',
  'local_cua',
]

// Claude Code and Antigravity ask before each `nuphos-tools` call, so the permission
// bridge decides those. On any other runtime Nuphos asks before a host tool runs.
const RUNTIMES_THAT_ASK = new Set<OpenAbProvider>(['claude-code', 'antigravity'])

/** Whether Nuphos shows its own card before a host tool runs on this runtime. */
export function nuphosAsksForHostTools(agentRuntime?: string): boolean {
  return !RUNTIMES_THAT_ASK.has(runtimeProvider(agentRuntime))
}

export function isHostTool(name: string | null | undefined): boolean {
  return typeof name === 'string' && HOST_TOOLS.includes(name)
}
