import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { errorHandler } from '@/lib/errors'

import { initialBindingAccess, newBindingAccess } from './initial-access'

import type { BindingShare } from './initial-access'
import type { TeamAuthVariables } from '@/middleware/auth/types'

describe('initialBindingAccess', () => {
  test('a new binding is private to the member who connected it', () => {
    expect(initialBindingAccess({ userId: 'u1' })).toMatchObject({
      memberAllowList: ['u1'],
      ownerUserId: 'u1',
      updatedBy: 'u1',
    })
  })

  test('the team choice lets every member use it', () => {
    expect(initialBindingAccess({ userId: 'u1', share: { mode: 'team' } }).memberAllowList).toEqual(
      ['*'],
    )
    expect(
      initialBindingAccess({ userId: 'u1', share: { mode: 'private' } }).memberAllowList,
    ).toEqual(['u1'])
  })

  test('a draft stored with the retired members choice starts private', () => {
    const share = { mode: 'members', memberIds: ['u2'] } as unknown as BindingShare

    expect(initialBindingAccess({ userId: 'u1', share }).memberAllowList).toEqual(['u1'])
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
    const response = await post({ label: 'x', share: { mode: 'team' } })

    expect(await response.json()).toMatchObject({ memberAllowList: ['*'] })
  })

  test('connects the members choice of an older client naming only me as private', async () => {
    const response = await post({ label: 'x', share: { mode: 'members', memberIds: ['u1'] } })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ memberAllowList: ['u1'], ownerUserId: 'u1' })
  })

  test('refuses a members choice naming anyone else', async () => {
    const response = await post({ label: 'x', share: { mode: 'members', memberIds: ['u1', 'u2'] } })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: { code: 'binding_members_retired' } })
  })

  test('stays private without a choice', async () => {
    expect(await (await post({ label: 'x' })).json()).toMatchObject({ memberAllowList: ['u1'] })
  })

  test('refuses a choice it does not know', async () => {
    expect((await post({ share: { mode: 'everyone' } })).status).toBe(400)
  })
})
