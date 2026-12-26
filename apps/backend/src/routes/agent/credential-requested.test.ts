import { expect, test } from 'bun:test'
import { BSON } from 'mongodb'

import { options as base } from '@/lib/test/credential-options-fixture'
import { normalizeCredentialAccess } from '@/routes/agent-sessions/credential-normalize'

import { narrowerCredentialAccess } from './credential-requested'

import type { AgentCredentialOptions } from './types'

const options: AgentCredentialOptions = {
  ...base,
  githubInstallations: ['1', '2'].map((installationId) => ({
    installationId,
    accountLogin: `team-${installationId}`,
    accountType: 'Organization',
  })),
  personalCredentials: [
    ...base.personalCredentials,
    { id: 'c-rh', provider: 'robinhood', login: 'me@example.com' },
  ],
}

test('keeps the listed connections the caller can use', () => {
  const access = narrowerCredentialAccess({ githubInstallationIds: ['2', 'gone'] }, options)

  expect(access?.githubInstallationIds).toEqual(['2'])
})

test('a list left out stays as it is by default', () => {
  const access = narrowerCredentialAccess({ githubInstallationIds: [] }, options)

  expect(access?.githubInstallationIds).toEqual([])
  expect(access?.grafanaInstanceIds).toBeUndefined()
  expect(access?.personalCredentialIds).toBeUndefined()
})

test('a list left out is still left out once stored and read back', () => {
  const access = narrowerCredentialAccess({ githubInstallationIds: ['2'] }, options)
  // As the driver stores it.
  const stored = BSON.deserialize(BSON.serialize(access ?? {}, { ignoreUndefined: false }))
  const read = normalizeCredentialAccess(stored)

  expect(read.githubInstallationIds).toEqual(['2'])
  expect(read.gitlabBindingIds).toBeUndefined()
  expect(read.grafanaInstanceIds).toBeUndefined()
  expect(read.notionIntegrationIds).toBeUndefined()
  expect(read.managedConnectorIds).toBeUndefined()
  expect(read.personalCredentialIds).toBeUndefined()
})

test('leaves out everything a new conversation has to be given', () => {
  const access = narrowerCredentialAccess(
    {
      githubInstallationIds: [],
      personalCredentialIds: ['github', 'robinhood'],
      awsRoleIds: ['role-1'],
      resendIntegrationIds: ['mail'],
      deviceIds: ['mac'],
      teamIdentity: ['github'],
      allDevices: true,
    },
    options,
  )

  expect(access).toMatchObject({
    githubInstallationIds: [],
    personalCredentialIds: ['github'],
    awsRoleIds: [],
    resendIntegrationIds: [],
    deviceIds: [],
    mcpServerIds: [],
  })
  expect(access).not.toHaveProperty('teamIdentity')
  expect(access).not.toHaveProperty('allDevices')
})

test.each([
  ['nothing', {}],
  ['only what has to be given', { awsRoleIds: ['role-1'], deviceIds: ['mac'] }],
  ['"All", which covers any list beside it', { allCredentials: true, githubInstallationIds: [] }],
])('asking for %s narrows nothing', (_what, selection) => {
  expect(narrowerCredentialAccess(selection, options)).toBeUndefined()
})
