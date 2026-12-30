// What a DeepSeek Harness login holds and which route the `acp` profile takes. Nothing runs on
// import, so the Desktop and the CLI host can import it; dsh-login.mjs starts a sign-in when it
// is run.
//
// DSH picks its route from the `acp` profile, never from `.credentials.yaml`: a login only works
// once the profile points at the route that takes it.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** The `acp` profile's overlay in a DSH home. */
export const DSH_PROFILE_PATCH = join('profiles', 'acp', 'cordis.patch.yml')

// The `acp` profile starts every session on the DeepSeek API-key route; the other
// sign-ins need their own. pi-ai's OpenCode Go route is dormant until a patch declares it.
export const PROFILE_PATCHES = {
  'api-key': '[]\n',
  account: `# Written by Nuphos after a DeepSeek account sign-in.
- id: acp
  config:
    provider: deepseek-account
    model: deepseek-v4-pro
`,
  'opencode-go': `# Written by Nuphos after an OpenCode Go sign-in.
- id: llm-pi-ai
  config:
    providers:
      opencode-go:
        apiKeyEnv: OPENCODE_API_KEY
- id: acp
  config:
    provider: opencode-go
    model: kimi-k3
`,
}

// How an overlay starts when it takes the terminal DSH's custom provider; the rest of it is JSON,
// which is YAML too.
const CUSTOM = "# Written by Nuphos for the terminal's custom provider.\n"

/** The overlay that puts the `acp` profile on a pi-ai `provider` declared by its `profile`. */
export function customProfilePatch(provider, profile, model) {
  const rows = [
    { id: 'llm-pi-ai', config: { providers: { [provider]: profile } } },
    { id: 'acp', config: { provider, model } },
  ]

  return `${CUSTOM}${JSON.stringify(rows, null, 2)}\n`
}

// What each route needs in `.credentials.yaml`, in the order a login with several is routed.
const NEEDS = {
  'api-key': ({ refs }) => refs.has('DEEPSEEK_API_KEY'),
  account: ({ records }) => records.has('deepseek-account-platform/default'),
  'opencode-go': ({ refs }) => refs.has('OPENCODE_API_KEY'),
}

/** Points the `acp` profile at the route of the sign-in `method`. */
export function setDefaultProvider(dshHome, method) {
  const file = join(dshHome, DSH_PROFILE_PATCH)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, PROFILE_PATCHES[method], { mode: 0o600 })
}

// A block-style key: quoted, or plain up to its colon.
const KEY = /^( *)(?:"([^"]*)"|'([^']*)'|([^\s#'"][^:#]*?)) *:(?: |$)/

/**
 * The names in `.credentials.yaml`'s `refs` and `records`, never their values. DSH writes
 * `version: 1` with both as block mappings; a pre-release file without `version` holds its refs
 * at the top, and DSH moves them under `refs:` when it loads it.
 */
export function dshCredentialKeys(text) {
  const top = new Set()
  const refs = new Set()
  const records = new Set()
  let section
  let indent

  for (const line of String(text ?? '').split(/\r?\n/)) {
    const match = KEY.exec(line)

    if (!match) continue
    const key = match[2] ?? match[3] ?? match[4]

    if (!match[1]) {
      top.add(key)
      section = key
      indent = undefined
      continue
    }
    indent ??= match[1].length
    if (match[1].length !== indent) continue
    if (section === 'refs') refs.add(key)
    else if (section === 'records') records.add(key)
  }
  if (!top.has('version'))
    for (const key of top) if (key !== 'refs' && key !== 'records') refs.add(key)

  return { refs, records }
}

/** The sign-in method whose route `.credentials.yaml`'s text has a login for, if any. */
export function dshLoginMethod(text) {
  const keys = dshCredentialKeys(text)

  return Object.keys(NEEDS).find((method) => NEEDS[method](keys))
}

/**
 * The method whose route the `acp` profile overlay's text takes: the shipped API-key route when
 * there is none, undefined for an overlay Nuphos did not write.
 */
export function dshProfileMethod(patch) {
  if (patch == null) return 'api-key'
  // The custom overlay is a generated file, known by its header and by parsing as JSON: an edit
  // that keeps both is replaced on the next start and removed on sign-out.
  if (patch.startsWith(CUSTOM))
    try {
      JSON.parse(patch.slice(CUSTOM.length))

      return 'custom'
    } catch {
      return undefined
    }

  return Object.keys(PROFILE_PATCHES).find((method) => PROFILE_PATCHES[method] === patch)
}

/**
 * Whether DSH is signed in for the route the `acp` profile takes: a login for another route
 * fails every prompt. With an overlay Nuphos did not write, any login counts.
 */
export function dshSignedIn(credentials, patch) {
  const keys = dshCredentialKeys(credentials)
  const method = dshProfileMethod(patch)

  if (method === 'custom') {
    const [{ config }] = JSON.parse(patch.slice(CUSTOM.length))

    return keys.refs.has(Object.values(config.providers)[0].apiKeyEnv)
  }

  return method ? NEEDS[method](keys) : Object.values(NEEDS).some((needs) => needs(keys))
}
