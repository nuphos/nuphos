// Antigravity's switch to the Gemini API, in its own settings.json under the agent's home, kept
// in step with a provider: `agy` ignores GEMINI_API_KEY without it, and with it but no key the
// agent is signed out. The key and the base URL stay out of the file: `agy` reads them from the
// environment the launch sets. Google Cloud's Agent Platform needs no switch, only variables.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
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

/**
 * gcloud's own ADC file, from `gcloud auth application-default login`: an agent's HOME is not
 * this computer's, so `agy` would not find it there.
 */
export function gcloudCredentials(env: NodeJS.ProcessEnv): string | undefined {
  const config =
    env.CLOUDSDK_CONFIG?.trim() ||
    (process.platform === 'win32'
      ? path.join(env.APPDATA ?? '', 'gcloud')
      : path.join(env.HOME ?? os.homedir(), '.config', 'gcloud'))
  const file = path.join(config, 'application_default_credentials.json')

  return existsSync(file) ? file : undefined
}

/** Google Cloud's rules for a project ID, and a location such as `global` or `eu`. */
const PROJECT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/u
const LOCATION = /^[a-z][a-z0-9-]{1,62}$/u
/** `global` and the `us` and `eu` multi-regions have hosts of their own. */
const HOSTS = new Map([
  ['global', 'aiplatform.googleapis.com'],
  ['us', 'aiplatform.us.rep.googleapis.com'],
  ['eu', 'aiplatform.eu.rep.googleapis.com'],
])

/** A project's Gemini Enterprise Agent Platform; its endpoint only names it, `agy` needs none. */
export type GoogleCloud = {
  baseUrl: string
  models: []
  type: 'google-cloud'
  project: string
  location: string
}

export function parseGoogleCloud(value: unknown): GoogleCloud {
  const { project, location } = value as Record<string, unknown>
  const id = typeof project === 'string' ? project.trim() : ''
  const region = (typeof location === 'string' && location.trim()) || 'global'
  const host = HOSTS.get(region) ?? `${region}-aiplatform.googleapis.com`

  if (!PROJECT.test(id)) throw new Error('Enter the Google Cloud project ID, such as my-project.')
  if (!LOCATION.test(region)) throw new Error('Enter a location such as global, us, or eu.')

  return {
    baseUrl: `https://${host}`,
    models: [],
    type: 'google-cloud',
    project: id,
    location: region,
  }
}

/** What `agy` runs on a project with: this computer's gcloud sign-in, which it must find. */
export function googleCloudEnv({ project, location }: GoogleCloud): Record<string, string> {
  const credentials = gcloudCredentials(process.env)

  if (!credentials)
    throw new Error(
      'Sign in to Google Cloud on this computer first: run gcloud auth application-default login.',
    )

  return {
    AGY_ADC_AUTH: 'true',
    GOOGLE_CLOUD_PROJECT: project,
    GOOGLE_CLOUD_LOCATION: location,
    GOOGLE_APPLICATION_CREDENTIALS: credentials,
  }
}
