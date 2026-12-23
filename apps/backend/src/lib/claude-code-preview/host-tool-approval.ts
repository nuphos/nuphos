// The `nuphos-tools` calls Nuphos asks about itself before they run, on every runtime.
import { nuphosToolName, parseToolUpdate } from './preview-agent-update'

import type { OpenAbPermissionRequest } from './openab-acp-session'
import type { KnownTool } from './unattended-permission'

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
 * asking here would ask twice. Only our own `nuphos-tools` server counts.
 */
export function asksAboutHostTool(
  request: OpenAbPermissionRequest,
  knownTool: KnownTool | undefined,
): boolean {
  const update = parseToolUpdate(request.toolCall.toolCallId, { ...request.toolCall })

  return (
    update.kind === 'tool' && isHostTool(nuphosToolName(update.mcpToolId) ?? knownTool?.mcpToolName)
  )
}
