import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { kotlinSource, outputs, staleFiles, swiftSource, writeFiles } from './generate.mjs'
import { themes } from './tokens.mjs'

/** A token as `{ hex, alpha }`, so both notations compare the same way. */
function flat(value) {
  return typeof value === 'object'
    ? { hex: value.color, alpha: value.alpha }
    : { hex: value, alpha: 1 }
}

/** `surface.sheet` → `surfacesheet`, to look a token up by its name in either language. */
function flatTheme(theme) {
  return Object.fromEntries(
    Object.entries(theme).map(([name, value]) => [name.replace('.', ''), flat(value)]),
  )
}

test('the committed iOS and Android files match the tokens', () => {
  assert.deepEqual(staleFiles(), [], 'run: node packages/design-tokens/src/generate.mjs')
})

test('Swift declares every token with its light and dark value', () => {
  const light = {}
  const dark = {}

  for (const [, name, values] of swiftSource().matchAll(
    /static let (\w+) = Theme\.adaptive\((.+)\)/g,
  )) {
    const value = Object.fromEntries(values.split(', ').map((pair) => pair.split(': ')))

    light[name.toLowerCase()] = {
      hex: value.light.replace('0x', '#'),
      alpha: Number(value.lightAlpha ?? 1),
    }
    dark[name.toLowerCase()] = {
      hex: value.dark.replace('0x', '#'),
      alpha: Number(value.darkAlpha ?? 1),
    }
  }

  assert.deepEqual(
    { light, dark },
    { light: flatTheme(themes.light), dark: flatTheme(themes.dark) },
  )
})

test('Kotlin declares every token with its light and dark value', () => {
  const parsed = { Light: {}, Dark: {} }

  for (const [, name, theme, hex, alpha] of kotlinSource().matchAll(
    /val (\w+)(Light|Dark) = Color\(0xFF(\w{6})\)(?:\.copy\(alpha = ([\d.]+)f\))?$/gm,
  )) {
    parsed[theme][name.toLowerCase()] = { hex: `#${hex}`, alpha: Number(alpha ?? 1) }
  }

  assert.deepEqual(parsed, { Light: flatTheme(themes.light), Dark: flatTheme(themes.dark) })
})

test('names follow each language', () => {
  assert.match(swiftSource(), /static let surfaceSheet = /)
  assert.match(kotlinSource(), /val SurfaceSheetLight = /)
  assert.match(kotlinSource(), /val SurfaceSheetDark = /)
})

test('a missing or hand-edited file is reported, and generating again fixes it', () => {
  const directory = mkdtempSync(join(tmpdir(), 'design-tokens-'))
  const root = pathToFileURL(`${directory}/`)
  const [first, ...others] = Object.keys(outputs)

  try {
    for (const path of Object.keys(outputs)) {
      mkdirSync(dirname(join(directory, path)), { recursive: true })
    }
    assert.deepEqual(staleFiles(root), [first, ...others])

    writeFiles(root)
    assert.deepEqual(staleFiles(root), [])

    appendFileSync(join(directory, first), '// edited\n')
    assert.deepEqual(staleFiles(root), [first])

    writeFiles(root)
    assert.deepEqual(staleFiles(root), [])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
