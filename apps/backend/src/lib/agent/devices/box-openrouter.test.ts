import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, expect, test } from 'bun:test'

import { config } from '@/config'

import {
  GIFT_MODEL,
  OPENCODE_CONFIG_COMMAND,
  giftOpenRouterKey,
  openCodeConfig,
  readOpenRouterKey,
  revokeOpenRouterKey,
  withOpenCodeConfig,
} from './box-openrouter'

const savedFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = savedFetch
  delete config.box.openRouterManagementKey
})

/** Answers every request with `answer`; the requests asked. */
function openRouter(answer: () => Response) {
  const asked: { url: string; init?: RequestInit }[] = []

  globalThis.fetch = Object.assign(
    (input: string | URL | Request, init?: RequestInit) => {
      asked.push({ url: input instanceof Request ? input.url : input.toString(), init })

      return Promise.resolve(answer())
    },
    { preconnect: savedFetch.preconnect },
  )

  return asked
}

test('the Box command gives the runtime’s OpenCode home the config, readable only by its owner', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'box-openrouter-'))

  try {
    const run = Bun.spawnSync(['bash', '-c', OPENCODE_CONFIG_COMMAND], {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        NUPHOS_USER_ID: 'u1',
        // A key JSON must escape still makes valid JSON.
        OPENCODE_CONFIG: openCodeConfig('sk-or-v1-a"b\\c'),
      },
    })

    expect(run.exitCode).toBe(0)
    const dir = path.join(home, '.local/share/nuphos/agent/users/u1/opencode-home/.config/opencode')
    const file = path.join(dir, 'opencode.json')

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      model: GIFT_MODEL,
      small_model: GIFT_MODEL,
      provider: { openrouter: { options: { apiKey: 'sk-or-v1-a"b\\c' } } },
    })
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(statSync(dir).mode & 0o777).toBe(0o700)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('the install inherits neither the key variable nor the config’s umask, and a failed write stops it', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'box-openrouter-'))
  const install = (env: Record<string, string>) =>
    Bun.spawnSync(['sh', '-c', withOpenCodeConfig('echo "[$OPENCODE_CONFIG]"; umask')], {
      env: {
        PATH: process.env.PATH,
        NUPHOS_USER_ID: 'u1',
        OPENCODE_CONFIG: openCodeConfig('k'),
        ...env,
      },
    })

  try {
    const outer = Bun.spawnSync(['sh', '-c', 'umask']).stdout.toString()

    expect(install({ HOME: home }).stdout.toString()).toBe(`[]\n${outer}`)
    // A home that is a file cannot hold the config.
    const failed = install({ HOME: '/dev/null' })

    expect(failed.exitCode).not.toBe(0)
    expect(failed.stdout.toString()).toBe('')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('a key is asked for with the management key, capped at 1 USD, and comes with its hash', async () => {
  config.box.openRouterManagementKey = 'mgmt'
  const asked = openRouter(() => Response.json({ data: { hash: 'h1' }, key: 'sk-or-v1-gift' }))

  expect(await giftOpenRouterKey('t1')).toEqual({ key: 'sk-or-v1-gift', hash: 'h1' })
  expect(asked.map(({ url, init }) => `${String(init?.method)} ${url}`)).toEqual([
    'POST https://openrouter.ai/api/v1/keys',
  ])
  expect(new Headers(asked[0]?.init?.headers).get('authorization')).toBe('Bearer mgmt')
  expect(JSON.parse(asked[0]?.init?.body as string)).toMatchObject({ limit: 1 })
})

test('a deployment without a management key gives none, and a refusal throws', async () => {
  const asked = openRouter(() => new Response('no', { status: 401 }))

  expect(await giftOpenRouterKey('t1')).toBeUndefined()
  expect(asked).toEqual([])
  config.box.openRouterManagementKey = 'mgmt'
  await expect(giftOpenRouterKey('t1')).rejects.toThrow('401')
})

test('a revoke deletes the key by its hash, and one already gone is no error', async () => {
  config.box.openRouterManagementKey = 'mgmt'
  const asked = openRouter(() => new Response(null, { status: 404 }))

  await revokeOpenRouterKey('h1')
  expect(asked.map(({ url, init }) => `${String(init?.method)} ${url}`)).toEqual([
    'DELETE https://openrouter.ai/api/v1/keys/h1',
  ])
})

// GET /api/v1/keys/{hash} answers { data: { usage, limit, limit_remaining, … } }, all in USD.
test('a key’s spending is read by its hash with the management key', async () => {
  config.box.openRouterManagementKey = 'mgmt'
  const asked = openRouter(() =>
    Response.json({ data: { hash: 'h1', usage: 0.82, limit: 1, limit_remaining: 0.18 } }),
  )

  expect(await readOpenRouterKey('h/1')).toEqual({ usage: 0.82, limit: 1, remaining: 0.18 })
  expect(asked.map(({ url, init }) => `${String(init?.method)} ${url}`)).toEqual([
    'undefined https://openrouter.ai/api/v1/keys/h%2F1',
  ])
  expect(new Headers(asked[0]?.init?.headers).get('authorization')).toBe('Bearer mgmt')
})

test('without a remainder the limit less the usage is left, never below nothing', async () => {
  config.box.openRouterManagementKey = 'mgmt'
  openRouter(() => Response.json({ data: { usage: 1.04, limit: 1, limit_remaining: null } }))

  expect(await readOpenRouterKey('h1')).toEqual({ usage: 1.04, limit: 1, remaining: 0 })
})

test('a key with no limit has nothing to measure, and a refusal or odd answer throws', async () => {
  expect(await readOpenRouterKey('h1')).toBeUndefined()
  config.box.openRouterManagementKey = 'mgmt'
  openRouter(() => Response.json({ data: { usage: 0.3, limit: null } }))
  expect(await readOpenRouterKey('h1')).toBeUndefined()
  openRouter(() => new Response('gone', { status: 404 }))
  await expect(readOpenRouterKey('h1')).rejects.toThrow('404')
  openRouter(() => Response.json({ data: {} }))
  await expect(readOpenRouterKey('h1')).rejects.toThrow('no usage')
})
