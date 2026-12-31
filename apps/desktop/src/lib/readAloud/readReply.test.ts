import assert from 'node:assert/strict'
import test from 'node:test'

// A stand-in for the browser speech queue whose voice list starts empty, as
// Chromium's does on first use, until loadAll() fires "voiceschanged".
type FakeUtterance = { text: string; onerror: ((event: { error: string }) => void) | null }

const spoken: string[] = []
const queue: FakeUtterance[] = []
const listeners = new Set<() => void>()
const samantha = { name: 'Samantha', lang: 'en-US', localService: true, default: true }
let voices: (typeof samantha)[] = []

const fakeSynth = {
  speak: (u: FakeUtterance) => {
    spoken.push(u.text)
    queue.push(u)
  },
  cancel: () => {
    for (const u of queue.splice(0)) u.onerror?.({ error: 'interrupted' })
  },
  getVoices: () => voices,
  addEventListener: (_: string, listener: () => void) => listeners.add(listener),
  removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
}
const loadAll = () => {
  voices = [samantha]
  for (const listener of listeners) listener()
}

Object.assign(globalThis, {
  window: Object.assign(globalThis, {
    speechSynthesis: fakeSynth,
    addEventListener: () => {
      // The pagehide listener is never fired here.
    },
  }),
  SpeechSynthesisUtterance: class {
    text: string
    voice: unknown = null
    lang = ''
    onend = null
    onerror = null
    constructor(text: string) {
      this.text = text
    }
  },
})

const { readAloudStore, stopReadAloud } = await import('./player.ts')
const { readReply } = await import('./readReply.ts')

const REPLY = 'Restarted the deployment. Everything looks healthy now.'

test.beforeEach(() => {
  stopReadAloud()
  spoken.length = 0
  voices = []
})

test('a reply still on screen starts once the voices load', async () => {
  const reading = readReply('a', REPLY, {
    uiLocale: 'zh-TW',
    onScreen: () => true,
    onNoVoice: () => assert.fail('a voice is installed'),
  })

  loadAll()
  await reading
  assert.deepEqual(spoken, [REPLY])
  assert.deepEqual(readAloudStore.get(), { key: 'a', status: 'playing' })
})

test('switching conversations while the voices load drops the start', async () => {
  let onScreen = true
  const reading = readReply('a', REPLY, {
    uiLocale: 'zh-TW',
    onScreen: () => onScreen,
    onNoVoice: () => assert.fail('the reply left the screen first'),
  })

  // The conversation stays mounted but hidden, so nothing unmounts to cancel it.
  onScreen = false
  loadAll()
  await reading
  assert.deepEqual(spoken, [])
  assert.deepEqual(readAloudStore.get(), { key: null, status: 'idle' })
})

test('no on-device voice for the language reports it and stays idle', async () => {
  const missing: string[] = []

  await readReply('a', REPLY, {
    uiLocale: 'zh-TW',
    onScreen: () => true,
    onNoVoice: (language) => missing.push(language),
  })
  assert.deepEqual(missing, ['en'])
  assert.deepEqual(spoken, [])
  assert.deepEqual(readAloudStore.get(), { key: null, status: 'idle' })
})
