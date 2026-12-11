// Antigravity's switch to the Gemini API, in its own settings.json under the agent's home, kept
// in step with a provider: `agy` ignores GEMINI_API_KEY without it, and with it but no key the
// agent is signed out. The key and the base URL stay out of the file: `agy` reads them from the
// environment the launch sets.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** Where `agy acp --gemini-dir <home>/.gemini` reads its settings (acp-shim.mjs). */
export const antigravitySettings = (home: string) =>
  path.join(home, '.gemini', 'antigravity-cli', 'settings.json')

/** Sets `modelProvider` to the Gemini API, or removes it; any other setting stays. */
export function applyAntigravityProvider(home: string, gemini: boolean): void {
  const file = antigravitySettings(home)
  let settings: Record<string, unknown>

  try {
    settings = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  } catch (cause) {
    // A file that is not plain JSON is not ours to rewrite.
    if ((cause as NodeJS.ErrnoException).code !== 'ENOENT' || !gemini) return
    settings = {}
  }
  if ((settings.modelProvider === 'gemini') === gemini) return
  const { modelProvider: _previous, ...rest } = settings
  const next = gemini ? { ...rest, modelProvider: 'gemini' } : rest

  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
}
