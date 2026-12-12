import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'

// Deleted teams are not purged and there is no support recovery or export
// flow, so no client text may promise either.
const promises = [/30 days/i, /permanently destroyed/i, /recover or export/i]

const localeDir = new URL('../../i18n/locales/', import.meta.url)
const files = [
  new URL('./DangerZone.tsx', import.meta.url),
  ...readdirSync(localeDir).map((name) => new URL(name, localeDir)),
]

test('team deletion copy does not promise a purge or recovery', () => {
  for (const file of files) {
    const lines = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => /delete[sd]? .*team|team is removed/i.test(line))

    for (const line of lines) {
      for (const promise of promises) {
        assert.doesNotMatch(line, promise, `${file.pathname}: ${line.trim().slice(0, 120)}`)
      }
    }
  }
})
