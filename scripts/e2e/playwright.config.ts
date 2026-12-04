// The main e2e scenarios on Playwright Test (#5893): one file per chain under chains/, each a
// serial block on one stack and one Desktop app, as run.ts runs a shard. Run one with
// `playwright test -c scripts/e2e/playwright.config.ts scripts/e2e/chains/1.ts`.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { defineConfig } from '@playwright/test'

// Set before the worker starts, so its processes.ts writes to this directory too and the report
// sits next to the logs and screenshots. processes.ts is not imported here: it makes its own dirs.
process.env.E2E_ARTIFACTS ??= mkdtempSync(join(tmpdir(), 'nuphos-e2e-'))
const artifacts = process.env.E2E_ARTIFACTS

export default defineConfig({
  testDir: 'chains',
  // A chain file calls chain(), which declares the tests: not a *.spec.ts of its own.
  testMatch: '*.ts',
  // One stack and one app per chain, and a chain's scenarios depend on each other's state.
  workers: 1,
  fullyParallel: false,
  // Flaky scenarios are fixed at the root (#5708).
  retries: 0,
  // run.ts has no limit per scenario; the slowest take a few minutes.
  timeout: 10 * 60_000,
  outputDir: `${artifacts}/playwright`,
  reporter: [['list'], ['json', { outputFile: `${artifacts}/playwright.json` }]],
})
