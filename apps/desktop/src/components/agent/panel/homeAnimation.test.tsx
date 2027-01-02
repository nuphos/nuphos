import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { SparkleIcon } from './homeAnimation'

// The home stays mounted behind a conversation, where an endless animation goes on drawing.
test('the home mark holds still', () => {
  assert.doesNotMatch(renderToStaticMarkup(createElement(SparkleIcon)), /<animate/)
})
