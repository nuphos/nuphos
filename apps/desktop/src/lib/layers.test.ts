import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { test } from 'node:test'

import { LAYERS, layerUtility, tailwindZIndex } from './layers.ts'

// One z-index scale for overlays (#5817). Two systems on different numbers put
// the step-up prompt (Modal, z-50) under a confirm dialog (z-1000), out of reach.

const SRC = join(import.meta.dirname, '..')

/** Stock `z-0` … `z-50` stays for stacking inside the page; anything higher is an overlay. */
const PAGE_MAX = 50

/** Files allowed a z-index of their own, and why. */
const EXEMPT: Record<string, string> = {
  // Injected into third-party pages in the in-app browser, not into this app.
  'lib/browserAnnotate.ts': 'runs in a guest page',
  // The launch splash, shown before the app renders and over all of it.
  'lib/firstLaunchIntro.css': 'covers the app while it starts',
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)

    if (entry.isDirectory()) return sourceFiles(path)
    if (!/\.(tsx?|css)$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return []

    return [path]
  })
}

test('overlays use a named layer, not an arbitrary z-index', () => {
  const offenders = sourceFiles(SRC)
    .filter((path) => !(relative(SRC, path).replaceAll('\\', '/') in EXEMPT))
    .flatMap((path) =>
      readFileSync(path, 'utf8')
        .split('\n')
        .flatMap((line, i) => {
          const where = `${relative(SRC, path)}:${i + 1}`
          const found: string[] = []

          for (const match of line.matchAll(/\bz-\[(-?\d+)\]/g))
            if (Number(match[1]) > PAGE_MAX) found.push(`${where} ${match[0]}`)
          for (const match of line.matchAll(/\bz(?:-i|I)ndex:\s*['"]?(\d+)/g))
            if (Number(match[1]) > PAGE_MAX) found.push(`${where} ${match[0]}`)

          return found
        }),
    )

  assert.deepEqual(
    offenders,
    [],
    'Use a layer from src/lib/layers.ts (`z-modal`, `z-floating`, `z-step-up`, …) instead',
  )
})

test('the layers keep their order', () => {
  const order = ['screen', 'modal', 'floating', 'lightbox', 'stepUp', 'toast', 'drag', 'devtools']

  assert.deepEqual(Object.keys(LAYERS), order)
  for (let i = 1; i < order.length; i++)
    assert.ok(
      LAYERS[order[i] as keyof typeof LAYERS] > LAYERS[order[i - 1] as keyof typeof LAYERS],
      `${order[i]} is above ${order[i - 1]}`,
    )
  // Every layer is above stock page stacking.
  assert.ok(LAYERS.screen > PAGE_MAX)
})

test('Tailwind gets one utility per layer', () => {
  assert.equal(layerUtility('stepUp'), 'step-up')
  assert.deepEqual(tailwindZIndex(), {
    screen: '900',
    modal: '1000',
    floating: '1100',
    lightbox: '1200',
    'step-up': '1500',
    toast: '2000',
    drag: '3000',
    devtools: '4000',
  })
})
