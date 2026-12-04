import { execFile, spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { GROK_BILLING } from '../../../../backend/src/lib/claude-code-preview/runtime-quota-grok-billing.ts'

import { homeOf } from './agent-cli-apps.ts'
import { readClaudeCredential, readJson } from './agent-cli.ts'

import type { LocalAgentProvider } from './providers.ts'

const USAGE_TIMEOUT_MS = 10_000
const MAX_USAGE_CHARS = 200_000
// Hermes starts Python and reads its own credential pool before it asks.
const HERMES_TIMEOUT_MS = 20_000

type UsageRequest = { url: string; headers: Record<string, string> }

async function codexLoginRequest(
  home: string,
  env: NodeJS.ProcessEnv,
): Promise<UsageRequest | null> {
  const auth = await readJson(path.join(env.CODEX_HOME ?? path.join(home, '.codex'), 'auth.json'))
  const tokens = auth?.tokens as { access_token?: unknown; account_id?: unknown } | undefined

  if (typeof tokens?.access_token !== 'string' || !tokens.access_token) return null

  return codexUsageRequest(
    tokens.access_token,
    typeof tokens.account_id === 'string' ? tokens.account_id : '',
  )
}

function codexUsageRequest(token: string, account: string): UsageRequest {
  return {
    url: 'https://chatgpt.com/backend-api/wham/usage',
    headers: {
      authorization: `Bearer ${token}`,
      ...(account ? { 'chatgpt-account-id': account } : {}),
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

  return anthropicUsageRequest(oauth.accessToken)
}

function anthropicUsageRequest(token: string): UsageRequest {
  return {
    url: 'https://api.anthropic.com/api/oauth/usage',
    headers: { authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20' },
  }
}

/** Where this computer keeps the credential, and what the provider wants to see
 *  with it. Null when nothing is signed in. */
function usageRequest(
  provider: LocalAgentProvider,
  env: NodeJS.ProcessEnv,
): Promise<UsageRequest | null> {
  const home = homeOf(env)

  if (provider === 'codex') return codexLoginRequest(home, env)
  if (provider === 'claude-code') return claudeUsageRequest(home, env)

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

/** Hermes answers `hermes usage --json` for the provider it is set to use: windows with a
 *  percent used and a reset time, or a failure with nothing on stdout. */
function readHermesUsage(env: NodeJS.ProcessEnv): Promise<unknown> {
  return new Promise((resolve) => {
    execFile(
      env.NUPHOS_AGENT_EXECUTABLE || 'hermes',
      ['usage', '--json'],
      { env, timeout: HERMES_TIMEOUT_MS, maxBuffer: MAX_USAGE_CHARS, windowsHide: true },
      (error, stdout) => {
        try {
          resolve(error ? undefined : (JSON.parse(stdout) as unknown))
        } catch {
          resolve(undefined)
        }
      },
    )
  })
}

/** DeepSeek Harness has a quota only on an OpenCode Go key, whose usage endpoint reports
 *  rolling, weekly and monthly percent used. A DeepSeek key or account is a money balance. */
async function readDshUsage(env: NodeJS.ProcessEnv): Promise<unknown> {
  const file = path.join(homeOf(env), '.dsh', '.credentials.yaml')
  const key = /^\s*OPENCODE_API_KEY:\s*["']?([^\s"']+)/mu.exec(
    await readFile(file, 'utf8').catch(() => ''),
  )?.[1]
  const body = (await fetchUsage(
    key
      ? { url: 'https://opencode.ai/zen/go/v1/usage', headers: { authorization: `Bearer ${key}` } }
      : null,
  )) as
    { usage?: Record<string, { percent?: unknown; resetsAt?: unknown } | undefined> } | undefined
  const windows = [
    ['rolling', 'Rolling window'],
    ['weekly', 'Weekly'],
    ['monthly', 'Monthly'],
  ].flatMap(([id, label]) => {
    const window = body?.usage?.[id as string]

    return typeof window?.percent === 'number'
      ? [
          {
            label,
            used_percent: window.percent,
            resets_at: typeof window.resetsAt === 'string' ? window.resetsAt : null,
          },
        ]
      : []
  })

  return windows.length ? { windows } : undefined
}

/** Pi reads the subscription its default provider is signed in to; a key or any other
 *  provider has no quota to read. */
async function readPiUsage(env: NodeJS.ProcessEnv): Promise<unknown> {
  const agentDir = path.join(homeOf(env), '.pi', 'agent')
  const provider = (await readJson(path.join(agentDir, 'settings.json')))?.defaultProvider
  const credential = (await readJson(path.join(agentDir, 'auth.json')))?.[String(provider)] as
    { type?: unknown; access?: unknown; accountId?: unknown } | undefined

  if (credential?.type !== 'oauth' || typeof credential.access !== 'string') return
  const account = typeof credential.accountId === 'string' ? credential.accountId : ''
  const request =
    provider === 'anthropic'
      ? anthropicUsageRequest(credential.access)
      : provider === 'openai-codex'
        ? codexUsageRequest(credential.access, account)
        : null
  const usage = await fetchUsage(request)

  return usage === undefined ? undefined : { via: provider, usage }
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
  if (provider === 'hermes') return readHermesUsage(env)
  if (provider === 'dsh') return readDshUsage(env)
  if (provider === 'pi') return readPiUsage(env)

  return fetchUsage(await usageRequest(provider, env))
}

async function fetchUsage(request: UsageRequest | null): Promise<unknown> {
  if (!request) return
  try {
    const response = await fetch(request.url, {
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
