// Run through OpenAB's operator-gated `_openab/runtime/login`, with the frames of
// pi-login.mjs: `choose` and `input` wait for one line each.
//
// Oh My Pi keeps every login in its encrypted credential store (`agent.db` in its agent
// directory). An API key needs no terminal: `omp auth import -` reads it from stdin, so it
// never reaches a command line. An account is `omp login <provider>`, which only runs in a
// terminal: it runs in one of its own (`script`), and the sign-in page it prints becomes a
// `browser` step, with the code to paste back when it asks for one. Either way the login
// counts only once `omp models` lists that provider, which it does for a signed-in one alone.
import { execFile, spawn } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

import { cmdShell } from './cmd-shell.mjs'
import { networkEnv } from './network-env.mjs'

// A computer running Oh My Pi names its own CLI and home.
const OMP = process.env.NUPHOS_AGENT_EXECUTABLE || 'omp'
const HOME = process.env.NUPHOS_AGENT_HOME || process.env.HOME || '/home/node'

/** The providers Oh My Pi takes an API key for, by the id its credential store uses. */
export const PROVIDERS = [
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'openai', label: 'OpenAI' },
  { value: 'google', label: 'Google Gemini' },
  { value: 'openrouter', label: 'OpenRouter' },
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'xai', label: 'xAI' },
  { value: 'mistral', label: 'Mistral' },
  { value: 'groq', label: 'Groq' },
  { value: 'moonshot', label: 'Moonshot AI' },
  { value: 'zai', label: 'Z.ai' },
  { value: 'minimax', label: 'MiniMax' },
]

/** The accounts `omp login` signs in to. Windows has no `script` to give it a terminal. */
export const ACCOUNTS =
  process.platform === 'win32'
    ? []
    : [
        { value: 'anthropic-account', provider: 'anthropic', label: 'Claude Pro/Max account' },
        { value: 'openai-codex', label: 'ChatGPT Plus/Pro (Codex)' },
        { value: 'github-copilot', label: 'GitHub Copilot' },
      ]

class LoginError extends Error {}

// The backend's `timeout` sign-in message (runtime-login-frames.ts) says 15 minutes; keep the two in step.
const LOGIN_TIMEOUT_MS = Number(process.env.NUPHOS_OMP_LOGIN_TIMEOUT_MS) || 15 * 60_000

/** The agent directory Oh My Pi reads in `home`, whatever directory the computer set for Pi. */
export const ompAgentDir = (home) => join(home, '.omp', 'agent')

// Not the gateway's environment: no transport keys or session tokens.
const ompEnv = (home) => ({
  ...networkEnv(),
  HOME: home,
  USERPROFILE: home,
  PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
  ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
  PI_CODING_AGENT_DIR: ompAgentDir(home),
  NO_COLOR: '1',
})

/** Runs an Oh My Pi command in `home`, `input` on its stdin, and resolves with what it printed. */
export function runOmp(args, home, input) {
  const command = cmdShell(OMP, args)

  return new Promise((resolve, reject) => {
    const child = execFile(
      command.file,
      command.args,
      { env: ompEnv(home), timeout: 60_000, windowsHide: true, shell: command.shell },
      (error, stdout) => (error ? reject(new LoginError('omp failed')) : resolve(stdout)),
    )
    child.stdin?.end(input ?? '')
  })
}

/** Whether `omp models --json` lists a model of `provider`: it lists signed-in providers only. */
export function listsProvider(output, provider) {
  try {
    return JSON.parse(output).models.some((model) => model?.provider === provider)
  } catch {
    return false
  }
}

/**
 * The step `omp login` is waiting on, once its output has one: a page to open and, when it asks
 * for it, the code that page shows; or a page and the code to enter there.
 */
export function loginStep(output) {
  const text = stripVTControlCharacters(output)
  const url = /Open this URL in your browser:\s+(https:\/\/\S+)/u.exec(text)?.[1]

  if (!url) return null
  const code = /Enter code:\s+([A-Za-z0-9-]+)/u.exec(text)?.[1]

  if (code) return { type: 'browser', url, instructions: `Enter the code ${code}` }
  if (/Paste the address from your browser/u.test(text))
    return { type: 'browser', url, paste: 'code' }

  return null
}

/** `omp login <provider>` in the terminal `script` gives it (util-linux, or BSD on macOS). */
export async function ompAccountLogin(provider, home, { emit, answer }) {
  const command = [OMP, 'login', provider]
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`
  // BSD `script` fails on a stdin that is a socket, which is what Node's pipe is on macOS.
  const [file, args] =
    process.platform === 'darwin'
      ? ['/bin/zsh', ['-fc', 'script -q /dev/null "$@" < <(cat)', 'zsh', ...command]]
      : ['script', ['-qfec', command.map(quote).join(' '), '/dev/null']]
  // BROWSER: a page opened on this computer would not be where the user is.
  const child = spawn(file, args, {
    env: { ...ompEnv(home), TERM: 'dumb', BROWSER: 'true' },
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const stop = () => child.kill('SIGKILL')
  process.once('exit', stop)
  child.stdin.on('error', stop)
  const exited = new Promise((resolve) => {
    child.once('error', () => resolve(1))
    child.once('close', resolve)
  })
  let output = ''
  let domain = false
  let shown = false
  child.stdout.on('data', (chunk) => {
    output = (output + stripVTControlCharacters(chunk.toString())).slice(-65_536)
    // GitHub Copilot first asks for an Enterprise domain; none is github.com.
    if (!domain && output.includes('Enterprise URL/domain')) {
      domain = true
      child.stdin.write('\r')
    }
    if (shown) return
    const step = loginStep(output)
    if (!step) return
    shown = true
    emit(step)
    // A terminal submits on carriage return. No answer ends the sign-in.
    if (step.paste) answer().then((code) => child.stdin.write(`${code}\r`), stop)
  })
  const code = await exited
  process.off('exit', stop)
  // Ends the `cat` on macOS.
  child.stdin.destroy()
  if (code !== 0) throw new LoginError('Account sign-in failed')
}

export async function runOmpLogin({
  lines,
  emit = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`),
  home = HOME,
  run = runOmp,
  accountLogin = ompAccountLogin,
}) {
  const answer = async () => {
    const { value, done } = await lines.next()
    if (done) throw new LoginError('No answer')
    return value.trim()
  }
  emit({
    type: 'choose',
    message: 'Choose a model provider',
    options: [
      ...ACCOUNTS.map(({ value, label }) => ({ value, label, hint: 'Account' })),
      ...PROVIDERS.map(({ value, label }) => ({ value, label, hint: 'API key' })),
    ],
  })
  const choice = await answer()
  const account = ACCOUNTS.find((entry) => entry.value === choice)
  const keyed = PROVIDERS.find((entry) => entry.value === choice)
  if (!account && !keyed) throw new LoginError('Unknown choice')
  const provider = account?.provider ?? choice

  if (account) await accountLogin(provider, home, { emit, answer })
  else {
    emit({ type: 'input', message: `${keyed.label} API key`, secret: true })
    const key = await answer()
    if (!key) throw new LoginError('Empty answer')
    // On stdin, never on a command line, where every process on the computer could read it.
    const credentials = [{ provider, credential: { type: 'api_key', key } }]
    await run(['auth', 'import', '-'], home, JSON.stringify({ version: 1, credentials }))
  }
  if (!listsProvider(await run(['models', '--json'], home), provider))
    throw new LoginError('Not signed in')
  emit({ type: 'authenticated' })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Provider output can contain sensitive values; report only a fixed reason.
  const fail = (reason = 'failed') => {
    process.stdout.write(`${JSON.stringify({ type: 'error', reason })}\n`)
    process.exit(1)
  }
  for (const event of ['SIGTERM', 'SIGINT']) process.once(event, () => fail())
  process.stdout.on('error', () => fail())
  setTimeout(() => fail('timeout'), LOGIN_TIMEOUT_MS).unref()
  try {
    await runOmpLogin({
      lines: createInterface({ input: process.stdin })[Symbol.asyncIterator](),
    })
    process.exit(0)
  } catch {
    fail()
  }
}
