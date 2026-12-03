import { randomUUID } from 'node:crypto'

import { parseLocalRuntimeUrl } from '@/lib/agent/devices/local-runtime/address'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'

import { controlRegistry } from './agent-chat-registry'
import { reportedLocalAgent } from './local-runtime-catalog'
import { OpenAbConnectError } from './openab-acp-connect'
import { OpenAbConnectionLostError } from './openab-acp-errors'
import { GROK_BILLING } from './runtime-quota-grok-billing'
import { ACCOUNT_KEY } from './runtime-quota-shape'
import { resolveTeamRuntimeEndpoints } from './runtime-registry'

import type { RuntimeInstance } from './runtime-instances'

// Fixed, shell-free program the backend hands to a runtime's `panel` job, which
// is the generic "run this Node program on the agent" job (dashboards use it for
// panel scripts). The runtime signs itself in and Nuphos holds no provider
// token, so only the runtime can read its own credential — this program reads it
// in place, asks the provider for the account's usage windows, and prints one
// sentinel line carrying the provider's response. The credential itself never
// leaves the runtime, and any message that could echo it back is redacted.
//
// The job runs with a cleared environment — the runtime hands it PATH, HOME and
// TMPDIR and nothing else — so HOME is where the agent's own sign-in lives, and
// there is no configuration override to consult.
//
// Desktop matches the exact error 'Sign in required' (quotaSignedOut in
// apps/desktop/src/lib/runtimeQuota.ts) to warn before a message is sent to a
// signed-out agent; rewording it here turns that warning off.
export const RUNTIME_QUOTA_PROBE = String.raw`
const { readFile } = await import('node:fs/promises');
const { homedir } = await import('node:os');
const { join } = await import('node:path');
${GROK_BILLING}
const SENTINEL = '__NUPHOS_QUOTA__';
const MAX_BODY_CHARS = 200000;
let token = '';
let asked = false;
// The signed-in account's own id, hashed below: only the hash leaves the runtime.
let accountId = '';
const safe = text => (token ? String(text).split(token).join('[REDACTED]') : String(text));
const read = path => readFile(path, 'utf8').then(JSON.parse, () => null);
const ONE_YEAR_TOKEN = 'Usage is unavailable with this sign-in type (a one-year token)';
// The usage API's shape, from the rate-limit headers: a fraction and Unix seconds there, a percent and a date here.
// A window is only reported by an account that has it.
const headerWindows = headers => {
  const windows = {};
  for (const [key, id] of [['five_hour', '5h'], ['seven_day', '7d']]) {
    const used = headers.get('anthropic-ratelimit-unified-' + id + '-utilization');
    const reset = Number(headers.get('anthropic-ratelimit-unified-' + id + '-reset'));
    if (used !== null && Number.isFinite(Number(used)))
      windows[key] = { utilization: Number(used) * 100, resets_at: reset > 0 ? new Date(reset * 1000).toISOString() : null };
  }
  return windows;
};

async function lookup() {
  const params = await read(join(process.argv[2] ?? '.', 'params.json'));
  let url;
  let headers;
  let plan;
  let inferenceOnly = false;
  if (params && params.provider === 'grok') {
    // Grok reports its own billing over ACP, so its credential stays inside Grok.
    const billing = await grokBilling('grok');
    if (billing.error)
      return /Authentication required/.test(billing.error) ? { error: 'Sign in required' } : { error: billing.error.slice(0, 200) };
    asked = true;
    return { usage: billing, ...(typeof billing.subscription_tier === 'string' ? { plan: billing.subscription_tier } : {}) };
  }
  if (params && params.provider === 'codex') {
    const auth = await read(join(homedir(), '.codex', 'auth.json'));
    const tokens = auth && auth.tokens;
    if (!tokens || typeof tokens.access_token !== 'string' || !tokens.access_token)
      return { error: 'API-key agents have no usage limits' };
    token = tokens.access_token;
    try {
      const claims = JSON.parse(Buffer.from(String(tokens.id_token).split('.')[1], 'base64url').toString('utf8'));
      const openai = claims['https://api.openai.com/auth'] || {};
      // A ChatGPT workspace is shared, so its user names the quota too.
      if (typeof openai.chatgpt_account_id === 'string' && openai.chatgpt_account_id && typeof openai.chatgpt_user_id === 'string' && openai.chatgpt_user_id)
        accountId = openai.chatgpt_account_id + ':' + openai.chatgpt_user_id;
    } catch {}
    url = 'https://chatgpt.com/backend-api/wham/usage';
    headers = {
      authorization: 'Bearer ' + token,
      ...(typeof tokens.account_id === 'string' && tokens.account_id ? { 'chatgpt-account-id': tokens.account_id } : {}),
    };
  } else {
    // An API key (claude-login.mjs puts it in Claude's own settings) outranks every
    // sign-in for the agent, and like a Codex key it has no plan to read.
    const settings = await read(join(homedir(), '.claude', 'settings.json'));
    if (settings && settings.env && typeof settings.env.ANTHROPIC_API_KEY === 'string' && settings.env.ANTHROPIC_API_KEY)
      return { error: 'API-key agents have no usage limits' };
    // A one-year token (claude-login.mjs --long-lived) wins over the ordinary login, as it
    // does for the agent. It carries only the inference scope, so usage is read from the headers of a one-token message instead.
    const longLived = await read(join(homedir(), '.claude', '.nuphos-oauth-token.json'));
    // A lapsed one is not used, as for the agent (session-home.mjs).
    const useToken = Boolean(longLived && typeof longLived.token === 'string' && longLived.token &&
      Date.parse(longLived.expiresAt) > Date.now());
    const credentials = useToken ? null : await read(join(homedir(), '.claude', '.credentials.json'));
    const oauth = credentials && credentials.claudeAiOauth;
    if (useToken) {
      token = longLived.token;
      inferenceOnly = true;
    } else if (!oauth || typeof oauth.accessToken !== 'string' || !oauth.accessToken) {
      return { error: 'Sign in required' };
    } else {
      token = oauth.accessToken;
      // Max 20x is now called Ultra, but Claude Code still stores "max" for it; only the
      // rate limit tier tells it from Max 5x (as Desktop's agent-cli.ts reads it).
      if (typeof oauth.subscriptionType === 'string' && oauth.subscriptionType)
        plan = oauth.subscriptionType === 'max' && oauth.rateLimitTier === 'default_claude_max_20x' ? 'ultra' : oauth.subscriptionType;
    }
    const config = await read(join(homedir(), '.claude.json'));
    // One login can sit in several organizations, each with its own plan.
    const { accountUuid: account, organizationUuid: org } = (config && config.oauthAccount) || {};
    if (typeof account === 'string' && account && typeof org === 'string' && org) accountId = account + ':' + org;
    url = 'https://api.anthropic.com/api/oauth/usage';
    headers = { authorization: 'Bearer ' + token, 'anthropic-beta': 'oauth-2025-04-20' };
  }
  const response = inferenceOnly
    ? await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { ...headers, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'claude-haiku-4-5',
          max_tokens: 1,
          system: "You are Claude Code, Anthropic's official CLI for Claude.",
          messages: [{ role: 'user', content: 'hi' }],
        }),
        signal: AbortSignal.timeout(10000),
      })
    : await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
  // Only now: a fetch that never came back is a network failure, not the
  // provider answering, and it costs nothing to ask again soon.
  asked = true;
  // A one-year token cannot ask for usage, but every answer it gets carries the same windows in
  // headers, a 429 for a used-up account included, which is when they matter most. Each probe is
  // a real one-token message, so an idle account may open a new 5-hour window by being read.
  const windows = inferenceOnly ? headerWindows(response.headers) : {};
  if (inferenceOnly && Object.keys(windows).length === 0)
    return {
      error: response.status === 401 ? 'Sign in required' : response.ok ? ONE_YEAR_TOKEN : 'HTTP ' + response.status,
      asked: true,
    };
  if (!inferenceOnly && !response.ok) return { error: 'HTTP ' + response.status, asked: true };
  const body = inferenceOnly ? JSON.stringify(windows) : await response.text();
  if (body.length > MAX_BODY_CHARS) return { error: 'Usage response was too large', asked: true };
  const { createHash } = await import('node:crypto');
  const provider = params && params.provider === 'codex' ? 'codex' : 'claude-code';
  const accountKey = accountId && createHash('sha256').update(provider + ':' + accountId).digest('hex').slice(0, 20);
  return { usage: JSON.parse(body), ...(plan ? { plan } : {}), ...(accountKey ? { accountKey } : {}) };
}

let result;
try {
  result = await lookup();
} catch (error) {
  result = { error: safe(error && error.message ? error.message : error).slice(0, 200), asked };
}
// stdout is a pipe, so the write must land before the process exits.
process.stdout.write(SENTINEL + JSON.stringify(result) + '\n', () => process.exit(0));
`

/** The generic runtime job that runs a Node program on the agent. */
const PROBE_JOB = 'panel'
const PROBE_TIMEOUT_MS = 15_000
/** Catches a runtime that stops answering; the runtime enforces its own timeout. */
const PROBE_CALL_GRACE_MS = 5_000
const PROBE_MAX_STDOUT_BYTES = 256 * 1024

/** The line the probe prints its result on. A test pins it to the program. */
export const RUNTIME_QUOTA_SENTINEL = '__NUPHOS_QUOTA__'

const UNREADABLE = 'The agent reported unreadable usage'
const MAX_REASON_CHARS = 500

/** What the probe reports back: the provider's own usage body, or why it could
 *  not ask. `asked` marks a failure the provider itself answered, which is the
 *  only kind worth holding on to — the rest cost nothing to ask again. */
export type RuntimeQuotaReading =
  | { usage?: unknown; plan?: string; readAt?: string; accountKey?: string }
  | { error: string; asked?: boolean; offline?: true }

export function parseQuotaReading(stdout: string): RuntimeQuotaReading {
  const index = stdout.lastIndexOf(RUNTIME_QUOTA_SENTINEL)

  if (index === -1) return { error: 'The agent reported no usage' }
  const line = stdout.slice(index + RUNTIME_QUOTA_SENTINEL.length).split('\n', 1)[0] ?? ''
  let json: unknown

  try {
    json = JSON.parse(line)
  } catch {
    return { error: UNREADABLE }
  }
  if (!json || typeof json !== 'object') return { error: UNREADABLE }
  const value = json as {
    error?: unknown
    asked?: unknown
    usage?: unknown
    plan?: unknown
    accountKey?: unknown
  }

  // The agent's own reason comes first: a reading that carries one is never a
  // usage body, and both keys are optional, so no schema can tell them apart by
  // shape alone.
  if (typeof value.error === 'string' && value.error)
    return {
      error: value.error.slice(0, MAX_REASON_CHARS),
      ...(value.asked === true ? { asked: true } : {}),
    }
  if (!('usage' in value)) return { error: UNREADABLE }

  return {
    usage: value.usage,
    ...(typeof value.plan === 'string' && value.plan ? { plan: value.plan } : {}),
    ...(typeof value.accountKey === 'string' && ACCOUNT_KEY.test(value.accountKey)
      ? { accountKey: value.accountKey }
      : {}),
  }
}

/**
 * A runtime that joined as a device reports its agent's account with its presence, read
 * with the agent's own environment, as a local runtime does; nothing is run on it to ask.
 */
export async function reportedQuota(
  tunnelUrl: string,
  getPresence = (userId: string, deviceId: string) => runtimePresenceStore().get(userId, deviceId),
): Promise<RuntimeQuotaReading> {
  const ref = parseLocalRuntimeUrl(tunnelUrl)
  const agent =
    ref && reportedLocalAgent((await getPresence(ref.userId, ref.deviceId))?.status, ref)

  if (!agent) return { error: 'Agent is offline', offline: true }
  if (agent.cli.loggedIn === false) return { error: 'Sign in required', asked: true }
  if (agent.usage === undefined) return { error: 'The agent has not reported usage yet' }

  return {
    usage: agent.usage,
    ...(agent.usageAt ? { readAt: agent.usageAt } : {}),
    ...(agent.accountKey ? { accountKey: agent.accountKey } : {}),
  }
}

/** Asks the agent that holds the credential; the same path for self-hosted and
 *  Nuphos-hosted agents, because they are the same runtime. */
export async function probeRuntimeQuota(
  teamId: string,
  instance: RuntimeInstance,
): Promise<RuntimeQuotaReading> {
  const endpoints = await resolveTeamRuntimeEndpoints(teamId, instance.provider, 'control')
  const endpoint = endpoints.find((candidate) => candidate.runtimeId === instance.id)

  if (!endpoint) return { error: 'Agent is offline', offline: true }
  if (endpoint.tunnelUrl) return reportedQuota(endpoint.tunnelUrl)
  try {
    const client = await controlRegistry.acquire(teamId, endpoint)

    if (!controlRegistry.runtimeJobs(teamId, endpoint).includes(PROBE_JOB))
      return { error: 'This runtime runs an image that cannot report usage' }
    const raw = await client.runJob(
      {
        jobId: randomUUID(),
        job: PROBE_JOB,
        stdin: JSON.stringify({
          runner: RUNTIME_QUOTA_PROBE,
          script: '',
          params: { provider: instance.provider },
        }),
        env: {},
        timeoutMs: PROBE_TIMEOUT_MS,
        maxStdoutBytes: PROBE_MAX_STDOUT_BYTES,
      },
      PROBE_TIMEOUT_MS + PROBE_CALL_GRACE_MS,
    )

    if (raw.timedOut === true) return { error: 'The agent did not answer in time' }

    return parseQuotaReading(typeof raw.stdout === 'string' ? raw.stdout : '')
  } catch (error) {
    // A host that does not take the connection, or hangs up mid-probe, as while it restarts, is offline too.
    if (error instanceof OpenAbConnectError || error instanceof OpenAbConnectionLostError)
      return { error: 'Agent is offline', offline: true }
    throw error
  }
}
