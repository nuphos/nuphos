import { describe, expect, test } from 'bun:test'

import { AppError } from '@/lib/errors'

import { OpenAbRpcError } from './openab-acp-errors'
import {
  controlSessionConfig,
  restoreSessionConfigForWrite,
  sessionConfigView,
  shouldPrewarm,
} from './session-config'
import { catalogSessionConfig, offeredSessionConfig, namedModel } from './session-config-catalog'
import { parseSessionConfigOptions, pickOf, storedPick } from './session-config-options'

const model = (currentValue = 'a') => ({
  id: 'model',
  name: 'Model',
  category: 'model',
  type: 'select',
  currentValue,
  options: [
    { value: 'a', name: 'A' },
    { value: 'b', name: 'B' },
  ],
})
const effort = {
  id: 'reasoning_effort',
  name: 'Reasoning effort',
  type: 'select',
  currentValue: 'high',
  options: [{ value: 'high', name: 'High' }],
}
const fast = {
  id: 'fast-mode',
  name: 'Fast mode',
  type: 'select',
  currentValue: 'off',
  options: [
    { value: 'off', name: 'Off' },
    { value: 'on', name: 'On' },
  ],
}

test('restores an owner’s dormant session only before explicitly changing its native model', async () => {
  const calls: unknown[] = []
  const context = { cwd: '/saved', _meta: { owner: 'owner' } }
  const client = {
    getSessionConfigOptions: async (id: string, restore?: Record<string, unknown>) => {
      calls.push({ id, restore })
      if (!restore) throw new OpenAbRpcError('dormant', -32004)

      return { configOptions: [model('b'), effort, fast] }
    },
    setSessionConfigOption: async () => {
      throw new Error('must not write')
    },
  }
  const state = await restoreSessionConfigForWrite(
    client,
    'stored',
    'owner',
    'owner',
    async () => context,
  )

  expect(state.status).toBe('ready')
  expect(state.options[0]?.currentValue).toBe('b')
  expect(calls).toEqual([
    { id: 'stored', restore: undefined },
    { id: 'stored', restore: context },
  ])
})

test('viewers cannot restore an owner session, and busy sessions are not restarted', async () => {
  for (const [code, viewer] of [
    [-32004, 'viewer'],
    [-32005, 'owner'],
  ] as const) {
    const state = await restoreSessionConfigForWrite(
      {
        getSessionConfigOptions: async () => {
          throw new OpenAbRpcError('unavailable', code)
        },
        setSessionConfigOption: async () => ({}),
      },
      'stored',
      'owner',
      viewer,
      async () => {
        throw new Error('must not mint owner context')
      },
    )

    expect(state.status).toBe(code === -32005 ? 'busy' : 'dormant')
    expect(state.options).toEqual([])
  }
})

describe('OpenAB session model configuration', () => {
  test('exposes actual models, effort and fast; excludes permission controls', () => {
    const options = parseSessionConfigOptions([
      model(),
      effort,
      fast,
      { ...model(), id: 'mode', category: 'mode' },
    ])

    expect(options.map((option) => option.kind)).toEqual(['model', 'effort', 'fast'])
    expect(options[0]?.currentValue).toBe('a')
  })

  test('uses the complete runtime acknowledgement when model changes the other options', async () => {
    const writes: unknown[] = []
    const state = await controlSessionConfig(
      {
        getSessionConfigOptions: async () => ({ configOptions: [model(), effort, fast] }),
        setSessionConfigOption: async (...args) => {
          writes.push(args)

          return { configOptions: [model('b')] }
        },
      },
      'session-one',
      { configId: 'model', value: 'b' },
    )

    expect(writes).toEqual([['session-one', 'model', 'b']])
    expect(state.options).toEqual(parseSessionConfigOptions([model('b')]))
  })

  test('rejects stale values and permission changes without forwarding them', async () => {
    let writes = 0
    const client = {
      getSessionConfigOptions: async () => ({ configOptions: [model()] }),
      setSessionConfigOption: async () => {
        writes++

        return {}
      },
    }

    for (const selection of [
      { configId: 'model', value: 'missing' },
      { configId: 'mode', value: 'bypass' },
    ]) {
      await expect(controlSessionConfig(client, 'session-one', selection)).rejects.toMatchObject({
        code: 'invalid_runtime_config',
      })
    }
    expect(writes).toBe(0)
  })

  test('does not claim success on rejected changes or missing acknowledgement', async () => {
    await expect(
      controlSessionConfig(
        {
          getSessionConfigOptions: async () => ({ configOptions: [model()] }),
          setSessionConfigOption: async () => {
            throw new OpenAbRpcError('agent rejected', -32603)
          },
        },
        'session-one',
        { configId: 'model', value: 'b' },
      ),
    ).rejects.toThrow('agent rejected')
    expect(() => parseSessionConfigOptions(undefined)).toThrow('did not return')
  })

  test('an agent that turns down a listed model answers a conflict, not a server fault', async () => {
    const refusal = new OpenAbRpcError('Agent could not confirm the configuration change', -32603)
    const client = {
      getSessionConfigOptions: async () => ({ configOptions: [model()] }),
      setSessionConfigOption: async () => {
        throw refusal
      },
    }
    const error = await controlSessionConfig(client, 'session-one', {
      configId: 'model',
      value: 'b',
    }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(AppError)
    expect(error).toMatchObject({
      status: 409,
      code: 'runtime_config_rejected',
      message:
        'The runtime did not accept this model setting. Check its model provider or start a new chat.',
      cause: refusal,
    })
  })

  test('distinguishes busy, dormant and unsupported runtimes and refuses writes', async () => {
    for (const [code, status] of [
      [-32004, 'dormant'],
      [-32005, 'busy'],
      [-32601, 'unsupported'],
    ] as const) {
      const client = {
        getSessionConfigOptions: async () => {
          throw new OpenAbRpcError(status, code)
        },
        setSessionConfigOption: async () => ({}),
      }

      expect(await controlSessionConfig(client, 'session-one')).toEqual({ status, options: [] })
      await expect(
        controlSessionConfig(client, 'session-one', { configId: 'model', value: 'a' }),
      ).rejects.toMatchObject({ status: 409 })
    }
  })
})

test('restore races preserve busy/unsupported and failed loads return a retryable conflict', async () => {
  for (const code of [-32005, -32601, -32004, -32603]) {
    const client = {
      getSessionConfigOptions: async (_id: string, restore?: Record<string, unknown>) => {
        throw new OpenAbRpcError('restore failure', restore ? code : -32004)
      },
      setSessionConfigOption: async () => ({}),
    }
    const result = restoreSessionConfigForWrite(client, 'saved', 'owner', 'owner', async () => ({
      cwd: '/saved',
    }))

    if (code === -32005 || code === -32601)
      expect(await result).toEqual({
        status: code === -32005 ? 'busy' : 'unsupported',
        options: [],
      })
    else
      await expect(result).rejects.toMatchObject({
        status: 409,
        code: 'runtime_config_unavailable',
      })
  }
})

test('restore context failures have safe retry messaging and preserve authorization errors', async () => {
  for (const failure of [
    new Error('private context failure'),
    new AppError(403, 'forbidden', 'Denied'),
  ]) {
    const result = restoreSessionConfigForWrite(
      {
        getSessionConfigOptions: async () => {
          throw new OpenAbRpcError('dormant', -32004)
        },
        setSessionConfigOption: async () => ({}),
      },
      'saved',
      'owner',
      'owner',
      async () => {
        throw failure
      },
    )

    await expect(result).rejects.toMatchObject(
      failure instanceof AppError
        ? { status: 403, code: 'forbidden' }
        : { status: 409, message: 'The saved session could not be restored. Try again.' },
    )
  }
})

test('reading dormant model settings never restores the runtime', async () => {
  const calls: unknown[] = []
  const state = await controlSessionConfig(
    {
      getSessionConfigOptions: async (...args) => {
        calls.push(args)
        throw new OpenAbRpcError('dormant', -32004)
      },
      setSessionConfigOption: async () => {
        throw new Error('must not write')
      },
    },
    'stored',
  )

  expect(state).toEqual({ status: 'dormant', options: [] })
  expect(calls).toEqual([['stored']])
})

test('a runtime catalog becomes session options; picks it no longer offers fall back to its own', () => {
  const catalog = {
    models: [
      { id: 'default', name: 'Default' },
      { id: 'opus', name: 'Opus' },
    ],
    controls: {
      modelId: 'default',
      effort: [{ value: 'high', name: 'High' }],
      fast: [
        { value: 'off', name: 'Off' },
        { value: 'on', name: 'Fast' },
        { value: 'ultrafast', name: 'Ultrafast' },
      ],
      defaultEffort: 'high',
    },
  }

  expect(
    catalogSessionConfig(catalog, { effort: 'gone' }).map((option) => option.currentValue),
  ).toEqual(['default', 'high', 'off'])
  expect(catalogSessionConfig(catalog, { model: 'opus', fast: 'on' })).toMatchObject([
    {
      id: 'model',
      kind: 'model',
      currentValue: 'opus',
      options: [{ value: 'default' }, { value: 'opus' }],
    },
    { id: 'effort', kind: 'effort' },
    { id: 'fast', kind: 'fast', currentValue: 'on' },
  ])
  expect(catalogSessionConfig(catalog, { fast: 'ultrafast' })[2]).toMatchObject({
    currentValue: 'ultrafast',
    options: [{ value: 'off' }, { value: 'on' }, { value: 'ultrafast' }],
  })
  expect(catalogSessionConfig({ models: [] }, {})).toEqual([])
})

test('a runtime that lists its effort but no models still offers the effort', () => {
  // Grok Build reports its reasoning effort, and no model picker. Reporting the
  // whole catalog empty left the composer's picker with nothing to open.
  const catalog = {
    models: [],
    controls: {
      modelId: 'grok',
      effort: [
        { value: 'high', name: 'High' },
        { value: 'low', name: 'Low' },
      ],
      fast: [],
      defaultEffort: 'high',
    },
  }

  expect(catalogSessionConfig(catalog, {})).toEqual([
    {
      id: 'effort',
      name: 'Effort',
      kind: 'effort',
      currentValue: 'high',
      options: [
        { value: 'high', name: 'High' },
        { value: 'low', name: 'Low' },
      ],
    },
  ])
  // A pick it confirms is the current value; one it stops offering falls back.
  expect(catalogSessionConfig(catalog, { effort: 'low' })[0]?.currentValue).toBe('low')
  expect(catalogSessionConfig(catalog, { effort: 'gone' })[0]?.currentValue).toBe('high')
  // Controls that offer nothing to pick are no picker: same as no catalog at all.
  expect(
    catalogSessionConfig({ models: [], controls: { modelId: '', effort: [], fast: [] } }, {}),
  ).toEqual([])
})

test('a catalog model keeps its description, so a family name can show its version', () => {
  const [model] = catalogSessionConfig(
    {
      models: [
        { id: 'opus', name: 'Opus', description: 'Opus 5.5 · For complex work' },
        { id: 'sonnet', name: 'Sonnet' },
      ],
    },
    {},
  )

  expect(model?.options).toEqual([
    { value: 'opus', name: 'Opus', description: 'Opus 5.5 · For complex work' },
    { value: 'sonnet', name: 'Sonnet' },
  ])
})

test('picks the runtime no longer offers are dropped, and a stale model is read again without it', async () => {
  const requested: (string | undefined)[] = []
  const catalogFor = async (model?: string) => {
    requested.push(model)
    if (model === 'retired') throw new Error('Model discovery failed')

    return {
      models: [{ id: 'opus', name: 'Opus' }],
      controls: { modelId: 'opus', effort: [{ value: 'high', name: 'High' }], fast: [] },
    }
  }

  const { options, kept } = await offeredSessionConfig(catalogFor, {
    model: 'retired',
    effort: 'high',
    fast: 'on',
  })

  expect(requested).toEqual(['retired', undefined])
  expect(kept).toEqual({ effort: 'high' })
  expect(options.map((option) => [option.id, option.currentValue])).toEqual([
    ['model', 'opus'],
    ['effort', 'high'],
  ])
})

test('the model list renders while a reply runs: catalog plus stored picks, never the session', async () => {
  // A busy session answers config reads with -32005; the read path has no
  // session client at all, only the runtime catalog and the stored picks.
  const catalogFor = async () => ({
    models: [
      { id: 'sol', name: 'GPT-6.1-Sol' },
      { id: 'astra', name: 'GPT-6-Astra' },
    ],
    controls: {
      modelId: 'sol',
      effort: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' },
      ],
      fast: [],
      defaultEffort: 'low',
    },
  })
  const state = await sessionConfigView({ model: 'astra', effort: 'high' }, catalogFor)

  expect(state.status).toBe('ready')
  expect(state.options.map((option) => [option.id, option.currentValue])).toEqual([
    ['model', 'astra'],
    ['effort', 'high'],
  ])
  expect(state.options[0]?.options.map((option) => option.value)).toEqual(['sol', 'astra'])
  // An unreachable runtime reads as offline instead of failing.
  expect(await sessionConfigView({}, () => Promise.reject(new Error('Runtime offline')))).toEqual({
    status: 'offline',
    options: [],
  })
})

test('a confirmed change is read back by kind, so the chip and a recreated session keep it', async () => {
  const set: unknown[] = []
  const client = {
    getSessionConfigOptions: async () => ({ configOptions: [model('a'), effort, fast] }),
    setSessionConfigOption: async (_id: string, configId: string, value: string) => {
      set.push([configId, value])

      return { configOptions: [model(value), effort, fast] }
    },
  }
  // The chip names controls by kind; the session gets its own id.
  const state = await controlSessionConfig(client, 'session', { configId: 'model', value: 'b' })

  expect(set).toEqual([['model', 'b']])
  expect(pickOf(state.options)).toEqual({ model: 'b', effort: 'high', fast: 'off' })
  await controlSessionConfig(client, 'session', { configId: 'effort', value: 'high' })
  expect(set.at(-1)).toEqual(['reasoning_effort', 'high'])
})

test('a confirmed pick that differs from the start settings wins on the chip and on recreation', () => {
  // Started on model a with fast on; later changed to b, which has effort but no fast.
  const confirmed = parseSessionConfigOptions([model('b'), effort])

  expect(
    storedPick({ runtimeDefaults: { model: 'a', fast: 'on' }, sessionConfig: confirmed }),
  ).toEqual({ model: 'b', effort: 'high' })
  expect(
    storedPick({
      runtimeDefaults: { model: 'a', fast: 'on' },
      sessionConfig: confirmed,
      pendingSessionConfig: { model: 'c', effort: 'maximum' },
    }),
  ).toEqual({ model: 'c', effort: 'maximum' })
  expect(storedPick({ runtimeDefaults: { model: 'a' }, sessionConfig: [] })).toEqual({
    model: 'a',
  })
  expect(storedPick()).toEqual({})
})

test('prewarms only the owner’s recently active conversations', () => {
  const now = Date.parse('2026-10-29T12:00:00Z')
  const recent = { userId: 'owner', lastActiveAt: new Date(now - 30 * 60 * 1000) }
  const old = { userId: 'owner', lastActiveAt: new Date(now - 2 * 24 * 60 * 60 * 1000) }

  expect(shouldPrewarm(recent, 'owner', now)).toBe(true)
  expect(shouldPrewarm(old, 'owner', now)).toBe(false)
  expect(shouldPrewarm(recent, 'viewer', now)).toBe(false)
  // A legacy doc without lastActiveAt fails closed instead of throwing.
  expect(shouldPrewarm({ userId: 'owner' } as typeof recent, 'owner', now)).toBe(false)
})

test('a started conversation does not report catalog defaults as confirmed settings', async () => {
  const catalog = {
    models: [
      { id: 'sol', name: 'Sol' },
      { id: 'astra', name: 'Astra' },
    ],
    controls: {
      modelId: 'sol',
      effort: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' },
      ],
      defaultEffort: 'low',
      fast: [],
    },
  }

  for (const pick of [{}, { model: 'retired', effort: 'retired-effort' }]) {
    const { options, kept } = await offeredSessionConfig(async () => catalog, pick, true)

    // Every control stays offered, so the chip opens the same picker; none claims a value.
    expect(options.map((o) => [o.kind, o.currentValue])).toEqual([
      ['model', ''],
      ['effort', ''],
    ])
    expect(kept).toEqual({})
  }
  const confirmed = await offeredSessionConfig(
    async () => catalog,
    { model: 'astra', effort: 'high' },
    true,
  )

  expect(confirmed.options.map((o) => o.currentValue)).toEqual(['astra', 'high'])
  expect(confirmed.kept).toEqual({ model: 'astra', effort: 'high' })
  const unconfirmedEffort = await offeredSessionConfig(
    async () => catalog,
    { model: 'astra', effort: 'retired-effort' },
    true,
  )

  expect(unconfirmedEffort.options.map((o) => o.currentValue)).toEqual(['astra', ''])
  const fresh = await offeredSessionConfig(async () => catalog, {})

  expect(fresh.options.map((o) => o.currentValue)).toEqual(['sol', 'low'])
  const view = await sessionConfigView({ model: 'retired' }, async () => catalog)

  expect(view.options).toMatchObject([
    { kind: 'model', currentValue: '' },
    { kind: 'effort', currentValue: '' },
  ])
})

test('a started conversation names the model its session reported when the catalog omits it', async () => {
  const catalog = { models: [{ id: 'sol', name: 'Sol' }] }
  const reported = parseSessionConfigOptions([
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'astra',
      options: [
        { value: 'sol', name: 'Sol' },
        { value: 'astra', name: 'Astra' },
      ],
    },
  ])
  const blank = await sessionConfigView({ model: 'astra' }, async () => catalog)

  expect(blank.options).toMatchObject([{ kind: 'model', currentValue: '' }])
  expect(namedModel(blank, {})).toEqual(blank)
  const view = namedModel(blank, { sessionConfig: reported })

  expect(view.options).toMatchObject([{ kind: 'model', currentValue: 'astra' }])
  expect(view.options[0]?.options.map((o) => o.value)).toEqual(['sol', 'astra'])
})
