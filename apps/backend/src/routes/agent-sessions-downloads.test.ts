import { beforeEach, describe, expect, test } from 'bun:test'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentsIdentity } from '@/lib/test/doubles/agents-identity'
import { useAuthMiddleware } from '@/lib/test/doubles/auth-middleware'
import { useFileTransferService } from '@/lib/test/doubles/file-transfer-service'
import { useIdentity } from '@/lib/test/doubles/identity'

import { agentSessions } from './agent-sessions'

import type { ResolvedFileView, TransferGroupView } from '@/lib/file-transfer/service-shared'
import type { AuthVariables } from '@/middleware/auth'
import type { Context, Next } from 'hono'

// #6237: the file cards of a conversation are listed for anyone who may read it.
const TEAM = '64b1f5c2e4b0a1d2c3e4f5a6'
const SESSION = 'conv-1'
const readers = new Set(['owner', 'member'])
const removed = new Set(['removed'])
const listed: unknown[] = []
const file: ResolvedFileView = {
  id: 'f1',
  fileName: 'a.txt',
  relPath: 'a.txt',
  size: 1,
  contentType: 'text/plain',
  status: 'ready',
}
const group: TransferGroupView = {
  groupId: 'g1',
  direction: 'download',
  status: 'ready',
  label: null,
  createdAt: '2026-10-21T00:00:00.000Z',
  expiresAt: '2026-10-22T00:00:00.000Z',
  files: [file],
}

useAuthMiddleware({
  requireAuth: async (c: Context<{ Variables: AuthVariables }>, next: Next) => {
    c.set('userId', c.req.header('x-test-user') ?? '')
    await next()
  },
})
useIdentity({
  getTeamMembership: (userId: string, teamId: string) =>
    Promise.resolve(
      teamId === TEAM && userId !== 'outsider' && !removed.has(userId)
        ? { role: 'MEMBER', team: { id: teamId, name: 'Acme' } }
        : null,
    ),
})
useAgentDb({
  getReadableConversation: (sessionId: string, userId: string) =>
    Promise.resolve(sessionId === SESSION && readers.has(userId) ? { sessionId } : null),
})
// The owner gate of the credential routes: only the owner passes.
useAgentsIdentity({
  verifyAgentForActor: (userId: string, _owner: string, sessionId: string) =>
    Promise.resolve(userId === 'owner' ? { sessionId, userId } : null),
})
useFileTransferService({
  listTransferGroups: (scope: unknown) => {
    listed.push(scope)

    return Promise.resolve([{ groupId: 'g1' }])
  },
  getTransferGroup: () => Promise.resolve(group),
  resolveDownloads: () =>
    Promise.resolve({ ...group, files: [{ ...file, downloadUrl: 'https://files.test/a' }] }),
})

const get = (path: string) =>
  agentSessions.request(`/${SESSION}/teams/${TEAM}/file-transfers/${path}`, {
    headers: { 'x-test-user': 'owner' },
  })
const list = (user: string, session = SESSION, team = TEAM) =>
  agentSessions.request(`/${session}/teams/${team}/file-transfers/downloads`, {
    headers: { 'x-test-user': user },
  })

beforeEach(() => {
  listed.length = 0
  readers.clear()
  readers.add('owner').add('member')
})

describe('GET file-transfers/downloads on the agent-session mount', () => {
  test('the owner and a member who may read the conversation get the list', async () => {
    for (const user of ['owner', 'member']) {
      const response = await list(user)

      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ groups: [{ groupId: 'g1' }] })
    }
    expect(listed).toHaveLength(2)
  })

  test('a team member who may not read the conversation gets 403', async () => {
    readers.delete('member')
    expect((await list('member')).status).toBe(403)
    expect(listed).toHaveLength(0)
  })

  test('a non-member and a removed member get 403', async () => {
    readers.add('outsider').add('removed')
    expect((await list('outsider')).status).toBe(403)
    expect((await list('removed')).status).toBe(403)
    expect(listed).toHaveLength(0)
  })

  test('a conversation the caller cannot read, or another team, gets 403', async () => {
    expect((await list('member', 'other-conv')).status).toBe(403)
    expect((await list('member', SESSION, '64b1f5c2e4b0a1d2c3e4f5a7')).status).toBe(403)
  })
})

test('looking a transfer up gives no address; only its download does', async () => {
  const [looked, download] = [await get('g1'), await get('g1/download')]

  expect([looked.status, download.status]).toEqual([200, 200])
  expect(await looked.json()).toEqual(group)
  expect(await download.json()).toMatchObject({ files: [{ downloadUrl: 'https://files.test/a' }] })
})
