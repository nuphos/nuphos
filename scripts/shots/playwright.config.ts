// One project per set, locale and theme, named <set>/<locale>/<theme>, running <set>(-*).ts.
// The app is the real Desktop over CDP (fixtures.ts), so the locale, theme and scale travel in
// the project's metadata rather than in `use`, which only a browser Playwright launches reads.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { defineConfig } from '@playwright/test'

import { sets } from './sets.ts'

import type { Locale } from './sets.ts'

// DOCS_SHOTS_LOCALES narrows a run to some locales, as `--project` cannot narrow `<set>/*`.
const picked = process.env.DOCS_SHOTS_LOCALES?.split(',').map((locale) => locale.trim())
const runs = (locale: Locale) => !picked || picked.includes(locale)

// One artifacts folder for the setup and every worker, which find the app through it.
process.env.E2E_ARTIFACTS ??= mkdtempSync(join(tmpdir(), 'nuphos-shots-'))

export default defineConfig({
  testDir: import.meta.dirname,
  globalSetup: './setup.ts',
  // One app, one backend: the shots of a run share them, one after another.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  // The first test also starts the stack and builds the renderer.
  timeout: 120_000,
  projects: Object.entries(sets).flatMap(([set, { locales, themes, scale }]) =>
    locales.filter(runs).flatMap((locale) =>
      themes.map((theme) => ({
        name: `${set}/${locale}/${theme}`,
        testMatch: [`${set}.ts`, `${set}-*.ts`],
        metadata: { set, locale, theme, scale },
      })),
    ),
  ),
})
