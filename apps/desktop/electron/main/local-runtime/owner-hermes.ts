import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { dumpYaml, loadYaml } from '../../../src/lib/yaml.ts'

import { OWNER_LOGIN_OFF } from './owner-login.ts'
import { namesHermesProvider } from './providers.ts'

type Config = { model?: Record<string, unknown> }

/** The `model` settings that are whole without anything else from the terminal. */
const PORTABLE = new Set([
  'provider',
  'default',
  'model',
  'name',
  'base_url',
  'api_base',
  'api_mode',
  'context_length',
  'ollama_num_ctx',
])

/** Whether an endpoint is a plain web address, with no user, password, query or fragment in it. */
function plainUrl(value: string): boolean {
  try {
    const url = new URL(value)

    return (
      /^https?:$/.test(url.protocol) && !url.username && !url.password && !url.search && !url.hash
    )
  } catch {
    return false
  }
}

/** A Hermes config's settings: none when there is no file, undefined when it cannot be read. */
function readConfig(home: string): Config | undefined {
  try {
    const value = loadYaml(readFileSync(path.join(home, '.hermes', 'config.yaml'), 'utf8')) ?? {}

    return typeof value === 'object' ? value : undefined
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? {} : undefined
  }
}

/** Written out again, so that a `{provider: …}` written inline reads like any other. */
const named = (config: Config) => namesHermesProvider(dumpYaml(config))

/**
 * Gives the computer's own Hermes the model and provider chosen in the user's terminal: the linked
 * login does not carry them, and Hermes runs no turn without them. A home that names a provider
 * keeps its own, and a home signed out from Nuphos takes nothing. A `model` section that sets
 * anything outside `PORTABLE` is left to the sign-in flow.
 */
export function importOwnerHermesModel(home: string, env: NodeJS.ProcessEnv): void {
  if (lstatSync(path.join(home, OWNER_LOGIN_OFF), { throwIfNoEntry: false })) return
  const own = readConfig(home)
  const model = readConfig(env.HOME ?? os.homedir())?.model

  if (!own || named(own) || !model || !named({ model })) return
  const needsMore = Object.entries(model).some(
    ([key, value]) => value && (!PORTABLE.has(key) || typeof value === 'object'),
  )
  const endpoints = [model.base_url, model.api_base].filter(Boolean)

  if (needsMore || !endpoints.every((value) => plainUrl(String(value)))) return
  const file = path.join(home, '.hermes', 'config.yaml')

  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    writeFileSync(`${file}.tmp`, dumpYaml({ ...own, model }), {
      mode: 0o600,
    })
    renameSync(`${file}.tmp`, file)
  } catch {
    // Not writable: Hermes reads as signed out.
  }
}
