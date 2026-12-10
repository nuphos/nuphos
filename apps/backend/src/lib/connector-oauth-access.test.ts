import { beforeEach, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { useIdentity } from '@/lib/test/doubles/identity'
import { useModels } from '@/lib/test/doubles/models'

import { finishConnectorOAuth, stagedGrantAccess } from './connector-oauth'

import type { BindingAccess } from '@/models'

let teamDefault: 'private' | 'team' = 'private'
let staged: Record<string, unknown>[] = []

useIdentity({
  getTeamMembership: async () => ({
    role: 'ADMINISTRATOR',
    team: { bindingShareDefault: teamDefault },
  }),
})
useModels({
  connectorOAuthReady: () => ({
    insertOne: async (doc: Record<string, unknown>) => {
      staged.push(doc)
    },
  }),
})
beforeEach(() => {
  teamDefault = 'private'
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
  teamDefault = 'team'
  expect((await accessFor({}))?.memberAllowList).toEqual(['u1'])
  // Cloudflare, Trello, Figma, Supabase, Vercel and Canva stay private whatever the team default.
  expect((await accessFor({ provider: 'cloudflare' }))?.memberAllowList).toEqual(['u1'])
  expect((await accessFor({ provider: 'trello' }))?.memberAllowList).toEqual(['u1'])
  expect((await accessFor({ provider: 'figma' }))?.memberAllowList).toEqual(['u1'])
  expect((await accessFor({ provider: 'supabase' }))?.memberAllowList).toEqual(['u1'])
  expect((await accessFor({ provider: 'vercel' }))?.memberAllowList).toEqual(['u1'])
  expect((await accessFor({ provider: 'canva' }))?.memberAllowList).toEqual(['u1'])
  teamDefault = 'private'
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

test('a grant staged before its access was kept stays private whatever the team default', () => {
  const team = { bindingShareDefault: 'team' as const }
  const staged = (provider: string) =>
    stagedGrantAccess({ provider, requesterUserId: 'u1' }, team).memberAllowList

  expect(staged('linear')).toEqual(['u1'])
  expect(staged('cloudflare')).toEqual(['u1'])
  expect(staged('trello')).toEqual(['u1'])
  expect(staged('figma')).toEqual(['u1'])
  expect(staged('supabase')).toEqual(['u1'])
  expect(staged('vercel')).toEqual(['u1'])
  expect(staged('canva')).toEqual(['u1'])
})
