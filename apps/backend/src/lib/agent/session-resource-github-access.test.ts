import { beforeEach, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { useByosAccount } from '@/lib/test/doubles/byos-account'
import { useCredentialOptions } from '@/lib/test/doubles/credential-options'
import { useIdentity } from '@/lib/test/doubles/identity'

import { resourceCredentialAllowed } from './session-resource-lookup'

import type { AgentConversation } from './db'
import type { BindingAccess } from '@/models'

let access: BindingAccess | undefined
let roles: Record<string, string | undefined> = {}

useIdentity({
  getTeamMembership: async (userId: string) => {
    const role = userId in roles ? roles[userId] : 'EDITOR'

    return role ? { role } : null
  },
})
beforeEach(() => {
  roles = {}
})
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

test('a shared installation follows the current role of the owner and the sender', async () => {
  for (const shared of [undefined, listOf(['*'])]) {
    access = shared
    for (const role of ['ADMINISTRATOR', 'EDITOR']) {
      roles = { owner: role }
      expect(await allowed('owner')).toBe(true)
    }
    roles = { owner: 'VIEWER' }
    expect(await allowed('owner')).toBe(false)
    expect(await allowed('teammate')).toBe(false)
    roles = { teammate: 'VIEWER' }
    expect(await allowed('owner')).toBe(true)
    expect(await allowed('teammate')).toBe(false)
  }
})

test("a Viewer's private installation stays usable to them", async () => {
  access = listOf(['owner'])
  roles = { owner: 'VIEWER' }
  expect(await allowed('owner')).toBe(true)
})

test('someone outside the team may not use an installation', async () => {
  access = undefined
  roles = { teammate: undefined }
  expect(await allowed('teammate')).toBe(false)
  roles = { owner: undefined }
  expect(await allowed('owner')).toBe(false)
})
