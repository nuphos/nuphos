// Hermes Agent keeps everything it has (sessions, the skills it writes, its own memory)
// in HERMES_HOME, and runs every session's tools in one background daemon per
// HERMES_HOME, which keeps the environment of the `hermes acp` that started it. So each
// session home, that is each conversation and each teammate acting in it, gets a Hermes
// profile of its own: its daemon only ever holds that conversation's token and
// connector credentials.
//
// A profile signs in with the root's login (~/.hermes/auth.json) but reads only its own
// config and .env, so the model the sign-in chose is copied from the root's config into
// it, and the provider keys the user keeps in the root's .env are copied as they are.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'

// - standalone: the profile's own daemon, not one in the root serving every profile.
// - The daemon exits 30 s after the conversation's agent stops, not after 10 minutes.
// - Hermes's long-term memory is off: Nuphos memory, over MCP, is the only one.
// - Its own connectors, schedules, chat platforms and browser download are left out.
// - No on-demand installs in the cloud image, which ships what it needs: one there builds a
//   second environment, without ACP, and moves to it. A computer's Hermes keeps them, since
//   its installer leaves provider packages, such as Anthropic's, to be installed on first use,
//   unless its owner turned them off.
const SETTINGS = (skills, installs) => `gateway:
  standalone: true
  unmanaged_idle_exit_seconds: 30
platform_toolsets:
  acp: [terminal, file, web, vision, todo, skills, code_execution, delegation]
memory:
  memory_enabled: false
  user_profile_enabled: false
auxiliary:
  background_review:
    enabled: false
curator:
  enabled: false
skills:
  external_dirs: [${JSON.stringify(skills)}]
auth:
  adopt_external_logins: false
${installs ? '' : 'security:\n  allow_lazy_installs: false\n'}updates:
  check: false
plugins:
  auto_update_check_hours: 0
`

/** The top-level `model:` block of a Hermes config; its empty lines and comments belong to it. */
export function modelBlock(config) {
  return /^model:.*(?:\r?\n(?:[ \t#].*)?$)*/mu.exec(config)?.[0].trimEnd() ?? ''
}

/** The user's home as the system has it: on a computer, HOME is one Nuphos made. */
function systemHome(fallback) {
  try {
    return userInfo().homedir
  } catch {
    return fallback
  }
}

function readIfPresent(file) {
  try {
    return readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

/**
 * Whether a Hermes config file turns on-demand installs off. Naming the switch does, unless it is
 * plainly on; as in Hermes, so does a file that cannot be read.
 */
function installsOff(file) {
  try {
    const config = (readIfPresent(file) ?? '').replace(/(?<![^ \t\r\n])#.*/gu, '')
    return /\ballow_lazy_installs\b(?!["']?[ \t]*:[ \t]*(?:true|yes|on)[ \t]*(?:[,}]|$))/imu.test(
      config,
    )
  } catch {
    return true
  }
}

function replace(file, content) {
  const temporary = `${file}.${String(process.pid)}.tmp`
  writeFileSync(temporary, content, { mode: 0o600 })
  renameSync(temporary, file)
}

/** Prepares the profile for `sessionHome` and returns its HERMES_HOME. */
export function hermesProfile(
  runtimeHome,
  sessionHome,
  workspace = process.cwd(),
  computer = false,
  ownerHome = systemHome(runtimeHome),
) {
  const root = join(runtimeHome, '.hermes')
  // Hermes accepts at most 64 characters of [a-z0-9_-]: a teammate's home name is longer.
  const home = join(root, 'profiles', createHash('sha256').update(sessionHome).digest('hex'))
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const model = modelBlock(readIfPresent(join(root, 'config.yaml')) ?? '')
  // The user's own Hermes counts too: Desktop carries only its model into Nuphos's home.
  const installs =
    computer &&
    ![root, join(ownerHome, '.hermes')].some((dir) => installsOff(join(dir, 'config.yaml')))
  const config = `${model ? `${model}\n` : ''}${SETTINGS(join(workspace, '.agents', 'skills'), installs)}`
  replace(join(home, 'config.yaml'), config)
  const env = readIfPresent(join(root, '.env'))
  if (env === undefined) rmSync(join(home, '.env'), { force: true })
  else replace(join(home, '.env'), env)
  return home
}
