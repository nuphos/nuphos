#!/usr/bin/env node
// Writes the reaction picker's emoji, in each app language, to
// app/src/main/assets/emoji/<locale>.json from the emojibase-data Desktop
// already pins, so both apps offer the same set with the same names.
//
//   (cd apps/desktop && pnpm install)
//   node apps/android/scripts/emoji-data.mjs [path/to/emojibase-data]
//
// Each file is {"groups": [name, ...], "emoji": [[emoji, group, label, tags], ...]}
// in emojibase order. Skin tones and the component group are left out, as on
// Desktop, and so is every emoji newer than Emoji 17: the backend checks a
// reaction against `\p{RGI_Emoji}`, which does not know Emoji 18 yet.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = process.argv[2] ?? join(here, '../../desktop/node_modules/emojibase-data')
const out = join(here, '../app/src/main/assets/emoji')
const NEWEST_ACCEPTED_VERSION = 17

// App locale (values-<qualifier>) -> emojibase locale. Emojibase has no Indonesian names.
const LOCALES = {
  en: 'en',
  es: 'es',
  fr: 'fr',
  ja: 'ja',
  ko: 'ko',
  th: 'th',
  'zh-CN': 'zh',
  'zh-TW': 'zh-hant',
}

const read = (locale, file) => JSON.parse(readFileSync(join(source, locale, file), 'utf8'))
const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1)

const version = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')).version
if (version !== '18.0.0') throw new Error(`expected emojibase-data 18.0.0, found ${version}`)
mkdirSync(out, { recursive: true })

for (const [app, locale] of Object.entries(LOCALES)) {
  const messages = read(locale, 'messages.json')
  const groups = messages.groups.filter((group) => group.key !== 'component')
  const index = new Map(groups.map((group, at) => [group.order, at]))
  const emoji = read(locale, 'data.json').flatMap((entry) =>
    entry.group === undefined || !index.has(entry.group) || entry.version > NEWEST_ACCEPTED_VERSION
      ? []
      : [[entry.emoji, index.get(entry.group), capitalize(entry.label), (entry.tags ?? []).join(' ')]],
  )
  const data = { groups: groups.map((group) => capitalize(group.message)), emoji }

  writeFileSync(join(out, `${app}.json`), `${JSON.stringify(data)}\n`)
  console.log(`${app}: ${emoji.length} emoji`)
}
