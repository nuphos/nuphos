// Which side asks before a `nuphos-tools` call runs on a computer or reads a Vault item.
import { getConversationBySessionId } from '@/lib/agent/db'

import { nuphosToolName, parseToolUpdate } from './preview-agent-update'
import { runtimeProvider } from './runtime-provider'

import type { OpenAbPermissionRequest } from './openab-acp-session'
import type { OpenAbProvider } from './runtime-provider'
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

export async function conversationAsksForHostTools(conversationId: string): Promise<boolean> {
  const conversation = await getConversationBySessionId(conversationId)

  return nuphosAsksForHostTools(conversation?.agentRuntime)
}

/**
 * Whether Nuphos shows its own card before this call runs, so asking here would ask twice.
 * Only our own `nuphos-tools` server counts; a failed lookup asks here as before.
 */
export async function nuphosAsksFirst(
  conversationId: string,
  request: OpenAbPermissionRequest,
  knownTool: KnownTool | undefined,
  asks: (conversationId: string) => Promise<boolean>,
): Promise<boolean> {
  const update = parseToolUpdate(request.toolCall.toolCallId, { ...request.toolCall })

  if (update.kind !== 'tool') return false
  if (!isHostTool(nuphosToolName(update.mcpToolId) ?? knownTool?.mcpToolName)) return false

  return asks(conversationId).catch(() => false)
}
