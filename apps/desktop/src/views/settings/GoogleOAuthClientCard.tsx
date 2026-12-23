import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { api } from '../../api'
import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/toast'
import { locale, t } from '../../i18n'
import { useTeamGoogleClientQuery } from '../../lib/query/account'
import { queryKeys } from '../../lib/query/keys'
import { GOOGLE_PROVIDERS } from '../../types'

import { nameOf } from './personalCredentials'
import { LoadFailed } from './shared'
import { inputClasses } from './styles'
import { useAdminName } from './useAdminName'

import type { AtlasTeam, TeamGoogleClient } from '../../types'

export const GOOGLE_CLIENT_GUIDE_URL = 'https://docs.nuphos.ai/connectors/google-workspace'

/** Every Google tool members connect through the client, named as Connectors lists them. */
const googleTools = (type: Intl.ListFormatType) =>
  new Intl.ListFormat(locale, { type }).format(GOOGLE_PROVIDERS.map(nameOf))

function CopyUriButton({ uri }: { uri: string }) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    },
    [],
  )

  return (
    <button
      type="button"
      aria-label={t('Copy URL')}
      onClick={() => {
        void navigator.clipboard.writeText(uri).then(
          () => {
            setCopied(true)
            if (timerRef.current) clearTimeout(timerRef.current)
            timerRef.current = setTimeout(() => setCopied(false), 2000)
          },
          () => toast.error(t('Could not copy')),
        )
      }}
      className="flex shrink-0 items-center gap-1 text-xs text-secondary hover:text-main"
    >
      {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? t('Copied') : t('Copy')}
    </button>
  )
}

// The team's own Google OAuth client, which members' Google Personal
// Credentials connect through. The secret is write-only. Where the
// deployment offers Composio (Nuphos Cloud), members can connect without one,
// so the client is optional until the team saves it.
export function GoogleOAuthClientCard({ team }: { team: AtlasTeam }) {
  const isAdmin = team.role === 'ADMINISTRATOR'
  const queryClient = useQueryClient()
  const loaded = useTeamGoogleClientQuery(team.id)
  const savedClientId = loaded.data?.clientId
  const composio = loaded.data?.composio ?? false
  const redirectUris = loaded.data?.redirectUris ?? []
  // A focus refetch must never pair a newly loaded ID with a secret entered
  // for the previous client. Editing either field starts one draft.
  const [draft, setDraft] = useState<{ clientId: string; clientSecret: string }>()
  const { clientId, clientSecret } = draft ?? { clientId: savedClientId ?? '', clientSecret: '' }
  // Not "not configured" on a failed read: an admin would otherwise overwrite a client they cannot see.
  const failed = loaded.isError
  const admin = useAdminName(team.id, !isAdmin)
  const saved = (id: string | null) => {
    queryClient.setQueryData<TeamGoogleClient>(queryKeys.teamGoogleClient(team.id), (previous) =>
      previous ? { ...previous, clientId: id } : previous,
    )
    setDraft(undefined)
  }
  const save = useMutation({
    mutationFn: (id: string) => api.atlasSetTeamGoogleClient(team.id, id, clientSecret),
    onSuccess: (_result, id) => {
      saved(id)
      toast.success(t('Google OAuth client saved'))
    },
    onError: (err) => toast.apiError(t('Could not save the Google OAuth client'), err),
  })
  const remove = useMutation({
    mutationFn: () => api.atlasDeleteTeamGoogleClient(team.id),
    onSuccess: () => {
      saved(null)
      toast.success(t('Google OAuth client removed'))
    },
    onError: (err) => toast.apiError(t('Could not remove the Google OAuth client'), err),
  })
  const saving = save.isPending || remove.isPending

  const optional = composio && savedClientId === null

  return (
    <div className="mt-10">
      <div className="mb-4">
        <h2 className="text-[15px] font-semibold text-main">
          {t('Google OAuth client')}
          {optional && isAdmin && (
            <span className="ml-2 text-[12px] font-normal text-tertiary">{t('Optional')}</span>
          )}
        </h2>
        <p className="mt-1 text-[13px] text-tertiary">
          {optional
            ? t(
                'Members can connect {tools} in Connectors through Composio. Add your own Google Cloud OAuth client to connect through it instead.',
                { tools: googleTools('conjunction') },
              )
            : t('Members connect {tools} through your own Google Cloud OAuth client.', {
                tools: googleTools('conjunction'),
              })}{' '}
          <button
            type="button"
            className="text-link hover:underline"
            onClick={() => void api.appOpenExternal(GOOGLE_CLIENT_GUIDE_URL)}
          >
            {t('Setup guide')}
          </button>
        </p>
      </div>

      {failed ? (
        <LoadFailed
          message={t('Couldn’t load the Google OAuth client.')}
          onRetry={() => void loaded.refetch()}
        />
      ) : isAdmin ? (
        <form
          className="space-y-3 rounded-lg border border-line-control/70 bg-surface px-4 py-3.5"
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate(clientId.trim())
          }}
        >
          <input
            type="text"
            required
            value={clientId}
            disabled={saving || loaded.isPending}
            onChange={(e) => setDraft({ clientId: e.target.value, clientSecret })}
            placeholder={t('Client ID (…apps.googleusercontent.com)')}
            aria-label={t('Client ID')}
            className={inputClasses}
          />
          <input
            type="password"
            required
            value={clientSecret}
            disabled={saving || loaded.isPending}
            onChange={(e) => setDraft({ clientId, clientSecret: e.target.value })}
            placeholder={
              savedClientId
                ? t('Client secret (saved, enter a new one to replace)')
                : t('Client secret')
            }
            aria-label={t('Client secret')}
            autoComplete="off"
            className={inputClasses}
          />
          {redirectUris.length > 0 && (
            <div className="space-y-1.5 border-t border-line-control/50 pt-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-[12px] font-medium text-secondary">
                  {t('Authorized redirect URIs')}
                </p>
                <p className="text-[11.5px] text-tertiary">
                  {t('Add these in Google Cloud Console.')}
                </p>
              </div>
              <ul className="space-y-1">
                {redirectUris.map((uri) => (
                  <li
                    key={uri}
                    className="flex items-center justify-between gap-2 rounded-md border border-line-control/50 bg-page px-2.5 py-1.5"
                  >
                    <code className="min-w-0 truncate font-mono text-[11.5px] text-secondary">
                      {uri}
                    </code>
                    <CopyUriButton uri={uri} />
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex justify-end gap-2">
            {savedClientId && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={saving}
                onClick={() => remove.mutate()}
              >
                {t('Remove')}
              </Button>
            )}
            <Button size="sm" type="submit" disabled={saving || !clientId.trim() || !clientSecret}>
              {saving ? t('Saving…') : t('Save')}
            </Button>
          </div>
        </form>
      ) : (
        <div className="rounded-lg border border-line-control/70 bg-surface px-4 py-3.5 text-[12.5px] text-secondary">
          {savedClientId === undefined
            ? '—'
            : savedClientId
              ? t('Configured. Connect {tools} in Connectors.', {
                  tools: googleTools('disjunction'),
                })
              : composio
                ? t('Not required. Connect {tools} in Connectors.', {
                    tools: googleTools('disjunction'),
                  })
                : admin
                  ? t('Not configured. Ask {name} to add one.', { name: admin })
                  : t('Not configured. Ask a team administrator to add one.')}
        </div>
      )}
    </div>
  )
}
