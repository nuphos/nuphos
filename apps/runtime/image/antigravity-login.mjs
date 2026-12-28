// The official CLI owns Google sign-in and its credential store. Only its authorize
// URL, the final result and, when it fails, the CLI's own last line, with any address
// or token-like string taken out, cross OpenAB's operator-gated login channel.
//
// A first `choose` frame asks how to sign in: the Google account, a Gemini API key (or a
// gateway serving it), or a Google Cloud project. The last two are `choose` and `input`
// frames, a key as a `secret` one, and end in antigravity-provider.mjs, which keeps them.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

import {
  agentHome,
  gcloudCredentials,
  keyFile,
  removeProvider,
  saveProvider,
  writePrivate,
} from './antigravity-provider.mjs'
import { networkEnv } from './network-env.mjs'

export function authorizePrompt(output) {
  for (const [candidate] of stripVTControlCharacters(output).matchAll(
    /https:\/\/[^\s<>]+(?=\s)/gu,
  )) {
    try {
      const url = new URL(candidate)
      if (
        url.hostname === 'accounts.google.com' &&
        ['/o/oauth2/auth', '/o/oauth2/v2/auth'].includes(url.pathname) &&
        !url.username &&
        !url.password &&
        !url.port
      )
        return url.href
    } catch {
      /* Wait for a complete URL. */
    }
  }
  return null
}

/** The CLI's last line, why it failed: one line, no address, nothing that reads as a token. */
function failureDetail(output) {
  const line = stripVTControlCharacters(output)
    .split(/\r?\n/u)
    .map((text) => text.trim())
    .findLast(Boolean)
  return line
    ?.replace(/[a-z][\w+.-]*:\/\/\S+/giu, '[address]')
    .replace(/\S*[\w/+=-]{32,}\S*/gu, '[redacted]')
    .replace(/\p{Cc}/gu, '')
    .slice(0, 300)
}

const GEMINI_API = 'https://generativelanguage.googleapis.com'
/** Google Cloud's rules for a project ID, and a location such as `global` or `eu`. */
const PROJECT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/u
const LOCATION = /^[a-z][a-z0-9-]{1,62}$/u

/** What the user typed wrong, worded for them; the host passes it on as the reason the sign-in failed. */
class LoginError extends Error {
  detail = this.message
}

function httpAddress(text) {
  try {
    const url = new URL(text)
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password)
      return url.href.replace(/\/+$/u, '')
  } catch {
    /* Not an address. */
  }
  throw new LoginError('Not an address')
}

/** The Gemini API turns a wrong key down with 400 `API_KEY_INVALID`, a gateway with 401 or 403. */
async function checkKey(baseUrl, apiKey) {
  let response
  try {
    response = await fetch(`${baseUrl}/v1beta/models?pageSize=1`, {
      headers: { 'x-goog-api-key': apiKey },
      // A redirect would carry the key to an address the user never entered.
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    })
  } catch {
    return // Unreachable from here: the key is saved unchecked, and the status says if it works.
  }
  if (response.status >= 300 && response.status < 400)
    throw new LoginError('The address redirects. Enter the final address.')
  if (response.status === 401 || response.status === 403 || response.status === 400)
    throw new LoginError('Key rejected')
}

/** Saves the provider the user chose, or throws a `LoginError` and keeps what was there. */
async function providerLogin(kind, { home, env, choose, input }) {
  if (kind === 'gemini') {
    const custom =
      (await choose('Which endpoint serves Gemini?', [
        { value: 'api', label: 'Google Gemini API' },
        { value: 'custom', label: 'A gateway that serves it', hint: 'Your own base URL' },
      ])) === 'custom'
    const baseUrl = custom
      ? httpAddress(
          await input({ message: 'Base URL', placeholder: 'https://gateway.example.com' }),
        )
      : undefined
    const apiKey = await input({ message: 'Gemini API key', secret: true })
    if (!/^[\x21-\x7e]{8,512}$/u.test(apiKey)) throw new LoginError('Not a key')
    await checkKey(baseUrl ?? GEMINI_API, apiKey)
    saveProvider(home, { type: 'gemini', apiKey, ...(baseUrl ? { baseUrl } : {}) })
    return
  }
  const project = await input({ message: 'Google Cloud project ID', placeholder: 'my-project' })
  const location = await input({
    message: 'Location',
    placeholder: 'global, us, or eu',
  })
  if (!PROJECT.test(project) || !LOCATION.test(location)) throw new LoginError('Not a project')
  const adc = gcloudCredentials(env)
  const useAdc =
    adc &&
    (await choose('Which credentials does Antigravity use?', [
      {
        value: 'adc',
        label: "This computer's gcloud sign-in",
        hint: 'Application Default Credentials',
      },
      { value: 'serviceAccountKey', label: 'A service account key' },
    ])) === 'adc'
  let credentials = adc
  if (!useAdc) {
    const key = await input({ message: 'Service account key (JSON on one line)', secret: true })
    if (JSON.parse(key)?.type !== 'service_account')
      throw new LoginError('Not a service account key')
    writePrivate(keyFile(home), `${key}\n`)
    credentials = keyFile(home)
  }
  saveProvider(home, { type: 'google-cloud', project, location, credentials })
}

export async function runAntigravityLogin({
  executable = process.env.NUPHOS_AGENT_EXECUTABLE || 'agy',
  env = process.env,
  input = process.stdin,
  emit = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`),
  signal,
} = {}) {
  if (signal?.aborted) throw new Error('Antigravity login cancelled')
  const home = agentHome(env)
  const lines = createInterface({ input })
  // A line answers the step that is waiting for one; otherwise it is the code the CLI asked for.
  let waiting
  let toCli
  let onClose
  const cancel = () => {
    waiting?.reject(new Error('Antigravity login cancelled'))
    onClose?.()
  }
  lines.on('line', (line) => {
    if (waiting) {
      const { resolve } = waiting
      waiting = undefined
      resolve(line.trim())
    } else toCli?.(line.trim())
  })
  lines.on('close', cancel)
  signal?.addEventListener('abort', cancel, { once: true })
  const ask = (frame) =>
    new Promise((resolve, reject) => {
      waiting = { resolve, reject }
      emit(frame)
    })
  const choose = async (message, options) => {
    const value = await ask({ type: 'choose', message, options })
    if (!options.some((option) => option.value === value)) throw new LoginError('Unknown choice')
    return value
  }
  const answer = async (frame) => {
    const value = await ask({ type: 'input', ...frame })
    if (!value) throw new LoginError('Empty answer')
    return value
  }
  try {
    const kind = await choose('How should Antigravity sign in?', [
      { value: 'google', label: 'Google account', hint: 'Sign in with your Google account' },
      { value: 'gemini', label: 'Gemini API key', hint: 'Or a gateway that serves Gemini' },
      {
        value: 'google-cloud',
        label: 'Google Cloud',
        hint: 'A project with Application Default Credentials',
      },
    ])
    if (kind === 'google') {
      await googleLogin({
        executable,
        env,
        home,
        emit,
        signal,
        hooks: (code, close) => {
          toCli = code
          onClose = close
        },
      })
      // The account stands alone: a provider saved earlier would otherwise keep running.
      removeProvider(home)
    } else await providerLogin(kind, { home, env, choose, input: answer })
    emit({ type: 'authenticated' })
  } finally {
    signal?.removeEventListener('abort', cancel)
    lines.close()
  }
}

async function googleLogin({ executable, env, home, emit, signal, hooks }) {
  const child = spawn(executable, ['acp', '--login'], {
    env: {
      ...networkEnv(env),
      ...Object.fromEntries(
        [
          'PATH',
          'SystemRoot',
          'AGY_CLI_FORCE_FILE_TOKEN_STORAGE',
          'APPDATA',
          'LOCALAPPDATA',
        ].flatMap((key) => (env[key] ? [[key, env[key]]] : [])),
      ),
      HOME: home,
      USERPROFILE: home,
      // Nuphos presents the authorize URL from its own UI; a browser launched by `agy`
      // would inherit this isolated HOME/USERPROFILE and stay running after `agy` exits.
      SSH_CLIENT: 'nuphos',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let output = ''
  let announced = false
  let cancelled = false
  const collect = (chunk) => {
    output = (output + chunk.toString()).slice(-16_384)
    if (announced) return
    const url = authorizePrompt(output)
    if (url) {
      announced = true
      output = '' // Its prompt is not why it failed; only what follows can be.
      emit({ type: 'authorize', url })
    }
  }
  const stop = () => {
    cancelled = true
    child.kill('SIGKILL')
  }
  hooks((code) => {
    if (announced && code && code.length <= 4096) child.stdin.write(`${code}\n`)
  }, stop)
  child.stdin.on('error', stop)
  child.stdout.on('data', collect)
  child.stderr.on('data', collect)
  const timeout = setTimeout(stop, 15 * 60_000)
  signal?.addEventListener('abort', stop, { once: true })
  try {
    const code = await new Promise((resolve) => {
      child.once('error', () => resolve(1))
      child.once('close', (exitCode) => resolve(exitCode))
    })
    if (code !== 0 || cancelled)
      throw Object.assign(new Error('Antigravity login did not complete'), {
        detail: cancelled ? undefined : failureDetail(output),
      })
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', stop)
    stop()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController()
  for (const event of ['SIGTERM', 'SIGINT']) process.once(event, () => controller.abort())
  process.stdout.on('error', () => controller.abort())
  try {
    await runAntigravityLogin({ signal: controller.signal })
  } catch (error) {
    const detail = error?.detail
    process.stdout.write(
      `${JSON.stringify({ type: 'error', reason: 'failed', ...(detail ? { detail } : {}) })}\n`,
    )
    process.exitCode = 1
  }
}
