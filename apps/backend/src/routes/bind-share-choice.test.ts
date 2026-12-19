import { beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { useByosNotion } from '@/lib/test/doubles/byos-notion'
import { useByosSecrets } from '@/lib/test/doubles/byos-secrets'
import { useModels } from '@/lib/test/doubles/models'

import { notionIntegrationsRoutes } from './notion-integrations'

import type { TeamAuthVariables } from '@/middleware/auth'

// What the connect dialog sends reaches the binding that is stored.
let pushed: { access?: { memberAllowList: string[]; ownerUserId?: string } } | undefined

useByosNotion({
  verifyNotionToken: async () => ({ workspaceName: 'Acme', botId: 'bot' }) as never,
})
useByosSecrets({ encryptNotionSecret: () => ({ sealed: true }) as never })
useModels({
  teamByosBindings: () =>
    ({
      updateOne: async (
        _filter: unknown,
        update: { $push: { notionIntegrations: typeof pushed } },
      ) => {
        pushed = update.$push.notionIntegrations

        return { matchedCount: 1, modifiedCount: 1 }
      },
    }) as never,
})

beforeEach(() => {
  pushed = undefined
})

async function connect(share: unknown) {
  const app = new Hono<{ Variables: TeamAuthVariables }>()

  app.use('*', async (c, next) => {
    c.set('teamId', new ObjectId().toHexString())
    c.set('userId', 'u1')
    c.set('teamRole', 'ADMINISTRATOR')
    await next()
  })
  app.route('/', notionIntegrationsRoutes)
  const response = await app.onError(errorHandler).request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label: 'Docs', token: 'ntn_x', ...(share ? { share } : {}) }),
  })

  expect(response.status).toBeLessThan(300)

  return pushed?.access
}

test('only me: the binding is private to the member who connects it', async () => {
  expect(await connect({ mode: 'private' })).toMatchObject({
    memberAllowList: ['u1'],
    ownerUserId: 'u1',
  })
})

test('the whole team: everyone may use it', async () => {
  expect(await connect({ mode: 'team' })).toMatchObject({ memberAllowList: ['*'] })
})

test('chosen members from an older client: private to the member who connects it', async () => {
  expect(await connect({ mode: 'members', memberIds: ['u2', 'u3'] })).toMatchObject({
    memberAllowList: ['u1'],
    ownerUserId: 'u1',
  })
})

test('no choice: private to the member who connects it', async () => {
  expect(await connect(undefined)).toMatchObject({ memberAllowList: ['u1'] })
})
