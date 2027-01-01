import { parseAtlasError } from '../../api/errors.ts'
import { t } from '../../i18n/index.ts'

// Lark turned the app away and only a change on the Lark side helps, so say what
// to change, in the user's language. lark_app_not_enabled is Lark code 232034;
// lark_platform_policy is 21001 and carries Lark's log id for Feishu support.
// Null for every other failure.
export function larkPlatformPolicyMessage(e: unknown): string | null {
  const parsed = parseAtlasError(e)

  if (parsed.code === 'lark_app_not_enabled') {
    return t(
      'This app is not installed or enabled in your Feishu / Lark organization (code 232034). Publish a version in the developer console, or ask an organization admin to enable the app in the Admin Console, then try again.',
    )
  }
  if (parsed.code !== 'lark_platform_policy') return null
  const details = parsed.details as { logId?: unknown } | undefined
  const logId = typeof details?.logId === 'string' ? details.logId : ''
  const message = t(
    'Feishu / Lark refused this app under its platform policy, so trying again will not help. Apps created with a Doubao account, and some personal tenants, cannot connect. Create the app under a Feishu organization account, then connect it again.',
  )

  return logId
    ? `${message} ${t('If it still fails, contact Feishu support with log ID {logId}.', { logId })}`
    : message
}
