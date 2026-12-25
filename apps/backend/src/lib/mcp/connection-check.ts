import { AppError } from '@/lib/errors'
import { OutboundBlockedError } from '@/lib/net/safe-outbound'
import { customMcpOAuthCallbackUrl } from '@/lib/personal-credentials/custom-mcp-oauth'
import { discoverOAuth21Metadata } from '@/lib/personal-credentials/oauth21-discovery'

import { isMcpTimeout, listRemoteMcpDeclaration, McpListError } from './remote-declaration'
import { resolveServerHeaders } from './server-headers'

import type { TeamMcpServer } from './team-servers'

/** Codes only: the server's response can echo a credential, so none of it is returned. */
export type McpConnectionCheck =
  | { ok: true }
  | {
      ok: false
      reason: 'rejected' | 'http' | 'timeout' | 'blocked' | 'unreachable' | 'invalid_response'
      status?: number
      offersSignIn?: boolean
    }

function failureOf(err: unknown): Extract<McpConnectionCheck, { ok: false }> {
  if (err instanceof McpListError) {
    if (err.status === undefined) return { ok: false, reason: 'invalid_response' }
    const reason = err.status === 401 || err.status === 403 ? 'rejected' : 'http'

    return { ok: false, reason, status: err.status }
  }
  if (err instanceof OutboundBlockedError) {
    return { ok: false, reason: err.status === 400 ? 'blocked' : 'unreachable' }
  }

  return { ok: false, reason: isMcpTimeout(err) ? 'timeout' : 'unreachable' }
}

async function offersBrowserSignIn(url: string): Promise<boolean> {
  if (!customMcpOAuthCallbackUrl()) return false

  return await discoverOAuth21Metadata(url).then(
    () => true,
    () => false,
  )
}

/** Reads the tool list with the stored headers, exactly as a conversation would. */
export async function checkMcpServerConnection(server: TeamMcpServer): Promise<McpConnectionCheck> {
  const resolved = await resolveServerHeaders(server)

  if ('notice' in resolved) {
    throw new AppError(409, 'mcp_headers_unreadable', resolved.notice)
  }
  try {
    await listRemoteMcpDeclaration(server.url, resolved.headers)

    return { ok: true }
  } catch (err) {
    const failure = failureOf(err)

    if (failure.status !== 401) return failure

    return { ...failure, offersSignIn: await offersBrowserSignIn(server.url) }
  }
}
