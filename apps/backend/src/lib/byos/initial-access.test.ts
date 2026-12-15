import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { errorHandler } from '@/lib/errors'

import { initialBindingAccess, newBindingAccess } from './initial-access'

import type { TeamAuthVariables } from '@/middleware/auth/types'

describe('initialBindingAccess', () => {
  test('a new binding is private to the member who connected it', () => {
    expect(initialBindingAccess({ userId: 'u1' })).toMatchObject({
      memberAllowList: ['u1'],
      ownerUserId: 'u1',
      updatedBy: 'u1',
    })
  })

  test("the member's own choice decides who else may use it", () => {
    const share = { mode: 'members' as const, memberIds: ['u2', 'u1', 'u2'] }

    expect(initialBindingAccess({ userId: 'u1', share }).memberAllowList).toEqual(['u1', 'u2'])
    expect(
      initialBindingAccess({ userId: 'u1', share: { mode: 'team', memberIds: [] } })
        .memberAllowList,
    ).toEqual(['*'])
    expect(
      initialBindingAccess({ userId: 'u1', share: { mode: 'private', memberIds: ['u2'] } })
        .memberAllowList,
    ).toEqual(['u1'])
  })
})

describe('newBindingAccess', () => {
  const app = new Hono<{ Variables: TeamAuthVariables }>()

  app.use('*', async (c, next) => {
    c.set('userId', 'u1')
    await next()
  })
  app.post('/', async (c) => c.json(await newBindingAccess(c)))
  app.onError(errorHandler)
  const post = (body: unknown) =>
    app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })

  test('reads the choice from the body next to the binding fields', async () => {
    const response = await post({ label: 'x', share: { mode: 'members', memberIds: ['u2'] } })

    expect(await response.json()).toMatchObject({ memberAllowList: ['u1', 'u2'] })
  })

  test('stays private without a choice', async () => {
    expect(await (await post({ label: 'x' })).json()).toMatchObject({ memberAllowList: ['u1'] })
  })

  test('refuses a choice it does not know', async () => {
    expect((await post({ share: { mode: 'everyone' } })).status).toBe(400)
  })
})
