import { Square, Volume2 } from 'lucide-react'
import { useCallback, useEffect, useRef } from 'react'

import { locale, t } from '../../../i18n'
import { isMac } from '../../../lib/platform'
import { stopReadAloud } from '../../../lib/readAloud/player'
import { readReply } from '../../../lib/readAloud/readReply'
import { useReadAloudStatus } from '../../../lib/readAloud/useReadAloudStatus'
import { toast } from '../../ui/toast'

const HIDDEN_CHECK_MS = 500

const BUTTON =
  'flex h-7 w-7 items-center justify-center rounded-md text-tertiary transition-colors hover:bg-state-hover hover:text-main outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-line-focus'

function languageName(language: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(language) ?? language
  } catch {
    return language
  }
}

function noVoiceHint(): string {
  if (isMac)
    return t('Add a voice for this language in System Settings > Accessibility > Spoken Content.')

  return t('Add a voice for this language in Settings > Time & language > Speech.')
}

/** Whether the button is gone or in a conversation switched away from
 *  (kept mounted but hidden: display: none, inert). */
function hidden(button: HTMLButtonElement | null): boolean {
  return !button?.isConnected || button.closest('[inert]') !== null || !button.checkVisibility()
}

function showNoVoice(language: string) {
  toast.error(
    t('No {language} voice on this device', { language: languageName(language) }),
    noVoiceHint(),
  )
}

/** One button in one place: a speaker reads the reply, a stop square while it plays. */
export function ReadAloudButton({ messageKey, text }: { messageKey: string; text: string }) {
  const playing = useReadAloudStatus(messageKey) === 'playing'
  const buttonRef = useRef<HTMLButtonElement>(null)
  const onClick = useCallback(() => {
    if (playing) stopReadAloud(messageKey)
    else
      void readReply(messageKey, text, {
        uiLocale: locale,
        onScreen: () => !hidden(buttonRef.current),
        onNoVoice: showNoVoice,
      })
  }, [playing, messageKey, text])

  // Closing the conversation unmounts its replies: stop the one reading.
  useEffect(() => () => stopReadAloud(messageKey), [messageKey])
  // Switching away keeps the conversation mounted but hidden (display: none,
  // inert): while reading, check for that and stop. A resize observer misses
  // it when the window is in the background, so poll instead.
  useEffect(() => {
    const button = buttonRef.current

    if (!playing || !button) return
    const timer = window.setInterval(() => {
      if (hidden(button)) stopReadAloud(messageKey)
    }, HIDDEN_CHECK_MS)

    return () => window.clearInterval(timer)
  }, [playing, messageKey])

  const label = playing ? t('Stop reading') : t('Read aloud')

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onClick}
      className={playing ? `${BUTTON} bg-state-selected text-main` : BUTTON}
      title={label}
      aria-label={label}
    >
      {playing ? (
        <Square className="h-3 w-3" strokeWidth={2} fill="currentColor" />
      ) : (
        <Volume2 className="h-3.5 w-3.5" strokeWidth={1.8} />
      )}
    </button>
  )
}
