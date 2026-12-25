import { useQuery } from '@tanstack/react-query'

import { t } from '../../i18n'
import { queryClient } from '../../lib/query/client'
import { mcpOAuthCallbackQuery } from '../../lib/query/mcp-servers'
import { CopyableValue } from '../bind-account/shared'

/** What a browser sign-in provider has to allow. Nothing shows while the backend has not said. */
export function McpRedirectUrl({ teamId }: { teamId: string }) {
  const { data } = useQuery(mcpOAuthCallbackQuery(teamId), queryClient)

  if (data === undefined) return null
  if (data === null) {
    return (
      <div className="rounded-lg border border-warning/30 bg-warning/10 px-3.5 py-2.5 text-[12px] leading-relaxed text-main">
        <div className="font-medium">
          {t('Browser sign-in isn’t available on this Nuphos server')}
        </div>
        <p>
          {t('It needs a public HTTPS address. Ask whoever runs it to set {name}.', {
            name: 'NUPHOS_PUBLIC_BACKEND_URL',
          })}
        </p>
      </div>
    )
  }

  return (
    <div>
      <div className="mb-1.5 text-[12.5px] font-medium text-secondary">{t('Redirect URL')}</div>
      <CopyableValue value={data} wrap />
      <p className="mt-1.5 text-[12px] text-tertiary">
        {t(
          'Some servers only accept sign-in from listed redirect URLs. If yours does, add this one to its allowed list.',
        )}
      </p>
    </div>
  )
}
