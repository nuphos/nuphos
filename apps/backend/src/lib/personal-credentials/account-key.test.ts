import { beforeEach, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { useModels } from '@/lib/test/doubles/models'
import { CUSTOM_MCP_PROVIDER } from '@/models'

import { claimPersonalCredential } from './index'
import { accountKeyOf } from './account-key'

import type { PersonalCredential, PersonalCredentialProvider } from '@/models'

const row = (fields: Partial<PersonalCredential>): PersonalCredential => ({
  _id: new ObjectId(),
  userId: 'user-1',
  provider: 'github',
  providerUserId: '1001',
  login: 'octo',
  encryptedRefreshToken: null,
  accessTokenExpiresAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...fields,
})
const key = (fields: Partial<PersonalCredential>) => accountKeyOf(row(fields))

describe('accountKeyOf', () => {
  test('an account keeps its key when its row is new or its name changed', () => {
    expect(key({ login: 'renamed' })).toBe(key({}))
  })

  test('another account, person or provider has another key', () => {
    const keys = [
      key({}),
      key({ providerUserId: '1002' }),
      key({ userId: 'user-2' }),
      key({ provider: 'linear' }),
    ]

    expect(new Set(keys).size).toBe(4)
  })

  test('a Composio connection is known by its login, not by its connection id', () => {
    const connection = (id: string, login: string) =>
      key({ provider: 'gmail', composioAccountId: id, providerUserId: id, login })

    expect(connection('ca_1', 'a@example.com')).toBe(connection('ca_2', 'a@example.com'))
    expect(connection('ca_1', 'a@example.com')).not.toBe(connection('ca_1', 'b@example.com'))
  })

  test.each([
    [
      'a Google placeholder',
      { provider: 'gmail', composioAccountId: 'c', login: 'Google account' },
    ],
    [
      'a Microsoft placeholder',
      { provider: 'outlook', composioAccountId: 'c', login: 'Microsoft account' },
    ],
    ['Robinhood without a subject', { provider: 'robinhood', providerUserId: 'robinhood:0011' }],
    ['a custom MCP server', { provider: CUSTOM_MCP_PROVIDER, providerUserId: 'team:server' }],
  ] as [string, Partial<PersonalCredential>][])('%s is known by its sign-in', (_, fields) => {
    const _id = new ObjectId()

    expect(key({ ...fields, _id })).toBe(key({ ...fields, _id }))
    expect(key({ ...fields, _id })).not.toBe(key(fields))
    expect(key({ ...fields, _id, signInId: 'a' })).not.toBe(key({ ...fields, _id, signInId: 'b' }))
    expect(key({ ...fields, signInId: 'a' })).toBe(key({ ...fields, signInId: 'a' }))
  })

  test('a left-over sign-in id does not change an account the provider identifies', () => {
    expect(key({ signInId: 'a' })).toBe(key({}))
  })
})

describe('claiming a sign-in', () => {
  let stored: PersonalCredential | null = null
  let staged: Partial<PersonalCredential> = {}

  useModels({
    personalCredentialPendingOAuth: () => ({ findOneAndDelete: async () => ({ staged }) }) as never,
    personalCredentials: () =>
      ({
        findOneAndUpdate: async (
          filter: Partial<PersonalCredential>,
          update: { $set: object; $setOnInsert: object },
        ) => {
          const before = stored

          stored = {
            ...(before ?? { ...row(filter), ...update.$setOnInsert }),
            ...update.$set,
          } as PersonalCredential

          return before
        },
      }) as never,
  })
  beforeEach(() => {
    stored = null
  })

  async function signIn(provider: PersonalCredentialProvider, fields: Partial<PersonalCredential>) {
    staged = { teamId: 'team', ...fields }
    await claimPersonalCredential('user-1', provider, 'state', 'code')

    return accountKeyOf(stored!)
  }

  test('to the same identified account again keeps the key and stores no sign-in id', async () => {
    const mail = { login: 'a@example.com', composioAccountId: 'ca_1', providerUserId: 'ca_1' }
    const first = await signIn('gmail', mail)

    expect(await signIn('gmail', mail)).toBe(first)
    expect(stored?.signInId).toBeUndefined()
  })

  test('to an account without a known identity gives the kept row a new key', async () => {
    const mail = { login: 'Microsoft account', composioAccountId: 'ca_1', providerUserId: 'ca_1' }
    const first = await signIn('outlook', mail)
    const id = stored?._id

    expect(stored?.signInId).toBeString()
    expect(await signIn('outlook', mail)).not.toBe(first)
    expect(stored?._id).toEqual(id!)
  })
})
