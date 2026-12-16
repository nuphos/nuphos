import {
  Bell as BellIcon,
  BugOff as BugOffIcon,
  CheckCircle2 as CheckCircle2Icon,
  ExternalLink as ExternalLinkIcon,
  LoaderCircle as LoaderCircleIcon,
  Search as SearchIcon,
  Tag as TagIcon,
} from 'lucide-react'
import { useState } from 'react'

import { api } from '../api'
import { Modal } from '../components/Modal'
import { Button } from '../components/ui/button'
import { Checkbox } from '../components/ui/checkbox'
import { toast } from '../components/ui/toast'
import { UiIcon } from '../components/ui/ui-icon'
import { t } from '../i18n'
import { shareFromAllowList } from '../lib/bindingShare'

import { BindShareField } from './bind-account/share-field'
import { Fill } from './bind-account/shared'
import { useOAuthAttempt } from './useOAuthAttempt'
import { useResetOnKey } from './useResetOnKey'

type Props = {
  open: boolean
  teamId: string
  onClose: () => void
  onBound: () => void
}

type Phase = 'idle' | 'waiting'
type SentryScopeKey = 'triage' | 'releases' | 'alerts'

const DEFAULT_SCOPE_ACCESS: Record<SentryScopeKey, boolean> = {
  triage: false,
  releases: false,
  alerts: false,
}

export function BindSentryDialog({ open, teamId, onClose, onBound }: Props) {
  const [shareList, setShareList] = useState<string[] | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const [scopeAccess, setScopeAccess] =
    useState<Record<SentryScopeKey, boolean>>(DEFAULT_SCOPE_ACCESS)
  const begin = useOAuthAttempt(open, teamId, api.atlasCancelSentryOAuth)

  useResetOnKey(open ? teamId : '', () => {
    if (open) {
      setShareList(null)
      setScopeAccess(DEFAULT_SCOPE_ACCESS)
      setPhase('idle')
    }
  })

  function close() {
    onClose()
  }

  async function startInstall() {
    const finish = begin()

    setPhase('waiting')
    const scopes = [
      ...(scopeAccess.triage ? ['event:write'] : []),
      ...(scopeAccess.releases ? ['project:releases'] : []),
      ...(scopeAccess.alerts ? ['alerts:read', 'alerts:write'] : []),
    ]

    try {
      await api.atlasStartSentryOAuth(
        teamId,
        shareList ? shareFromAllowList(shareList) : undefined,
        scopes.length > 0 ? scopes : undefined,
      )
      if (!finish()) return
      setPhase('idle')
      onBound()
      onClose()
    } catch (e) {
      if (!finish()) return
      setPhase('idle')
      toast.apiError(t('Could not connect {name}', { name: 'Sentry' }), e)
    }
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title={t('Connect {name}', { name: 'Sentry' })}
      description={t(
        'Authorize Nuphos to investigate issues, events, and releases from your Sentry account, with optional write access for triage, releases, or alerts.',
      )}
      width={460}
    >
      <div className="px-5 py-5 space-y-4 selectable">
        {phase === 'idle' && (
          <>
            <div className="flex flex-col items-center gap-3">
              <div className="w-12 h-12 rounded-full bg-surface-sunken flex items-center justify-center">
                <UiIcon size={14} icon={BugOffIcon} className="w-[22px] h-[22px] text-main" />
              </div>
              <div className="text-[12.5px] text-secondary leading-relaxed text-center max-w-[400px]">
                {t(
                  "Click below to open {name} in your browser. Approve the OAuth request and you'll be redirected back automatically.",
                  { name: 'Sentry' },
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-2.5 rounded-lg border border-line-control bg-state-selected px-3 py-2">
                <SearchIcon className="h-3.5 w-3.5 text-tertiary" strokeWidth={1.8} />
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] leading-none text-main">
                    {t('Read issues, events, and releases')}
                  </div>
                  <div className="mt-1 text-[10.5px] text-tertiary">
                    {t('Inspect stack traces, issues, and release health')}
                  </div>
                </div>
                <span className="rounded-md bg-surface-sunken px-2 py-1 text-[11px] font-medium text-secondary">
                  {t('Always on')}
                </span>
              </div>

              <label className="flex items-center gap-2.5 rounded-lg border border-line-control bg-state-selected px-3 py-2">
                <CheckCircle2Icon className="h-3.5 w-3.5 text-tertiary" strokeWidth={1.8} />
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] leading-none text-main">{t('Triage issues')}</div>
                  <div className="mt-1 text-[10.5px] text-tertiary">
                    {t('Resolve, ignore, assign, comment on, and bulk-update issues')}
                  </div>
                </div>
                <Checkbox
                  checked={scopeAccess.triage}
                  onCheckedChange={(checked) => setScopeAccess((s) => ({ ...s, triage: checked }))}
                  aria-label={t('Allow Sentry issue triage access')}
                />
              </label>

              <label className="flex items-center gap-2.5 rounded-lg border border-line-control bg-state-selected px-3 py-2">
                <TagIcon className="h-3.5 w-3.5 text-tertiary" strokeWidth={1.8} />
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] leading-none text-main">{t('Manage releases')}</div>
                  <div className="mt-1 text-[10.5px] text-tertiary">
                    {t('Create, update, and delete releases, deploys, and artifacts')}
                  </div>
                </div>
                <Checkbox
                  checked={scopeAccess.releases}
                  onCheckedChange={(checked) =>
                    setScopeAccess((s) => ({ ...s, releases: checked }))
                  }
                  aria-label={t('Allow Sentry release management access')}
                />
              </label>

              <label className="flex items-center gap-2.5 rounded-lg border border-line-control bg-state-selected px-3 py-2">
                <BellIcon className="h-3.5 w-3.5 text-tertiary" strokeWidth={1.8} />
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] leading-none text-main">{t('Manage alerts')}</div>
                  <div className="mt-1 text-[10.5px] text-tertiary">
                    {t('Create, edit, and delete alert rules and notification actions')}
                  </div>
                </div>
                <Checkbox
                  checked={scopeAccess.alerts}
                  onCheckedChange={(checked) => setScopeAccess((s) => ({ ...s, alerts: checked }))}
                  aria-label={t('Allow Sentry alert rule management access')}
                />
              </label>
            </div>
          </>
        )}

        {phase !== 'waiting' && (
          <BindShareField
            teamId={teamId}
            provider="sentry"
            value={shareList}
            onChange={setShareList}
          />
        )}

        {phase === 'waiting' && (
          <div className="flex flex-col items-center gap-4 py-3">
            <UiIcon
              size={20}
              icon={LoaderCircleIcon}
              className="w-5 h-5 text-primary animate-spin"
            />
            <div className="text-[12.5px] text-secondary text-center">
              {t('Waiting for {name}… complete the authorization in your browser.', {
                name: 'Sentry',
              })}
            </div>
            <div className="text-[11px] text-tertiary text-center max-w-[380px]">
              <Fill
                text={t(
                  'If nothing happens, make sure your browser allowed the popup and that your OS routes {scheme} URLs to this app.',
                )}
                scheme={<span className="font-mono">nuphos://</span>}
              />
            </div>
          </div>
        )}
      </div>

      <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-line-control bg-state-selected">
        <button
          onClick={close}
          className="h-8 px-3 rounded-md text-[12.5px] text-secondary hover:text-main hover:bg-state-hover"
        >
          {phase === 'waiting' ? t('Cancel') : t('Close')}
        </button>
        {phase !== 'waiting' && (
          <Button size="sm" onClick={() => void startInstall()}>
            <UiIcon size={16} icon={ExternalLinkIcon} className="w-4 h-4" />
            {t('Authorize {name}', { name: 'Sentry' })}
          </Button>
        )}
      </div>
    </Modal>
  )
}
