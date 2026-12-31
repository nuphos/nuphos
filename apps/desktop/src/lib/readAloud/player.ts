// The one reply being read aloud, app-wide. speechSynthesis is a single queue
// per page, so starting a reply cancels whatever was playing.

export type ReadAloudStatus = 'idle' | 'playing'
export type ReadAloudState = { key: string | null; status: ReadAloudStatus }

const IDLE: ReadAloudState = { key: null, status: 'idle' }

let state: ReadAloudState = IDLE
let generation = 0
// The reply pressed but still waiting for the voice list, so stopping it by key
// (unmount, another reply) also cancels its late start.
let pendingKey: string | null = null
const listeners = new Set<() => void>()

function set(next: ReadAloudState) {
  state = next
  for (const listener of listeners) listener()
}

export const readAloudStore = {
  get: () => state,
  subscribe: (listener: () => void) => {
    listeners.add(listener)

    return () => {
      listeners.delete(listener)
    }
  },
}

function synth(): SpeechSynthesis | null {
  return typeof window !== 'undefined' && 'speechSynthesis' in window
    ? window.speechSynthesis
    : null
}

export function readAloudSupported(): boolean {
  return synth() !== null
}

/** Installed voices; Chromium fills the list asynchronously on first use. */
export function loadVoices(timeoutMs = 1500): Promise<SpeechSynthesisVoice[]> {
  const s = synth()

  if (!s) return Promise.resolve([])
  const now = s.getVoices()

  if (now.length > 0) return Promise.resolve(now)

  return new Promise((resolve) => {
    const done = () => {
      window.clearTimeout(timer)
      s.removeEventListener('voiceschanged', done)
      resolve(s.getVoices())
    }
    const timer = window.setTimeout(done, timeoutMs)

    s.addEventListener('voiceschanged', done)
  })
}

export function stopReadAloud(key?: string) {
  if (key !== undefined && state.key !== key && pendingKey !== key) return
  generation += 1
  pendingKey = null
  synth()?.cancel()
  if (state !== IDLE) set(IDLE)
}

/** Stop whatever is reading and hold the place for `key` while its voice loads.
 *  The returned ticket goes to startReadAloud; any stop in between voids it. */
export function reserveReadAloud(key: string): number {
  stopReadAloud()
  pendingKey = key

  return generation
}

/** Whether a reserved read is still wanted: not stopped, unmounted or replaced. */
export function reservationCurrent(ticket: number): boolean {
  return ticket === generation && pendingKey !== null
}

/** Read `chunks` for `key`, one utterance after another. With a ticket from
 *  reserveReadAloud, does nothing once that reservation was cancelled. */
export function startReadAloud(
  key: string,
  chunks: readonly string[],
  voice: SpeechSynthesisVoice,
  ticket?: number,
) {
  const s = synth()

  if (!s || chunks.length === 0) return
  if (ticket !== undefined && !(reservationCurrent(ticket) && pendingKey === key)) return
  stopReadAloud()
  const mine = generation
  const speakFrom = (index: number) => {
    if (mine !== generation) return
    if (index >= chunks.length) {
      stopReadAloud(key)

      return
    }
    const utterance = new SpeechSynthesisUtterance(chunks[index])

    utterance.voice = voice
    utterance.lang = voice.lang
    utterance.onend = () => speakFrom(index + 1)
    utterance.onerror = (event) => {
      // cancel() from stop or a newer reply reports "interrupted"/"canceled".
      if (event.error !== 'interrupted' && event.error !== 'canceled') stopReadAloud(key)
    }
    s.speak(utterance)
  }

  set({ key, status: 'playing' })
  speakFrom(0)
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', () => stopReadAloud())
