import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { requireCanvaMemberAccess } from '@/middleware/auth/canva'
import { requireFigmaMemberAccess } from '@/middleware/auth/figma'
import { requireSupabaseMemberAccess } from '@/middleware/auth/supabase'
import { requireTrelloMemberAccess } from '@/middleware/auth/trello'
import { requireVercelMemberAccess } from '@/middleware/auth/vercel'

import { connectorCredentialOptions } from './credential-options-connectors'

import type { ConnectorBindingsDoc } from './credential-options-connectors'
import type { BindingAccess } from '@/models'
import type { MiddlewareHandler } from 'hono'

type Role = 'ADMINISTRATOR' | 'EDITOR'

type Connector = {
  key: string
  context: string
  guard: () => MiddlewareHandler
}

const connector = (key: string, context: string, guard: unknown): Connector => ({
  key,
  context,
  guard: guard as () => MiddlewareHandler,
})

/** Each connector whose route closes a binding that has no member list. */
const connectors: Connector[] = [
  connector('trelloIntegrations', 'trelloAccess', requireTrelloMemberAccess),
  connector('figmaIntegrations', 'figmaAccess', requireFigmaMemberAccess),
  connector('vercelIntegrations', 'vercelAccess', requireVercelMemberAccess),
  connector('canvaIntegrations', 'canvaAccess', requireCanvaMemberAccess),
  connector('supabaseIntegrations', 'supabaseAccess', requireSupabaseMemberAccess),
]

const stamp = { updatedAt: new Date(0), updatedBy: 'u1' }
const shapes: [string, BindingAccess | undefined][] = [
  ['no access at all', undefined],
  ['access without a list', { ...stamp, ownerUserId: 'u1' } as unknown as BindingAccess],
  ['an empty list', { ...stamp, memberAllowList: [], ownerUserId: 'u1' }],
  ['a team list', { ...stamp, memberAllowList: ['*'], ownerUserId: 'u1' }],
  ['a private list', { ...stamp, memberAllowList: ['u1'], ownerUserId: 'u1' }],
  ['an older list naming others', { ...stamp, memberAllowList: ['u1', 'u2'], ownerUserId: 'u1' }],
]

function offered(key: string, access: BindingAccess | undefined, userId: string): boolean {
  const doc = {
    [key]: [{ id: new ObjectId(), label: 'binding', access }],
  } as unknown as ConnectorBindingsDoc
  const options = connectorCredentialOptions(doc, userId) as unknown as Record<string, unknown[]>

  return (options[key] ?? []).length === 1
}

async function allowed(
  connector: Connector,
  access: BindingAccess | undefined,
  userId: string,
  role: Role,
) {
  const app = new Hono()

  app.use('*', async (c, next) => {
    c.set('userId' as never, userId as never)
    c.set('teamRole' as never, role as never)
    c.set(connector.context as never, access as never)
    await next()
  })
  app.use('*', connector.guard())
  app.get('/', (c) => c.text('ok'))
  app.onError(errorHandler)

  return (await app.request('/')).status === 200
}

describe.each(connectors)('$key credential picker', (connector) => {
  test('offers a binding exactly when the route would let the member use it', async () => {
    for (const [name, access] of shapes) {
      for (const userId of ['u1', 'u2', 'admin']) {
        const role: Role = userId === 'admin' ? 'ADMINISTRATOR' : 'EDITOR'

        expect({ name, userId, offered: offered(connector.key, access, userId) }).toEqual({
          name,
          userId,
          offered: await allowed(connector, access, userId, role),
        })
      }
    }
  })

  test('does not offer a binding whose access has no list, but offers a team one', () => {
    expect(offered(connector.key, undefined, 'u1')).toBe(false)
    expect(offered(connector.key, shapes[1]?.[1], 'u1')).toBe(false)
    expect(offered(connector.key, shapes[3]?.[1], 'u2')).toBe(true)
  })
})
