import { ArrowDown } from 'lucide-react'
import { useEffect, useState } from 'react'

import { api } from '../../api'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Button } from '../../components/ui/button'
import { Switch } from '../../components/ui/Switch'
import { toast } from '../../components/ui/toast'
import { useUpdaterState } from '../../components/useReadyUpdate'
import { t } from '../../i18n'

import { SectionHeader } from './shared'
import { updateProgress } from './updateProgress'

import type { UpdaterState } from '../../types'

function statusText(state: UpdaterState): string {
  switch (state.kind) {
    case 'idle':
      return ''
    case 'manual':
      return t('This app uses a self-hosted backend, so it checks for updates only when you ask.')
    case 'checking':
      return t('Checking for updates…')
    case 'up-to-date':
      return t("You're up to date.")
    case 'unavailable':
      return t(
        "This copy of Nuphos can't update itself. Install the latest release from nuphos.ai.",
      )
    case 'downloading':
      return t('Downloading Nuphos {version}…', { version: state.version })
    case 'ready':
      return state.installerUrl
        ? t(
            "Nuphos {version} didn't install last time. Restart to try again, or download the installer.",
            {
              version: state.version,
            },
          )
        : t('Nuphos {version} is ready. Restart to finish updating.', { version: state.version })
    case 'read-only':
      return state.movable
        ? t(
            "Nuphos can't update while it runs from a disk image or the Downloads folder. Drag it to Applications in Finder, then open it from there.",
          )
        : t(
            "macOS runs this copy of Nuphos from a temporary read-only location, so updates can't install. Quit Nuphos, move it into Applications with Finder (or out and back in if it's already there), then open it from Applications.",
          )
    case 'error':
      return t("Couldn't check for updates. Check your connection and try again.")
  }
}

export function UpdatesSection() {
  const state = useUpdaterState()
  const [version, setVersion] = useState('')
  const progress = state.kind === 'downloading' ? updateProgress(state) : null
  const installerUrl = state.kind === 'ready' ? state.installerUrl : null
  const [autoInstall, setAutoInstall] = useState<boolean | null>(null)
  // A restart stops Bots and tasks on this computer, so ask first, as the sidebar does.
  const [asking, setAsking] = useState(false)

  useEffect(() => {
    api
      .updaterGetAutoInstall()
      .then(({ enabled }) => setAutoInstall(enabled))
      .catch(() => null)
    api
      .appGetVersion()
      .then(setVersion)
      .catch(() => null)
    // Opening the page is a request for fresh status; main skips the check
    // while an update is downloading, and with a self-hosted backend.
    void api.updaterCheck()
  }, [])

  return (
    <div>
      <SectionHeader
        title={t('Updates')}
        // Nothing downloads or installs from a read-only volume; the status says what to do.
        description={
          state.kind === 'read-only' ? '' : t('Nuphos downloads updates in the background.')
        }
      />
      <div className="rounded-lg border border-line-control bg-surface p-4">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="text-[13px] font-medium text-main">Nuphos {version}</div>
            <p className="mt-1 min-h-[18px] text-[12px] text-tertiary" role="status">
              {statusText(state)}
            </p>
          </div>
          {state.kind === 'ready' ? (
            <div className="flex shrink-0 gap-2">
              {installerUrl && (
                <Button variant="secondary" onClick={() => void api.appOpenExternal(installerUrl)}>
                  {t('Download installer')}
                </Button>
              )}
              <Button onClick={() => setAsking(true)}>{t('Restart')}</Button>
            </div>
          ) : (
            state.kind !== 'downloading' &&
            state.kind !== 'read-only' && (
              <Button
                variant="secondary"
                disabled={state.kind === 'checking'}
                onClick={() => void api.updaterCheck(true)}
              >
                {t('Check for updates')}
              </Button>
            )
          )}
        </div>
        {progress && (
          <div className="mt-3">
            <div
              className="h-1.5 overflow-hidden rounded-full bg-surface-sunken"
              role="progressbar"
              aria-valuenow={progress.percent}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className="h-full rounded-full bg-action-primary transition-[width] duration-700"
                style={{ width: `${String(progress.percent)}%` }}
              />
            </div>
            <p className="mt-1.5 text-[12px] tabular-nums text-tertiary">
              {t('{percent}% · {done} of {total} · {speed}/s', progress)}
            </p>
          </div>
        )}
      </div>
      {/* Hidden while read-only; the saved preference applies again once it runs from Applications. */}
      {autoInstall !== null && state.kind !== 'read-only' && (
        <label className="mt-3 flex items-start justify-between gap-3 rounded-lg border border-line-control bg-surface p-4">
          <div>
            <div className="text-[13px] font-medium text-main">
              {t('Install updates automatically')}
            </div>
            <p className="mt-1 text-[12px] text-tertiary">
              {t(
                'When an update is ready, restart to install it after 10 minutes without keyboard or mouse input, while no task is running on this computer.',
              )}
            </p>
          </div>
          <Switch
            checked={autoInstall}
            onChange={(enabled) => {
              api
                .updaterSetAutoInstall(enabled)
                .then((next) => setAutoInstall(next.enabled))
                .catch((err: unknown) =>
                  toast.apiError(t('Could not change automatic updates'), err),
                )
            }}
          />
        </label>
      )}
      {state.kind === 'ready' && (
        <ConfirmDialog
          open={asking}
          title={t('Update ready')}
          description={t(
            'Restart to finish installing Nuphos {version}. Bots and tasks on this computer stop, so replies still running there are cut off.',
            { version: state.version },
          )}
          confirmLabel={t('Update')}
          cancelLabel={t('Not now')}
          icon={<ArrowDown className="h-4 w-4" strokeWidth={2} />}
          onConfirm={() => void api.updaterInstall()}
          onClose={() => setAsking(false)}
        />
      )}
    </div>
  )
}
