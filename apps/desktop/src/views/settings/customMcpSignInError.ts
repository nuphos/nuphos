import { decideErrorToast, parseAtlasError } from '../../api/errors.ts'
import { t } from '../../i18n/index.ts'

/** Why starting a custom MCP browser sign-in failed, for the user to read, or
 *  undefined when the failure is not one the backend explained (offline,
 *  transport noise), which stays behind the generic message. */
export function customMcpSignInFailureReason(err: unknown): string | undefined {
  if (parseAtlasError(err).code === 'oauth_metadata_not_found') {
    return t(
      "This server doesn't offer browser sign-in. Edit the connector and switch it to Static headers with an API token.",
    )
  }
  const decision = decideErrorToast(err)

  return decision.action === 'show' ? decision.description : undefined
}
