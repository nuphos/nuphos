import { config } from '@/config'
import { AppError } from '@/lib/errors'

const API = 'https://backend.composio.dev/api/v3.1'

export async function composioRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'x-api-key': config.byos.composio.apiKey ?? '', 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  }).catch((error: unknown) => {
    // A call that ran out of time is not a server fault: say so, rather than answer a bare 500.
    if (error instanceof Error && error.name === 'TimeoutError')
      throw new AppError(504, 'composio_timeout', 'Composio did not answer within 30 seconds')
    throw error
  })
  const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } }

  if (!res.ok) {
    // A 4xx is the caller's request being refused (an unknown tool, a bad argument): hand it back
    // as that status, with Composio's reason, so the agent can correct itself instead of retrying.
    // 401/403 mean our own Composio key is refused, which is ours to fix, so they stay a 502 with
    // no upstream text; 429 keeps its status and generic text.
    const refused =
      res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 403
    const reason =
      refused && res.status !== 429 && json.error?.message ? `: ${json.error.message}` : ''

    throw new AppError(
      refused ? (res.status as 400) : 502,
      res.status === 429 ? 'composio_rate_limited' : 'composio_request_failed',
      `Composio request failed (HTTP ${String(res.status)})${reason}`,
      { upstreamStatus: res.status },
    )
  }

  return json
}

type AuthConfig = { id: string; created_at?: string; auth_scheme?: string }

const oldest = (items: AuthConfig[]) =>
  items.toSorted(
    (a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id),
  )[0]?.id

async function resolveAuthConfigId(toolkitSlug: string): Promise<string> {
  const list = () =>
    composioRequest<{ items: AuthConfig[] }>(
      'GET',
      `/auth_configs?toolkit_slug=${encodeURIComponent(toolkitSlug)}&is_composio_managed=true&limit=200`,
    ).then((res) => oldest(res.items))
  const existing = await list()

  if (existing) return existing
  await composioRequest('POST', '/auth_configs', {
    toolkit: { slug: toolkitSlug },
    auth_config: { type: 'use_composio_managed_auth' },
  })
  // Another process may have created one at the same moment: every process settles on the oldest.
  const created = await list()

  if (!created) {
    throw new AppError(502, 'composio_request_failed', 'Composio returned no auth config')
  }

  return created
}

const authConfigIds = new Map<string, Promise<string>>()

/**
 * The project's Composio-managed auth config for a toolkit: the oldest one, created when
 * there is none. Every connection is made and checked against it.
 */
export function composioAuthConfigId(toolkitSlug: string): Promise<string> {
  let id = authConfigIds.get(toolkitSlug)

  if (!id) {
    id = resolveAuthConfigId(toolkitSlug)
    id.catch(() => authConfigIds.delete(toolkitSlug))
    authConfigIds.set(toolkitSlug, id)
  }

  return id
}
