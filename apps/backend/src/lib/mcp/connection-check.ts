import { AppError } from '@/lib/errors'
import { OutboundBlockedError, pinnedFetch } from '@/lib/net/safe-outbound'
import { customMcpOAuthCallbackUrl } from '@/lib/personal-credentials/custom-mcp-oauth'
import { discoverOAuth21Metadata } from '@/lib/personal-credentials/oauth21-discovery'

import {
  isMcpTimeout,
  listRemoteMcpDeclaration,
  McpListError,
  pinnedPost,
} from './remote-declaration'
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

/**
 * Gives `work` at most `ms`, then rejects like an aborted request. Its signal ends
 * the requests, and the race covers what a signal cannot, such as a DNS lookup.
 */
function within<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const timedOut = new DOMException('Timed out', 'TimeoutError')

      reject(timedOut)
      controller.abort(timedOut)
    }, ms)
  })

  return Promise.race([work(controller.signal), deadline]).finally(() => {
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

  // One deadline for every request discovery makes: each alone may take far longer.
  return await within(connectionCheckLimits.signInProbeMs, (signal) =>
    discoverOAuth21Metadata(url, async (input, init) => {
      // Discovery moves on to its next address after a failure, and that needs a lookup.
      signal.throwIfAborted()

      return await pinnedFetch(input, { ...init, signal })
    }),
  ).then(
    () => true,
    () => false,
  )
}

/** Reads the tool list with the stored headers, exactly as a conversation would. */
export async function checkMcpServerConnection(
  server: TeamMcpServer,
  staticHeadersAllowed: boolean,
): Promise<McpConnectionCheck> {
  const resolved = await resolveServerHeaders(server, staticHeadersAllowed)

  if ('notice' in resolved) {
    throw new AppError(409, 'mcp_headers_unreadable', resolved.notice)
  }
  try {
    await within(connectionCheckLimits.toolListMs, (deadline) =>
      listRemoteMcpDeclaration(server.url, resolved.headers, (url, headers, body) =>
        pinnedPost(url, headers, body, deadline),
      ),
    )

    return { ok: true }
  } catch (err) {
    const failure = failureOf(err)

    if (failure.status !== 401) return failure

    return { ...failure, offersSignIn: await offersBrowserSignIn(server.url) }
  }
}
