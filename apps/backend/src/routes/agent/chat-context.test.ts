import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { useIdentity } from '@/lib/test/doubles/identity'

import type { CliTokenPrincipal } from '@/lib/identity/cli-tokens'
import type { AuthVariables } from '@/middleware/auth'

useIdentity({
  signNuphosToken: (userId, ttl) => `run-jwt:${userId}:${String(ttl)}`,
})

const { buildChatCtx } = await import('./chat-context')

async function runBuild(authToken: string, cliToken?: CliTokenPrincipal) {
  let nuphosToken = ''
  const app = new Hono<{ Variables: AuthVariables }>()

  app.post('/chat', (c) => {
    c.set('userId', 'user-1')
    c.set('authToken', authToken)
    if (cliToken) c.set('cliToken', cliToken)
    nuphosToken = buildChatCtx(c, {
      requestId: 'req-1',
      streamId: 'stream-1',
      locale: 'en-US',
      localToolsEnabled: false,
      kubeContext: undefined,
      body: { id: 'conv-1', messages: [] },
    }).nuphosToken

    return c.body(null, 204)
  })

  await app.request('/chat', { method: 'POST' })

  return nuphosToken
}

describe('buildChatCtx nuphosToken scoping', () => {
  test('mints a scoped runtime JWT for a personal CLI token instead of forwarding it', async () => {
    const token = await runBuild('nup_personal_secret', {
      id: 'tok-p',
      kind: 'personal',
      name: 'Laptop',
    })

    expect(token).toBe('run-jwt:user-1:28800')
    expect(token).not.toBe('nup_personal_secret')
  })

  test('passes through an unbound agent token to keep its team limit', async () => {
    const token = await runBuild('nup_agent_secret', {
      id: 'tok-a',
      kind: 'agent',
      name: 'Deploy Bot',
      teamId: 'team-1',
    })

    expect(token).toBe('nup_agent_secret')
  })

  test('mints a scoped runtime JWT for a Bot-bound token and for a browser session', async () => {
    const bound = await runBuild('nup_bot_secret', {
      id: 'tok-b',
      kind: 'agent',
      name: 'Bot Script',
      teamId: 'team-1',
      botSessionId: 'bot-1',
    })
    const session = await runBuild('session-cookie-jwt')

    expect(bound).toBe('run-jwt:user-1:28800')
    expect(session).toBe('run-jwt:user-1:28800')
  })
})
