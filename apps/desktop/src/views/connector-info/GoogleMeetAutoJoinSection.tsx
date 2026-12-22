import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { api } from '../../api'
import { AgentAvatar } from '../../components/agent/AgentAvatar'
import { CloudLogo } from '../../components/CloudLogo'
import { Button } from '../../components/ui/button'
import { AppSelect } from '../../components/ui/select'
import { Switch } from '../../components/ui/Switch'
import { toast } from '../../components/ui/toast'
import { t } from '../../i18n'
import { PERSONAL_CREDENTIALS_CHANGED } from '../settings/personalCredentials'

import type { GoogleMeetAutoJoinState, GoogleMeetCalendarAccountOption } from '../../types'

type AutoJoinPatch = {
  enabled: boolean
  botSessionId?: string | null
  credentialId?: string | null
}

function AutoJoinControls({
  data,
  eligibleCalendars,
  effectiveBotId,
  effectiveCredId,
  saving,
  onPickBot,
  onPickCred,
  onSave,
}: {
  data: GoogleMeetAutoJoinState
  eligibleCalendars: GoogleMeetCalendarAccountOption[]
  effectiveBotId: string
  effectiveCredId: string
  saving: boolean
  onPickBot: (id: string) => void
  onPickCred: (id: string) => void
  onSave: (patch: AutoJoinPatch, message: string) => void
}) {
  return (
    <div className="rounded-xl border border-line-control/70 bg-surface p-5">
      {data.pausedReason && (
        <div className="mb-4 rounded-lg border border-warning/30 bg-warning/10 px-3.5 py-2.5 text-[12px] leading-relaxed text-main">
          {data.pausedReason}
        </div>
      )}

      {data.bots.length === 0 ? (
        <p className="text-[12.5px] text-secondary">
          {t('Create a Bot first to automatically join meetings.')}
        </p>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-main">
                {t('Auto-join upcoming calls')}
              </div>
              <p className="mt-0.5 text-[12px] text-tertiary">
                {t('Joins calls you organize or accept with a Google Meet link.')}
              </p>
            </div>
            <Switch
              checked={data.enabled}
              disabled={saving || !data.canManage || (!data.enabled && !effectiveBotId)}
              label={t('Auto-join upcoming calls')}
              onChange={(next) => {
                if (next) {
                  onSave(
                    {
                      enabled: true,
                      botSessionId: effectiveBotId,
                      credentialId: effectiveCredId || undefined,
                    },
                    t('Enabled Google Meet auto-join'),
                  )
                } else {
                  onSave({ enabled: false }, t('Disabled Google Meet auto-join'))
                }
              }}
            />
          </div>

          <dl className="space-y-3 border-t border-line-control/55 pt-4">
            <div className="grid grid-cols-[120px_minmax(0,1fr)] items-center gap-4">
              <dt className="text-[12px] leading-5 text-tertiary">{t('Bot')}</dt>
              <dd>
                <AppSelect
                  size="sm"
                  ariaLabel={t('Bot')}
                  value={effectiveBotId}
                  disabled={saving || !data.canManage}
                  placeholder={t('Choose a Bot')}
                  options={data.bots.map((bot) => ({
                    value: bot.sessionId,
                    label: (
                      <span className="inline-flex min-w-0 max-w-full items-center gap-2 leading-normal">
                        <AgentAvatar
                          agentId={bot.sessionId}
                          avatar={bot.avatar}
                          avatarBackground={bot.avatarBackground}
                          size={20}
                          showBadge={false}
                        />
                        <span className="truncate">{bot.title}</span>
                      </span>
                    ),
                  }))}
                  onValueChange={(nextBotId) => {
                    onPickBot(nextBotId)
                    if (data.enabled && nextBotId && nextBotId !== data.botSessionId) {
                      onSave(
                        {
                          enabled: true,
                          botSessionId: nextBotId,
                          credentialId: effectiveCredId || undefined,
                        },
                        t('Updated Google Meet auto-join'),
                      )
                    }
                  }}
                />
              </dd>
            </div>

            <div className="grid grid-cols-[120px_minmax(0,1fr)] items-center gap-4">
              <dt className="text-[12px] leading-5 text-tertiary">{t('Google Calendar')}</dt>
              <dd>
                <AppSelect
                  size="sm"
                  ariaLabel={t('Google Calendar')}
                  value={effectiveCredId}
                  disabled={saving || !data.canManage}
                  options={eligibleCalendars.map((acc) => ({
                    value: acc.id,
                    label: (
                      <span className="inline-flex min-w-0 max-w-full items-center gap-2 leading-normal">
                        <CloudLogo provider="google-calendar" size={16} />
                        <span className="truncate">{acc.login}</span>
                      </span>
                    ),
                  }))}
                  onValueChange={(nextCredId) => {
                    onPickCred(nextCredId)
                    if (data.enabled && nextCredId && nextCredId !== data.credentialId) {
                      onSave(
                        {
                          enabled: true,
                          botSessionId: effectiveBotId,
                          credentialId: nextCredId,
                        },
                        t('Updated Google Meet auto-join'),
                      )
                    }
                  }}
                />
              </dd>
            </div>
          </dl>

          {!data.canManage && (
            <p className="text-[12px] text-tertiary">
              {t('Viewers cannot configure calendar auto-join.')}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

export function GoogleMeetAutoJoinSection({
  teamId,
  onOpenCalendarConnector,
}: {
  teamId: string
  onOpenCalendarConnector: () => void
}) {
  const queryClient = useQueryClient()
  const queryKey = ['google-meet-auto-join', teamId] as const
  const query = useQuery({
    queryKey,
    queryFn: () => api.atlasGetGoogleMeetAutoJoin(teamId),
  })
  const [pickedBotId, setPickedBotId] = useState('')
  const [pickedCredId, setPickedCredId] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const refresh = () => void queryClient.invalidateQueries({ queryKey })

    window.addEventListener(PERSONAL_CREDENTIALS_CHANGED, refresh)

    return () => window.removeEventListener(PERSONAL_CREDENTIALS_CHANGED, refresh)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryClient, teamId])

  const data = query.data
  const eligibleCalendars = (data?.calendarAccounts ?? []).filter((acc) => acc.supportsAutoJoin)
  const effectiveBotId =
    data?.botSessionId ??
    (pickedBotId && data?.bots.some((b) => b.sessionId === pickedBotId)
      ? pickedBotId
      : (data?.bots[0]?.sessionId ?? ''))
  const effectiveCredId =
    data?.credentialId ??
    (pickedCredId && eligibleCalendars.some((acc) => acc.id === pickedCredId)
      ? pickedCredId
      : (eligibleCalendars[0]?.id ?? ''))

  async function save(patch: AutoJoinPatch, successMessage: string) {
    if (saving) return
    setSaving(true)
    try {
      const next = await api.atlasUpdateGoogleMeetAutoJoin(teamId, patch)

      queryClient.setQueryData(queryKey, next)
      toast.success(successMessage)
    } catch (err) {
      toast.apiError(t('Could not update Google Meet auto-join'), err)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="mt-8 space-y-4">
      <div className="space-y-1">
        <h2 className="text-[13.5px] font-medium text-main">{t('Auto-join from calendar')}</h2>
        <p className="text-[12.5px] leading-relaxed text-secondary">
          {t(
            'Automatically send a Bot to Google Meet calls you organize or accept on your Google Calendar.',
          )}
        </p>
      </div>

      {query.isLoading && (
        <div className="rounded-xl border border-line-control/70 bg-surface p-5 text-[12.5px] text-tertiary">
          {t('Loading…')}
        </div>
      )}

      {query.isError && !data && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-line-control/70 bg-surface p-5 text-[12.5px] text-secondary">
          <span>{t('Could not load auto-join settings.')}</span>
          <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
            {t('Retry')}
          </Button>
        </div>
      )}

      {data && !data.triggersConfigured && (
        <div className="rounded-xl border border-line-control/70 bg-surface p-5 text-[12.5px] leading-relaxed text-secondary">
          {t('Calendar triggers are not set up on this server.')}
        </div>
      )}

      {data && data.triggersConfigured && eligibleCalendars.length === 0 && (
        <div className="rounded-xl border border-line-control/70 bg-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-[12.5px] text-secondary">
              <CloudLogo provider="google-calendar" size={18} />
              <span>
                {data.calendarAccounts.length > 0
                  ? t('Calendar auto-join requires a Composio-managed Google Calendar connection.')
                  : t(
                      'Connect your Google Calendar to let a Bot join your upcoming Google Meet calls.',
                    )}
              </span>
            </div>
            <Button size="sm" onClick={onOpenCalendarConnector}>
              {t('Connect Google Calendar')}
            </Button>
          </div>
        </div>
      )}

      {data && data.triggersConfigured && eligibleCalendars.length > 0 && (
        <AutoJoinControls
          data={data}
          eligibleCalendars={eligibleCalendars}
          effectiveBotId={effectiveBotId}
          effectiveCredId={effectiveCredId}
          saving={saving}
          onPickBot={setPickedBotId}
          onPickCred={setPickedCredId}
          onSave={(patch, msg) => void save(patch, msg)}
        />
      )}
    </section>
  )
}
