import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

import { storeCli } from './agent-cli-find.ts'

import type { LocalAgentProvider } from './agent-cli.ts'

const run = promisify(execFile)
const locatedFile = (dir: string) => path.join(dir, 'located-clis.json')

function readLocated(dir: string): Partial<Record<LocalAgentProvider, string>> {
  try {
    return JSON.parse(readFileSync(locatedFile(dir), 'utf8')) as Partial<
      Record<LocalAgentProvider, string>
    >
  } catch {
    return {}
  }
}

/** The CLIs the person picked by hand, which stay found after a restart. */
export function loadLocatedClis(dir: string): void {
  Object.assign(storeCli, readLocated(dir))
}

/** Keeps `picked` as `provider`'s CLI once it runs, so a CLI outside PATH and the installers' folders is found. */
export async function locateCliByHand(
  dir: string,
  provider: LocalAgentProvider,
  picked: string,
): Promise<void> {
  await run(picked, ['--version'], { timeout: 5000 })
  mkdirSync(dir, { recursive: true })
  writeFileSync(locatedFile(dir), JSON.stringify({ ...readLocated(dir), [provider]: picked }))
  storeCli[provider] = picked
}
