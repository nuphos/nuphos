import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { localProviders } from './custom-provider-local.ts'
import { InstanceStreams } from './instance-streams.ts'

import type { LocalRuntimeController } from './controller.ts'

const ADDED = '7d3c0a52-5a0c-4f3f-9d2f-0b8f4b9f6a10'

function computer(t: { after: (fn: () => void) => void }) {
  const root = mkdtempSync(path.join(tmpdir(), 'custom-provider-request-'))

  t.after(() => rmSync(root, { recursive: true, force: true }))
  const keys = new Map<string, string>()
  const restarted: unknown[] = []
  const passed: unknown[] = []
  const state = () => ({
    userId: 'alice',
    agents: Object.fromEntries(
      ['claude-code', 'codex', 'opencode'].map((id) => [id, { adopted: id === 'claude-code' }]),
    ),
    instances: [{ instanceId: ADDED, provider: 'opencode' }],
  })
  const controller = {
    state,
    refresh: async (_restart: boolean, providers: string[]) => restarted.push(...providers),
    instanceRequest: async (request: unknown) => {
      restarted.push(request)
      throw new Error('OpenCode did not start')
    },
  } as unknown as LocalRuntimeController
  const providers = localProviders(
    () => root,
    {
      get: async (account) => keys.get(account) ?? null,
      set: async (account, key) => void keys.set(account, key),
      delete: async (account) => keys.delete(account),
    },
    () => controller,
  )
  const [status, handle] = providers.tunnel(
    () => ({ agents: {} }),
    async (request) => {
      passed.push(request)

      return {}
    },
  )
  /** What the backend reads back. */
  const ask = (request: object) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const streams = new InstanceStreams(handle, (frame) => {
        const { t: type, d } = frame as { t: string; d?: string }

        if (type === 'data') resolve(JSON.parse(d!) as Record<string, unknown>)
      })

      streams.open('s')
      streams.data('s', JSON.stringify(request))
    })

  return { ask, keys, passed, restarted, status }
}

test('a provider set from another device is saved here, read back without its key, and removed', async (t) => {
  const { ask, keys, restarted, status } = computer(t)
  const provider = 'claude-code'
  const value = { baseUrl: 'https://gw.example.com/v1', models: ['glm-4.6'] }

  assert.deepEqual(status().customProviders, ['claude-code', 'codex', 'opencode'])
  assert.deepEqual(await ask({ method: 'customProvider', provider }), {
    ok: true,
    customProvider: null,
  })
  assert.deepEqual(
    await ask({ method: 'setCustomProvider', provider, value: { ...value, apiKey: 'sk-gw' } }),
    { ok: true },
  )
  assert.deepEqual([...keys], [['alice:claude-code', 'sk-gw']])
  assert.deepEqual(await ask({ method: 'customProvider', provider }), {
    ok: true,
    customProvider: { ...value, hasKey: true },
  })
  assert.deepEqual(await ask({ method: 'setCustomProvider', provider, value: null }), { ok: true })
  assert.equal(keys.size, 0)
  // Removing it again is no error.
  assert.deepEqual(await ask({ method: 'setCustomProvider', provider, value: null }), { ok: true })
  assert.deepEqual(restarted, [provider, provider, provider])
})

test('an added agent keeps its own provider, saved even when it does not start', async (t) => {
  const { ask, keys, restarted } = computer(t)
  const value = { baseUrl: 'https://gw.example.com/v1', models: ['llama3'], apiKey: 'sk-gw' }

  assert.deepEqual(await ask({ method: 'setCustomProvider', instanceId: ADDED, value }), {
    ok: true,
  })
  assert.deepEqual([...keys.keys()], [`alice:opencode:${ADDED}`])
  assert.deepEqual(restarted, [{ method: 'restart', instanceId: ADDED }])
})

test('each refusal reaches the backend as words and a code, never the key', async (t) => {
  const { ask, keys, passed } = computer(t)
  const provider = 'claude-code'
  const code = async (request: object) => {
    const answer = await ask(request)

    assert.equal(answer.ok, false)
    assert.doesNotMatch(JSON.stringify(answer), /sk-|code":".*code":"/u)

    return answer.code
  }
  const set = { method: 'setCustomProvider', provider }
  const good = { baseUrl: 'https://gw.example.com', models: [], apiKey: 'sk-gw' }

  assert.equal(
    await code({ ...set, value: { ...good, baseUrl: 'http://gw.example.com' } }),
    'custom_provider_invalid',
  )
  assert.equal(
    await code({ ...set, value: { ...good, apiKey: 'sk- two' } }),
    'custom_provider_invalid',
  )
  for (const method of ['setCustomProvider', 'checkCustomProvider'])
    assert.equal(
      await code({ method, provider, value: { ...good, apiKey: undefined } }),
      'custom_provider_key_required',
    )
  // An agent this computer does not list, one it does not know, and one this is not for.
  for (const target of [
    { provider: 'codex' },
    { instanceId: 'e3b0c442-98fc-4c14-9afb-f4c8996fb924' },
    { provider: 'antigravity' },
  ])
    assert.equal(
      await code({ method: 'setCustomProvider', ...target, value: good }),
      'agent_not_found',
    )
  // A new agent's provider is tested before the agent is added.
  assert.deepEqual(
    await ask({
      method: 'checkCustomProvider',
      provider: 'codex',
      value: { baseUrl: 'http://127.0.0.1:1/v1', models: [], apiKey: 'sk-secret' },
    }),
    { ok: true, check: { host: '127.0.0.1:1', reached: false } },
  )
  assert.equal(keys.size, 0)

  await ask({ method: 'create', provider })
  assert.deepEqual(passed, [{ method: 'create', provider }])
})
