import { Pause, Play, Square, Volume2 } from 'lucide-react'
import { useCallback, useEffect, useRef } from 'react'

import { locale, t } from '../../../i18n'
import { isMac } from '../../../lib/platform'
import {
  loadVoices,
  pauseReadAloud,
  resumeReadAloud,
  startReadAloud,
  stopReadAloud,
} from '../../../lib/readAloud/player'
import { toSpeakableText } from '../../../lib/readAloud/speakableText'
import { detectSpeechLanguage, pickVoice } from '../../../lib/readAloud/speechLanguage'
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
  if (isMac) return t('Add a voice for this language in System Settings > Accessibility.')

  return t('Add a voice for this language in Settings > Time & language > Speech.')
}

async function read(key: string, markdown: string) {
  const speakable = toSpeakableText(markdown, {
    codeBlock: t('Code block skipped.'),
    table: t('Table skipped.'),
    code: t('code'),
    link: t('link'),
    truncated: t('The rest of this reply is on screen.'),
  })

  if (speakable.chunks.length === 0) return
  const language = detectSpeechLanguage(speakable.plain, locale)
  const voice = pickVoice(await loadVoices(), language)

  if (!voice) {
    toast.error(
      t('No {language} voice on this device', { language: languageName(language) }),
      noVoiceHint(),
    )

    return
  }
  startReadAloud(key, speakable.chunks, voice)
}

/** Read aloud, then pause/resume and stop while this reply is playing. */
export function ReadAloudButton({ messageKey, text }: { messageKey: string; text: string }) {
  const status = useReadAloudStatus(messageKey)
  const onMain = useCallback(() => {
    if (status === 'playing') pauseReadAloud()
    else if (status === 'paused') resumeReadAloud()
    else void read(messageKey, text)
  }, [status, messageKey, text])

  const buttonRef = useRef<HTMLButtonElement>(null)
  const active = status !== 'idle'

  // Closing the conversation unmounts its replies: stop the one reading.
  useEffect(() => () => stopReadAloud(messageKey), [messageKey])
  // Switching away keeps the conversation mounted but hidden (display: none,
  // inert): while reading, check for that and stop. A resize observer misses
  // it when the window is in the background, so poll instead.
  useEffect(() => {
    const button = buttonRef.current

    if (!active || !button) return
    const timer = window.setInterval(() => {
      if (!button.isConnected || button.closest('[inert]') || !button.checkVisibility()) {
        stopReadAloud(messageKey)
      }
    }, HIDDEN_CHECK_MS)

    return () => window.clearInterval(timer)
  }, [active, messageKey])

  let label = t('Read aloud')
  let Icon = Volume2

  if (status === 'playing') {
    label = t('Pause reading')
    Icon = Pause
  } else if (status === 'paused') {
    label = t('Resume reading')
    Icon = Play
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={onMain}
        className={active ? `${BUTTON} bg-state-selected text-main` : BUTTON}
        title={label}
        aria-label={label}
      >
        <Icon className="h-3.5 w-3.5" strokeWidth={1.8} />
      </button>
      {active && (
        <button
          type="button"
          onClick={() => stopReadAloud(messageKey)}
          className={BUTTON}
          title={t('Stop reading')}
          aria-label={t('Stop reading')}
        >
          <Square className="h-3 w-3" strokeWidth={2} fill="currentColor" />
        </button>
      )}
    </>
  )
}
