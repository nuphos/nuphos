// Reading one reply: hold the player's place while the voice list loads, then
// start only if the read is still wanted and the reply is still on screen.

import {
  loadVoices,
  reservationCurrent,
  reserveReadAloud,
  startReadAloud,
  stopReadAloud,
} from './player.ts'
import { prepareSpeech } from './speechCues.ts'
import { pickVoice } from './speechLanguage.ts'

import type { SpeechLanguage } from './speechLanguage.ts'

export type ReadReplyOptions = {
  uiLocale: string
  /** False once the reply is gone or its conversation was switched away from,
   *  which keeps it mounted but hidden. */
  onScreen: () => boolean
  /** The device has no on-device voice for the reply's language. */
  onNoVoice: (language: SpeechLanguage) => void
}

export async function readReply(
  key: string,
  markdown: string,
  { uiLocale, onScreen, onNoVoice }: ReadReplyOptions,
) {
  const speakable = prepareSpeech(markdown, uiLocale)

  if (speakable.chunks.length === 0) return
  // Hold the place while the voice list loads: unmounting this reply or
  // pressing another one meanwhile cancels the start below.
  const ticket = reserveReadAloud(key)
  const voices = await loadVoices()

  if (!reservationCurrent(ticket)) return
  // Switching conversations keeps this one mounted, so the reservation stays:
  // drop the start once the reply is no longer on screen.
  if (!onScreen()) {
    stopReadAloud(key)

    return
  }
  const voice = pickVoice(voices, speakable.language)

  if (!voice) {
    stopReadAloud(key)
    onNoVoice(speakable.language)

    return
  }
  startReadAloud(key, speakable.chunks, voice, ticket)
}
