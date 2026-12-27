import { decideErrorToast, parseAtlasError } from '../../api/errors.ts'
import { t } from '../../i18n/index.ts'

type RegistrationDetails = { httpStatus?: number; oauthError?: string; redirectUri?: string }

/** What the server answered to a registration, as ` (HTTP 400, code)`. */
function serverAnswer(httpStatus: number | undefined, oauthError: string | undefined): string {
  const answer = [httpStatus && `HTTP ${String(httpStatus)}`, oauthError].filter(Boolean).join(', ')

  return answer && ` (${answer})`
}

/** The same two refusals for a toast, which is clamped to a few lines and offers the URL as a
 *  button instead of printing it. */
export function customMcpRegistrationToast(
  err: unknown,
): { description: string; redirectUri: string } | undefined {
  const { code, details } = parseAtlasError(err)
  const { httpStatus, oauthError, redirectUri } = (details ?? {}) as RegistrationDetails

  if (!redirectUri) return undefined
  if (code === 'oauth_client_id_required') {
    return {
      description: t(
        'Register the redirect URL with the server, then set a Client ID under Advanced.',
      ),
      redirectUri,
    }
  }
  if (code !== 'oauth_registration_failed') return undefined

  return {
    description: t(
      'The server did not register Nuphos{detail}. Allow the redirect URL on the server, or set a Client ID under Advanced.',
      { detail: serverAnswer(httpStatus, oauthError) },
    ),
    redirectUri,
  }
}

/** The two refusals the reader can fix themselves, worded around the redirect URL to allow. */
function registrationReason(code: string | undefined, details: unknown): string | undefined {
  const { httpStatus, oauthError, redirectUri: url } = (details ?? {}) as RegistrationDetails

  if (!url) return undefined
  if (code === 'oauth_client_id_required') {
    return t(
      'This MCP server does not let apps register themselves. Ask a team admin to set a Client ID under Advanced, and register {url} as its redirect URL.',
      { url },
    )
  }
  if (code !== 'oauth_registration_failed') return undefined

  return t(
    'This MCP server did not register Nuphos as a sign-in client{detail}. If it only accepts listed redirect URLs, ask its admin to allow {url} and try again. Otherwise ask a team admin to set a Client ID from the provider under Advanced, or to switch the connector to Static headers with an API token.',
    { detail: serverAnswer(httpStatus, oauthError), url },
  )
}

/** Why starting a custom MCP browser sign-in failed, for the user to read, or
 *  undefined when the failure is not one the backend explained (offline,
 *  transport noise), which stays behind the generic message. */
export function customMcpSignInFailureReason(err: unknown): string | undefined {
  const { code, details } = parseAtlasError(err)

  if (code === 'oauth_metadata_not_found') {
    return t(
      "This server doesn't offer browser sign-in. Edit the connector and switch it to Static headers with an API token.",
    )
  }
  const registration = registrationReason(code, details)

  if (registration) return registration
  const decision = decideErrorToast(err)

  return decision.action === 'show' ? decision.description : undefined
}

/** Whether what failed is a setting of the server, so its edit form is where to fix it. A refused
 *  registration is left out: it has its own way back, beside the redirect URL. */
export function customMcpFixedInServerForm(code: string | undefined): boolean {
  return (
    code === 'invalid_client' || code === 'invalid_scope' || code === 'oauth_metadata_not_found'
  )
}

/** Why the browser step came back without a sign-in. The code arrives in a deep link, so only a
 *  spec-shaped one is ever repeated. A code with no wording here takes the backend's own reason. */
export function customMcpCallbackFailureReason(
  error: string,
  backendReason?: string,
): string | undefined {
  const known: Record<string, string> = {
    access_denied: t('Access was denied on the sign-in page.'),
    exchange_failed: t('The server did not issue a token.'),
    forbidden: t('You are no longer a member of this team.'),
    invalid_client: t('The server refused the Client ID or secret. Check them under Advanced.'),
    invalid_scope: t('The server refused the requested scopes. Check Scopes under Advanced.'),
    invalid_state: t('This sign-in request expired or was already used.'),
    mcp_server_not_found: t('This MCP server was removed.'),
    mcp_server_url_changed: t('The MCP server URL changed.'),
    missing_code: t('The sign-in page came back without an authorization code.'),
    oauth_issuer_mismatch: t('The response came from a different authorization server.'),
    oauth_not_ready: t('This link expired or was started from another account.'),
  }

  if (Object.hasOwn(known, error)) return known[error]
  if (backendReason) return backendReason
  // The desktop app's own failure to finish says nothing a reader can use.
  if (error === 'complete_failed') return undefined
  const code = /^[a-z_]{1,64}$/.exec(error)?.[0]

  return code && t('The server answered {code}.', { code })
}
