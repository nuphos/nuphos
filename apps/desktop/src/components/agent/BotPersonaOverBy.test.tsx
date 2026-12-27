import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

type Option = { value: string; description?: string; disabled?: boolean }

let shown: Option[] = []

mock.module('../ui/select', () => ({
  AppSelect: ({ options }: { options: Option[] }) => {
    shown = options

    return null
  },
}))

const { BotPersonaField } = await import('./BotPersonaField')

const ignore = () => {
  /* not under test */
}

test('a style that would put the instructions over the limit cannot be picked and says by how much', () => {
  renderToStaticMarkup(
    createElement(BotPersonaField, {
      value: 'gentle',
      onChange: ignore,
      overBy: { cheeky: 120, gentle: 50 },
    }),
  )
  const byValue = Object.fromEntries(shown.map((option) => [option.value, option]))

  assert.equal(byValue.cheeky?.disabled, true)
  assert.match(byValue.cheeky?.description ?? '', /120 characters over the limit/)
  assert.equal(byValue.coach?.disabled, false)
  // The style already in use stays selectable.
  assert.equal(byValue.gentle?.disabled, false)
})
