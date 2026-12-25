// The `nuphos-tools` calls Nuphos asks about itself before they run, on every runtime.
import { requestedNuphosTool } from './requested-nuphos-tool'

import type { OpenAbPermissionRequest } from './openab-acp-session'
import type { KnownTool } from './requested-nuphos-tool'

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

export function isHostTool(name: string | null | undefined): boolean {
  return typeof name === 'string' && HOST_TOOLS.includes(name)
}

/**
 * Whether this request is about a host tool, which Nuphos asks about before it runs, so
 * asking here would ask twice. Only our own `nuphos-tools` server counts, and only by the tool's
 * real name: a title can be text the agent wrote, so a call known by its title alone is asked about.
 */
export function asksAboutHostTool(
  request: OpenAbPermissionRequest,
  knownTool: KnownTool | undefined,
): boolean {
  const { tool, named } = requestedNuphosTool(request.toolCall, knownTool)

  return named && isHostTool(tool)
}
