import { useSyncExternalStore } from 'react'

import { isMac, isWindows } from '../platform'

import { readAloudStore, readAloudSupported } from './player'

import type { ReadAloudStatus } from './player'

// Linux Chromium needs speech-dispatcher, which the app does not enable, so it
// has no voices at all; there is nothing the user could do with the button.
export const readAloudAvailable = (isMac || isWindows) && readAloudSupported()

/** This reply's read-aloud status; idle while another reply is playing. */
export function useReadAloudStatus(key: string): ReadAloudStatus {
  const state = useSyncExternalStore(readAloudStore.subscribe, readAloudStore.get)

  return state.key === key ? state.status : 'idle'
}
