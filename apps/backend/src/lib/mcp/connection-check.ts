import { AppError } from '@/lib/errors'
import { OutboundBlockedError, pinnedFetch } from '@/lib/net/safe-outbound'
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

/** Desktop stops waiting after 15 s, so both steps together have to answer well within that. */
export const connectionCheckLimits = { toolListMs: 9_000, signInProbeMs: 3_000 }

/** Rejects like an aborted request once `ms` pass. Each request still ends by its own timeout. */
function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new DOMException('Timed out', 'TimeoutError'))
    }, ms)
  })

  return Promise.race([work, deadline]).finally(() => {
    clearTimeout(timer)
  })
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

  // One signal for every request discovery makes: each alone may take far longer.
  const signal = AbortSignal.timeout(connectionCheckLimits.signInProbeMs)

  return await discoverOAuth21Metadata(url, (input, init) =>
    pinnedFetch(input, { ...init, signal }),
  ).then(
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
    await within(
      connectionCheckLimits.toolListMs,
      listRemoteMcpDeclaration(server.url, resolved.headers),
    )

    return { ok: true }
  } catch (err) {
    const failure = failureOf(err)

    if (failure.status !== 401) return failure

    return { ...failure, offersSignIn: await offersBrowserSignIn(server.url) }
  }
}
