import { expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { useByosAccount } from '@/lib/test/doubles/byos-account'
import { useCredentialOptions } from '@/lib/test/doubles/credential-options'
import { useIdentity } from '@/lib/test/doubles/identity'

import { resourceCredentialAllowed } from './session-resource-lookup'

import type { AgentConversation } from './db'
import type { BindingAccess } from '@/models'

let access: BindingAccess | undefined

useIdentity({ getTeamMembership: async () => ({ role: 'MEMBER' }) })
// Every other kind of credential is offered as none.
const offered = new Proxy(
  { githubInstallations: [{ installationId: '7' }] } as Record<string, unknown>,
  {
    get: (target, key: string) => target[key] ?? [],
  },
)

useCredentialOptions({ getAgentCredentialOptions: async () => offered as never })
useByosAccount({ findGithubInstallation: async () => ({ installationId: 7, access }) })

const conversation = {
  sessionId: 'session',
  userId: 'owner',
  teamId: new ObjectId().toHexString(),
  credentialAccess: { githubInstallationIds: ['7'] },
} as unknown as AgentConversation
const allowed = (actorId: string) =>
  resourceCredentialAllowed(conversation, { provider: 'github', integrationId: '7' }, actorId)
const listOf = (memberAllowList: string[]) => ({
  memberAllowList,
  updatedAt: new Date(),
  updatedBy: 'admin',
})

test('a GitHub installation without a list stays open to the conversation', async () => {
  access = undefined
  expect(await allowed('owner')).toBe(true)
})

test('a GitHub installation is refused unless both the sender and the owner may use it', async () => {
  access = listOf(['owner'])
  expect(await allowed('owner')).toBe(true)
  expect(await allowed('teammate')).toBe(false)
  access = listOf(['teammate'])
  expect(await allowed('teammate')).toBe(false)
  access = listOf(['owner', 'teammate'])
  expect(await allowed('teammate')).toBe(false)
  expect(await allowed('owner')).toBe(false)
  access = listOf(['*'])
  expect(await allowed('teammate')).toBe(true)
})

test('an installation added after an All selection was stored is still selected', async () => {
  access = undefined
  const stale = {
    ...conversation,
    credentialAccess: { allCredentials: true, githubInstallationIds: [] },
  }

  expect(
    await resourceCredentialAllowed(stale as unknown as AgentConversation, {
      provider: 'github',
      integrationId: '7',
    }),
  ).toBe(true)
})
