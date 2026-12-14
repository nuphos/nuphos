import { TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'

import { api } from '../../api'
import { Button } from '../../components/ui/button'
import { Kbd } from '../../components/ui/kbd'
import { AppSelect } from '../../components/ui/select'
import { Switch } from '../../components/ui/Switch'
import { t } from '../../i18n'
import { comboText } from '../../lib/platform'
import { PermissionRow } from '../onboarding/tour/MacPermissionsPage'
import { shortcutCombo } from '../point/pointPlacement'

import { PointExplainer } from './PointExplainer'
import { SectionHeader } from './shared'

import type { PointState } from '../../api/app-types'
import type { ReactNode } from 'react'

// Settings › This computer › Point and Ask (macOS 14 or later): the switch, then the shortcut
// and the grants it needs. A shortcut another app holds is said here, where it is changed.

/** The shortcuts main offers (point-and-ask-core.ts), as Electron accelerators. */
const SHORTCUTS = ['Control+Alt+Space', 'Control+Shift+Space', 'Command+Shift+Space']
const EXPLAINED = 'nuphos.pointAndAsk.explained'

function Row({ title, detail, children }: { title: string; detail: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 px-4 py-3.5">
      <div className="min-w-0 flex-1">
        <p className="text-[13.5px] font-medium text-primary">{title}</p>
        <p className="text-[12px] text-tertiary">{detail}</p>
      </div>
      {children}
    </div>
  )
}

/** Point and Ask's state, read again every second while a grant is still off. */
function usePointState() {
  const [state, setState] = useState<PointState | null>(null)
  const waiting =
    !state || (state.enabled && (!state.screenRecording || state.microphone !== 'granted'))

  useEffect(() => {
    if (!waiting) return
    const read = () =>
      window.api.pointState().then(setState, () => {
        // Read again next time.
      })

    void read()
    const id = setInterval(() => void read(), 1000)

    return () => clearInterval(id)
  }, [waiting])

  return [state, setState] as const
}

export function PointAndAskSection() {
  const [state, setState] = usePointState()
  const [askedScreen, setAskedScreen] = useState(false)
  const [explaining, setExplaining] = useState(false)

  const toggle = async (enabled: boolean) => {
    setState(await window.api.pointSetEnabled(enabled))
    if (enabled && !localStorage.getItem(EXPLAINED)) {
      localStorage.setItem(EXPLAINED, '1')
      setExplaining(true)
    }
  }

  return (
    <div>
      <SectionHeader
        title={t('Point and Ask')}
        description={t('Ask Nuphos about what’s on your screen without switching apps.')}
      />
      <div className="divide-y divide-line-control overflow-hidden rounded-xl border border-line-control">
        <Row
          title={t('Point and Ask')}
          detail={t(
            'Point at anything on your screen, say your question, and send it to a task. macOS 14 or later.',
          )}
        >
          <Switch
            label={t('Point and Ask')}
            checked={state?.enabled ?? false}
            disabled={!state}
            onChange={(next) => void toggle(next)}
          />
        </Row>
        {state?.enabled && (
          <>
            <Row
              title={t('Shortcut')}
              detail={t('Press once to start, again or Return to stop, Esc to cancel.')}
            >
              <span className="flex gap-1.5">
                {shortcutCombo(state.shortcut)
                  .split('+')
                  .map((key) => (
                    <Kbd key={key} combo={key} className="px-1.5 py-0.5 text-[12px]" />
                  ))}
              </span>
              {!state.registered && (
                <AppSelect
                  size="sm"
                  value=""
                  placeholder={t('Change')}
                  ariaLabel={t('Change shortcut')}
                  options={SHORTCUTS.filter((item) => item !== state.shortcut).map((item) => ({
                    value: item,
                    label: comboText(shortcutCombo(item)),
                  }))}
                  onValueChange={(shortcut) =>
                    void window.api.pointSetShortcut(shortcut).then(setState)
                  }
                />
              )}
            </Row>
            {!state.registered && (
              // A status that lasts while it is true, so said in place rather than in a toast.
              <div className="flex gap-2 bg-warning/10 px-4 py-3 text-[12.5px] text-secondary">
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-status-warning" />
                {t(
                  '{shortcut} is already in use by macOS or another app, so Point and Ask can’t listen for it. Pick another shortcut.',
                  { shortcut: comboText(shortcutCombo(state.shortcut)) },
                )}
              </div>
            )}
            <PermissionRow
              title={t('Screen Recording')}
              detail={t('Lets Nuphos see the window you point at.')}
              granted={state.screenRecording}
              loading={false}
              onAllow={() => {
                setAskedScreen(true)
                void api.appAskMacPermission('screen')
              }}
            />
            <PermissionRow
              title={t('Microphone')}
              detail={t('Lets you ask by voice. Without it you can still type.')}
              granted={state.microphone === 'granted'}
              loading={false}
              onAllow={() => void window.api.pointAskMicrophone().then(setState)}
            />
          </>
        )}
      </div>
      {state?.enabled && askedScreen && !state.screenRecording && (
        // macOS may apply a new Screen Recording grant only after a restart.
        <div className="mt-3 flex items-center justify-between gap-3 text-[12.5px] text-secondary">
          {t('macOS applies Screen Recording only after you quit and reopen Nuphos.')}
          <Button size="sm" variant="secondary" onClick={() => void api.appRelaunch()}>
            {t('Quit and reopen Nuphos')}
          </Button>
        </div>
      )}
      {explaining && state && (
        <PointExplainer shortcut={state.shortcut} onClose={() => setExplaining(false)} />
      )}
    </div>
  )
}
