import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import os from 'node:os'
import { mock, test } from 'node:test'

const services: string[] = []

mock.module('node:child_process', {
  namedExports: {
    execFile: (
      file: string,
      args: string[],
      _options: unknown,
      callback: (error: null, stdout: string, stderr: string) => void,
    ) => {
      assert.equal(file, '/usr/bin/security')
      assert.equal(args[args.indexOf('-a') + 1], os.userInfo().username)
      services.push(args[args.indexOf('-s') + 1] ?? '')
      callback(null, JSON.stringify({ claudeAiOauth: { accessToken: 'test-only' } }), '')
    },
    // agent-cli-usage.ts imports it for Grok; reading Claude never calls it.
    spawn: () => {
      throw new Error('spawn is not expected here')
    },
  },
})
const { readAgentUsage } = await import('./agent-cli-usage.ts')
const { claudeKeychainService, claudeSignInEnv } = await import('./claude-keychain.ts')

test(
  'usage reads the same default or custom Keychain entry, for this account, as Claude',
  {
    skip: process.platform !== 'darwin',
  },
  async (t) => {
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
      assert.equal((init.headers as Record<string, string>).authorization, 'Bearer test-only')

      return Response.json({ seven_day: { utilization: 12 } })
    })
    for (const storage of ['', '/custom/claude']) {
      assert.deepEqual(
        await readAgentUsage('claude-code', {
          CLAUDE_CONFIG_DIR: '/isolated/nuphos',
          CLAUDE_SECURESTORAGE_CONFIG_DIR: storage,
        }),
        { seven_day: { utilization: 12 } },
      )
    }
    const suffix = createHash('sha256').update('/custom/claude').digest('hex').slice(0, 8)

    assert.deepEqual(services, ['Claude Code-credentials', `Claude Code-credentials-${suffix}`])
  },
)

test('a Claude Code without secure storage is probed where it signs in', () => {
  const env = { CLAUDE_CONFIG_DIR: '/agents/claude-home', CLAUDE_SECURESTORAGE_CONFIG_DIR: '' }
  const own = claudeKeychainService({ CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR })

  assert.equal(claudeKeychainService(claudeSignInEnv('2.1.143', env) ?? {}), own)
  for (const version of ['2.1.144', '2.1.200', undefined])
    assert.equal(
      claudeKeychainService(claudeSignInEnv(version, env) ?? {}),
      'Claude Code-credentials',
    )
})
