import { Dialog } from '@base-ui/react/dialog'

import { Button } from '../../components/ui/button'
import { Kbd } from '../../components/ui/kbd'
import { t } from '../../i18n'
import { comboText } from '../../lib/platform'
import { shortcutCombo } from '../point/pointPlacement'

// Shown once, the first time Point and Ask is turned on: what it does in three steps.

const ORANGE = '#F47A3F'

/** A window outlined as the HUD marks it, the pointer on it, and the shortcut. */
function Sketch({ combo }: { combo: string }) {
  return (
    <div className="relative h-[150px] overflow-hidden rounded-xl bg-gradient-to-br from-surface-sunken to-[#F47A3F1F]">
      <div
        className="absolute left-9 top-5 h-[120px] w-[250px] rounded-xl border-2 p-2.5"
        style={{ borderColor: ORANGE }}
      >
        <div className="flex h-full flex-col gap-3 rounded-lg bg-surface-raised p-3">
          <div className="h-2 w-24 rounded-full bg-line-control" />
          <div className="relative flex-1 rounded-md bg-surface-sunken">
            <div
              className="absolute left-8 top-1/2 size-5 -translate-y-1/2 rounded-full"
              style={{ backgroundColor: ORANGE }}
            />
          </div>
        </div>
      </div>
      <span className="absolute bottom-5 right-2 flex gap-1 rounded-lg bg-surface-raised p-1.5 shadow-sm">
        {combo.split('+').map((key) => (
          <Kbd key={key} combo={key} className="px-1.5 py-0.5 text-[12px]" />
        ))}
      </span>
    </div>
  )
}

function Step({ n, title, detail }: { n: number; title: string; detail: string }) {
  return (
    <li className="flex gap-3">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-sunken text-[12px] text-secondary">
        {n}
      </span>
      <div>
        <p className="text-[13.5px] font-medium text-main">{title}</p>
        <p className="text-[12.5px] text-tertiary">{detail}</p>
      </div>
    </li>
  )
}

export function PointExplainer({ shortcut, onClose }: { shortcut: string; onClose: () => void }) {
  const combo = shortcutCombo(shortcut)

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-modal bg-black/40 backdrop-blur-sm transition-opacity duration-150 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-modal flex w-[460px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-xl border border-line-control bg-surface-sheet p-4 shadow-2xl shadow-black/50 outline-none transition-[opacity,transform] duration-[var(--modal-open-dur)] ease-[var(--modal-ease)] data-[ending-style]:scale-[var(--modal-scale-close)] data-[ending-style]:opacity-0 data-[ending-style]:duration-[var(--modal-close-dur)] data-[starting-style]:scale-[var(--modal-scale)] data-[starting-style]:opacity-0">
          <Sketch combo={combo} />
          <div className="flex flex-col gap-1">
            <Dialog.Title className="text-[17px] font-semibold text-main">
              {t('Point at anything, then ask')}
            </Dialog.Title>
            <Dialog.Description className="text-[13px] text-secondary">
              {t(
                'Ask about what’s on your screen by voice, and send it to a Nuphos task. Your voice is sent to be transcribed. The screenshot leaves your Mac only when you press Send.',
              )}
            </Dialog.Description>
          </div>
          <ol className="flex flex-col gap-3">
            <Step
              n={1}
              title={t('Point')}
              detail={t('Move your pointer over what you’re looking at.')}
            />
            <Step
              n={2}
              title={t('Press {shortcut} and speak', { shortcut: comboText(combo) })}
              detail={t('Nuphos captures that window and listens.')}
            />
            <Step
              n={3}
              title={t('Check and send')}
              detail={t('Review the text and screenshot, then send to a task.')}
            />
          </ol>
          <p className="text-[12.5px] text-tertiary">
            {t('Nuphos asks for Screen Recording and Microphone the first time you use it.')}
          </p>
          <div className="flex justify-end">
            <Button onClick={onClose}>{t('Got it')}</Button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
