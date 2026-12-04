import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, test } from 'node:test'

import { readAgentUsage } from './agent-cli-usage.ts'

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

function homeWith(file: string, contents: unknown): string {
  const home = mkdtempSync(path.join(os.tmpdir(), 'usage-'))

  mkdirSync(path.join(home, path.dirname(file)), { recursive: true })
  writeFileSync(path.join(home, file), JSON.stringify(contents))

  return home
}

function stubFetch(handler: (url: string, headers: Record<string, string>) => Response) {
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) =>
    Promise.resolve(
      handler(String(input), (init?.headers ?? {}) as Record<string, string>),
    )) as typeof fetch
}

test('asks Anthropic with the credential this computer holds', async () => {
  const home = homeWith('.claude/.credentials.json', {
    claudeAiOauth: { accessToken: 'sk-ant-oat-local' },
  })
  const seen: { url?: string; auth?: string; beta?: string } = {}

  stubFetch((url, headers) => {
    seen.url = url
    seen.auth = headers.authorization
    seen.beta = headers['anthropic-beta']

    return Response.json({ seven_day: { utilization: 12, resets_at: null } })
  })
  try {
    assert.deepEqual(await readAgentUsage('claude-code', { HOME: home }), {
      seven_day: { utilization: 12, resets_at: null },
    })
    assert.equal(seen.url, 'https://api.anthropic.com/api/oauth/usage')
    assert.equal(seen.auth, 'Bearer sk-ant-oat-local')
    assert.equal(seen.beta, 'oauth-2025-04-20')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('sends the ChatGPT account id when Codex recorded one', async () => {
  const home = homeWith('.codex/auth.json', {
    tokens: { access_token: 'chatgpt-local', account_id: 'acct_1' },
  })
  let account: string | undefined

  stubFetch((url, headers) => {
    account = headers['chatgpt-account-id']
    assert.equal(url, 'https://chatgpt.com/backend-api/wham/usage')

    return Response.json({ plan_type: 'plus' })
  })
  try {
    assert.deepEqual(await readAgentUsage('codex', { HOME: home }), { plan_type: 'plus' })
    assert.equal(account, 'acct_1')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('no credential, a refusal, or an unreachable provider all report nothing', async () => {
  const empty = mkdtempSync(path.join(os.tmpdir(), 'usage-'))

  stubFetch(() => {
    throw new Error('the provider must not be asked without a credential')
  })
  try {
    assert.equal(await readAgentUsage('claude-code', { HOME: empty }), undefined)
    assert.equal(await readAgentUsage('codex', { HOME: empty }), undefined)
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }

  const home = homeWith('.claude/.credentials.json', { claudeAiOauth: { accessToken: 'x' } })

  try {
    stubFetch(() => new Response('rate limited', { status: 429 }))
    assert.equal(await readAgentUsage('claude-code', { HOME: home }), undefined)
    globalThis.fetch = (() => Promise.reject(new Error('offline'))) as typeof fetch
    assert.equal(await readAgentUsage('claude-code', { HOME: home }), undefined)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('an explicit config directory wins over the home default', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'usage-'))
  const elsewhere = homeWith('cfg/.credentials.json', { claudeAiOauth: { accessToken: 'moved' } })
  let auth: string | undefined

  stubFetch((_url, headers) => {
    auth = headers.authorization

    return Response.json({})
  })
  try {
    await readAgentUsage('claude-code', {
      HOME: home,
      CLAUDE_CONFIG_DIR: path.join(elsewhere, 'cfg'),
    })
    assert.equal(auth, 'Bearer moved')
  } finally {
    rmSync(home, { recursive: true, force: true })
    rmSync(elsewhere, { recursive: true, force: true })
  }
})

/** A Grok that answers ACP the way the real one does, from the HOME it runs in. */
function fakeGrok(answer: string): { dir: string; bin: string } {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'usage-grok-'))
  const bin = path.join(dir, 'grok')

  writeFileSync(
    bin,
    `#!${process.execPath}
const rl = require('node:readline').createInterface({ input: process.stdin })
const say = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'initialize') say({ id: m.id, result: { protocolVersion: 1 } })
  if (m.method === '_x.ai/billing') say({ id: m.id, ...${answer} })
})
`,
    { mode: 0o755 },
  )

  return { dir, bin }
}

test("asks Grok for its billing over ACP, in the agent's own home", async () => {
  const { dir, bin } = fakeGrok(
    "{ result: { config: { currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY' } }, home: process.env.HOME, autoupdate: process.env.GROK_DISABLE_AUTOUPDATER } }",
  )

  try {
    assert.deepEqual(await readAgentUsage('grok', { HOME: dir, NUPHOS_AGENT_EXECUTABLE: bin }), {
      config: { currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY' } },
      home: dir,
      autoupdate: '1',
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a Grok that is signed out or missing reports nothing', async () => {
  const { dir, bin } = fakeGrok("{ error: { code: -32000, message: 'Authentication required' } }")

  try {
    assert.equal(
      await readAgentUsage('grok', { HOME: dir, NUPHOS_AGENT_EXECUTABLE: bin }),
      undefined,
    )
    assert.equal(
      await readAgentUsage('grok', {
        HOME: dir,
        NUPHOS_AGENT_EXECUTABLE: path.join(dir, 'missing'),
      }),
      undefined,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("reads Hermes's own usage windows and reports nothing when it fails", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'usage-hermes-'))
  const bin = path.join(dir, 'hermes')
  const script = (body: string) =>
    writeFileSync(bin, `#!${process.execPath}\n${body}\n`, { mode: 0o755 })

  try {
    script(
      "console.log(JSON.stringify({ args: process.argv.slice(2), windows: [{ label: 'Weekly', used_percent: 12, resets_at: null }] }))",
    )
    assert.deepEqual(await readAgentUsage('hermes', { HOME: dir, NUPHOS_AGENT_EXECUTABLE: bin }), {
      args: ['usage', '--json'],
      windows: [{ label: 'Weekly', used_percent: 12, resets_at: null }],
    })
    script('process.exit(1)')
    assert.equal(
      await readAgentUsage('hermes', { HOME: dir, NUPHOS_AGENT_EXECUTABLE: bin }),
      undefined,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('reads DeepSeek Harness usage on an OpenCode Go key only', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'usage-dsh-'))
  const seen: { url?: string; auth?: string } = {}

  mkdirSync(path.join(home, '.dsh'))
  stubFetch((url, headers) => {
    seen.url = url
    seen.auth = headers.authorization

    return Response.json({
      usage: {
        rolling: { percent: 40, resetsAt: '2026-12-04T18:00:00Z' },
        weekly: { percent: 7 },
      },
    })
  })
  try {
    writeFileSync(
      path.join(home, '.dsh', '.credentials.yaml'),
      'version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-d\n',
    )
    assert.equal(await readAgentUsage('dsh', { HOME: home }), undefined)
    assert.equal(seen.url, undefined)

    writeFileSync(
      path.join(home, '.dsh', '.credentials.yaml'),
      'version: 1\nrefs:\n  OPENCODE_API_KEY: "oc-key"\n',
    )
    assert.deepEqual(await readAgentUsage('dsh', { HOME: home }), {
      windows: [
        { label: 'Rolling window', used_percent: 40, resets_at: '2026-12-04T18:00:00Z' },
        { label: 'Weekly', used_percent: 7, resets_at: null },
      ],
    })
    assert.equal(seen.url, 'https://opencode.ai/zen/go/v1/usage')
    assert.equal(seen.auth, 'Bearer oc-key')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("reads Pi's usage from the subscription its default provider is signed in to", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'usage-pi-'))
  const dir = path.join(home, '.pi', 'agent')
  const seen: { url?: string; account?: string } = {}
  const sign = (settings: unknown, auth: unknown) => {
    writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(settings))
    writeFileSync(path.join(dir, 'auth.json'), JSON.stringify(auth))
  }

  mkdirSync(dir, { recursive: true })
  stubFetch((url, headers) => {
    seen.url = url
    seen.account = headers['chatgpt-account-id']

    return Response.json({ plan_type: 'plus' })
  })
  try {
    sign(
      { defaultProvider: 'openai-codex' },
      { 'openai-codex': { type: 'oauth', access: 'tok', accountId: 'acct' } },
    )
    assert.deepEqual(await readAgentUsage('pi', { HOME: home }), {
      via: 'openai-codex',
      usage: { plan_type: 'plus' },
    })
    assert.equal(seen.url, 'https://chatgpt.com/backend-api/wham/usage')
    assert.equal(seen.account, 'acct')

    sign({ defaultProvider: 'anthropic' }, { anthropic: { type: 'oauth', access: 'tok' } })
    assert.equal((await readAgentUsage('pi', { HOME: home })) !== undefined, true)
    assert.equal(seen.url, 'https://api.anthropic.com/api/oauth/usage')

    seen.url = undefined
    sign({ defaultProvider: 'openai' }, { openai: { type: 'api_key', key: 'sk' } })
    assert.equal(await readAgentUsage('pi', { HOME: home }), undefined)
    assert.equal(seen.url, undefined)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
