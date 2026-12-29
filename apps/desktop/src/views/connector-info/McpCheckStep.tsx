import { Loader2 } from 'lucide-react'

import { Button } from '../../components/ui/button'
import { t } from '../../i18n'

import type { McpConnectionFailure } from '../../types/mcp-servers'

function failureText(failure: McpConnectionFailure): { title: string; body: string } {
  const status = failure.status ?? 0
  const title =
    failure.status === undefined
      ? t('Couldn’t connect to the server')
      : t('Couldn’t connect to the server (HTTP {status})', { status })

  switch (failure.reason) {
    case 'rejected':
      return {
        title: t('The server rejected these headers (HTTP {status})', { status }),
        body: failure.offersSignIn
          ? t('Check the token. The server also offers browser sign-in.')
          : t('Check the token.'),
      }
    case 'http':
      if (status === 405) {
        return {
          title,
          body: t('Only Streamable HTTP is supported. Its address often ends in /mcp.'),
        }
      }

      if (status >= 500) {
        return { title, body: t('The server returned an error. Try again later.') }
      }

      return {
        title,
        body:
          status >= 300 && status < 400
            ? t('The server redirected, which is not followed. Use the final URL.')
            : t('Check the URL.'),
      }
    case 'timeout':
      return { title, body: t('It did not answer in time.') }
    case 'blocked':
      return { title, body: t('This address is not allowed. Use a public address.') }
    case 'invalid_response':
      return { title, body: t('It did not answer like an MCP server. Check the URL.') }
    case 'unreachable':
    default:
      return { title, body: t('Nuphos could not reach it. Check the URL.') }
  }
}

/** `failure` is absent while the check is still running. */
export function McpCheckBody({ failure }: { failure?: McpConnectionFailure }) {
  if (!failure) {
    return (
      <div className="px-5 py-4">
        <p role="status" className="flex items-center gap-2 text-[13px] text-main">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-tertiary" aria-hidden="true" />
          {t('Checking the connection…')}
        </p>
      </div>
    )
  }
  const { title, body } = failureText(failure)

  return (
    <div className="px-5 py-4">
      <div
        role="alert"
        className="space-y-1 break-words rounded-lg border border-status-danger/30 bg-status-danger/10 px-3.5 py-2.5"
      >
        <div className="text-[13px] font-medium text-status-danger">{title}</div>
        <p className="text-[12.5px] leading-relaxed text-main">{body}</p>
      </div>
    </div>
  )
}

export function McpCheckFooter({
  failed,
  onClose,
  onEdit,
}: {
  failed: boolean
  onClose: () => void
  onEdit: () => void
}) {
  return (
    <div className="flex items-center justify-end gap-2 px-5 py-3">
      <Button type="button" variant="secondary" size="sm" onClick={onClose}>
        {failed ? t('Keep as is') : t('Close')}
      </Button>
      {failed && (
        <Button type="button" variant="primary" size="sm" onClick={onEdit}>
          {t('Edit server')}
        </Button>
      )}
    </div>
  )
}
