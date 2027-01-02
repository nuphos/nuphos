import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const faces: { file: string; looping?: boolean }[] = []

mock.module('../agent/BotAvatarImage', () => ({
  BotAvatarImage: (props: { file: string; looping?: boolean }) => {
    faces.push(props)

    return null
  },
}))
const { BotStartIntro } = await import('./BotStartIntro')
const noop = () => {}

// Bots rests on this page, so a face that loops here keeps the window drawing all day.
test('the faces on the New Bot page rest until pointed at', () => {
  renderToStaticMarkup(
    createElement(BotStartIntro, { onCreate: noop, onTemplate: noop, onImport: noop }),
  )
  assert.equal(faces.length, 3)
  assert.ok(faces.every((face) => !face.looping))
})
