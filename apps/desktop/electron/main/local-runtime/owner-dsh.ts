import {
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  customProfilePatch,
  DSH_PROFILE_PATCH,
  dshCredentialKeys,
  dshLoginMethod,
  dshProfileMethod,
  PROFILE_PATCHES,
} from '../../../../runtime/image/dsh-auth.mjs'
import { loadYaml } from '../../../src/lib/yaml.ts'

// Apart from owner-login.ts: tests and typechecks that reach that one run without the desktop's
// dependencies, and this reads YAML.

/**
 * DSH takes its route from the `acp` profile, never from the login, and starts on the DeepSeek
 * API-key route: a linked OpenCode Go or account login would fail every prompt, and so would the
 * key of a custom provider. Points the profile at the terminal's custom provider, or else at the
 * linked login's route as a sign-in from Nuphos does. A home's own login keeps its profile, and
 * so does a profile Nuphos did not write.
 */
export function routeOwnerDsh(home: string, env: NodeJS.ProcessEnv): void {
  try {
    const dshHome = path.join(home, '.dsh')
    const login = path.join(dshHome, '.credentials.yaml')

    if (!lstatSync(login, { throwIfNoEntry: false })?.isSymbolicLink()) return
    const credentials = readFileSync(login, 'utf8')
    const profile = path.join(dshHome, DSH_PROFILE_PATCH)
    const patch = statSync(profile, { throwIfNoEntry: false })
      ? readFileSync(profile, 'utf8')
      : undefined
    const current = dshProfileMethod(patch)

    if (!current) return
    const custom = ownerCustomDshPatch(
      path.join(env.HOME ?? os.homedir(), '.dsh'),
      dshCredentialKeys(credentials).refs,
    )
    // With nothing to take, the shipped route: a custom one the terminal left must not stay.
    const method = dshLoginMethod(credentials) ?? 'api-key'

    // Nor into a linked folder: the file would land wherever it points.
    const folders = ['.dsh', '.dsh/profiles', path.join('.dsh', path.dirname(DSH_PROFILE_PATCH))]
    const linked = folders.some((folder) =>
      lstatSync(path.join(home, folder), { throwIfNoEntry: false })?.isSymbolicLink(),
    )

    if (linked || (!custom && method === current)) return
    // A new file renamed into place: always private, and never written through a link.
    const next = `${profile}.${String(process.pid)}.tmp`

    mkdirSync(path.dirname(profile), { recursive: true, mode: 0o700 })
    // Whatever is at that name keeps its mode, or leads elsewhere: remove it and require a new one.
    rmSync(next, { force: true })
    try {
      writeFileSync(next, custom || PROFILE_PATCHES[method], { mode: 0o600, flag: 'wx' })
      renameSync(next, profile)
    } finally {
      rmSync(next, { force: true })
    }
  } catch {
    // The agent still runs, on the route it had.
  }
}

/**
 * The overlay for the terminal DSH's default model, when it is on a pi-ai provider declared there
 * whose key is stored in the login. The rows are read from the web profile, where DSH's Models
 * page writes them, and from the home patch, which outranks it. Only that provider is taken. Empty
 * when there is none.
 */
function ownerCustomDshPatch(dshHome: string, refs: Set<string>): string {
  const rows = [path.join('profiles', 'web', 'cordis.patch.yml'), 'cordis.patch.yml'].flatMap(
    (file) => {
      try {
        const list = loadYaml(readFileSync(path.join(dshHome, file), 'utf8'))

        return Array.isArray(list) ? list.map(asRecord) : []
      } catch {
        return []
      }
    },
  )
  const config = (id: string) =>
    asRecord(rows.findLast((row) => row.id === id && row.config)?.config)
  const { provider, model } = config('agent-default-model')
  const profile = asRecord(asRecord(config('llm-pi-ai').providers)[String(provider)])

  if (typeof model !== 'string' || !refs.has(String(profile.apiKeyEnv))) return ''

  return customProfilePatch(String(provider), profile, model)
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
