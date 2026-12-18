import { Square, Volume2 } from 'lucide-react'
import { useCallback, useEffect, useRef } from 'react'

import { locale, t } from '../../../i18n'
import { isMac } from '../../../lib/platform'
import {
  loadVoices,
  reservationCurrent,
  reserveReadAloud,
  startReadAloud,
  stopReadAloud,
} from '../../../lib/readAloud/player'
import { prepareSpeech } from '../../../lib/readAloud/speechCues'
import { pickVoice } from '../../../lib/readAloud/speechLanguage'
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

async function read(key: string, markdown: string) {
  const speakable = prepareSpeech(markdown, locale)

  if (speakable.chunks.length === 0) return
  // Hold the place while the voice list loads: unmounting this reply or
  // pressing another one meanwhile cancels the start below.
  const ticket = reserveReadAloud(key)
  const voices = await loadVoices()

  if (!reservationCurrent(ticket)) return
  const voice = pickVoice(voices, speakable.language)

  if (!voice) {
    stopReadAloud(key)
    toast.error(
      t('No {language} voice on this device', { language: languageName(speakable.language) }),
      noVoiceHint(),
    )

    return
  }
  startReadAloud(key, speakable.chunks, voice, ticket)
}

/** One button in one place: a speaker reads the reply, a stop square while it plays. */
export function ReadAloudButton({ messageKey, text }: { messageKey: string; text: string }) {
  const playing = useReadAloudStatus(messageKey) === 'playing'
  const onClick = useCallback(() => {
    if (playing) stopReadAloud(messageKey)
    else void read(messageKey, text)
  }, [playing, messageKey, text])

  const buttonRef = useRef<HTMLButtonElement>(null)

  // Closing the conversation unmounts its replies: stop the one reading.
  useEffect(() => () => stopReadAloud(messageKey), [messageKey])
  // Switching away keeps the conversation mounted but hidden (display: none,
  // inert): while reading, check for that and stop. A resize observer misses
  // it when the window is in the background, so poll instead.
  useEffect(() => {
    const button = buttonRef.current

    if (!playing || !button) return
    const timer = window.setInterval(() => {
      if (!button.isConnected || button.closest('[inert]') || !button.checkVisibility()) {
        stopReadAloud(messageKey)
      }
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
