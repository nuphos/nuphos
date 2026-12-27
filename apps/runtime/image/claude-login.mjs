// Run through OpenAB's operator-gated `_openab/runtime/login`. stdout is a private
// NDJSON protocol, never pod logs. stdin carries the `code#state` the user pastes back
// (`_openab/runtime/login/input`). The credential stays in this container's
// `~/.claude/.credentials.json`, where the agent reads it; no frame carries it.
import { execFile, spawn } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

import { networkEnv } from './network-env.mjs'

const AUTHORIZE_HOSTS = new Set(['claude.com', 'claude.ai'])
const CODE_LINE = /^[\w.~-]{1,2048}#[\w.~-]{1,512}$/u
// `claude setup-token` prints its one-year token once; nothing else it prints looks like one.
const LONG_LIVED_TOKEN = /\bsk-ant-oat\d*-[\w-]{20,}/u
/** Where a long-lived sign-in lives, beside Claude's own store. session-home.mjs reads it. */
export const LONG_LIVED_TOKEN_FILE = '.nuphos-oauth-token.json'
const LONG_LIVED_MS = 365 * 24 * 60 * 60 * 1000
// Where and as whom the pinned CLI revokes a sign-in it gives up (its /logout).
const REVOKE_URL = 'https://platform.claude.com/v1/oauth/token/revoke'
const CLAUDE_CODE_CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e'

/** The one-year token stored before this sign-in, if any. */
export function storedLongLivedToken(configDir) {
  try {
    const { token } = JSON.parse(readFileSync(join(configDir, LONG_LIVED_TOKEN_FILE), 'utf8'))
    return typeof token === 'string' && token ? token : null
  } catch {
    return null
  }
}

/** True once the provider confirmed it; never throws, and never logs the token. */
export async function revokeLongLivedToken(token, request = fetch) {
  try {
    const response = await request(REVOKE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token,
        token_type_hint: 'access_token',
        client_id: CLAUDE_CODE_CLIENT_ID,
      }),
      signal: AbortSignal.timeout(5_000),
    })
    return response.ok
  } catch {
    return false
  }
}

/** The token `claude setup-token` printed, or null. The caller never logs or relays it. */
export function longLivedToken(output) {
  return LONG_LIVED_TOKEN.exec(stripVTControlCharacters(output))?.[0] ?? null
}

/** Atomically, owner-only: the token plus when it lapses, so the runtime can say so. */
export function storeLongLivedToken(configDir, token, now = Date.now()) {
  const file = join(configDir, LONG_LIVED_TOKEN_FILE)
  const temporary = `${file}.${process.pid}.tmp`
  const record = {
    token,
    createdAt: new Date(now).toISOString(),
    // setup-token prints no expiry of its own; a year from the sign-in is what it grants.
    expiresAt: new Date(now + LONG_LIVED_MS).toISOString(),
  }

  mkdirSync(configDir, { recursive: true, mode: 0o700 })
  writeFileSync(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600 })
  chmodSync(temporary, 0o600)
  renameSync(temporary, file)
}

/**
 * `setup-token` is an interactive screen that prints nothing without a terminal, so it
 * runs under util-linux `script`. A wide terminal keeps the token on one line.
 */
export function inTerminal(executable, args) {
  const quote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`

  return {
    command: 'script',
    args: [
      '-qfec',
      `stty cols 1000 rows 50; exec ${[executable, ...args].map(quote).join(' ')}`,
      '/dev/null',
    ],
  }
}

export function authorizeUrl(output) {
  // `auth login` prints "visit: <url>"; `setup-token` prints the URL on a line of its own.
  for (const [candidate] of stripVTControlCharacters(output).matchAll(/https:\/\/\S+/gu)) {
    try {
      const url = new URL(candidate)

      if (AUTHORIZE_HOSTS.has(url.hostname) && url.pathname.endsWith('/oauth/authorize'))
        return url.href
    } catch {
      /* Not a URL; keep looking. */
    }
  }

  return null
}

export function isAuthorizationCode(line) {
  return CODE_LINE.test(line)
}

/**
 * What a line on stdin asks for while the account sign-in waits: an Anthropic API key to sign
 * in with instead, or removing the key this runtime uses.
 */
export function loginChoice(line) {
  const text = String(line).trim()
  if (/^sk-ant-[\w-]{20,400}$/u.test(text)) return { apiKey: text }
  if (text === 'sign-out') return { signOut: true }
  return null
}

/**
 * An API key lives where Claude Code itself reads one: `env.ANTHROPIC_API_KEY` in the user
 * settings of this runtime's own CLAUDE_CONFIG_DIR. It outranks an account sign-in.
 */
function updateSettings(configDir, change) {
  const file = join(configDir, 'settings.json')
  let settings = {}

  try {
    settings = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    // Never replace settings this cannot read; only a missing file starts empty.
    if (error.code !== 'ENOENT') throw error
  }
  const env = { ...settings.env }

  if (!change(env)) return
  const next = { ...settings, env }

  if (Object.keys(env).length === 0) delete next.env
  const temporary = `${file}.${process.pid}.tmp`

  mkdirSync(configDir, { recursive: true, mode: 0o700 })
  writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  chmodSync(temporary, 0o600)
  renameSync(temporary, file)
}

export function storeApiKey(configDir, key) {
  updateSettings(configDir, (env) => {
    env.ANTHROPIC_API_KEY = key
    return true
  })
}

export function removeApiKey(configDir) {
  updateSettings(configDir, (env) => delete env.ANTHROPIC_API_KEY && true)
}

/** Claude's own answer to whether this environment is signed in. */
function signedIn(executable, args, env) {
  return new Promise((resolve) => {
    execFile(
      executable,
      [...args, 'auth', 'status', '--json'],
      { env, timeout: 15_000 },
      (_error, stdout) => {
        try {
          resolve(JSON.parse(stdout).loggedIn === true)
        } catch {
          resolve(false)
        }
      },
    )
  })
}

class LoginError extends Error {
  constructor(reason) {
    super(reason)
    this.reason = reason
  }
}

/**
 * Everything that decides where the login lands is a parameter: `home` and
 * `configDir` (a Box or a desktop's local agent has its own) come from the caller,
 * never from this process's environment. Only the CLI entrypoint below reads env, so
 * a test that passes a temp `home` can never touch the real login of the machine it
 * runs on.
 */
export async function runClaudeLogin({
  executable = 'claude',
  args = [],
  home,
  configDir = join(home, '.claude'),
  secureStorageConfigDir,
  user,
  input = process.stdin,
  emit = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`),
  signal,
  // A one-year token that never refreshes, instead of a login whose refresh token
  // rotates on every use (see the cloud runtime image).
  longLived = false,
  terminal = inTerminal,
  revoke = revokeLongLivedToken,
  log = (line) => process.stderr.write(`${line}\n`),
}) {
  // Not the gateway's environment: no transport keys, and no CLAUDE_CODE_OAUTH_TOKEN,
  // which would shadow the login this writes. USER names the macOS Keychain account the
  // login is stored under; without it Claude stores it where the agent never looks.
  const env = {
    ...networkEnv(),
    HOME: home,
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    TERM: 'dumb',
    CLAUDE_CONFIG_DIR: configDir,
    ...(secureStorageConfigDir !== undefined
      ? { CLAUDE_SECURESTORAGE_CONFIG_DIR: secureStorageConfigDir }
      : {}),
    ...(user ? { USER: user, LOGNAME: user } : {}),
  }
  const run = longLived
    ? terminal(executable, [...args, 'setup-token'])
    : { command: executable, args: [...args, 'auth', 'login', '--claudeai'] }
  const child = spawn(run.command, run.args, {
    env: longLived ? { ...env, TERM: 'xterm' } : env,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const lines = createInterface({ input })
  let output = ''
  let announced = false
  let failure
  let choice

  const stop = (reason) => {
    failure ??= new LoginError(reason)
    child.kill('SIGKILL')
  }

  child.stdin.on('error', () => stop('failed'))
  child.stdout.on('data', (chunk) => {
    // After the URL, only a long-lived sign-in still needs the output: the token.
    if (announced && !longLived) return
    output = (output + chunk.toString()).slice(-65_536)
    if (announced) return
    const url = authorizeUrl(output)

    if (url) {
      announced = true
      emit({ type: 'authorize', url })
    }
  })
  lines.on('line', (line) => {
    const code = line.trim()

    // A terminal submits on carriage return.
    if (isAuthorizationCode(code)) child.stdin.write(`${code}${longLived ? '\r' : '\n'}`)
    // A key or a sign-out replaces the account sign-in that is waiting.
    else if (!choice && (choice = loginChoice(code) ?? undefined)) child.kill('SIGKILL')
  })
  // A gateway that cannot relay input hands this process /dev/null, which ends at once;
  // the code the user pastes could then never arrive.
  lines.on('close', () => {
    // A key or a sign-out may be the last line it sends.
    if (!choice) stop('input_unavailable')
  })

  try {
    const code = await new Promise((resolve) => {
      const timeout = setTimeout(() => stop('failed'), 15 * 60_000)

      signal?.addEventListener('abort', () => stop('failed'), { once: true })
      child.once('error', () => stop('failed'))
      child.once('close', (exitCode) => {
        clearTimeout(timeout)
        resolve(exitCode)
      })
    })

    if (failure) throw failure
    if (choice?.signOut) {
      removeApiKey(configDir)
      emit({ type: 'signedOut' })

      return
    }
    if (choice?.apiKey) {
      storeApiKey(configDir, choice.apiKey)
      if (!(await signedIn(executable, args, env))) throw new LoginError('failed')
      emit({ type: 'authenticated' })

      return
    }
    if (code !== 0) throw new LoginError('failed')
    // The account just signed in replaces a key, which would otherwise outrank it.
    removeApiKey(configDir)
    let checkEnv = env

    if (longLived) {
      const token = longLivedToken(output)

      output = ''
      if (!token) throw new LoginError('failed')
      checkEnv = { ...env, CLAUDE_CODE_OAUTH_TOKEN: token }
      // Checked before it is stored, so a token the CLI rejects never replaces a working one.
      if (!(await signedIn(executable, args, checkEnv))) throw new LoginError('failed')
      const previous = storedLongLivedToken(configDir)

      storeLongLivedToken(configDir, token)
      // One one-year token per runtime: the one it replaces stops working. A failed revoke
      // keeps the new sign-in; the old token then lapses on its own date.
      if (previous && previous !== token && !(await revoke(previous)))
        log('claude-login: signed in, but the previous one-year token could not be revoked')
    } else if (!(await signedIn(executable, args, checkEnv))) {
      // The same check the agent's host runs, with the same environment, on every platform.
      throw new LoginError('failed')
    }
    emit({ type: 'authenticated' })
  } finally {
    lines.removeAllListeners('close')
    lines.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController()

  for (const event of ['SIGTERM', 'SIGINT']) process.once(event, () => controller.abort())
  process.stdout.on('error', () => controller.abort())
  // The Desktop's own sign-in for this computer: the key on stdin, or a sign-out.
  const configDir =
    process.env.CLAUDE_CONFIG_DIR || join(process.env.HOME ?? '/home/node', '.claude')

  try {
    if (process.argv.includes('--sign-out')) {
      removeApiKey(configDir)
      process.stdout.write(`${JSON.stringify({ type: 'signedOut' })}\n`)
    } else if (process.argv.includes('--api-key')) {
      const line = await new Promise((resolve) => {
        const lines = createInterface({ input: process.stdin })
        lines.once('line', (value) => {
          resolve(value)
          lines.close()
        })
        lines.once('close', () => resolve(''))
      })
      const key = loginChoice(line)?.apiKey

      if (!key) throw new LoginError('failed')
      storeApiKey(configDir, key)
      process.stdout.write(`${JSON.stringify({ type: 'authenticated' })}\n`)
    } else {
      const cli = process.env.CLAUDE_CODE_EXECUTABLE || 'claude'

      // The only place the environment is read: the runtime's own home and config dir.
      await runClaudeLogin({
        // Before 2.1.113 a Windows npm or pnpm install is a script, which only Node starts.
        ...(cli.endsWith('.js') ? { executable: 'node', args: [cli] } : { executable: cli }),
        home: process.env.HOME ?? '/home/node',
        configDir: process.env.CLAUDE_CONFIG_DIR || undefined,
        secureStorageConfigDir: process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR,
        user: process.env.USER || process.env.LOGNAME,
        signal: controller.signal,
        longLived: process.argv.includes('--long-lived'),
      })
    }
  } catch (error) {
    // Provider output can contain sensitive values; report only a fixed reason.
    const reason = error instanceof LoginError ? error.reason : 'failed'

    process.stdout.write(`${JSON.stringify({ type: 'error', reason })}\n`)
    process.exitCode = 1
  }
}
