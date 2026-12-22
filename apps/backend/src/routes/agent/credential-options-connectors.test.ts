import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { requireTrelloMemberAccess } from '@/middleware/auth/trello'

import { connectorCredentialOptions } from './credential-options-connectors'

import type { ConnectorBindingsDoc } from './credential-options-connectors'
import type { BindingAccess } from '@/models'

type Role = 'ADMINISTRATOR' | 'EDITOR'

const stamp = { updatedAt: new Date(0), updatedBy: 'u1' }
const shapes: [string, BindingAccess | undefined][] = [
  ['no access at all', undefined],
  ['access without a list', { ...stamp, ownerUserId: 'u1' } as unknown as BindingAccess],
  ['an empty list', { ...stamp, memberAllowList: [], ownerUserId: 'u1' }],
  ['a team list', { ...stamp, memberAllowList: ['*'], ownerUserId: 'u1' }],
  ['a private list', { ...stamp, memberAllowList: ['u1'], ownerUserId: 'u1' }],
  ['an older list naming others', { ...stamp, memberAllowList: ['u1', 'u2'], ownerUserId: 'u1' }],
]

function offered(access: BindingAccess | undefined, userId: string): boolean {
  const doc = {
    trelloIntegrations: [
      { id: new ObjectId(), label: 't', username: 'name', apiKey: 'k', token: 't', access },
    ],
  } as unknown as ConnectorBindingsDoc

  return (connectorCredentialOptions(doc, userId).trelloIntegrations ?? []).length === 1
}

async function allowed(access: BindingAccess | undefined, userId: string, role: Role) {
  const app = new Hono()

  app.use('*', async (c, next) => {
    c.set('userId' as never, userId as never)
    c.set('teamRole' as never, role as never)
    c.set('trelloAccess' as never, access as never)
    await next()
  })
  app.use('*', requireTrelloMemberAccess() as never)
  app.get('/', (c) => c.text('ok'))
  app.onError(errorHandler)

  return (await app.request('/')).status === 200
}

describe('Trello credential picker', () => {
  test('offers a binding exactly when the Trello route would let the member use it', async () => {
    for (const [name, access] of shapes) {
      for (const userId of ['u1', 'u2', 'admin']) {
        const role: Role = userId === 'admin' ? 'ADMINISTRATOR' : 'EDITOR'

        expect({ name, userId, offered: offered(access, userId) }).toEqual({
          name,
          userId,
          offered: await allowed(access, userId, role),
        })
      }
    }
  })

  test('does not offer a binding whose access has no list', () => {
    expect(offered(shapes[0]?.[1], 'u1')).toBe(false)
    expect(offered(shapes[1]?.[1], 'u1')).toBe(false)
    expect(offered(shapes[3]?.[1], 'u2')).toBe(true)
  })
})
