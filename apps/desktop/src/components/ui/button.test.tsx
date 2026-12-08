import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const { Button } = await import('./button')
const { createRoot } = await import('react-dom/client')

// #5561: Button joins classes with clsx, so a caller's h-/px-/text- class sat beside the
// size's own and the stylesheet order picked the winner. The compact size carries its own.
test('the xs size is a 24px button with 8px padding and 12px text, and nothing larger', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(createElement(Button, { size: 'xs', variant: 'ghost' }, 'Free space')),
  )
  const classes = new Set(container.querySelector('button')?.className.split(/\s+/))

  for (const wanted of ['h-6', 'px-2', 'text-[12px]']) assert.ok(classes.has(wanted), wanted)
  for (const unwanted of ['h-8', 'px-2.5', 'text-[13px]'])
    assert.ok(!classes.has(unwanted), unwanted)

  await act(() => root.unmount())
})

test('the composer status banner action uses the xs size, not sm with overrides', () => {
  const src = readFileSync(join(import.meta.dirname, '../agent/panel/ReadOnlyNotice.tsx'), 'utf8')
  const banner = src.slice(src.indexOf('export function AgentStatusBanner'))
  const action = banner.slice(banner.indexOf('{action && ('), banner.indexOf('{putAway && ('))

  assert.match(action, /size="xs"/)
  assert.doesNotMatch(action, /className="[^"]*\b(h-|px-|text-\[)/)
})

// #5571: a caller's size override beats the size's own class, whether it shrinks or grows it.
const overrides = [
  {
    size: 'sm',
    className: 'h-7 rounded-md px-2.5 text-[11px]',
    gone: ['h-8', 'rounded-lg', 'text-[13px]'],
  },
  { size: 'sm', className: 'h-7 px-2', gone: ['h-8', 'px-2.5'] },
  {
    size: 'md',
    className: 'h-auto rounded px-1.5 text-[10px]',
    gone: ['h-9', 'rounded-[10px]', 'px-3', 'text-[14px]'],
  },
  { size: 'sm', className: 'rounded-full px-0', gone: ['rounded-lg', 'px-2.5'] },
  { size: 'sm', className: 'h-10 px-4', gone: ['h-8', 'px-2.5'] },
] as const

for (const { size, className, gone } of overrides)
  test(`a ${size} Button with "${className}" keeps the override and drops the size's own`, async () => {
    const container = dom.document.createElement('div')

    dom.document.body.append(container)
    const root = createRoot(container as unknown as HTMLElement)

    await act(() => root.render(createElement(Button, { size, className }, 'Open')))
    const classes = new Set(container.querySelector('button')?.className.split(/\s+/))

    for (const wanted of className.split(' ')) assert.ok(classes.has(wanted), wanted)
    for (const unwanted of gone) assert.ok(!classes.has(unwanted), unwanted)

    await act(() => root.unmount())
  })

test('merging leaves the variant colors and the base classes alone', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(createElement(Button, { variant: 'primary', className: 'text-[11px]' }, 'Go')),
  )
  const classes = new Set(container.querySelector('button')?.className.split(/\s+/))

  for (const kept of [
    'bg-action-primary',
    'text-inverse',
    'inline-flex',
    'font-medium',
    'text-[11px]',
  ])
    assert.ok(classes.has(kept), kept)

  await act(() => root.unmount())
})
