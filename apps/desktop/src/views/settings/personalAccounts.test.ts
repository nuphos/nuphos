import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  GOOGLE_PROVIDERS,
  MICROSOFT_PROVIDERS,
  isTeamScoped,
} from '../../types/personal-credentials.ts'

import {
  canConnectAnotherAccount,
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

const teamClient = { clientId: 'team-client', composio: true }
const composioOnly = { clientId: null, composio: true }

test('Google offers another account through either configured OAuth path', () => {
  for (const provider of GOOGLE_PROVIDERS) {
    assert.ok(canConnectAnotherAccount(provider, teamClient), provider)
    assert.ok(canConnectAnotherAccount(provider, composioOnly), provider)
    assert.ok(!canConnectAnotherAccount(provider, { clientId: null, composio: false }), provider)
    assert.ok(!canConnectAnotherAccount(provider, null), provider)
  }
})

test('GitHub and Linear can add another account without a Google client; Microsoft cannot', () => {
  for (const provider of ['github', 'linear'] as const) {
    assert.ok(canConnectAnotherAccount(provider, null), provider)
  }
  for (const provider of MICROSOFT_PROVIDERS) {
    assert.ok(!canConnectAnotherAccount(provider, teamClient), provider)
  }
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

test('only teams using their own Google client see the shared grant explanation', () => {
  for (const provider of GOOGLE_PROVIDERS) {
    assert.equal(disconnectCopy(provider, teamClient), 'google')
    assert.equal(disconnectCopy(provider, composioOnly), 'neutral')
    assert.equal(disconnectCopy(provider, null), 'neutral')
  }
  for (const provider of MICROSOFT_PROVIDERS) {
    assert.equal(disconnectCopy(provider, teamClient), 'neutral')
  }
  assert.equal(disconnectCopy('github', null), 'account')
  assert.equal(disconnectCopy('linear', null), 'account')
})
