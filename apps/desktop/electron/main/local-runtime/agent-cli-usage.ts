import { execFile, spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { GROK_BILLING } from '../../../../backend/src/lib/claude-code-preview/runtime-quota-grok-billing.ts'

import { homeOf } from './agent-cli-apps.ts'
import { readClaudeCredential, readJson } from './agent-cli.ts'
import { LOGIN_FILE } from './providers.ts'

import type { LocalAgentProvider } from './providers.ts'

const USAGE_TIMEOUT_MS = 10_000
const MAX_USAGE_CHARS = 200_000
// agy takes several seconds just to start.
const ANTIGRAVITY_TIMEOUT_MS = 30_000
// Hermes starts Python and reads its own credential pool before it answers.
const HERMES_TIMEOUT_MS = 20_000

type UsageRequest = { url: string; headers: Record<string, string>; post?: true }

async function codexUsageRequest(
  home: string,
  env: NodeJS.ProcessEnv,
): Promise<UsageRequest | null> {
  const auth = await readJson(path.join(env.CODEX_HOME ?? path.join(home, '.codex'), 'auth.json'))
  const tokens = auth?.tokens as { access_token?: unknown; account_id?: unknown } | undefined

  if (typeof tokens?.access_token !== 'string' || !tokens.access_token) return null

  return codexRequest(tokens.access_token, tokens.account_id)
}

function codexRequest(token: string, account: unknown): UsageRequest {
  return {
    url: 'https://chatgpt.com/backend-api/wham/usage',
    headers: {
      authorization: `Bearer ${token}`,
      ...(typeof account === 'string' && account ? { 'chatgpt-account-id': account } : {}),
    },
  }
}

async function claudeUsageRequest(
  home: string,
  env: NodeJS.ProcessEnv,
): Promise<UsageRequest | null> {
  const credential = await readClaudeCredential(home, env)
  const oauth = credential?.claudeAiOauth as { accessToken?: unknown } | undefined

  if (typeof oauth?.accessToken !== 'string' || !oauth.accessToken) return null

  return anthropicRequest(oauth.accessToken)
}

function anthropicRequest(token: string): UsageRequest {
  return {
    url: 'https://api.anthropic.com/api/oauth/usage',
    headers: { authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20' },
  }
}

/** Cursor's dashboard answers the CLI's own sign-in with the plan's used percent
 *  and the billing cycle's end. */
async function cursorUsageRequest(home: string): Promise<UsageRequest | null> {
  const auth = await readJson(path.join(home, LOGIN_FILE.cursor ?? ''))

  if (typeof auth?.accessToken !== 'string' || !auth.accessToken) return null

  return {
    url: 'https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage',
    headers: {
      authorization: `Bearer ${auth.accessToken}`,
      'content-type': 'application/json',
      'connect-protocol-version': '1',
      'x-cursor-client-type': 'cli',
    },
    post: true,
  }
}

/** CodeBuddy's credits for the account its own sign-in file names. The token only
 *  goes to the sign-in's own CodeBuddy site. */
async function codebuddyUsageRequest(home: string): Promise<UsageRequest | null> {
  const file = await readJson(path.join(home, LOGIN_FILE.codebuddy ?? ''))
  const auth = file?.auth as { accessToken?: unknown; domain?: unknown } | undefined
  const uid = (file?.account as { uid?: unknown } | undefined)?.uid
  const host = typeof auth?.domain === 'string' ? auth.domain.toLowerCase() : ''

  if (typeof auth?.accessToken !== 'string' || !auth.accessToken) return null
  if (typeof uid !== 'string' && typeof uid !== 'number') return null
  if (!/^([a-z0-9-]+\.)*codebuddy\.(ai|cn)$/u.test(host)) return null

  return {
    url: `https://${host}/billing/meter/get-user-resource-summary`,
    headers: {
      authorization: `Bearer ${auth.accessToken}`,
      'content-type': 'application/json',
      'x-user-id': String(uid),
      'x-domain': host,
      'x-product': 'SaaS',
    },
    post: true,
  }
}

/** The usage API's shape, read from the rate-limit headers of a one-token message: a fraction
 *  and Unix seconds there, a percent and a date here. A window is reported only by an account
 *  that has it. A one-year token has no scope for the usage API, but every answer it gets carries
 *  these headers, a 429 for a used-up account included. Each read is a real message, so an idle
 *  account may open a new 5-hour window by being read. */
export async function readClaudeTokenUsage(token: string): Promise<unknown> {
  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5',
        max_tokens: 1,
        system: "You are Claude Code, Anthropic's official CLI for Claude.",
        messages: [{ role: 'user', content: 'hi' }],
      }),
      signal: AbortSignal.timeout(USAGE_TIMEOUT_MS),
    })
    const windows: Record<string, { utilization: number; resets_at: string | null }> = {}

    for (const [key, id] of [
      ['five_hour', '5h'],
      ['seven_day', '7d'],
    ] as const) {
      const used = response.headers.get(`anthropic-ratelimit-unified-${id}-utilization`)
      const reset = Number(response.headers.get(`anthropic-ratelimit-unified-${id}-reset`))

      if (used !== null && Number.isFinite(Number(used)))
        windows[key] = {
          utilization: Math.round(Number(used) * 1000) / 10,
          resets_at: reset > 0 ? new Date(reset * 1000).toISOString() : null,
        }
    }

    return Object.keys(windows).length ? windows : undefined
  } catch {
    return
  }
}

/** A CLI that prints one JSON document for what it is asked; any failure reports nothing.
 *  Stdin is closed so a signed-out CLI cannot wait for a sign-in code. */
function readCliJson(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeout: number,
): Promise<unknown> {
  return new Promise((resolve) => {
    const child = execFile(
      command,
      args,
      { env, timeout, maxBuffer: MAX_USAGE_CHARS, windowsHide: true },
      (error, stdout) => {
        try {
          resolve(error ? undefined : (JSON.parse(stdout) as unknown))
        } catch {
          resolve(undefined)
        }
      },
    )

    child.stdin?.end()
  })
}

/** DeepSeek Harness has a quota only on an OpenCode Go key, whose usage endpoint reports
 *  rolling, weekly and monthly percent used. A DeepSeek key or account is a money balance. */
async function readDshUsage(env: NodeJS.ProcessEnv): Promise<unknown> {
  const file = path.join(homeOf(env), '.dsh', '.credentials.yaml')
  // Takes the value verbatim, so a trailing `# comment` would end up in the key.
  const line = (await readFile(file, 'utf8').catch(() => ''))
    .split('\n')
    .map((text) => text.trim())
    .find((text) => text.startsWith('OPENCODE_API_KEY:'))
  const key = line
    ?.slice('OPENCODE_API_KEY:'.length)
    .trim()
    .replaceAll(/^["']|["']$/gu, '')

  return fetchUsage(
    key
      ? { url: 'https://opencode.ai/zen/go/v1/usage', headers: { authorization: `Bearer ${key}` } }
      : null,
  )
}

/** Pi reads the subscription its default provider is signed in to; a key or any other
 *  provider has no quota to read. */
async function readPiUsage(env: NodeJS.ProcessEnv): Promise<unknown> {
  const agentDir = path.join(homeOf(env), '.pi', 'agent')
  const provider = (await readJson(path.join(agentDir, 'settings.json')))?.defaultProvider
  const credential = (await readJson(path.join(agentDir, 'auth.json')))?.[String(provider)] as
    { type?: unknown; access?: unknown; accountId?: unknown } | undefined

  if (credential?.type !== 'oauth' || typeof credential.access !== 'string') return
  const request =
    provider === 'anthropic'
      ? anthropicRequest(credential.access)
      : provider === 'openai-codex'
        ? codexRequest(credential.access, credential.accountId)
        : null
  const usage = await fetchUsage(request)

  return usage === undefined ? undefined : { via: provider, usage }
}

/** The one-year token `claude-login.mjs --long-lived` stores, while it has not lapsed. */
async function longLivedToken(env: NodeJS.ProcessEnv): Promise<string | null> {
  const dir = env.CLAUDE_CONFIG_DIR ?? path.join(homeOf(env), '.claude')
  const record = await readJson(path.join(dir, '.nuphos-oauth-token.json'))

  return typeof record?.token === 'string' &&
    record.token &&
    Date.parse(String(record.expiresAt)) > Date.now()
    ? record.token
    : null
}

/** Where this computer keeps the credential, and what the provider wants to see
 *  with it. Null when nothing is signed in. */
function usageRequest(
  provider: LocalAgentProvider,
  env: NodeJS.ProcessEnv,
): Promise<UsageRequest | null> {
  const home = homeOf(env)

  if (provider === 'codex') return codexUsageRequest(home, env)
  if (provider === 'claude-code') return claudeUsageRequest(home, env)
  if (provider === 'cursor') return cursorUsageRequest(home)
  if (provider === 'codebuddy') return codebuddyUsageRequest(home)

  return Promise.resolve(null)
}

/** Grok answers its own ACP `_x.ai/billing`, run in the agent's home so it reads
 *  the account this agent signed in to — the same program the cloud runtime's
 *  usage probe runs. */
function readGrokUsage(env: NodeJS.ProcessEnv): Promise<unknown> {
  const program = `${GROK_BILLING}
process.stdout.write(JSON.stringify(await grokBilling(process.env.NUPHOS_AGENT_EXECUTABLE || 'grok')))`

  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', program], {
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    let output = ''

    child.on('error', () => resolve(undefined))
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString()
      if (output.length > MAX_USAGE_CHARS) child.kill()
    })
    child.on('close', () => {
      try {
        const answer = JSON.parse(output) as unknown

        resolve(answer && typeof answer === 'object' && !('error' in answer) ? answer : undefined)
      } catch {
        resolve(undefined)
      }
    })
  })
}

/** Asks the provider what is left of this computer's own account. It runs here,
 *  not in Nuphos, because the credential is here — and because the rate limit it
 *  spends is this person's, not a shared one. Every failure reports nothing:
 *  usage is decoration, never a reason to call the agent broken, and the token
 *  must never reach a log. */
export async function readAgentUsage(
  provider: LocalAgentProvider,
  env: NodeJS.ProcessEnv,
): Promise<unknown> {
  if (provider === 'grok') return readGrokUsage(env)
  if (provider === 'antigravity')
    return readCliJson(
      env.NUPHOS_AGENT_EXECUTABLE || 'agy',
      ['-p', '/usage', '--output-format', 'json'],
      env,
      ANTIGRAVITY_TIMEOUT_MS,
    )
  if (provider === 'hermes')
    return readCliJson(
      env.NUPHOS_AGENT_EXECUTABLE || 'hermes',
      ['usage', '--json'],
      env,
      HERMES_TIMEOUT_MS,
    )
  if (provider === 'dsh') return readDshUsage(env)
  if (provider === 'pi') return readPiUsage(env)
  if (provider === 'claude-code') {
    // It wins over the ordinary login, as it does for the agent.
    const token = await longLivedToken(env)

    if (token) return readClaudeTokenUsage(token)
  }

  return fetchUsage(await usageRequest(provider, env))
}

async function fetchUsage(request: UsageRequest | null): Promise<unknown> {
  if (!request) return
  try {
    const response = await fetch(request.url, {
      ...(request.post ? { method: 'POST', body: '{}' } : {}),
      headers: request.headers,
      signal: AbortSignal.timeout(USAGE_TIMEOUT_MS),
    })

    if (!response.ok) return
    const body = await response.text()

    if (body.length > MAX_USAGE_CHARS) return

    return JSON.parse(body) as unknown
  } catch {
    return
  }
}
