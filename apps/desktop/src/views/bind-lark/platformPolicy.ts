import { parseAtlasError } from '../../api/errors.ts'
import { t } from '../../i18n/index.ts'

// Feishu refused the app under its platform policy (backend code
// lark_platform_policy, Lark code 21001). Retrying cannot help, so the bind
// error says what to change, in the user's language, with Lark's log id for
// Feishu support. Null for every other failure.
export function larkPlatformPolicyMessage(e: unknown): string | null {
  const parsed = parseAtlasError(e)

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
