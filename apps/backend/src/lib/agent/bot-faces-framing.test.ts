import { readdirSync, readFileSync } from 'node:fs'

import { describe, expect, test } from 'bun:test'

// Every surface draws these files centred on its disc, so the face is centred by the
// artwork itself. Most characters look left, which puts their eyes a little left of 128.
const dir = new URL('./bot-faces/', import.meta.url)
const repo = new URL('../../../../../', import.meta.url)

const numbers = (text: string) => (text.match(/-?\d*\.?\d+/g) ?? []).map(Number)

/** The x of the point halfway across both eyes, on the 256 canvas. */
function eyeMiddle(svg: string) {
  const [x = 0, , scale = 1] = numbers(
    /class="bot-body"><g transform="([^"]+)"/.exec(svg)?.[1] ?? '',
  )
  const xs = [...svg.matchAll(/<g class="bot-eye">([\s\S]*?)<\/g>/g)].flatMap(([, eye = '']) =>
    [...eye.matchAll(/<path d="([^"]+)"[^>]*?transform="translate\(([^)]+)\)"/g)].flatMap(
      ([, d = '', at = '']) => {
        const [left = 0] = numbers(at)

        return numbers(d)
          .filter((_, i) => i % 2 === 0)
          .map((point) => point + left)
      },
    ),
  )

  return x + (scale * (Math.min(...xs) + Math.max(...xs))) / 2
}

describe('built-in Bot faces', () => {
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.svg'))) {
    const name = file.slice(0, -4)
    const svg = readFileSync(new URL(file, dir), 'utf8')

    test(`${name} is framed on its face`, () => {
      const middle = eyeMiddle(svg)

      expect(middle).toBeGreaterThanOrEqual(95)
      expect(middle).toBeLessThanOrEqual(133)
    })

    test(`${name} is the same artwork on iOS and Android`, () => {
      for (const copy of [
        `apps/ios/BotAvatars/BotAvatars.xcassets/bot-avatar-${name}.imageset/${file}`,
        `apps/android/app/src/main/assets/bot-avatars/${file}`,
      ])
        expect(readFileSync(new URL(copy, repo), 'utf8')).toBe(svg)
    })
  }
})
