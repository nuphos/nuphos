import { CheckCircle2, Monitor, MousePointerClick } from 'lucide-react'
import { useEffect, useState } from 'react'

import { api } from '../../../api'
import { Button } from '../../../components/ui/button'
import { t } from '../../../i18n'

import { TourLayout } from './TourLayout'

import type { MacPermission } from '../../../api/app-types'
import type { LucideIcon } from 'lucide-react'

/** How often the page reads the grants back while one is still off: System Settings says nothing. */
const POLL_MS = 1_000

/**
 * Page five, on a Mac only: the two grants that let this Mac be opened from a phone or
 * another computer, Screen Recording to show it and Accessibility to send input. Without
 * them the Mac looks connected and ignores every click (#2947). Each Allow opens that list
 * in System Settings; the page reads the switches back until both are on. Later leaves
 * them for the screen host to ask when someone opens the screen.
 */
export function MacPermissionsPage({ onNext }: { onNext: () => void }) {
  const granted = useMacPermissions()
  const [asked, setAsked] = useState<MacPermission[]>([])
  const done = granted ? granted.screen && granted.accessibility : false
  // Allow was clicked and Screen Recording still reads off: the grant may wait for a restart.
  const stuck = !done && asked.includes('screen') && granted?.screen === false

  const ask = (permission: MacPermission) => {
    setAsked((list) => (list.includes(permission) ? list : [...list, permission]))
    void api.appAskMacPermission(permission)
  }

  return (
    <TourLayout
      dot={4}
      title={t('Let Nuphos control this Mac')}
      subtitle={t(
        'To open this Mac from your phone or another computer, allow Nuphos in System Settings.',
      )}
      revealed
      note={
        done ? (
          <span className="flex items-center gap-1.5 text-[13px] text-secondary">
            <CheckCircle2 className="size-4 text-success" />
            {t('This Mac is ready to be controlled')}
          </span>
        ) : (
          stuck && <ScreenRecordingHelp />
        )
      }
      actions={
        done ? (
          <Button onClick={onNext}>{t('Continue')}</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onNext}>
              {t('Later')}
            </Button>
            {stuck && (
              <Button onClick={() => void api.appRelaunch()}>{t('Quit and reopen Nuphos')}</Button>
            )}
          </>
        )
      }
      art={
        <div className="w-[440px] divide-y divide-line-control overflow-hidden rounded-2xl border border-line-control bg-surface-raised text-left">
          <PermissionRow
            icon={Monitor}
            title={t('Screen Recording')}
            detail={t('Shows this Mac’s screen.')}
            granted={granted?.screen === true}
            loading={granted === undefined}
            onAllow={() => ask('screen')}
          />
          <PermissionRow
            icon={MousePointerClick}
            title={t('Accessibility')}
            detail={t('Sends clicks and keystrokes to this Mac.')}
            granted={granted?.accessibility === true}
            loading={granted === undefined}
            onAllow={() => ask('accessibility')}
          />
        </div>
      }
    />
  )
}

/**
 * After Allow, while Screen Recording still reads off: Nuphos may be missing from the list
 * (an update, an old entry), and macOS applies a new grant only after a restart (#6842). The
 * restart is the page's one main action; Finder is only a helper for adding Nuphos.
 */
function ScreenRecordingHelp() {
  return (
    <div className="flex max-w-[440px] flex-col items-center gap-1.5 text-[13px] text-secondary">
      <p>
        {t(
          'Don’t see Nuphos in the list? Click + or drag Nuphos from Applications into the list, then turn it on. If an old Nuphos is listed, select it and click − to remove it.',
        )}
      </p>
      <Button size="sm" variant="ghost" onClick={() => void api.appRevealMacApp()}>
        {t('Show Nuphos in Finder')}
      </Button>
      <p>{t('macOS applies Screen Recording only after you quit and reopen Nuphos.')}</p>
    </div>
  )
}

/** A grant: On once macOS has it, Allow until then. Settings › Point and Ask shows it too. */
export function PermissionRow({
  icon: Icon,
  title,
  detail,
  granted,
  loading,
  onAllow,
}: {
  icon?: LucideIcon
  title: string
  detail: string
  granted: boolean
  /** Until the first read. */
  loading: boolean
  onAllow: () => void
}) {
  return (
    <div className="flex items-center gap-3 px-4 py-3.5">
      {Icon && <Icon className="size-5 shrink-0 text-secondary" strokeWidth={1.8} aria-hidden />}
      <div className="min-w-0 flex-1">
        <p className="text-[13.5px] font-medium text-primary">{title}</p>
        <p className="text-[12px] text-tertiary">{detail}</p>
      </div>
      {granted ? (
        <span className="flex items-center gap-1 text-[12.5px] text-secondary">
          <CheckCircle2 className="size-4 text-success" />
          {t('On')}
        </span>
      ) : (
        <Button size="sm" disabled={loading} onClick={onAllow}>
          {t('Allow')}
        </Button>
      )}
    </div>
  )
}

/** The grants as macOS has them now, read again every second until both are on. */
function useMacPermissions(): Record<MacPermission, boolean> | null | undefined {
  const [granted, setGranted] = useState<Record<MacPermission, boolean> | null>()

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let live = true
    const read = () =>
      api.appMacPermissions().then(
        (next) => {
          if (!live) return
          setGranted(next)
          if (next && !(next.screen && next.accessibility))
            timer = setTimeout(() => void read(), POLL_MS)
        },
        () => {
          if (!live) return
          // A failed read is not "off macOS": keep Allow usable and read again.
          setGranted((now) => now ?? null)
          timer = setTimeout(() => void read(), POLL_MS)
        },
      )

    void read()

    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [])

  return granted
}
