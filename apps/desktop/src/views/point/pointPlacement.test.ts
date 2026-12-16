import assert from 'node:assert/strict'
import { test } from 'node:test'

import { cardPosition, shortcutCombo, windowName } from './pointPlacement.ts'

const display = { width: 1440, height: 900 }
const card = { width: 320, height: 160 }

test('the card sits 36 right of and 40 below the pointer', () => {
  assert.deepEqual(cardPosition({ x: 400, y: 300 }, card, display), { x: 436, y: 340 })
})

test('near the right and bottom edges it flips to the left and above', () => {
  assert.deepEqual(cardPosition({ x: 1300, y: 800 }, card, display), { x: 944, y: 600 })
})

test('a card that fits neither way stays on the display', () => {
  assert.deepEqual(cardPosition({ x: 200, y: 100 }, { width: 320, height: 860 }, display), {
    x: 236,
    y: 16,
  })
})

test('the window is named by its app, then its title when it has one', () => {
  assert.equal(windowName({ app: 'Safari', title: 'Billing' }), 'Safari — Billing')
  assert.equal(windowName({ app: 'Finder', title: '' }), 'Finder')
})

test('a shortcut reads as the keys on a Mac', () => {
  assert.equal(shortcutCombo('Control+Alt+Space'), 'ctrl+Alt+Space')
  assert.equal(shortcutCombo('Shift+Command+Space'), 'Shift+mod+Space')
})
