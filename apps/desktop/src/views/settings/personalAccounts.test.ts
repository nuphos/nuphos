import assert from 'node:assert/strict'
import { test } from 'node:test'

import { MICROSOFT_PROVIDERS, isTeamScoped } from '../../types/personal-credentials.ts'

import {
  MULTI_ACCOUNT_PROVIDERS,
  PERSONAL_CATEGORY,
  credentialsFor,
  disconnectCopy,
} from './personalAccounts.ts'

import type { PersonalCredentialProvider } from '../../types/personal-credentials.ts'

const account = (
  id: string,
  provider: PersonalCredentialProvider,
  teamId: string | null = null,
) => ({
  id,
  provider,
  login: id,
  workspaceName: null,
  teamId,
  connectedAt: 'x',
})

test('every account of a provider is listed, not only the first', () => {
  const list = [account('a', 'github'), account('b', 'github'), account('c', 'gmail', 't1')]

  assert.deepEqual(
    credentialsFor(list, 'github', 't1').map((c) => c.id),
    ['a', 'b'],
  )
})

test('a Google grant belongs to its team alone', () => {
  const list = [account('c', 'gmail', 't1')]

  assert.equal(credentialsFor(list, 'gmail', 't2').length, 0)
  assert.equal(credentialsFor(list, 'gmail', 't1').length, 1)
})

test('only GitHub and Linear offer another account', () => {
  assert.deepEqual([...MULTI_ACCOUNT_PROVIDERS], ['github', 'linear'])
})

const MICROSOFT = ['outlook', 'outlook-calendar', 'onedrive', 'microsoft-teams'] as const

test('Google and Microsoft accounts are team-scoped, the others are not', () => {
  for (const provider of ['gmail', 'google-drive', 'google-calendar', ...MICROSOFT] as const) {
    assert.equal(isTeamScoped(provider), true, provider)
  }
  for (const provider of ['github', 'linear'] as const) {
    assert.equal(isTeamScoped(provider), false, provider)
  }
})

test('a Microsoft account belongs to its team alone', () => {
  for (const provider of MICROSOFT) {
    const list = [account('m', provider, 't1')]

    assert.equal(credentialsFor(list, provider, 't2').length, 0, provider)
    assert.equal(credentialsFor(list, provider, 't1').length, 1, provider)
  }
})

test('the Microsoft connectors sit in the same catalog categories as their Google twins', () => {
  assert.equal(PERSONAL_CATEGORY.outlook, PERSONAL_CATEGORY.gmail)
  assert.equal(PERSONAL_CATEGORY['microsoft-teams'], PERSONAL_CATEGORY.gmail)
  assert.equal(PERSONAL_CATEGORY.onedrive, PERSONAL_CATEGORY['google-drive'])
  assert.equal(PERSONAL_CATEGORY['outlook-calendar'], PERSONAL_CATEGORY['google-calendar'])
})

test('the Google disconnect sentence is only for Google; Microsoft gets the neutral one', () => {
  for (const provider of ['gmail', 'google-drive', 'google-calendar'] as const) {
    assert.equal(disconnectCopy(provider), 'google')
  }
  for (const provider of MICROSOFT_PROVIDERS) {
    assert.equal(disconnectCopy(provider), 'neutral')
  }
  assert.equal(disconnectCopy('github'), 'account')
  assert.equal(disconnectCopy('linear'), 'account')
})
