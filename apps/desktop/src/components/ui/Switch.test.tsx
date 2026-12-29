import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { themes } from '../../../../../packages/design-tokens/src/tokens.mjs'
import { Switch } from './Switch'

import type { Theme } from '../../../../../packages/design-tokens/src/tokens.mjs'

const TOKENS = {
  'bg-action-primary': 'action.primary',
  'bg-surface-sheet': 'surface.sheet',
} as const

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255

    return channel <= 0.039_28 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })

  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

function color(classes: string, theme: Theme) {
  if (/\bbg-white\b/.test(classes)) return '#FFFFFF'
  const name = Object.entries(TOKENS).find(([token]) => classes.split(' ').includes(token))?.[1]
  const value = name && theme[name]

  assert.ok(typeof value === 'string', `no solid background in "${classes}"`)

  return value
}

// #8964: the on track is near white in dark, where a white thumb could not be seen.
for (const [mode, theme] of Object.entries(themes))
  test(`the on thumb stands out from its track in ${mode}`, () => {
    const markup = renderToStaticMarkup(
      createElement(Switch, { checked: true, onChange: () => {}, label: 'On' }),
    )
    const [track, thumb] = [...markup.matchAll(/class="([^"]*)"/g)].map((match) => match[1]!)
    const [low, high] = [track!, thumb!]
      .map((classes) => luminance(color(classes, theme)))
      .sort((a, b) => a - b)
    const ratio = (high! + 0.05) / (low! + 0.05)

    assert.ok(ratio >= 3, `${mode}: ${ratio.toFixed(2)}:1`)
  })
