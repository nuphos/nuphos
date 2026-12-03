import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, expect, test } from 'bun:test'

import { parseQuotaReading, RUNTIME_QUOTA_PROBE } from './runtime-quota-probe'

const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

/** Runs the probe the way the runtime does, with the provider's answer faked. */
function probe(
  files: Record<string, unknown>,
  status: number,
  headers: Record<string, string> = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'quota-probe-'))

  homes.push(home)
  for (const [name, value] of Object.entries(files)) {
    mkdirSync(join(home, '.claude'), { recursive: true })
    writeFileSync(join(home, '.claude', name), JSON.stringify(value))
  }
  writeFileSync(join(home, 'params.json'), JSON.stringify({ provider: 'claude-code' }))
  writeFileSync(join(home, 'probe.mjs'), RUNTIME_QUOTA_PROBE)
  writeFileSync(
    join(home, 'fake-fetch.mjs'),
    `globalThis.fetch = async (url, init) => { globalThis.__seen = init.headers.authorization; return new Response('{}', { status: ${status}, headers: ${JSON.stringify(headers)} }) }`,
  )
  // The test runner's own binary: Bun preloads the fake before the probe runs.
  const run = spawnSync(
    process.execPath,
    ['--preload', join(home, 'fake-fetch.mjs'), join(home, 'probe.mjs'), home],
    { env: { HOME: home, PATH: process.env.PATH }, encoding: 'utf8' },
  )

  return parseQuotaReading(run.stdout)
}

/** The plan a Claude login reports, with the provider answering. */
function planOf(oauth: Record<string, string>) {
  const reading = probe(
    { '.credentials.json': { claudeAiOauth: { accessToken: 'fixture-access', ...oauth } } },
    200,
  )

  return 'plan' in reading ? reading.plan : undefined
}

const ONE_YEAR = {
  '.nuphos-oauth-token.json': { token: 'sk-ant-oat01-fixture', expiresAt: '2999-01-01T00:00:00Z' },
}

test('a one-year token reads its windows from the headers of a one-token message', () => {
  const reading = probe(ONE_YEAR, 200, {
    'anthropic-ratelimit-unified-5h-utilization': '0.12',
    'anthropic-ratelimit-unified-5h-reset': '1796284800',
    'anthropic-ratelimit-unified-7d-utilization': '0.39',
    'anthropic-ratelimit-unified-7d-reset': '1796605200',
  })

  expect(reading).toEqual({
    usage: {
      five_hour: { utilization: 12, resets_at: '2026-12-03T08:00:00.000Z' },
      seven_day: { utilization: 39, resets_at: '2026-12-07T01:00:00.000Z' },
    },
  })
})

test('a one-year token on an account with no 5-hour window reports the week alone', () => {
  const reading = probe(ONE_YEAR, 200, {
    'anthropic-ratelimit-unified-7d-utilization': '0.0',
    'anthropic-ratelimit-unified-7d-reset': '1796745600',
  })

  expect(reading).toEqual({
    usage: { seven_day: { utilization: 0, resets_at: '2026-12-08T16:00:00.000Z' } },
  })
})

test('a one-year token whose answer carries no windows says why instead of reporting none', () => {
  expect(probe(ONE_YEAR, 200)).toEqual({
    error: 'Usage is unavailable with this sign-in type (a one-year token)',
    asked: true,
  })
})

test('a used-up one-year token still reports its windows from the 429 that says so', () => {
  expect(
    probe(ONE_YEAR, 429, {
      'anthropic-ratelimit-unified-5h-utilization': '1.0',
      'anthropic-ratelimit-unified-5h-reset': '1796284800',
    }),
  ).toEqual({
    usage: { five_hour: { utilization: 100, resets_at: '2026-12-03T08:00:00.000Z' } },
  })
})

test('a revoked one-year token reads as signed out, and other refusals keep their HTTP code', () => {
  expect(probe(ONE_YEAR, 401)).toEqual({ error: 'Sign in required', asked: true })
  expect(probe(ONE_YEAR, 403)).toEqual({ error: 'HTTP 403', asked: true })
})

test('an ordinary login keeps its plain HTTP reason', () => {
  expect(
    probe({ '.credentials.json': { claudeAiOauth: { accessToken: 'fixture-access' } } }, 403),
  ).toEqual({ error: 'HTTP 403', asked: true })
})

test('a Max 20x tier reads as Ultra, the name Anthropic gave that plan', () => {
  // Claude Code still stores "max" for both; only the rate limit tier tells them apart.
  expect(planOf({ subscriptionType: 'max', rateLimitTier: 'default_claude_max_20x' })).toBe('ultra')
  expect(planOf({ subscriptionType: 'max', rateLimitTier: 'default_claude_max_5x' })).toBe('max')
  expect(planOf({ subscriptionType: 'max' })).toBe('max')
  expect(planOf({ subscriptionType: 'pro' })).toBe('pro')
  expect(planOf({ subscriptionType: 'team', rateLimitTier: 'default_claude_max_20x' })).toBe('team')
})

test('a lapsed one-year token is not used: the ordinary login beside it is', () => {
  expect(
    probe(
      {
        '.nuphos-oauth-token.json': {
          token: 'sk-ant-oat01-fixture',
          expiresAt: '2020-01-01T00:00:00Z',
        },
        '.credentials.json': { claudeAiOauth: { accessToken: 'fixture-access' } },
      },
      403,
    ),
  ).toEqual({ error: 'HTTP 403', asked: true })
})

test('a runtime with no sign-in at all reports Sign in required', () => {
  expect(probe({}, 200)).toEqual({ error: 'Sign in required' })
})

test('a lapsed one-year token with no login beside it reports Sign in required', () => {
  expect(
    probe(
      {
        '.nuphos-oauth-token.json': {
          token: 'sk-ant-oat01-fixture',
          expiresAt: '2020-01-01T00:00:00Z',
        },
      },
      200,
    ),
  ).toEqual({ error: 'Sign in required' })
})

test('an API key in Claude settings is signed in, with no usage to read, before any login', () => {
  const key = 'sk-ant-api03-not-a-real-key-0123456789'

  expect(probe({ 'settings.json': { env: { ANTHROPIC_API_KEY: key } } }, 200)).toEqual({
    error: 'API-key agents have no usage limits',
  })
  // It outranks an account sign-in beside it, as it does for the agent.
  expect(
    probe(
      {
        'settings.json': { env: { ANTHROPIC_API_KEY: key } },
        '.credentials.json': { claudeAiOauth: { accessToken: 'fixture-access' } },
      },
      403,
    ),
  ).toEqual({ error: 'API-key agents have no usage limits' })
  // Settings without a key leave the sign-in as it was.
  expect(probe({ 'settings.json': { env: {} } }, 200)).toEqual({ error: 'Sign in required' })
})

test('the probe names the Claude quota by a hash of its account and organization, never the email', () => {
  const home = mkdtempSync(join(tmpdir(), 'quota-probe-'))

  homes.push(home)
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(
    join(home, '.claude', '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-access' } }),
  )
  writeFileSync(
    join(home, '.claude.json'),
    JSON.stringify({
      oauthAccount: {
        accountUuid: 'acc-1',
        organizationUuid: 'org-1',
        emailAddress: 'a@example.com',
      },
    }),
  )
  writeFileSync(join(home, 'params.json'), JSON.stringify({ provider: 'claude-code' }))
  writeFileSync(join(home, 'probe.mjs'), RUNTIME_QUOTA_PROBE)
  writeFileSync(
    join(home, 'fake-fetch.mjs'),
    `globalThis.fetch = async () => new Response('{}', { status: 200 })`,
  )
  const run = spawnSync(
    process.execPath,
    ['--preload', join(home, 'fake-fetch.mjs'), join(home, 'probe.mjs'), home],
    { env: { HOME: home, PATH: process.env.PATH }, encoding: 'utf8' },
  )

  expect(run.stdout).not.toContain('a@example.com')
  expect(parseQuotaReading(run.stdout)).toEqual({
    usage: {},
    accountKey: createHash('sha256').update('claude-code:acc-1:org-1').digest('hex').slice(0, 20),
  })
})

test('a reading keeps only a 20-hex account key', () => {
  expect(parseQuotaReading('__NUPHOS_QUOTA__{"usage":{},"accountKey":"a@example.com"}\n')).toEqual({
    usage: {},
  })
  // A 16-hex key came from a computer that named the person, not the quota.
  expect(
    parseQuotaReading('__NUPHOS_QUOTA__{"usage":{},"accountKey":"359cc9796000792b"}\n'),
  ).toEqual({
    usage: {},
  })
})
