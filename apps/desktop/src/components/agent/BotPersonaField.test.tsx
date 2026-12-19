import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { BotPersonaField } from './BotPersonaField'

const ignore = () => {
  /* not under test */
}

test('shows the chosen style with its description and the note', () => {
  const html = renderToStaticMarkup(
    createElement(BotPersonaField, { value: 'gentle', onChange: ignore, note: 'Change it later.' }),
  )

  assert.match(html, /Personality/)
  assert.match(html, /Gentle/)
  assert.match(html, /Warm, plain and polite\. Never teases\./)
  assert.match(html, /Change it later\./)
})

test('each of the five styles reads with its own description', () => {
  const descriptions = {
    gentle: /Never teases/,
    professional: /executive assistant/,
    concise: /shortest reply/,
    coach: /next step/,
    cheeky: /Playful and teasing/,
  } as const

  for (const [persona, description] of Object.entries(descriptions)) {
    const html = renderToStaticMarkup(
      createElement(BotPersonaField, {
        value: persona as keyof typeof descriptions,
        onChange: ignore,
      }),
    )

    assert.match(html, description)
  }
})

test('a Bot whose section was edited by hand reads Custom, and one without a section reads empty', () => {
  const custom = renderToStaticMarkup(
    createElement(BotPersonaField, { value: 'custom', onChange: ignore }),
  )

  assert.match(custom, /Custom/)
  assert.match(custom, /Edited by hand in the instructions\./)
  const none = renderToStaticMarkup(
    createElement(BotPersonaField, { value: null, onChange: ignore }),
  )

  assert.doesNotMatch(none, /Edited by hand/)
  assert.doesNotMatch(none, /Never teases/)
  assert.match(none, /No personality set/)
  assert.match(none, /Pick a style to add a personality section/)
})

test('the select locks while a Bot is being created or its style applied', () => {
  const html = renderToStaticMarkup(
    createElement(BotPersonaField, { value: 'cheeky', onChange: ignore, disabled: true }),
  )

  assert.match(html, /disabled=""/)
})
