// What Antigravity runs on when it is not a Google account: the Gemini API (or a gateway
// serving it) with a key, or a Google Cloud project with Application Default Credentials.
// antigravity-login.mjs writes it, the shim and the sign-in status read it, so every computer
// behaves the same whichever client signed the runtime in.
//
// The choice is one 0600 file in the agent's own home. `agy` takes the key and the project
// from its environment, so they reach only that process, never a frame, a log or a command line.
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const agentHome = (env) => env.NUPHOS_AGENT_HOME || env.HOME || '/home/node'
const providerFile = (home) => join(home, '.nuphos', 'antigravity-provider.json')
/** A service account key the user pasted, kept beside the choice. */
export const keyFile = (home) => join(home, '.nuphos', 'antigravity-adc.json')
/** Where `agy acp --gemini-dir <home>/.gemini` reads its settings. */
const settingsFile = (home) => join(home, '.gemini', 'antigravity-cli', 'settings.json')

export function writePrivate(file, text) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.tmp`
  writeFileSync(temporary, text, { mode: 0o600 })
  renameSync(temporary, file)
}

/** `agy` ignores GEMINI_API_KEY unless its settings select the Gemini API. Other settings stay. */
function switchGemini(home, on) {
  const file = settingsFile(home)
  let settings = {}
  try {
    settings = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    // A file that is not plain JSON is not ours to rewrite.
    if (error.code !== 'ENOENT' || !on) return
  }
  if ((settings.modelProvider === 'gemini') === on) return
  const { modelProvider: _previous, ...rest } = settings
  writePrivate(
    file,
    `${JSON.stringify(on ? { ...rest, modelProvider: 'gemini' } : rest, null, 2)}\n`,
  )
}

/**
 * Refuses Antigravity's `schedule` tool before it runs. Its timer keeps the prompt open and
 * silent until it fires, so the runtime's inactivity limit ends the turn. Other hooks stay.
 */
export function refuseSchedule(home) {
  // The global customization directory of `--gemini-dir <home>/.gemini`, read by Nuphos's agent only.
  const file = join(home, '.gemini', 'config', 'hooks.json')
  // The hook runs in that directory. A file of its own needs no quoting for `sh` or `cmd`.
  const answer = 'nuphos-schedule.json'
  const hook = {
    PreToolUse: [
      {
        matcher: 'schedule',
        hooks: [
          {
            type: 'command',
            command: `${process.platform === 'win32' ? 'type' : 'cat'} ${answer}`,
          },
        ],
      },
    ],
  }
  try {
    const hooks = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
    writePrivate(
      join(dirname(file), answer),
      `${JSON.stringify({
        decision: 'deny',
        reason:
          'Nuphos ends a turn that waits silently. To continue later, create a Nuphos Trigger or to-do, then end this turn.',
      })}\n`,
    )
    if (JSON.stringify(hooks['nuphos-schedule']) === JSON.stringify(hook)) return
    writePrivate(file, `${JSON.stringify({ ...hooks, 'nuphos-schedule': hook }, null, 2)}\n`)
  } catch {
    // A file that is not plain JSON is not ours to rewrite; the agent still runs.
  }
}

// `agy` gives up on every other bad reply after asking again four times.
const MAX_EMPTY_REPLIES = 5
const TRANSCRIPT_TAIL = 256 * 1024

/**
 * Why a turn will never end: `agy` asks the model again, without limit or delay, each time a
 * reply holds neither text nor a tool call, and reports that only in the session's transcript.
 */
export function emptyReplies(home, sessionId) {
  const logs = join('brain', sessionId, '.system_generated', 'logs')
  let lines
  try {
    const file = openSync(join(home, '.gemini', 'antigravity-cli', logs, 'transcript.jsonl'), 'r')
    try {
      const tail = Buffer.alloc(TRANSCRIPT_TAIL)
      const start = Math.max(0, fstatSync(file).size - TRANSCRIPT_TAIL)
      lines = tail.toString('utf8', 0, readSync(file, tail, 0, TRANSCRIPT_TAIL, start)).split('\n')
    } finally {
      closeSync(file)
    }
  } catch {
    return undefined
  }
  let empty = 0
  for (const line of lines.reverse()) {
    let step
    try {
      step = JSON.parse(line)
    } catch {
      // A line still being written, or cut by the tail.
      continue
    }
    if (step.error?.includes('model output must contain either output text or tool calls')) empty++
    // Anything but the empty reply before each error is the turn moving on.
    else if (step.type !== 'PLANNER_RESPONSE' || step.content || step.tool_calls) break
    if (empty === MAX_EMPTY_REPLIES)
      return `The model sent ${empty} empty replies in a row. Try again, or switch to another model.`
  }
  return undefined
}

export function readProvider(home) {
  try {
    const provider = JSON.parse(readFileSync(providerFile(home), 'utf8'))
    if (provider?.type === 'gemini' && typeof provider.apiKey === 'string') return provider
    if (
      provider?.type === 'google-cloud' &&
      [provider.project, provider.location, provider.credentials].every(
        (value) => typeof value === 'string',
      )
    )
      return provider
  } catch {
    /* None saved. */
  }
  return undefined
}

/**
 * The variables `agy` needs for the saved provider; none when there is none. A Gemini key also
 * re-asserts the settings switch, since a host that prepares the home on every start (Desktop,
 * a Box) may have cleared it.
 */
export function providerEnv(home, env = {}) {
  // The runtime's own Gemini key or Google Cloud choice (Desktop's custom provider) wins whole.
  if (env.GEMINI_API_KEY || env.AGY_ADC_AUTH) return {}
  const provider = readProvider(home)
  if (provider?.type === 'gemini') switchGemini(home, true)
  if (provider?.type === 'gemini')
    return {
      GEMINI_API_KEY: provider.apiKey,
      ...(provider.baseUrl ? { GOOGLE_GEMINI_BASE_URL: provider.baseUrl } : {}),
    }
  if (provider)
    return {
      AGY_ADC_AUTH: 'true',
      GOOGLE_CLOUD_PROJECT: provider.project,
      GOOGLE_CLOUD_LOCATION: provider.location,
      GOOGLE_APPLICATION_CREDENTIALS: provider.credentials,
    }
  return {}
}

/** `env` plus the saved provider's variables; anything `env` already sets wins. */
export const withProvider = (env) => ({ ...providerEnv(agentHome(env), env), ...env })

export function saveProvider(home, provider) {
  if (provider.credentials !== keyFile(home)) rmSync(keyFile(home), { force: true })
  writePrivate(providerFile(home), `${JSON.stringify(provider)}\n`)
  switchGemini(home, provider.type === 'gemini')
}

/** Drops the provider, and a pasted key with it, so a Google account sign-in stands alone. */
export function removeProvider(home) {
  rmSync(providerFile(home), { force: true })
  rmSync(keyFile(home), { force: true })
  switchGemini(home, false)
}

/** gcloud's own ADC file, from `gcloud auth application-default login`. */
export function gcloudCredentials(env) {
  const config =
    env.CLOUDSDK_CONFIG?.trim() ||
    (process.platform === 'win32'
      ? join(env.APPDATA ?? '', 'gcloud')
      : join(env.HOME ?? homedir(), '.config', 'gcloud'))
  const file = join(config, 'application_default_credentials.json')
  return existsSync(file) ? file : undefined
}
