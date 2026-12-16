import { beforeEach, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { useModels } from '@/lib/test/doubles/models'

import { finishConnectorOAuth, stagedGrantAccess } from './connector-oauth'

import type { BindingAccess } from '@/models'

let staged: Record<string, unknown>[] = []

useModels({
  connectorOAuthReady: () => ({
    insertOne: async (doc: Record<string, unknown>) => {
      staged.push(doc)
    },
  }),
})
beforeEach(() => {
  staged = []
})

async function accessFor(input: { share?: { mode: 'team'; memberIds: [] }; provider?: string }) {
  let access: BindingAccess | undefined

  await finishConnectorOAuth({
    provider: 'linear',
    defer: false,
    state: 's',
    teamId: new ObjectId(),
    requesterUserId: 'u1',
    draft: {},
    persist: async (_team, _draft, given) => {
      access = given

      return {}
    },
    ...input,
  })

  return access
}

test('an OAuth-connected binding starts private to the member who connected it', async () => {
  expect(await accessFor({})).toMatchObject({ memberAllowList: ['u1'], ownerUserId: 'u1' })
})

test('it stays private unless sharing is chosen when starting the flow', async () => {
  expect((await accessFor({}))?.memberAllowList).toEqual(['u1'])
  expect((await accessFor({ provider: 'cloudflare' }))?.memberAllowList).toEqual(['u1'])
  expect((await accessFor({ share: { mode: 'team', memberIds: [] } }))?.memberAllowList).toEqual([
    '*',
  ])
})

test('a deferred grant keeps the decided access for the requester to complete', async () => {
  await finishConnectorOAuth({
    provider: 'linear',
    defer: true,
    state: 's',
    teamId: new ObjectId(),
    requesterUserId: 'u1',
    draft: {},
    persist: async () => ({}),
  })
  expect(staged[0]).toMatchObject({ access: { memberAllowList: ['u1'], ownerUserId: 'u1' } })
})

test('a grant staged before its access was kept starts private to the requester', () => {
  expect(stagedGrantAccess({ requesterUserId: 'u1' }).memberAllowList).toEqual(['u1'])
})
