import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { botAvatarBackgroundColor, botAvatarScene } from './botAvatarBackgrounds.ts'

test('a tint paints a theme token; a scene paints its bundled illustration', () => {
  assert.equal(botAvatarBackgroundColor('sky'), 'rgb(var(--color-avatar-sky))')
  assert.equal(botAvatarBackgroundColor('from-the-future'), 'rgb(var(--color-avatar-white))')
  assert.equal(botAvatarScene('sky'), undefined)
  assert.equal(botAvatarScene('winter-grove'), '/bot-avatar-backgrounds/winter-grove.svg')
  assert.equal(
    botAvatarBackgroundColor('winter-grove'),
    'url(/bot-avatar-backgrounds/winter-grove.svg) center / cover',
  )
})

// AgentAvatar inlines the scene and blinks its three lights in this order.
test('the Winter grove scene is a safe vector with three lights', () => {
  const svg = readFileSync(
    new URL('../../public/bot-avatar-backgrounds/winter-grove.svg', import.meta.url),
    'utf8',
  )

  assert.match(svg, /viewBox="0 0 256 256"/)
  assert.doesNotMatch(svg, /<image|<script|<foreignObject|\son\w+=|data:|href=/)
  assert.equal(svg.match(/<g class="shine" opacity="0">/g)?.length, 3)
})

// Mobile bundles its own copy of each scene, as it does for the faces.
test('iOS and Android bundle the exact Winter grove scene', () => {
  const desktop = readFileSync(
    new URL('../../public/bot-avatar-backgrounds/winter-grove.svg', import.meta.url),
  )
  const ios = new URL(
    '../../../ios/BotAvatars/BotAvatars.xcassets/bot-background-winter-grove.imageset/winter-grove.svg',
    import.meta.url,
  )
  const android = new URL(
    '../../../android/app/src/main/assets/bot-avatar-backgrounds/winter-grove.svg',
    import.meta.url,
  )

  assert.deepEqual(readFileSync(ios), desktop)
  assert.deepEqual(readFileSync(android), desktop)
})
