import assert from 'node:assert/strict'
import test from 'node:test'

// A stand-in for the browser speech queue: speak() queues, end() finishes the
// current utterance, cancel() drops the queue and reports "interrupted".
type FakeUtterance = {
  text: string
  voice: unknown
  lang: string
  onend: (() => void) | null
  onerror: ((event: { error: string }) => void) | null
}

const queue: FakeUtterance[] = []
const fakeSynth = {
  speak: (u: FakeUtterance) => queue.push(u),
  cancel: () => {
    for (const u of queue.splice(0)) u.onerror?.({ error: 'interrupted' })
  },
  getVoices: () => [],
}
const finishCurrent = () => queue.shift()?.onend?.()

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

const { readAloudStore, startReadAloud, stopReadAloud } = await import('./player.ts')

const voice = { lang: 'en-US', name: 'Samantha' } as SpeechSynthesisVoice

test('starting plays, and stop returns to idle', () => {
  startReadAloud('a', ['One.', 'Two.'], voice)
  assert.deepEqual(readAloudStore.get(), { key: 'a', status: 'playing' })
  stopReadAloud('a')
  assert.deepEqual(readAloudStore.get(), { key: null, status: 'idle' })
  assert.equal(queue.length, 0)
})

test('reading every chunk to the end returns to idle', () => {
  startReadAloud('a', ['One.', 'Two.'], voice)
  finishCurrent()
  assert.equal(readAloudStore.get().status, 'playing')
  assert.equal(queue[0]?.text, 'Two.')
  finishCurrent()
  assert.deepEqual(readAloudStore.get(), { key: null, status: 'idle' })
})

test('starting another reply stops the one playing', () => {
  startReadAloud('a', ['One.'], voice)
  startReadAloud('b', ['Other.'], voice)
  assert.deepEqual(readAloudStore.get(), { key: 'b', status: 'playing' })
  assert.deepEqual(
    queue.map((u) => u.text),
    ['Other.'],
  )
  // Stopping a reply that is no longer playing leaves the current one alone.
  stopReadAloud('a')
  assert.equal(readAloudStore.get().key, 'b')
  stopReadAloud()
})
