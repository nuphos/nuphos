/**
 * Writes the color tokens as iOS and Android source, so neither app copies them by hand.
 * `node generate.mjs` updates the files; `--check` only reports the ones that are out of date.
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

    for (const path of stale) console.error(`${path} does not match the design tokens.`)
    if (stale.length > 0) {
      console.error('Run: node packages/design-tokens/src/generate.mjs')
      exit(1)
    }
  }
}
