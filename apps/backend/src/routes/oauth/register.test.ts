import { expect, test } from 'bun:test'
import { Hono } from 'hono'

import { useOauthStore } from '@/lib/test/doubles/oauth-store'
import { createRouter } from '@/routes/registry/router'

let registeredName: string | null | undefined
let registeredScope: string | undefined

useOauthStore({
  registerClient: (input: { clientName: string | null; redirectUris: string[]; scope: string }) => {
    registeredName = input.clientName
    registeredScope = input.scope

    return Promise.resolve({ _id: 'client-1', ...input } as never)
  },
})

const { registerOauthRegisterRoute } = await import('./register')
const router = createRouter('/oauth', new Hono())

registerOauthRegisterRoute(router)

const app = router.mount()

test('trims control characters and caps the client name length', async () => {
  const response = await app.request('/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      redirect_uris: ['https://client.example/cb'],
      client_name: `Claude‮\u0000${'x'.repeat(300)}`,
    }),
  })

  expect(response.status).toBe(201)
  expect(registeredName?.length).toBe(100)
  expect(registeredName?.startsWith('Claudexxx')).toBe(true)
})

test('caps the client name in code points without splitting a surrogate pair', async () => {
  const response = await app.request('/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      redirect_uris: ['https://client.example/cb'],
      client_name: `${'a'.repeat(99)}\u{1F600}tail`,
    }),
  })

  expect(response.status).toBe(201)
  expect(registeredName).toBe(`${'a'.repeat(99)}\u{1F600}`)
})

const register = (body: Record<string, unknown>) =>
  app.request('/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ redirect_uris: ['https://client.example/cb'], ...body }),
  })

test('registers supported scopes and defaults to mcp', async () => {
  const decisions = await register({ scope: 'decisions' })

  expect(decisions.status).toBe(201)
  expect(registeredScope).toBe('decisions')
  expect(((await decisions.json()) as { scope: string }).scope).toBe('decisions')

  const missing = await register({})

  expect(missing.status).toBe(201)
  expect(registeredScope).toBe('mcp')
  expect(((await missing.json()) as { scope: string }).scope).toBe('mcp')
})

test('drops unknown scope values and falls back to mcp when none remain', async () => {
  const unknown = await register({ scope: 'admin' })

  expect(unknown.status).toBe(201)
  expect(registeredScope).toBe('mcp')
  expect(((await unknown.json()) as { scope: string }).scope).toBe('mcp')

  const mixed = await register({ scope: 'decisions admin unknown' })

  expect(mixed.status).toBe(201)
  expect(registeredScope).toBe('decisions')
  expect(((await mixed.json()) as { scope: string }).scope).toBe('decisions')

  const both = await register({ scope: 'decisions mcp decisions' })

  expect(both.status).toBe(201)
  expect(registeredScope).toBe('mcp decisions')
  expect(((await both.json()) as { scope: string }).scope).toBe('mcp decisions')
})

test('ignores a non-string scope and registers the default', async () => {
  for (const scope of [null, 42, true, ['decisions'], { scope: 'decisions' }]) {
    const response = await register({ scope })

    expect(response.status).toBe(201)
    expect(registeredScope).toBe('mcp')
    expect(((await response.json()) as { scope: string }).scope).toBe('mcp')
  }
})
