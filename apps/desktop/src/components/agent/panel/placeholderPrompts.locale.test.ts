import assert from 'node:assert/strict'
import { test } from 'node:test'

// The locale is read once at load, so pick Spanish before the first import.
const events = new EventTarget()

Object.assign(globalThis, {
  window: globalThis,
  addEventListener: events.addEventListener.bind(events),
})
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: (key: string) => (key === 'nuphos.locale' ? 'es' : null) },
})

const { AGENT_PLACEHOLDER_PROMPTS } = await import('./constants.ts')
const { PRESETS } = await import('./stall.ts')

test('the composer example prompts follow the UI language', () => {
  assert.equal(
    AGENT_PLACEHOLDER_PROMPTS[0],
    'Revisa los pull requests abiertos de nuestro repositorio principal.',
  )
})

test('the starter prompts a new chat sends follow the UI language', () => {
  assert.equal(
    PRESETS[0].prompt,
    '¿Por qué mi pod está atascado en CrashLoopBackOff y cómo lo soluciono?',
  )
})
