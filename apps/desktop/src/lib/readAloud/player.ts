// The one reply being read aloud, app-wide. speechSynthesis is a single queue
// per page, so starting a reply cancels whatever was playing.

export type ReadAloudStatus = 'idle' | 'playing' | 'paused'
export type ReadAloudState = { key: string | null; status: ReadAloudStatus }

const IDLE: ReadAloudState = { key: null, status: 'idle' }

let state: ReadAloudState = IDLE
let generation = 0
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
  if (key !== undefined && state.key !== key) return
  generation += 1
  synth()?.cancel()
  if (state !== IDLE) set(IDLE)
}

export function pauseReadAloud() {
  if (state.status !== 'playing') return
  synth()?.pause()
  set({ ...state, status: 'paused' })
}

export function resumeReadAloud() {
  if (state.status !== 'paused') return
  synth()?.resume()
  set({ ...state, status: 'playing' })
}

/** Read `chunks` for `key`, one utterance after another. */
export function startReadAloud(
  key: string,
  chunks: readonly string[],
  voice: SpeechSynthesisVoice,
) {
  const s = synth()

  if (!s || chunks.length === 0) return
  stopReadAloud()
  // A queue cancelled while paused stays paused in Chromium.
  if (s.paused) s.resume()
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
