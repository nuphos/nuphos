import { afterEach, describe, expect, test } from 'bun:test'

import { claudeCodePreviewConfig } from './claude-code-preview'

const keys = [
  'CODEX_RUNTIME_DEV_URL',
  'CODEX_RUNTIME_DEV_AUTH_KEY',
  'CLAUDE_CODE_RUNTIME_DEV_URL',
  'CLAUDE_CODE_RUNTIME_DEV_AUTH_KEY',
  'NODE_ENV',
] as const
const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]))

afterEach(() => {
  for (const key of keys) {
    const value = previous[key]

    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('claudeCodePreviewConfig', () => {
  test('defaults with no development runtime override', () => {
    for (const key of keys) delete process.env[key]
    expect(claudeCodePreviewConfig()).toEqual({ developmentRuntimeEndpoint: undefined })
  })

  test('reads the explicit development runtime endpoint outside production', () => {
    process.env.NODE_ENV = 'development'
    process.env.CLAUDE_CODE_RUNTIME_DEV_URL = 'ws://127.0.0.1:18080/acp'
    process.env.CLAUDE_CODE_RUNTIME_DEV_AUTH_KEY = 'local-transport-key'

    expect(claudeCodePreviewConfig().developmentRuntimeEndpoint).toEqual({
      url: 'ws://127.0.0.1:18080/acp',
      authKey: 'local-transport-key',
    })
  })

  test('ignores the development runtime endpoint in production', () => {
    process.env.NODE_ENV = 'production'
    process.env.CLAUDE_CODE_RUNTIME_DEV_URL = 'ws://runtime.example/acp'
    process.env.CLAUDE_CODE_RUNTIME_DEV_AUTH_KEY = 'production-must-ignore-this'

    expect(claudeCodePreviewConfig().developmentRuntimeEndpoint).toBeUndefined()
  })
})

test('Codex has an independent loopback override, ignored in production', () => {
  process.env.NODE_ENV = 'development'
  process.env.CODEX_RUNTIME_DEV_URL = 'ws://127.0.0.1:18081/acp'
  process.env.CODEX_RUNTIME_DEV_AUTH_KEY = 'codex-transport-key'
  expect(claudeCodePreviewConfig().codexDevelopmentRuntimeEndpoint?.url).toBe(
    'ws://127.0.0.1:18081/acp',
  )
  process.env.NODE_ENV = 'production'
  expect(claudeCodePreviewConfig().codexDevelopmentRuntimeEndpoint).toBeUndefined()
})
