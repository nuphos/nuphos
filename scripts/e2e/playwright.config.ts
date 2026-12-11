// The main e2e scenarios (#5893): one file per chain under chains/, each a serial block on one
// stack and one Desktop app. `bun run e2e scripts/e2e/chains/1.ts` runs one; a run takes one
// chain, since each chain's stack keeps its state in the artifacts dir.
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
  // The slowest scenarios take a few minutes.
  timeout: 10 * 60_000,
  outputDir: `${artifacts}/playwright`,
  reporter: [['list'], ['json', { outputFile: `${artifacts}/playwright.json` }]],
})
