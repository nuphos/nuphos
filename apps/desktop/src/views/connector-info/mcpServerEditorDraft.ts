import type { McpServerAuthType, McpServerInput, TeamMcpServer } from '../../types/mcp-servers'

/** `null` is closed, `'new'` adds one, a server edits it. */
export type McpServerEditorTarget = TeamMcpServer | 'new' | null

export type HeaderRow = { name: string; value: string; saved: boolean }

export type Draft = {
  name: string
  url: string
  authType: McpServerAuthType
  headers: HeaderRow[]
  clientId: string
  clientSecret: string
  hasClientSecret: boolean
  scopes: string
}

export function parseScopes(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((scope) => scope.trim())
    .filter(Boolean)
}

export function draftOf(target: McpServerEditorTarget): Draft {
  if (target === null || target === 'new') {
    return {
      name: '',
      url: 'https://',
      authType: 'headers',
      headers: [],
      clientId: '',
      clientSecret: '',
      hasClientSecret: false,
      scopes: '',
    }
  }

  return {
    name: target.name,
    url: target.url,
    authType: target.authType === 'oauth' ? 'oauth' : 'headers',
    headers: target.headers.map((name) => ({ name, value: '', saved: true })),
    clientId: target.oauth?.clientId ?? '',
    clientSecret: '',
    hasClientSecret: Boolean(target.oauth?.hasClientSecret),
    scopes: (target.oauth?.scopes ?? []).join(' '),
  }
}

/**
 * Update the draft URL. When editing an existing server and the URL changes from
 * its saved value, drop all saved headers and mark any saved client secret as
 * cleared so secrets are never carried over to a different endpoint.
 */
export function updateDraftUrl(draft: Draft, nextUrl: string, originalUrl?: string): Draft {
  const urlChanged = originalUrl !== undefined && nextUrl.trim() !== originalUrl

  return {
    ...draft,
    url: nextUrl,
    headers: urlChanged ? draft.headers.filter((h) => !h.saved) : draft.headers,
    hasClientSecret: urlChanged ? false : draft.hasClientSecret,
  }
}

/**
 * What to send: a saved header left blank keeps its stored value while the URL
 * is unchanged. If the URL changed, blank saved headers are never carried over.
 * For browser sign-in (OAuth), sends advanced client overrides when entered.
 */
export function inputOf(draft: Draft, originalUrl?: string): McpServerInput {
  const trimmedUrl = draft.url.trim()
  const urlChanged = originalUrl !== undefined && trimmedUrl !== originalUrl

  if (draft.authType === 'oauth') {
    const clientId = draft.clientId.trim()
    const scopes = parseScopes(draft.scopes)
    const secret = draft.clientSecret

    return {
      name: draft.name.trim(),
      url: trimmedUrl,
      authType: 'oauth',
      headers: [],
      oauth: {
        clientId: clientId || null,
        ...(secret
          ? { clientSecret: secret }
          : !draft.hasClientSecret
            ? { clientSecret: null }
            : {}),
        scopes,
      },
    }
  }

  return {
    name: draft.name.trim(),
    url: trimmedUrl,
    authType: 'headers',
    headers: draft.headers
      .filter((h) => h.name.trim() && !(urlChanged && h.saved && !h.value))
      .map((h) => ({
        name: h.name.trim(),
        ...(h.value || !h.saved ? { value: h.value } : {}),
      })),
  }
}
