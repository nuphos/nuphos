import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// A release builds and tests from nothing: no cache another run wrote may reach what it ships.
const releaseWorkflows = [
  'android-release',
  'release-backend',
  'release-cli',
  'release-desktop',
  'release-ios',
  'release-provenance',
  'runtime-build',
  'runtime-release',
]

test('the release workflows restore and save no cache', () => {
  for (const name of releaseWorkflows) {
    const text = readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), 'utf8')

    assert.doesNotMatch(
      text,
      /uses: (?:Swatinem\/rust-cache|actions\/cache|\.\/\.github\/actions\/openab-binaries)\b/u,
      name,
    )
    // `cache: false` is how setup-go is told not to cache; any other cache line is one.
    assert.doesNotMatch(text, /^ +(?:cache(?!: false$)|cache-from|cache-to): /mu, name)
    assert.doesNotMatch(text, /sccache|kache|RUSTC_WRAPPER/u, name)
    for (const step of text
      .split(/\n(?= +- )/u)
      .filter((s) => /uses: oven-sh\/setup-bun@/u.test(s))) {
      assert.match(step, /^ +no-cache: true$/mu, `${name} lets setup-bun cache Bun`)
    }
    for (const step of text
      .split(/\n(?= +- )/u)
      .filter((s) => /uses: actions\/setup-go@/u.test(s))) {
      assert.match(step, /^ +cache: false$/mu, `${name} lets setup-go cache Go modules`)
    }
  }
})
