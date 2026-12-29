/**
 * Writes the color tokens as iOS and Android source, so neither app copies them by hand.
 * `node generate.mjs` updates the files; `--check` only reports the ones that are out of date,
 * and the colors two iOS targets still copy by hand that no longer match.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { argv, exit } from 'node:process'
import { fileURLToPath } from 'node:url'

import { isTranslucent, themes } from './tokens.mjs'

const REPOSITORY = new URL('../../../', import.meta.url)
const NOTICE = `// Generated from packages/design-tokens/src/tokens.mjs. Do not edit by hand.
// To update: node packages/design-tokens/src/generate.mjs
`

const capitalize = (word) => word[0].toUpperCase() + word.slice(1)

/** `surface.sheet` → `SurfaceSheet`. */
function pascalCase(name) {
  return name.split('.').map(capitalize).join('')
}

/** `surface.sheet` → `surfaceSheet`. */
function camelCase(name) {
  const [group, key] = name.split('.')

  return group + capitalize(key)
}

/** One entry per token, with a blank line between groups. */
function eachToken(render) {
  const groups = Object.groupBy(Object.keys(themes.light), (name) => name.split('.')[0])

  return Object.values(groups)
    .map((names) =>
      names.map((name) => render(name, themes.light[name], themes.dark[name])).join('\n'),
    )
    .join('\n\n')
}

function hexDigits(value) {
  return (isTranslucent(value) ? value.color : value).slice(1)
}

export function swiftSource() {
  const colors = eachToken((name, light, dark) => {
    const values = [`light: 0x${hexDigits(light)}`, `dark: 0x${hexDigits(dark)}`]

    if (isTranslucent(light)) values.push(`lightAlpha: ${light.alpha}`)
    if (isTranslucent(dark)) values.push(`darkAlpha: ${dark.alpha}`)

    return `    static let ${camelCase(name)} = Theme.adaptive(${values.join(', ')})`
  })

  return `${NOTICE}
import SwiftUI

/// Every shared color token, following the system appearance. Views read \`Theme\`, which names them by use.
enum DesignTokens {
${colors}
}
`
}

export function kotlinSource() {
  const color = (value) =>
    `Color(0xFF${hexDigits(value)})` +
    (isTranslucent(value) ? `.copy(alpha = ${value.alpha}f)` : '')
  const colors = eachToken((name, light, dark) =>
    [
      `internal val ${pascalCase(name)}Light = ${color(light)}`,
      `internal val ${pascalCase(name)}Dark = ${color(dark)}`,
    ].join('\n'),
  )

  return `${NOTICE}
package ai.nuphos.android.ui.theme

import androidx.compose.ui.graphics.Color

${colors}
`
}

/** Each generated file, by its path from the repository root. */
export const outputs = {
  'apps/ios/Shared/DesignTokens.generated.swift': swiftSource,
  'apps/android/app/src/main/java/ai/nuphos/android/ui/theme/DesignTokens.generated.kt':
    kotlinSource,
}

function read(url) {
  try {
    return readFileSync(url, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  }
}

const WATCH_THEME = 'apps/ios/WatchDevelopment/Watch/WatchTheme.swift'
const BOT_AVATARS = 'apps/ios/BotAvatars/BotAvatars.swift'

/** The dark token behind each color of the Watch app's `Ink`. */
const WATCH_INK = {
  canvas: 'surface.canvas',
  surface: 'surface.sheet',
  sunken: 'surface.sunken',
  text: 'text.primary',
  secondary: 'text.secondary',
  muted: 'text.tertiary',
  running: 'status.success',
  needsYou: 'status.attention',
}

/** Every `name<separator>0xRRGGBB` in `source`, as `{ name: '#RRGGBB' }`. */
function swiftColors(source, pattern) {
  return Object.fromEntries(
    Array.from(source.matchAll(pattern), ([, name, hex]) => [name, `#${hex.toUpperCase()}`]),
  )
}

function differences(path, expected, actual) {
  return [...new Set([...Object.keys(expected), ...Object.keys(actual)])]
    .filter((name) => expected[name] !== actual[name])
    .map(
      (name) =>
        `${path}: ${name} is ${actual[name] ?? 'missing'}, the tokens say ${expected[name] ?? 'nothing'}`,
    )
}

/**
 * The Watch app and the Bot avatars build without `Theme`, so they keep plain values by hand.
 * Lists each one that differs from its token. `avatar.white` is no tint: a Bot without one sits on white.
 */
export function copyDifferences(root = REPOSITORY) {
  const avatars = Object.entries(themes.light)
    .filter(([name]) => name.startsWith('avatar.') && name !== 'avatar.white')
    .map(([name, value]) => [name.slice('avatar.'.length), value])
  const ink = Object.entries(WATCH_INK).map(([name, token]) => [name, themes.dark[token]])
  const tints = read(new URL(BOT_AVATARS, root))?.match(/static let backgrounds:.*?\n {4}\]/s)?.[0]

  return [
    ...differences(
      WATCH_THEME,
      Object.fromEntries(ink),
      swiftColors(
        read(new URL(WATCH_THEME, root)) ?? '',
        /static let (\w+) = Color\(rgb: 0x(\w{6})\)/g,
      ),
    ),
    ...differences(
      BOT_AVATARS,
      Object.fromEntries(avatars),
      swiftColors(tints ?? '', /"(\w+)": 0x(\w{6})/g),
    ),
  ]
}

/** The generated files whose content differs from what the tokens produce now. */
export function staleFiles(root = REPOSITORY) {
  return Object.keys(outputs).filter((path) => read(new URL(path, root)) !== outputs[path]())
}

export function writeFiles(root = REPOSITORY) {
  for (const [path, source] of Object.entries(outputs)) writeFileSync(new URL(path, root), source())
}

if (argv[1] === fileURLToPath(import.meta.url)) {
  if (!argv.includes('--check')) {
    writeFiles()
  } else {
    const stale = staleFiles()
    const copies = copyDifferences()

    for (const path of stale) console.error(`${path} does not match the design tokens.`)
    if (stale.length > 0) {
      console.error('Run: node packages/design-tokens/src/generate.mjs')
    }
    for (const difference of copies) console.error(difference)
    if (copies.length > 0) console.error('Change these by hand to match the tokens.')
    if (stale.length + copies.length > 0) exit(1)
  }
}
