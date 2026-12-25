import { decideErrorToast, parseAtlasError } from '../../api/errors.ts'
import { t } from '../../i18n/index.ts'

type RegistrationDetails = { httpStatus?: number; oauthError?: string; redirectUri?: string }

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
  const answer = [httpStatus && `HTTP ${httpStatus}`, oauthError].filter(Boolean).join(', ')

  return t(
    'This MCP server did not register Nuphos as a sign-in client{detail}. If it only accepts listed redirect URLs, ask its admin to allow {url} and try again. Otherwise ask a team admin to set a Client ID from the provider under Advanced, or to switch the connector to Static headers with an API token.',
    { detail: answer && ` (${answer})`, url },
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
